use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn proposals_list(app: AppHandle, id: String) -> Result<Vec<files::proposals::Proposal>, String> {
    proposals_of(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn proposal_merge(app: AppHandle, id: String, proposal: String) -> Result<(), String> {
    merge_proposal(&app, &id, &proposal, "The host").await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn proposal_reject(app: AppHandle, id: String, proposal: String, reason: String) -> Result<(), String> {
    reject_proposal(&app, &id, &proposal, &reason)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn proposal_texts(app: AppHandle, id: String, proposal: String) -> Result<ProposalTexts, String> {
    proposal_texts_of(&app, &id, &proposal).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn stash_upload(app: AppHandle, name: String, data: String) -> Result<String, String> {
    Ok(stash(&app, &name, &data)?.to_string_lossy().to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn file_editing(app: AppHandle, id: String, path: String, closed: bool) -> Vec<files::editing::OpenFile> {
    if !path.is_empty() {
        files::editing::mark(&app, &id, &path, "host", closed);
    }
    files::editing::open_files(&id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn live_file(app: AppHandle, id: String, path: String, op: String, body: String) -> Result<String, String> {
    let body: serde_json::Value = serde_json::from_str(&body).map_err(|_| "That live change can't be read.".to_string())?;
    files::live_file::run(&app, &id, &path, "host", true, &op, &body).map(|answer| answer.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn open_server_folder(app: AppHandle, id: String, inside: Option<String>) -> Result<(), String> {
    only_local(&app, &id, "Open folder in Explorer")?;
    let instance = instance_by_id(&app, &id)?;
    let root = Path::new(&instance.path);
    let path = match inside.as_deref().map(str::trim).filter(|one| !one.is_empty()) {
        Some(relative) => app::paths::resolve_in_server(root, relative).map_err(|_| "That folder was not found.".to_string())?,
        None => root.to_path_buf(),
    };
    if !path.is_dir() {
        return Err("Server folder not found.".into());
    }
    #[cfg(windows)]
    {
        hidden_command("explorer").arg(&path).spawn().map_err(|error| format!("Could not open Explorer: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        hidden_command("xdg-open").arg(&path).spawn().map_err(|error| format!("Could not open the folder: {error}"))?;
    }
    Ok(())
}

fn safe_editable_path(instance: &ServerInstance, relative: &str) -> Result<PathBuf, String> {
    let path = app::paths::resolve_in_server(Path::new(&instance.path), relative).map_err(|error| match error {
        app::paths::PathError::Missing => "File not found.".to_string(),
        other => other.to_string(),
    })?;
    if !path.is_file() || !editable_file(&path) {
        return Err("Only text files can be opened.".into());
    }
    if fs::metadata(&path).map_err(|error| error.to_string())?.len() > 8 * 1024 * 1024 {
        return Err("Files larger than 8 MB cannot be opened in the editor.".into());
    }
    Ok(path)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_live(app: AppHandle, id: String) -> Result<Option<server::events::LiveState>, String> {
    let live = read_live_inner(&app, &id).await?;
    {
        let mut guard = NO_ADDON.locked();
        let set = guard.get_or_insert_with(HashSet::new);
        if live.is_some() {
            set.remove(&id);
        } else {
            set.insert(id.clone());
        }
    }
    if let Some(now) = live.as_ref().filter(|one| one.tps.is_some()) {
        app.state::<AppState>().tps.locked().insert(
            id.clone(),
            TpsSnapshot {
                tps: now.tps.map(|v| v as f32),
                mspt: now.mspt.map(|v| v as f32),
                updated_at: unix_now(),
                heap_mib: now.memory_mib,
            },
        );
    }
    Ok(live)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn disk_usage(app: AppHandle, id: String) -> Result<files::disk::DiskReport, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Disk usage isn't available for panel servers yet.".into());
    }
    if !instance.remote_host.is_empty() {
        let conn = remote::connect(&app, &instance.remote_host).await?;
        let script = format!("cd {} || exit 9\n{}", remote::quote(&instance.path), files::disk::remote_script());
        let out = conn.run_long(&script).await?;
        if out.code == 9 {
            return Err("The server folder was not found on the SSH server.".into());
        }
        return Ok(files::disk::parse_remote(&out.stdout));
    }
    let root = PathBuf::from(&instance.path);
    let vault = backup_folder(&app, &instance)?;
    let trash = instance_data_dir(&app, &id)?.join("trash");
    tauri::async_runtime::spawn_blocking(move || {
        let entries = files::disk::scan_local(&root);
        files::disk::DiskReport {
            total_bytes: files::disk::top_total(&entries),
            entries,
            free_bytes: local_free_bytes(&root),
            backups_bytes: files::disk::tree_size(&vault).0,
            trash_bytes: files::disk::tree_size(&trash).0,
            cleanable: files::disk::local_cleanable(&root),
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn clean_disk(app: AppHandle, id: String, kind: String) -> Result<u32, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Disk usage isn't available for panel servers yet.".into());
    }
    if !files::disk::KINDS.contains(&kind.as_str()) {
        return Err("Unknown cleanup type.".into());
    }
    let count = if !instance.remote_host.is_empty() {
        let command = files::disk::remote_clean_command(&kind).ok_or("Unknown cleanup type.")?;
        let conn = remote::connect(&app, &instance.remote_host).await?;
        conn.run_long(&format!("cd {} && {command}", remote::quote(&instance.path))).await?.ok()?;
        0
    } else {
        let mut count = 0;
        for file in files::disk::cleanable_files(Path::new(&instance.path), &kind) {
            if fs::remove_file(&file).is_ok() {
                count += 1;
            }
        }
        count
    };
    record_audit(&app, &id, "File", "Disk cleanup", &kind);
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_server_properties(app: AppHandle, id: String) -> Result<Vec<server::properties::PropertyInfo>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let text = far_read(&app, &instance, "server.properties").await.unwrap_or_default();
        if text.trim().is_empty() {
            return Ok(Vec::new());
        }
        return Ok(server::properties::parse(&text).iter().map(|(key, value)| server::properties::describe(key, value)).collect());
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::describe(Path::new(&instance.path));
    }
    let path = Path::new(&instance.path).join("server.properties");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = fs::read_to_string(path).map_err(|error| error.to_string())?;
    Ok(server::properties::parse(&text).iter().map(|(key, value)| server::properties::describe(key, value)).collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn browse_server_files(
    app: AppHandle,
    id: String,
    path: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<BrowsePage, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        let here = path.trim().trim_matches(['/', '\\']).to_string();
        let rows = files::pfs::list_dir(&api, &target, &path).await?;
        let total = rows.len() as u64;
        return Ok(BrowsePage {
            entries: rows
                .into_iter()
                .filter(|one| one.name != ".monolab-trash")
                .map(|one| BrowseEntry {
                    path: if here.is_empty() { one.name.clone() } else { format!("{here}/{}", one.name) },
                    editable: !one.directory && editable_file(Path::new(&one.name)),
                    is_dir: one.directory,
                    size_bytes: one.size_bytes,
                    modified_at: one.modified_at,
                    item_count: u64::from(u32::MAX),
                    name: one.name,
                })
                .collect(),
            total,
            offset: 0,
        });
    }
    if !instance.remote_host.is_empty() {
        let here = path.trim().trim_matches(['/', '\\']).to_string();
        let rows = far_list(&app, &instance, &path).await?;
        let total = rows.len() as u64;
        return Ok(BrowsePage {
            entries: rows
                .into_iter()
                .map(|one| BrowseEntry {
                    path: if here.is_empty() { one.name.clone() } else { format!("{here}/{}", one.name) },
                    editable: !one.directory && editable_file(Path::new(&one.name)),
                    is_dir: one.directory,
                    size_bytes: one.size_bytes,
                    modified_at: one.modified_at,
                    item_count: u64::from(u32::MAX),
                    name: one.name,
                })
                .collect(),
            total,
            offset: 0,
        });
    }
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| format!("Server folder not found: {error}"))?;
    let requested = path.trim().trim_matches(['/', '\\']);
    let target = if requested.is_empty() {
        root.clone()
    } else {
        app::paths::resolve_in_server(&root, requested).map_err(|error| match error {
            app::paths::PathError::Escape => "Cannot browse outside the server folder.".to_string(),
            other => other.to_string(),
        })?
    };
    browse_dir(&root, &target, offset, limit)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_editable_file(app: AppHandle, id: String, path: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let text = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        api.read_text(&target, &path).await?
    } else if !instance.remote_host.is_empty() {
        far_read(&app, &instance, &path).await?
    } else {
        let path = safe_editable_path(&instance, &path)?;
        let bytes = fs::read(path).map_err(|error| format!("Could not read the text file: {error}"))?;
        String::from_utf8(bytes).map_err(|_| "This file isn't text, so it can't be opened in the editor.".to_string())?
    };
    if looks_binary(&text) {
        return Err("This file isn't text, so it can't be opened in the editor.".into());
    }
    Ok(text)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_server_image(app: AppHandle, id: String, path: String) -> Result<String, String> {
    use base64::Engine;
    const LIMIT: u64 = 4 * 1024 * 1024;
    let name = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_string();
    let Some(mime) = image_kind(&name) else {
        return Err("This isn't an image file.".into());
    };
    let instance = instance_by_id(&app, &id)?;
    let bytes = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        api.read_bytes(&target, &path, LIMIT).await?
    } else if instance.remote_host.is_empty() {
        let at = app::paths::resolve_in_server(Path::new(&instance.path), &path).map_err(|error| match error {
            app::paths::PathError::Missing => "File not found.".to_string(),
            other => other.to_string(),
        })?;
        if fs::metadata(&at).map_err(|error| error.to_string())?.len() > LIMIT {
            return Err("This image is too large to open in the app (over 4 MB).".into());
        }
        fs::read(&at).map_err(|error| format!("Could not read the image: {error}"))?
    } else {
        remote::read_bytes(&app, &instance.remote_host, &instance.path, &path, LIMIT).await?
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn view_server_file(app: AppHandle, id: String, path: String) -> Result<files::viewer::FileView, String> {
    let (outer, inner) = match path.split_once(files::viewer::SPLIT) {
        Some((outer, inner)) => (outer.to_string(), Some(inner.to_string())),
        None => (path.clone(), None),
    };
    let instance = instance_by_id(&app, &id)?;
    let bytes = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        api.read_bytes(&target, &outer, files::viewer::FILE_LIMIT).await?
    } else if instance.remote_host.is_empty() {
        let at = app::paths::resolve_in_server(Path::new(&instance.path), &outer).map_err(|error| match error {
            app::paths::PathError::Missing => "File not found.".to_string(),
            other => other.to_string(),
        })?;
        if fs::metadata(&at).map_err(|error| error.to_string())?.len() > files::viewer::FILE_LIMIT {
            return Err("This file is too large to open in the app.".into());
        }
        fs::read(&at).map_err(|error| format!("Could not read the file: {error}"))?
    } else {
        remote::read_bytes(&app, &instance.remote_host, &instance.path, &outer, files::viewer::FILE_LIMIT).await?
    };
    let name = outer.rsplit(['/', '\\']).next().unwrap_or(&outer).to_string();
    tauri::async_runtime::spawn_blocking(move || off_runtime(|| files::viewer::view_bytes(&app, &name, bytes, inner.as_deref())))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn browse_trash_files(app: AppHandle, id: String, path: String, offset: Option<u32>) -> Result<BrowsePage, String> {
    let root = trash_root(&app, &id)?;
    let requested = path.trim().trim_matches(['/', '\\']);
    let target = if requested.is_empty() { root.clone() } else { in_trash(&root, requested)? };
    browse_dir(&root, &target, offset, None)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_editable_file(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    content: String,
    expect_hash: Option<String>,
) -> Result<(), String> {
    if let Some(want) = expect_hash.as_deref().filter(|one| !one.is_empty()) {
        let now = read_editable_file(app.clone(), id.clone(), path.clone()).await.ok();
        if saved_since(now.as_deref(), Some(want)) {
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
            let who = files::authorship::who_changed(&id, &path, at)
                .map(|one| if one == "host" { "The host".to_string() } else { one })
                .unwrap_or_else(|| "Someone".into());
            return Err(format!("{who} saved this file after you opened it."));
        }
    }
    note_writes(&app, &id, "save_editable_file", &serde_json::json!({ "path": path }), "host");
    save_editable_file_inner(app.clone(), state, id.clone(), path.clone(), content).await?;
    if !files::live_file::active(&id, &path)
        && files::editing::people(&id)
            .iter()
            .any(|(open, people)| *open == path.replace('\\', "/").trim_start_matches('/') && !people.is_empty())
    {
        monolink::team_notice::send(&app, &id, monolink::team_notice::NoticeKind::SavedOver, None, &path);
    }
    monolink::team::file_changed(&app, &id, &path);
    Ok(())
}

async fn save_editable_file_inner(
    app: AppHandle,
    _state: State<'_, AppState>,
    id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    if content.len() > 8 * 1024 * 1024 {
        return Err("Content larger than 8 MB cannot be saved.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        api.write_text(&target, &path, &content).await?;
        record_audit(&app, &id, "File", "Save file (panel)", &path);
        return Ok(());
    }
    if !instance.remote_host.is_empty() {
        far_write(&app, &instance, &path, &content).await?;
        record_audit(&app, &id, "File", "Save file (SSH)", &path);
        return Ok(());
    }
    let path = safe_editable_path(&instance, &path)?;
    fs::write(path, content).map_err(|error| format!("Could not save the text file: {error}"))?;
    record_audit(&app, &id, "File", "Text file saved", "File saved!");
    Ok(())
}

fn file_in_server(app: &AppHandle, state: &AppState, id: &str, relative: &str) -> Result<(PathBuf, PathBuf), String> {
    let _ = state;
    let instance = instance_by_id(app, id)?;
    let root = PathBuf::from(&instance.path);
    let path = app::paths::resolve_in_server(&root, relative).map_err(|error| match error {
        app::paths::PathError::Missing => "File not found.".to_string(),
        app::paths::PathError::Escape => "Nothing outside the server folder can be touched.".to_string(),
        other => other.to_string(),
    })?;
    Ok((root, path))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn rename_server_path(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    new_name: String,
) -> Result<String, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let name = plain_name(&new_name)?;
            let parent = parent_of(&path);
            let to = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
            let (api, target) = panel_of(&app, &instance)?;
            files::pfs::move_path(&api, &target, &path, &to).await?;
            record_audit(&app, &id, "File", "Rename (panel)", &to);
            return Ok(to);
        }
        if !instance.remote_host.is_empty() {
            let name = plain_name(&new_name)?;
            let parent = parent_of(&path);
            let to = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
            remote::move_path(&app, &instance.remote_host, &instance.path, &path, &to).await?;
            record_audit(&app, &id, "File", "Rename (SSH)", &to);
            return Ok(to);
        }
    }
    let (root, from) = file_in_server(&app, &state, &id, &path)?;
    let name = plain_name(&new_name)?;
    let parent = parent_of(&path);
    let relative = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
    let to = app::paths::resolve_new_in_server(&root, &relative).map_err(|error| error.to_string())?;
    if to.exists() {
        return Err(format!("{name} already exists."));
    }
    fs::rename(&from, &to).map_err(|error| format!("Could not rename: {error}"))?;
    record_audit(&app, &id, "File", "Rename", &format!("{path} → {name}"));
    Ok(relative)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn move_server_path(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    to: String,
) -> Result<String, String> {
    let from = path.trim_matches('/').to_string();
    let to = to.trim().replace('\\', "/").trim_matches('/').to_string();
    plain_name(to.rsplit('/').next().unwrap_or_default())?;
    if from == to {
        return Ok(to);
    }
    if format!("{to}/").starts_with(&format!("{from}/")) {
        return Err("A folder can't be moved into itself.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        files::pfs::move_path(&api, &target, &from, &to).await?;
        record_audit(&app, &id, "File", "Move (panel)", &format!("{from} → {to}"));
        return Ok(to);
    }
    if !instance.remote_host.is_empty() {
        remote::move_new_path(&app, &instance.remote_host, &instance.path, &from, &to).await?;
        record_audit(&app, &id, "File", "Move (SSH)", &format!("{from} → {to}"));
        return Ok(to);
    }
    let (root, source) = file_in_server(&app, &state, &id, &from)?;
    let target = app::paths::resolve_new_in_server(&root, &to).map_err(|error| match error {
        app::paths::PathError::Missing => "That folder doesn't exist.".to_string(),
        other => other.to_string(),
    })?;
    if target.exists() {
        return Err(format!("{to} already exists."));
    }
    fs::rename(&source, &target).map_err(|error| format!("Could not move: {error}"))?;
    record_audit(&app, &id, "File", "Move", &format!("{from} → {to}"));
    Ok(to)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn trash_server_path(app: AppHandle, state: State<'_, AppState>, id: String, path: String) -> Result<(), String> {
    note_writes(&app, &id, "trash_server_path", &serde_json::json!({ "path": path }), "host");
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            files::pfs::trash_path(&api, &target, &path).await?;
            record_audit(&app, &id, "File", "Move to trash (panel)", &path);
            return Ok(());
        }
        if !instance.remote_host.is_empty() {
            remote::trash_path(&app, &instance.remote_host, &instance.path, &path).await?;
            record_audit(&app, &id, "File", "Move to trash (SSH)", &path);
            return Ok(());
        }
    }
    let (_, from) = file_in_server(&app, &state, &id, &path)?;
    let name = from.file_name().map(|one| one.to_string_lossy().to_string()).ok_or("The name could not be read.")?;
    let stored = format!("{}-{name}", unix_now());
    let bin = addon_trash_dir(&app, &id)?;
    let to = bin.join(&stored);
    let moved = if from.is_dir() { move_tree(&from, &to) } else { move_file(&from, &to) };
    moved.map_err(|error| format!("Could not move to trash: {error}"))?;
    let mut note = trash_notes(&bin);
    note.insert(stored, path.trim_matches('/').replace('\\', "/"));
    write_trash_notes(&bin, &note);
    record_audit(&app, &id, "File", "Move to trash", &path);
    Ok(())
}

fn trash_notes(bin: &Path) -> HashMap<String, String> {
    fs::read_to_string(bin.join(remote::TRASH_NOTE)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write_trash_notes(bin: &Path, note: &HashMap<String, String>) {
    if let Ok(text) = serde_json::to_string_pretty(note) {
        let _ = fs::write(bin.join(remote::TRASH_NOTE), text);
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_server_trash(app: AppHandle, id: String) -> Result<Vec<TrashFile>, String> {
    let instance = instance_by_id(&app, &id)?;
    let mut out = Vec::new();
    let rows = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        Some(files::pfs::trash_list(&api, &target).await?)
    } else if !instance.remote_host.is_empty() {
        Some(remote::trash_list(&app, &instance.remote_host, &instance.path).await?)
    } else {
        None
    };
    if let Some(rows) = rows {
        for (row, came) in rows {
            out.push(TrashFile {
                at: trash_stamp(&row.name).unwrap_or(row.modified_at),
                name: remote::plain_trash_name(&row.name),
                came_from: came,
                size_bytes: row.size_bytes,
                directory: row.directory,
                stored: row.name,
            });
        }
    } else {
        let bin = addon_trash_dir(&app, &id)?;
        let note = trash_notes(&bin);
        for entry in fs::read_dir(&bin).map_err(|error| error.to_string())?.flatten() {
            let stored = entry.file_name().to_string_lossy().to_string();
            if stored == remote::TRASH_NOTE {
                continue;
            }
            let meta = entry.metadata().map_err(|error| error.to_string())?;
            let name = remote::plain_trash_name(&stored);
            out.push(TrashFile {
                at: trash_stamp(&stored).unwrap_or(0),
                came_from: note.get(&stored).cloned().unwrap_or_else(|| name.clone()),
                name,
                size_bytes: if meta.is_dir() { 0 } else { meta.len() },
                directory: meta.is_dir(),
                stored,
            });
        }
    }
    out.sort_by_key(|one| std::cmp::Reverse(one.at));
    Ok(out)
}

fn trash_stamp(stored: &str) -> Option<u64> {
    stored.split_once('-').and_then(|(head, _)| head.parse().ok())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restore_server_trash(app: AppHandle, state: State<'_, AppState>, id: String, stored: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let back = if !instance.panel_host.is_empty() {
        ensure_panel_stopped(&app, &instance).await?;
        let (api, target) = panel_of(&app, &instance)?;
        files::pfs::trash_restore(&api, &target, &stored).await?
    } else if !instance.remote_host.is_empty() {
        ensure_remote_stopped(&app, &state, &instance).await?;
        remote::trash_restore(&app, &instance.remote_host, &instance.path, &stored).await?
    } else {
        ensure_stopped(&state, &id)?;
        app::paths::check_relative(&stored)?;
        let bin = addon_trash_dir(&app, &id)?;
        let note = trash_notes(&bin);
        let back = note.get(&stored).cloned().unwrap_or_else(|| remote::plain_trash_name(&stored));
        let to = app::paths::resolve_new_in_server(Path::new(&instance.path), &back)?;
        if to.exists() {
            return Err(format!("Something is already at {back}. Move it out of the way first."));
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let from = bin.join(&stored);
        let moved = if from.is_dir() { move_tree(&from, &to) } else { move_file(&from, &to) };
        moved.map_err(|error| format!("Could not restore: {error}"))?;
        let mut note = note;
        note.remove(&stored);
        write_trash_notes(&bin, &note);
        back
    };
    record_audit(&app, &id, "File", "Restore from trash", &back);
    Ok(back)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_server_trash(app: AppHandle, id: String, stored: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        files::pfs::trash_delete(&api, &target, &stored).await?;
    } else if !instance.remote_host.is_empty() {
        remote::trash_delete(&app, &instance.remote_host, &instance.path, &stored).await?;
    } else {
        app::paths::check_relative(&stored)?;
        let bin = addon_trash_dir(&app, &id)?;
        let at = bin.join(&stored);
        let gone = if at.is_dir() { fs::remove_dir_all(&at) } else { fs::remove_file(&at) };
        gone.map_err(|error| format!("Could not delete: {error}"))?;
        let mut note = trash_notes(&bin);
        note.remove(&stored);
        write_trash_notes(&bin, &note);
    }
    record_audit(&app, &id, "File", "Delete from trash", &remote::plain_trash_name(&stored));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn empty_server_trash(app: AppHandle, id: String) -> Result<u32, String> {
    let instance = instance_by_id(&app, &id)?;
    let count = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        files::pfs::trash_empty(&api, &target).await?
    } else if !instance.remote_host.is_empty() {
        remote::trash_empty(&app, &instance.remote_host, &instance.path).await?
    } else {
        let bin = addon_trash_dir(&app, &id)?;
        let mut count = 0_u32;
        for entry in fs::read_dir(&bin).map_err(|error| error.to_string())?.flatten() {
            let at = entry.path();
            let gone = if at.is_dir() { fs::remove_dir_all(&at) } else { fs::remove_file(&at) };
            if gone.is_ok() && entry.file_name().to_string_lossy() != remote::TRASH_NOTE {
                count += 1;
            }
        }
        count
    };
    record_audit(&app, &id, "File", "Trash emptied", &format!("{count}"));
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn add_server_folders(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    sources: Vec<String>,
    merge: bool,
) -> Result<u32, String> {
    let instance = instance_by_id(&app, &id)?;
    for one in &sources {
        if !PathBuf::from(one.trim()).is_dir() {
            return Err(format!("{one} is not a folder."));
        }
    }
    let count = put_folders(&app, &state, &instance, &path, &sources, merge).await?;
    record_audit(
        &app,
        &id,
        "File",
        if instance.remote_host.is_empty() { "Add folder" } else { "Add folder (SSH)" },
        &format!("{} · {count} files{}", sources.len(), if merge { " · merged into the existing folder" } else { "" }),
    );
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn folders_in_the_way(app: AppHandle, id: String, path: String, sources: Vec<String>) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
    let mut out = Vec::new();
    for one in &sources {
        let from = PathBuf::from(one.trim());
        if !from.is_dir() {
            continue;
        }
        let Some(name) = from.file_name().map(|one| one.to_string_lossy().to_string()) else {
            continue;
        };
        let at = if here.is_empty() { name.clone() } else { format!("{here}/{name}") };
        let there = if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            api.exists(&target, &at).await? == Some(true)
        } else if instance.remote_host.is_empty() {
            app::paths::resolve_new_in_server(Path::new(&instance.path), &at).map(|one| one.exists()).unwrap_or(false)
        } else {
            remote::is_dir_checked(&app, &instance.remote_host, &instance.path, &at).await?
        };
        if there {
            out.push(name);
        }
    }
    Ok(out)
}

async fn put_folders(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    path: &str,
    sources: &[String],
    merge: bool,
) -> Result<u32, String> {
    let id = instance.id.clone();
    let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
    let mut jobs = Vec::new();
    for one in sources {
        let from = PathBuf::from(one.trim());
        if !from.is_dir() {
            continue;
        }
        let name = from.file_name().map(|one| one.to_string_lossy().to_string()).ok_or("Could not read the folder name.")?;
        let at = if here.is_empty() { name.clone() } else { format!("{here}/{name}") };
        jobs.push((at, name, from));
    }
    let _ = (state, &id);
    let mut count = 0_u32;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        if !merge {
            for (at, name, _) in &jobs {
                if api.exists(&target, at).await?.is_some() {
                    return Err(format!("The folder {name} already exists. To merge, drop it again and choose Merge."));
                }
            }
        }
        for (_, name, from) in &jobs {
            tell_job(app, "upload", name, "packing", 0, 0);
            let packed = std::env::temp_dir().join(format!("monolab-up-{}-{}.zip", unix_now(), count));
            let files = (|| -> Result<u32, String> {
                let file = fs::File::create(&packed).map_err(|error| error.to_string())?;
                let mut writer = ZipWriter::new(file);
                let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
                zip_into(&mut writer, from.parent().unwrap_or(from), from, &packed, options)?;
                let total = count_files(from) as u32;
                writer.finish().map_err(|error| error.to_string())?;
                Ok(total)
            })();
            let sent = async {
                let files = files?;
                let bytes = fs::read(&packed).map_err(|error| error.to_string())?;
                let zip_name = format!(".monolab-up-{}.zip", unix_now());
                tell_upload(app, name, "uploading", 0, bytes.len() as u64);
                api.upload(&target, &here, &zip_name, bytes).await?;
                tell_upload(app, name, "unpacking", 0, 0);
                let at = if here.is_empty() { zip_name.clone() } else { format!("{here}/{zip_name}") };
                let opened = api.decompress(&target, &at).await;
                let _ = api.delete(&target, &[at]).await;
                opened.map(|_| files)
            }
            .await;
            let _ = fs::remove_file(&packed);
            tell_upload(app, name, "done", 0, 0);
            count += sent?;
        }
        return Ok(count);
    }
    if !instance.remote_host.is_empty() {
        if !merge {
            for (at, name, _) in &jobs {
                if remote::is_dir_checked(app, &instance.remote_host, &instance.path, at).await? {
                    return Err(format!("The folder {name} already exists. To merge, drop it again and choose Merge."));
                }
            }
        }
        for (at, name, from) in &jobs {
            let sent = remote::upload_folder(app, &instance.remote_host, &instance.path, at, from, &|done, whole, _| {
                tell_job(app, "upload", name, "files", done as u64, whole as u64);
            })
            .await;
            tell_upload(app, name, "done", 0, 0);
            count += sent? as u32;
        }
    } else {
        if !merge {
            for (at, name, _) in &jobs {
                if app::paths::resolve_new_in_server(Path::new(&instance.path), at)?.exists() {
                    return Err(format!("The folder {name} already exists. To merge, drop it again and choose Merge."));
                }
            }
        }
        for (at, name, from) in &jobs {
            let to = app::paths::resolve_new_in_server(Path::new(&instance.path), at)?;
            let whole = count_files(from) as u64;
            let done = std::sync::atomic::AtomicU64::new(0);
            let sent = copy_tree_counting(from, &to, &|| {
                let at = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                tell_job(app, "upload", name, "files", at, whole);
            });
            tell_upload(app, name, "done", 0, 0);
            count += sent?;
        }
    }
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn create_server_file(
    app: AppHandle,
    _state: State<'_, AppState>,
    id: String,
    path: String,
    name: String,
) -> Result<String, String> {
    note_writes(&app, &id, "create_server_file", &serde_json::json!({ "path": path, "name": name }), "host");
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let name = plain_name(&name)?;
        if !editable_file(Path::new(name)) {
            return Err("This file type can't be created in the app. Only text files can.".into());
        }
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let at = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
        let (api, target) = panel_of(&app, &instance)?;
        if api.exists(&target, &at).await?.is_some() {
            return Err(format!("{name} already exists."));
        }
        api.write_text(&target, &at, "").await?;
        record_audit(&app, &id, "File", "Create file (panel)", &at);
        return Ok(at);
    }
    if !instance.remote_host.is_empty() {
        let name = plain_name(&name)?;
        if !editable_file(Path::new(name)) {
            return Err("This file type can't be created in the app. Only text files can.".into());
        }
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let at = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
        far_write(&app, &instance, &at, "").await?;
        return Ok(at);
    }
    let root = PathBuf::from(&instance.path);
    let name = plain_name(&name)?;
    if !editable_file(Path::new(name)) {
        return Err(format!("{name} is not a text file, so it cannot be created here. Use a name like .yml, .json, .txt or .properties."));
    }
    let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
    let relative = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
    let target = app::paths::resolve_new_in_server(&root, &relative).map_err(|error| error.to_string())?;
    if target.exists() {
        return Err(format!("{name} already exists."));
    }
    fs::write(&target, "").map_err(|error| format!("Could not create the file: {error}"))?;
    record_audit(&app, &id, "File", "Create file", &relative);
    Ok(relative)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn create_server_folder(
    app: AppHandle,
    _state: State<'_, AppState>,
    id: String,
    path: String,
    name: String,
) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let name = plain_name(&name)?;
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let at = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
        let (api, target) = panel_of(&app, &instance)?;
        files::pfs::make_dir(&api, &target, &at).await?;
        return Ok(at);
    }
    if !instance.remote_host.is_empty() {
        let name = plain_name(&name)?;
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let at = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
        remote::make_dir(&app, &instance.remote_host, &instance.path, &at).await?;
        return Ok(at);
    }
    let root = PathBuf::from(&instance.path);
    let name = plain_name(&name)?;
    let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
    let relative = if here.is_empty() { name.to_string() } else { format!("{here}/{name}") };
    let target = app::paths::resolve_new_in_server(&root, &relative).map_err(|error| error.to_string())?;
    if target.exists() {
        return Err(format!("{name} already exists."));
    }
    fs::create_dir(&target).map_err(|error| format!("Could not create the folder: {error}"))?;
    record_audit(&app, &id, "File", "Create folder", &relative);
    Ok(relative)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn add_server_files(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    sources: Vec<String>,
    merge: bool,
) -> Result<u32, String> {
    let instance = instance_by_id(&app, &id)?;
    let folders: Vec<String> = sources.iter().filter(|one| PathBuf::from(one.trim()).is_dir()).cloned().collect();
    let mut count = 0_u32;
    if !folders.is_empty() {
        count += put_folders(&app, &state, &instance, &path, &folders, merge).await?;
        record_audit(
            &app,
            &id,
            "File",
            if instance.remote_host.is_empty() { "Add folder" } else { "Add folder (SSH)" },
            &format!("{} · {count} files", folders.len()),
        );
    }
    let sources: Vec<String> = sources.into_iter().filter(|one| !PathBuf::from(one.trim()).is_dir()).collect();
    if sources.is_empty() {
        return Ok(count);
    }
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let have = files::pfs::list_dir(&api, &target, &here).await?;
        let mut jobs = Vec::new();
        for one in &sources {
            let source = PathBuf::from(one.trim());
            if !source.is_file() {
                continue;
            }
            let name = source.file_name().map(|one| one.to_string_lossy().to_string()).ok_or("Could not read the file name.")?;
            if have.iter().any(|one| one.name == name) {
                return Err(format!("{name} already exists. Rename or delete it first."));
            }
            jobs.push((source, name));
        }
        let mut added = 0_u32;
        for (source, name) in jobs {
            let bytes = fs::read(&source).map_err(|error| format!("Could not read {name}: {error}"))?;
            tell_upload(&app, &name, "uploading", 0, bytes.len() as u64);
            let sent = api.upload(&target, &here, &name, bytes).await;
            tell_upload(&app, &name, "done", 0, 0);
            sent?;
            added += 1;
        }
        record_audit(&app, &id, "File", "Add files (panel)", &format!("{added}"));
        return Ok(count + added);
    }
    if !instance.remote_host.is_empty() {
        let here = path.replace('\\', "/").trim().trim_matches('/').to_string();
        let mut added = 0_u32;
        for one in &sources {
            let source = PathBuf::from(one.trim());
            if !source.is_file() {
                continue;
            }
            let name = source.file_name().map(|one| one.to_string_lossy().to_string()).ok_or("Could not read the file name.")?;
            let at = if here.is_empty() { name.clone() } else { format!("{here}/{name}") };
            let bytes = fs::read(&source).map_err(|error| format!("Could not read {name}: {error}"))?;
            watched_upload(&app, &instance.remote_host, &instance.path, &at, &bytes, &name).await?;
            added += 1;
        }
        record_audit(&app, &id, "File", "Add files (SSH)", &format!("{added}"));
        return Ok(count + added);
    }
    let root = PathBuf::from(&instance.path);
    let here = path.replace('\\', "/").trim().trim_matches('/').to_string();

    let mut jobs = Vec::new();
    for one in &sources {
        let source = PathBuf::from(one.trim());
        if !source.is_file() {
            return Err(format!("{one} could not be found."));
        }
        let name = source.file_name().map(|value| value.to_string_lossy().to_string()).ok_or("Could not read the file name.")?;
        let relative = if here.is_empty() { name.clone() } else { format!("{here}/{name}") };
        let target = app::paths::resolve_new_in_server(&root, &relative).map_err(|error| error.to_string())?;
        if target.exists() {
            return Err(format!("{name} already exists. Rename or delete it first."));
        }
        jobs.push((source, target, name));
    }

    let mut done = 0;
    for (source, target, name) in jobs {
        fs::copy(&source, &target).map_err(|error| format!("Could not add {name}: {error}"))?;
        done += 1;
    }
    record_audit(&app, &id, "File", "Add files", &format!("{done}"));
    Ok(count + done)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn add_server_uploads(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    uploads: Vec<String>,
) -> Result<u32, String> {
    let mut sources = Vec::new();
    for token in &uploads {
        sources.push(uploaded_path(&app, token)?);
    }
    let done =
        add_server_files(app.clone(), state, id, path, sources.iter().map(|one| one.to_string_lossy().to_string()).collect(), false).await;
    for one in &sources {
        unstash(one);
    }
    done
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn zip_server_paths(app: AppHandle, id: String, paths: Vec<String>, name: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        if paths.is_empty() {
            return Err("Select something to zip.".into());
        }
        let (api, target) = panel_of(&app, &instance)?;
        let mut dir = None;
        let mut names = Vec::new();
        for one in &paths {
            let (here, name) = remote::panel::split_path(one)?;
            if dir.get_or_insert_with(|| here.clone()) != &here {
                return Err("On the panel, only items in the same folder can be compressed together.".into());
            }
            names.push(name);
        }
        let dir = dir.unwrap_or_else(|| "/".into());
        let made = api.compress(&target, &dir, &names).await?;
        record_audit(&app, &id, "File", "Compress (panel)", &made);
        return Ok(made);
    }
    if !instance.remote_host.is_empty() {
        let name = plain_name(&name)?;
        let name = if name.to_ascii_lowercase().ends_with(".zip") { name.to_string() } else { format!("{name}.zip") };
        remote::zip_paths(&app, &instance.remote_host, &instance.path, &paths, &name).await?;
        record_audit(&app, &id, "File", "Compress (SSH)", &name);
        return Ok(name);
    }
    let root = PathBuf::from(&instance.path);
    let name = plain_name(&name)?;
    let name = if name.to_ascii_lowercase().ends_with(".zip") { name.to_string() } else { format!("{name}.zip") };
    if paths.is_empty() {
        return Err("Select something to zip.".into());
    }
    let mut picked = Vec::new();
    for one in &paths {
        picked.push(app::paths::resolve_in_server(&root, one).map_err(|error| error.to_string())?);
    }
    let parent = picked[0].parent().unwrap_or(&root).to_path_buf();
    let mut target = parent.join(&name);
    let stem = name.trim_end_matches(".zip").to_string();
    let mut counter = 2;
    while target.exists() {
        target = parent.join(format!("{stem}-{counter}.zip"));
        counter += 1;
    }
    let task = app::progress::begin(&app, "zipServerPaths", &id);
    let total: u64 = picked.iter().map(|one| tree_size(one)).sum();
    let mut done = 0;
    let file = fs::File::create(&target).map_err(|error| format!("Could not create the zip: {error}"))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let outcome = (|| -> Result<(), String> {
        for one in &picked {
            zip_into_counted(&mut writer, &parent, one, &target, options, &task, &mut done, total)?;
        }
        writer.finish().map_err(|error| error.to_string())?;
        Ok(())
    })();
    if let Err(error) = outcome {
        let _ = fs::remove_file(&target);
        return Err(error);
    }
    let relative = target.strip_prefix(&root).unwrap_or(&target).to_string_lossy().replace('\\', "/");
    record_audit(&app, &id, "File", "Zip", &relative);
    Ok(relative)
}

fn tree_size(path: &Path) -> u64 {
    if path.is_dir() {
        fs::read_dir(path).map(|entries| entries.flatten().map(|entry| tree_size(&entry.path())).sum()).unwrap_or(0)
    } else {
        fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn unzip_server_path(app: AppHandle, state: State<'_, AppState>, id: String, path: String) -> Result<String, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            api.decompress(&target, &path).await?;
            record_audit(&app, &id, "File", "Extract (panel)", &path);
            return Ok(parent_of(&path).to_string());
        }
    }
    let (root, archive_path) = file_in_server(&app, &state, &id, &path)?;
    if !archive_path.is_file() || !archive_path.to_string_lossy().to_ascii_lowercase().ends_with(".zip") {
        return Err("Not a zip file.".into());
    }
    let stem = archive_path.file_stem().map(|one| one.to_string_lossy().to_string()).unwrap_or_else(|| "unzipped".into());
    let parent = archive_path.parent().unwrap_or(&root).to_path_buf();
    let mut into = parent.join(&stem);
    let mut counter = 2;
    while into.exists() {
        into = parent.join(format!("{stem}-{counter}"));
        counter += 1;
    }
    let file = fs::File::open(&archive_path).map_err(|error| format!("Could not open the zip: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("The zip is corrupt: {error}"))?;
    app::zips::check_budget(&mut archive, app::zips::MAX_UNPACKED, app::zips::MAX_ENTRIES)?;
    let task = app::progress::begin(&app, "unzipServerPath", &id);
    let total: u64 = (0..archive.len()).filter_map(|at| archive.by_index_raw(at).ok().map(|item| item.size())).sum();
    fs::create_dir_all(&into).map_err(|error| error.to_string())?;
    let mut done = 0;
    let outcome = (|| -> Result<(), String> {
        for at in 0..archive.len() {
            let mut item = archive.by_index(at).map_err(|error| error.to_string())?;
            let Some(inside) = item.enclosed_name() else { continue };
            let target = into.join(&inside);
            if item.is_dir() {
                let _ = fs::create_dir_all(&target);
                continue;
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut out = fs::File::create(&target).map_err(|error| error.to_string())?;
            task.copy(&mut item, &mut out, &mut done, total, &inside.to_string_lossy())?;
        }
        Ok(())
    })();
    if let Err(error) = outcome {
        let _ = fs::remove_dir_all(&into);
        return Err(error);
    }
    let relative = into.strip_prefix(&root).unwrap_or(&into).to_string_lossy().replace('\\', "/");
    record_audit(&app, &id, "File", "Unzip", &relative);
    Ok(relative)
}

const HANDOUT_LIMIT: u64 = 64 * 1024 * 1024;

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_server_file_download(app: AppHandle, id: String, path: String) -> Result<Handed, String> {
    use base64::Engine;
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        let folder = api.exists(&target, &path).await? == Some(true);
        let wanted = if folder {
            let (dir, name) = remote::panel::split_path(&path)?;
            let made = api.compress(&target, &dir, &[name]).await?;
            if dir == "/" {
                made
            } else {
                format!("{}/{made}", dir.trim_start_matches('/'))
            }
        } else {
            path.clone()
        };
        let bytes = api.read_bytes(&target, &wanted, HANDOUT_LIMIT).await;
        if folder {
            let _ = api.delete(&target, std::slice::from_ref(&wanted)).await;
        }
        let bytes = bytes?;
        return Ok(Handed {
            name: wanted.rsplit('/').next().unwrap_or("File").to_string(),
            data: base64::engine::general_purpose::STANDARD.encode(&bytes),
        });
    }
    if !instance.remote_host.is_empty() {
        let (wanted, packed) = match remote::is_dir_checked(&app, &instance.remote_host, &instance.path, &path).await? {
            true => (remote::pack_for_download(&app, &instance.remote_host, &instance.path, &path).await?, true),
            false => (path.clone(), false),
        };
        let bytes = remote::read_bytes(&app, &instance.remote_host, &instance.path, &wanted, HANDOUT_LIMIT).await;
        if packed {
            remote::drop_path(&app, &instance.remote_host, &instance.path, &wanted).await;
        }
        let bytes = bytes?;
        return Ok(Handed {
            name: wanted.rsplit('/').next().unwrap_or("File").to_string(),
            data: base64::engine::general_purpose::STANDARD.encode(&bytes),
        });
    }
    let target = app::paths::resolve_in_server(Path::new(&instance.path), &path).map_err(|error| error.to_string())?;
    if !target.is_file() {
        return Err("Not a file.".into());
    }
    let size = target.metadata().map_err(|error| error.to_string())?.len();
    if size > HANDOUT_LIMIT {
        return Err("Files larger than 64 MB cannot be downloaded through the browser.".into());
    }
    let bytes = fs::read(&target).map_err(|error| format!("Could not read the file: {error}"))?;
    Ok(Handed {
        name: target.file_name().map(|one| one.to_string_lossy().to_string()).unwrap_or_else(|| "file".into()),
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn copy_server_file_out(app: AppHandle, id: String, path: String, to: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        let shown = path.rsplit('/').next().unwrap_or(&path).to_string();
        let folder = api.exists(&target, &path).await? == Some(true);
        let wanted = if folder {
            tell_job(&app, "download", &shown, "taring", 0, 0);
            let (dir, name) = remote::panel::split_path(&path)?;
            let made = api.compress(&target, &dir, &[name]).await?;
            if dir == "/" {
                made
            } else {
                format!("{}/{made}", dir.trim_start_matches('/'))
            }
        } else {
            path.clone()
        };
        let last = std::sync::atomic::AtomicU64::new(u64::MAX);
        let got = api
            .download_to(&target, &wanted, Path::new(to.trim()), |got, whole| {
                let step = (got * 100).checked_div(whole).unwrap_or(0);
                if last.swap(step, std::sync::atomic::Ordering::Relaxed) != step {
                    tell_job(&app, "download", &shown, "downloading", got, whole);
                }
            })
            .await;
        if folder {
            let _ = api.delete(&target, std::slice::from_ref(&wanted)).await;
        }
        tell_job(&app, "download", &shown, "done", 0, 0);
        got?;
        record_audit(&app, &id, "File", "Download file (panel)", &path);
        return Ok(());
    }
    if !instance.remote_host.is_empty() {
        let shown = path.rsplit('/').next().unwrap_or(&path).to_string();
        let folder = remote::is_dir_checked(&app, &instance.remote_host, &instance.path, &path).await?;
        let wanted = if folder {
            tell_job(&app, "download", &shown, "taring", 0, 0);
            remote::pack_for_download(&app, &instance.remote_host, &instance.path, &path).await?
        } else {
            path.clone()
        };
        let last = std::sync::atomic::AtomicU64::new(u64::MAX);
        let got = remote::download_to(&app, &instance.remote_host, &instance.path, &wanted, Path::new(to.trim()), |got, whole| {
            let step = (got * 100).checked_div(whole).unwrap_or(0);
            if last.swap(step, std::sync::atomic::Ordering::Relaxed) != step {
                tell_job(&app, "download", &shown, "downloading", got, whole);
            }
        })
        .await;
        if folder {
            remote::drop_path(&app, &instance.remote_host, &instance.path, &wanted).await;
        }
        tell_job(&app, "download", &shown, "done", 0, 0);
        got?;
        record_audit(&app, &id, "File", "Download file (SSH)", &path);
        return Ok(());
    }
    let target = app::paths::resolve_in_server(Path::new(&instance.path), &path).map_err(|error| error.to_string())?;
    if !target.is_file() {
        return Err("Not a file.".into());
    }
    fs::copy(&target, PathBuf::from(to.trim())).map_err(|error| format!("Could not save the file: {error}"))?;
    Ok(())
}
