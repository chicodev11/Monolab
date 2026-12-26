use crate::*;

pub(crate) fn backup_root(app: &AppHandle) -> Option<PathBuf> {
    let set = read_app_settings(app).backup_root;
    let path = PathBuf::from(set.trim());
    (path.is_dir()).then_some(path)
}

pub(crate) fn note_run(app: &AppHandle, id: &str, kind: &str, detail: &str) {
    if let Ok(folder) = instance_data_dir(app, id) {
        server::runlog::record(&folder, kind, detail);
    }
}

pub(crate) fn ran_minutes(process: &ManagedProcess) -> u64 {
    process.started_at.elapsed().map(|one| one.as_secs() / 60).unwrap_or(0)
}

pub(crate) static REWIND_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn rewind_history(app: &AppHandle, instance: &ServerInstance) -> Result<backups::rewind::Store, String> {
    if !instance.panel_host.is_empty() {
        return Err("Change history isn't available for panel servers.".into());
    }
    Ok(backups::rewind::Store::open(instance_data_dir(app, &instance.id)?.join("rewind")))
}

pub(crate) fn rewind_store(app: &AppHandle, id: &str) -> Result<(backups::rewind::Store, PathBuf), String> {
    let instance = instance_by_id(app, id)?;
    let store = rewind_history(app, &instance)?;
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|_| "The server folder is missing.".to_string())?;
    Ok((store, root))
}

pub(crate) fn rewind_off_marker(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("rewind-off"))
}

pub(crate) static SYNC_BUSY: std::sync::LazyLock<Mutex<HashSet<String>>> = std::sync::LazyLock::new(|| Mutex::new(HashSet::new()));

pub(crate) fn memo_for_agent(app: &AppHandle, id: &str) -> Result<String, String> {
    let dir = instance_data_dir(app, id)?;
    let doc: serde_json::Value = app::store::read(&dir.join("memo.json"))?.unwrap_or_default();
    Ok(server::memo::as_text(&doc, &dir.join("memo-images")))
}

pub(crate) fn update_todo(app: &AppHandle, id: &str, change: &server::memo::TodoChange) -> Result<String, String> {
    let file = instance_data_dir(app, id)?.join("memo.json");
    let mut doc: serde_json::Value = app::store::read(&file)?.unwrap_or_default();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0);
    let said = server::memo::apply_todo(&mut doc, change, stamp)?;
    app::store::write(&file, &doc.to_string()).map_err(|error| format!("Could not save the memo: {error}"))?;
    memo_changed(app, id);
    if change.action == "assign" {
        if let Some(who) = change.assignee.filter(|one| !one.is_empty()) {
            let text = change
                .todo
                .and_then(|wanted| {
                    doc["todos"].as_array()?.iter().find(|one| one["id"].as_str() == Some(wanted))?["text"].as_str().map(str::to_string)
                })
                .unwrap_or_default();
            monolink::team_notice::send(app, id, monolink::team_notice::NoticeKind::Assigned, Some(who), &text);
        }
    }
    Ok(said)
}

pub(crate) fn memo_changed(app: &AppHandle, id: &str) {
    let _ = app.emit("memo-changed", id.to_string());
    remember_for_web(app, "memo-changed", &serde_json::json!({ "serverId": id }));
}

pub(crate) fn team_storage_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("team-storage"))
}

pub(crate) fn team_storage_of(app: &AppHandle, team: &str) -> Result<monolink::team_storage::Storage, String> {
    monolink::team_storage::Storage::open(&team_storage_root(app)?, team)
}

pub(crate) async fn storage_into_server(
    app: &AppHandle,
    team: &str,
    item: &str,
    version: u32,
    server: &str,
    folder: &str,
) -> Result<String, String> {
    let storage = team_storage_of(app, team)?;
    let name =
        storage.index().items.into_iter().find(|one| one.id == item).map(|one| one.name).ok_or("There is no such file in Storage.")?;
    let source = storage.file(item, version)?;
    let target = monolink::team_storage::target_in_server(folder, &name)?;
    let instance = instance_by_id(app, server)?;
    if is_far(&instance) {
        let size = fs::metadata(&source).map(|one| one.len()).unwrap_or(0);
        if size > 256 * 1024 * 1024 {
            return Err("Files over 256 MB go into SSH and panel servers from the Files tab.".into());
        }
        let bytes = fs::read(&source).map_err(|error| format!("Could not read the file: {error}"))?;
        server_write_bytes(app, &instance, &target, &bytes).await?;
    } else {
        let root = Path::new(&instance.path);
        if let Some(parent) = Path::new(&target).parent().filter(|one| !one.as_os_str().is_empty()) {
            fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not make the folder: {error}"))?;
        }
        let path = app::paths::resolve_new_in_server(root, &target).map_err(|_| "Pick a folder inside the server.".to_string())?;
        fs::copy(&source, path).map_err(|error| format!("Could not copy the file: {error}"))?;
    }
    monolink::team::report(app, server, "storage_used", serde_json::json!({ "name": name }));
    Ok(target)
}

pub(crate) async fn storage_from_server(
    app: &AppHandle,
    team: &str,
    server: &str,
    path: &str,
    by: &str,
) -> Result<monolink::team_storage::StorageItem, String> {
    let instance = instance_by_id(app, server)?;
    let name = path.replace('\\', "/").rsplit('/').next().unwrap_or_default().to_string();
    let storage = team_storage_of(app, team)?;
    let item = if is_far(&instance) {
        let bytes = server_bytes(app, &instance, path, 256 * 1024 * 1024).await?;
        let temp = std::env::temp_dir().join(format!("monolab-storage-{}", unix_now()));
        fs::write(&temp, bytes).map_err(|error| error.to_string())?;
        let done = storage.put(&temp, &name, "", &[], by);
        let _ = fs::remove_file(&temp);
        done?
    } else {
        let source = app::paths::resolve_in_server(Path::new(&instance.path), path)
            .map_err(|_| "There is no such file in the server.".to_string())?;
        storage.put(&source, &name, "", &[], by)?
    };
    monolink::team::report(app, server, "storage_added", serde_json::json!({ "name": item.name }));
    Ok(item)
}

pub(crate) fn instance_data_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let safe: String =
        id.chars().map(|letter| if letter.is_ascii_alphanumeric() || letter == '-' || letter == '_' { letter } else { '_' }).collect();
    if safe.is_empty() {
        return Err("The server number is malformed.".into());
    }
    let path = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("server-data").join(safe);
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the server storage folder: {error}"))?;
    Ok(path)
}

pub(crate) fn instance_cache_dir(app: &AppHandle, id: &str, name: &str) -> Result<PathBuf, String> {
    let home = instance_data_dir(app, id)?;
    let folder = home.join(app::storage::CACHE);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server storage folder: {error}"))?;
    let path = folder.join(name);
    app::storage::take_old(&home.join(name), &path);
    Ok(path)
}

pub(crate) fn backup_folder(app: &AppHandle, instance: &ServerInstance) -> Result<PathBuf, String> {
    if let Some(root) = backup_root(app) {
        let name =
            Path::new(&instance.path).file_name().map(|one| one.to_string_lossy().to_string()).unwrap_or_else(|| instance.id.clone());
        return Ok(root.join(name));
    }
    Ok(instance_data_dir(app, &instance.id)?.join("backups"))
}

pub(crate) fn pending_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("pending"))
}

pub(crate) fn upgrade_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = instance_data_dir(app, id)?.join("upgrade");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the upgrade storage folder: {error}"))?;
    Ok(path)
}

pub(crate) fn addon_trash_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = instance_data_dir(app, id)?.join("trash");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the trash folder: {error}"))?;
    Ok(path)
}

pub(crate) fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to)?;
    fs::remove_file(from)
}

pub(crate) fn move_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if !to.exists() && fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            move_tree(&entry.path(), &target)?;
        } else if target.exists() {
            let _ = fs::remove_file(entry.path());
        } else {
            move_file(&entry.path(), &target)?;
        }
    }
    fs::remove_dir_all(from)
}
