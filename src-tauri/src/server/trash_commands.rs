use crate::app::locks::LockExt;
use crate::*;

pub(crate) const HISTORY_LIMIT: u64 = 64 * 1024 * 1024;

pub(crate) fn save_trash_entries(app: &AppHandle, entries: &[TrashEntry]) -> Result<(), String> {
    app::store::write(&trash_entries_path(app)?, &serde_json::to_string_pretty(entries).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save the trash record: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn trash_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        if state.remote_running.locked().contains_key(&id) {
            return Err("Stop the server first.".into());
        }
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (SSH)", &instance.path);
        return Ok(());
    }
    if !instance.panel_host.is_empty() {
        remote::panel::hide_server(&app, &instance.panel_host, &instance.panel_server)?;
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Removed from list (panel)", "The server on the panel is untouched.");
        return Ok(());
    }
    if instance.linked {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (folder kept)", &instance.path);
        return Ok(());
    }
    let source = PathBuf::from(&instance.path);
    if !source.exists() {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (folder was already gone)", &instance.path);
        return Ok(());
    }
    if !source.is_dir() {
        return Err("Server folder not found.".into());
    }
    let parent = source.parent().ok_or("Could not find the parent of the server folder.")?;
    let inside = app
        .path()
        .monolab_data_dir()
        .map(|data| data.join("trash"))
        .ok()
        .filter(|home| fs::create_dir_all(home).is_ok())
        .map(|home| home.join(format!("{}-{}", instance.id, unix_now())))
        .filter(|target| fs::rename(&source, target).is_ok());
    let target = match inside {
        Some(target) => target,
        None => {
            let trash = parent.join(".monolab-trash");
            fs::create_dir_all(&trash).map_err(|error| error.to_string())?;
            let beside = trash.join(format!("{}-{}", instance.id, unix_now()));
            fs::rename(&source, &beside).map_err(|error| format!("Could not move the server folder to the trash: {error}"))?;
            beside
        }
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.retain(|saved| saved.id != id);
    save_instances(&app, &instances)?;
    let mut entries = load_trash_entries(&app)?;
    entries.push(TrashEntry {
        id: instance.id.clone(),
        name: instance.name.clone(),
        original_path: source.to_string_lossy().to_string(),
        trash_path: target.to_string_lossy().to_string(),
        deleted_at: unix_now(),
        instance: Some(instance),
    });
    save_trash_entries(&app, &entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_trash_instances(app: AppHandle) -> Result<Vec<TrashEntry>, String> {
    let mut entries = load_trash_entries(&app)?;
    entries.sort_by_key(|left| std::cmp::Reverse(left.deleted_at));
    Ok(entries)
}

pub(crate) fn forget_map(ids: &[&str]) {
    if let Some(store) = world::meshstore::store() {
        ids.iter().for_each(|id| store.forget(id));
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn purge_trash_instance(app: AppHandle, id: String) -> Result<Vec<TrashEntry>, String> {
    let mut entries = load_trash_entries(&app)?;
    let Some(at) = entries.iter().position(|entry| entry.id == id) else {
        return Ok(entries);
    };
    let entry = entries.remove(at);
    let path = PathBuf::from(&entry.trash_path);
    if path.is_dir() {
        fs::remove_dir_all(&path).map_err(|error| format!("Could not delete {}: {error}", entry.name))?;
    }
    forget_map(&[&entry.id]);
    save_trash_entries(&app, &entries)?;
    record_audit(&app, &entry.id, "Server", "Deleted from trash", &format!("Permanently deleted the files of {}.", entry.name));
    Ok(entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn empty_trash(app: AppHandle) -> Result<usize, String> {
    let entries = load_trash_entries(&app)?;
    let mut failed = Vec::new();
    for entry in &entries {
        let path = PathBuf::from(&entry.trash_path);
        if path.is_dir() {
            if let Err(error) = fs::remove_dir_all(&path) {
                failed.push(format!("{}({error})", entry.name));
            }
        }
    }
    if !failed.is_empty() {
        let left: Vec<TrashEntry> = entries.into_iter().filter(|entry| PathBuf::from(&entry.trash_path).is_dir()).collect();
        save_trash_entries(&app, &left)?;
        return Err(format!("Some items could not be deleted: {}", failed.join(", ")));
    }
    let count = entries.len();
    forget_map(&entries.iter().map(|one| one.id.as_str()).collect::<Vec<_>>());
    save_trash_entries(&app, &[])?;
    record_audit(&app, "", "Server", "Trash emptied", &format!("Permanently deleted {count} server files."));
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn restore_trash_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<InstanceView, String> {
    let mut entries = load_trash_entries(&app)?;
    let index = entries.iter().position(|entry| entry.id == id).ok_or("Trashed server not found.")?;
    let entry = entries[index].clone();
    let source = PathBuf::from(&entry.trash_path);
    let target = PathBuf::from(&entry.original_path);
    if !source.is_dir() {
        return Err("The trashed server folder was not found.".into());
    }
    if target.exists() {
        return Err("A folder with the same name already exists at the original location.".into());
    }
    fs::rename(&source, &target).map_err(|error| format!("Could not restore the server folder: {error}"))?;
    let result = match entry.instance.clone() {
        Some(saved) => restore_saved_instance(&app, saved, &target),
        None => import_instance(app.clone(), state, target.to_string_lossy().to_string(), None).map(|view| view.instance),
    };
    let restored = match result {
        Ok(instance) => instance,
        Err(error) => {
            let _ = fs::rename(&target, &source);
            return Err(error);
        }
    };
    entries.remove(index);
    save_trash_entries(&app, &entries)?;
    let state = app.state::<AppState>();
    Ok(instance_view(restored, &state))
}

pub(crate) fn restore_saved_instance(app: &AppHandle, mut saved: ServerInstance, folder: &Path) -> Result<ServerInstance, String> {
    saved.path = folder.to_string_lossy().to_string();
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    if instances.iter().any(|instance| instance.id == saved.id) {
        return Err("This server is already in the list.".into());
    }
    if instances.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    instances.push(saved.clone());
    save_instances(app, &instances)?;
    Ok(saved)
}
