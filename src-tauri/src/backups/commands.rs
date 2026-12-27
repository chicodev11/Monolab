use crate::app::locks::LockExt;
use crate::*;

fn far_turn(id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    static TURNS: std::sync::LazyLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
        std::sync::LazyLock::new(Default::default);
    TURNS.locked().entry(id.to_string()).or_default().clone()
}

async fn far_look(app: &AppHandle, instance: &ServerInstance, store: &backups::rewind::Store) -> Result<u32, String> {
    use futures_util::StreamExt;
    let conn = remote::connect(app, &instance.remote_host).await?;
    let listed = conn.run_long(&backups::rewind::far_command(&instance.path)).await?.stdout;
    let listing = backups::rewind::far_listing(&listed)
        .ok_or("Could not list the server's files over SSH. Change history needs the standard Linux find command.")?;
    let mut looks = HashMap::new();
    let mut reads = futures_util::stream::iter(store.unread(&listing))
        .map(|path| async move {
            let got = remote::read_bytes(app, &instance.remote_host, &instance.path, &path, backups::rewind::MAX_FILE).await;
            (path, got)
        })
        .buffer_unordered(4);
    while let Some((path, got)) = reads.next().await {
        let look = match got {
            Ok(bytes) => store.look(&bytes)?,
            Err(error) if remote::is_missing(&error) || error.contains("too large") || error.to_lowercase().contains("denied") => {
                backups::rewind::Look::Skip
            }
            Err(error) => return Err(error),
        };
        looks.insert(path, look);
    }
    let read = |path: &str| {
        Ok(match looks.get(path) {
            Some(backups::rewind::Look::Text(hash)) => backups::rewind::Look::Text(hash.clone()),
            _ => backups::rewind::Look::Skip,
        })
    };
    let _held = REWIND_LOCK.locked();
    Ok(store.record(listing, &read, &|path, at| files::authorship::who_changed(&instance.id, path, at))?.len() as u32)
}

pub(crate) async fn far_rewind_scan(app: &AppHandle, instance: &ServerInstance) -> Result<u32, String> {
    let turn = far_turn(&instance.id);
    let _turn = turn.lock().await;
    far_look(app, instance, &rewind_history(app, instance)?).await
}

async fn far_rewind_versions(app: &AppHandle, instance: &ServerInstance, entry: &str) -> Result<backups::rewind::RewindVersions, String> {
    let store = rewind_history(app, instance)?;
    let found = store.find(entry).ok_or("That change is no longer in the history.")?;
    let current = match remote::read_text(app, &instance.remote_host, &instance.path, &found.path).await {
        Ok(text) => Some(text),
        Err(error) if remote::is_missing(&error) => None,
        Err(error) => return Err(error),
    };
    Ok(store.versions_with(&found, current))
}

async fn far_rewind_restore(
    app: &AppHandle,
    instance: &ServerInstance,
    entry: &str,
    side: &str,
) -> Result<backups::rewind::RewindEntry, String> {
    let turn = far_turn(&instance.id);
    let _turn = turn.lock().await;
    let store = rewind_history(app, instance)?;
    far_look(app, instance, &store).await?;
    let (found, hash, text) = store.side(entry, side)?;
    app::paths::check_relative(&found.path)?;
    let conn = remote::connect(app, &instance.remote_host).await?;
    let at = format!("{}/{}", instance.path.trim_end_matches('/'), found.path);
    match text {
        Some(text) => {
            let parent = at.rsplit_once('/').map(|one| one.0).unwrap_or(".");
            conn.run(&format!("mkdir -p {}", remote::quote(parent))).await?.ok()?;
            remote::write_text(app, &instance.remote_host, &instance.path, &found.path, &text).await?;
        }
        None => {
            conn.run(&format!("rm -f {}", remote::quote(&at))).await?.ok()?;
        }
    }
    let _held = REWIND_LOCK.locked();
    store.note_restored(&found, hash, 0, 0)
}

fn over_ssh(app: &AppHandle, id: &str) -> Result<Option<ServerInstance>, String> {
    let instance = instance_by_id(app, id)?;
    Ok((!instance.remote_host.is_empty() && instance.panel_host.is_empty()).then_some(instance))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_scan(app: AppHandle, id: String) -> Result<u32, String> {
    if rewind_off_marker(&app, &id)?.exists() {
        return Ok(0);
    }
    if let Some(instance) = over_ssh(&app, &id)? {
        return off_runtime(|| tauri::async_runtime::block_on(far_rewind_scan(&app, &instance)));
    }
    let (store, root) = rewind_store(&app, &id)?;
    let _held = REWIND_LOCK.locked();
    Ok(store.scan(&root, &|path, at| files::authorship::who_changed(&id, path, at))?.len() as u32)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_list(
    app: AppHandle,
    id: String,
    path: Option<String>,
    limit: u32,
) -> Result<Vec<backups::rewind::RewindEntry>, String> {
    let store = rewind_history(&app, &instance_by_id(&app, &id)?)?;
    Ok(store.list(path.as_deref(), limit.clamp(1, backups::rewind::KEEP as u32) as usize))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_versions(app: AppHandle, id: String, entry: String) -> Result<backups::rewind::RewindVersions, String> {
    if let Some(instance) = over_ssh(&app, &id)? {
        return off_runtime(|| tauri::async_runtime::block_on(far_rewind_versions(&app, &instance, &entry)));
    }
    let (store, root) = rewind_store(&app, &id)?;
    store.versions(&root, &entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_restore(app: AppHandle, id: String, entry: String, side: String) -> Result<backups::rewind::RewindEntry, String> {
    let done = if let Some(instance) = over_ssh(&app, &id)? {
        off_runtime(|| tauri::async_runtime::block_on(far_rewind_restore(&app, &instance, &entry, &side)))?
    } else {
        let (store, root) = rewind_store(&app, &id)?;
        let _held = REWIND_LOCK.locked();
        store.scan(&root, &|path, at| files::authorship::who_changed(&id, path, at))?;
        store.restore(&root, &entry, &side)?
    };
    record_audit(&app, &id, "Files", "Rewind", &format!("Restored {} ({side} a change).", done.path));
    Ok(done)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_enabled(app: AppHandle, id: String) -> Result<bool, String> {
    instance_by_id(&app, &id)?;
    Ok(!rewind_off_marker(&app, &id)?.exists())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_rewind_enabled(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    instance_by_id(&app, &id)?;
    let marker = rewind_off_marker(&app, &id)?;
    if on {
        let _ = fs::remove_file(&marker);
        Ok(())
    } else {
        fs::write(&marker, b"").map_err(|error| error.to_string())
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn create_backup(
    app: AppHandle,
    id: String,
    note: String,
    worlds_only: bool,
    paths: Vec<String>,
) -> Result<backups::BackupFile, String> {
    let instance = instance_by_id(&app, &id)?;
    let picks = if paths.is_empty() { Vec::new() } else { backups::clean_picks(&paths)? };
    if !instance.panel_host.is_empty() {
        if worlds_only || !picks.is_empty() {
            return Err("Panel backups always include the whole server.".into());
        }
        let (api, target) = panel_of(&app, &instance)?;
        let name = if note.trim().is_empty() { format!("Monolab {}", unix_now()) } else { note.trim().to_string() };
        api.create_backup(&target, &name).await?;
        record_audit(&app, &id, "Backup", "Create backup (panel)", &name);
        return Ok(backups::BackupFile {
            file_name: String::new(),
            size_mib: 0.0,
            created_at: unix_now(),
            note: format!("{name} · in progress"),
            worlds_only: false,
            whole_mib: None,
        });
    }
    if !instance.remote_host.is_empty() {
        tell_job(&app, "backup", &instance.name, "taring", 0, 0);
        let made = remote_backup(&app, &instance, "manual", worlds_only, &picks).await;
        tell_job(&app, "backup", &instance.name, "done", 0, 0);
        let name = made?;
        record_audit(&app, &id, "Backup", "Create backup (SSH)", &name);
        let made = remote::backups(&app, &instance.remote_host, &instance.path).await.into_iter().find(|one| one.name == name);
        return Ok(backups::BackupFile {
            size_mib: made.as_ref().map(|one| one.size_bytes as f64 / 1_048_576.0).unwrap_or(0.0),
            created_at: made.as_ref().map(|one| one.modified_at).unwrap_or(0),
            file_name: name,
            note: if note.trim().is_empty() { "Manual".into() } else { note.trim().into() },
            worlds_only,
            whole_mib: None,
        });
    }
    let note = if note.trim().is_empty() { "Manual".to_string() } else { note.trim().to_string() };
    let vault = backup_folder(&app, &instance)?;
    let task = app::progress::begin(&app, "createBackup", &id);
    let made = if picks.is_empty() {
        off_runtime(|| backups::create_followed(Path::new(&instance.path), &note, &vault, worlds_only, &task))?
    } else {
        off_runtime(|| backups::create_picked(Path::new(&instance.path), &note, &vault, &picks, &task))?
    };
    record_audit(&app, &id, "Server", "Backup", &made.file_name);
    backups::cloud::copy_after_backup(&app, vault.join(&made.file_name), &instance.name, &id);
    let set = read_app_settings(&app);
    let (keep, count) = (set.keep_backup_days, set.keep_auto_backups);
    off_runtime(move || backups::sweep(&vault, keep, count));
    Ok(made)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_backups(app: AppHandle, id: String) -> Result<Vec<backups::BackupFile>, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            let mut rows = api.backups(&target).await?;
            rows.sort_by_key(|one| std::cmp::Reverse(one.created_at));
            return Ok(rows
                .into_iter()
                .map(|one| backups::BackupFile {
                    size_mib: one.bytes / 1_048_576.0,
                    created_at: one.created_at,
                    note: if !one.completed {
                        format!("{} · in progress", one.name)
                    } else if !one.successful {
                        format!("{} · failed", one.name)
                    } else if one.locked {
                        format!("{} · locked", one.name)
                    } else {
                        one.name
                    },
                    file_name: one.uuid,
                    worlds_only: false,
                    whole_mib: None,
                })
                .collect());
        }
        if !instance.remote_host.is_empty() {
            return Ok(remote::backups(&app, &instance.remote_host, &instance.path)
                .await
                .into_iter()
                .map(|one| backups::BackupFile {
                    size_mib: one.size_bytes as f64 / 1_048_576.0,
                    created_at: one.modified_at,
                    note: backups::far_note(&one.name),
                    worlds_only: backups::is_worlds_only(&one.name),
                    file_name: one.name,
                    whole_mib: None,
                })
                .collect());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let vault = backup_folder(&app, &instance)?;
    Ok(off_runtime(|| backups::list(&vault)))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoreAsk {
    pub(crate) file_name: String,
    #[serde(default)]
    pub(crate) paths: Vec<String>,
}

impl RestoreAsk {
    fn detail(&self) -> String {
        if self.paths.is_empty() {
            self.file_name.clone()
        } else {
            format!("{}: {}", self.file_name, self.paths.join(", "))
        }
    }
}

pub(crate) fn restore_here(app: &AppHandle, instance: &ServerInstance, ask: &RestoreAsk) -> Result<backups::BackupFile, String> {
    let vault = backup_folder(app, instance)?;
    let home = Path::new(&instance.path);
    let (title, made) = if ask.paths.is_empty() {
        ("Backup restore", off_runtime(|| backups::restore(home, &ask.file_name, &vault))?)
    } else {
        ("Restore files from backup", off_runtime(|| backups::restore_paths(home, &ask.file_name, &vault, &ask.paths))?)
    };
    record_audit(app, &instance.id, "Server", title, &ask.detail());
    Ok(made)
}

pub(crate) async fn restore_there(app: &AppHandle, instance: &ServerInstance, ask: &RestoreAsk) -> Result<backups::BackupFile, String> {
    let (host, home) = (&instance.remote_host, &instance.path);
    if !ask.paths.is_empty() {
        let safety = remote::restore_backup_paths(app, host, home, &ask.file_name, &ask.paths).await?;
        record_audit(app, &instance.id, "Backup", "Restore files from backup (SSH)", &ask.detail());
        return Ok(backups::BackupFile {
            file_name: safety,
            size_mib: 0.0,
            created_at: unix_now(),
            note: "Before partial rollback".into(),
            worlds_only: false,
            whole_mib: None,
        });
    }
    let safety = remote::restore_backup(app, host, home, &ask.file_name).await?;
    record_audit(app, &instance.id, "Backup", "Restore backup (SSH)", &ask.file_name);
    let made = remote::backups(app, host, home).await.into_iter().find(|one| one.name == safety);
    Ok(backups::BackupFile {
        size_mib: made.as_ref().map(|one| one.size_bytes as f64 / 1_048_576.0).unwrap_or(0.0),
        created_at: made.as_ref().map(|one| one.modified_at).unwrap_or(0),
        file_name: safety,
        note: "Before rollback".into(),
        worlds_only: false,
        whole_mib: None,
    })
}

async fn wait_restore(app: &AppHandle, instance: &ServerInstance, ask: &RestoreAsk) -> Result<(), String> {
    let made = if instance.remote_host.is_empty() {
        let vault = backup_folder(app, instance)?;
        off_runtime(|| backups::list(&vault)).into_iter().find(|one| one.file_name == ask.file_name).map(|one| one.created_at)
    } else {
        let kept = remote::backups(app, &instance.remote_host, &instance.path).await;
        kept.into_iter().find(|one| one.name == ask.file_name).map(|one| one.modified_at)
    };
    let made = made.ok_or("That backup was not found.")?;
    let entry = files::pending::Waiting {
        action: files::pending::RESTORE.into(),
        file_name: ask.detail(),
        display_name: ask.file_name.clone(),
        from_version: made.to_string(),
        to_version: ask.paths.join(", "),
        ..Default::default()
    };
    wait_with(app, &instance.id, entry, ask)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restore_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_name: String,
) -> Result<Option<backups::BackupFile>, String> {
    let ask = RestoreAsk { file_name: file_name.clone(), paths: Vec::new() };
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            ensure_panel_stopped(&app, &instance).await?;
            let (api, target) = panel_of(&app, &instance)?;
            let safety = format!("Before restore {}", unix_now());
            tell_job(&app, "backup", &instance.name, "taring", 0, 0);
            let made = async {
                api.create_backup(&target, &safety).await?;
                let began = std::time::Instant::now();
                loop {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    let rows = api.backups(&target).await?;
                    if let Some(one) = rows.iter().find(|one| one.name == safety && one.completed) {
                        if !one.successful {
                            return Err("Stopped: the pre-restore backup failed.".to_string());
                        }
                        return Ok(one.clone());
                    }
                    if began.elapsed() > Duration::from_secs(600) {
                        return Err("Stopped: the pre-restore backup didn't finish within 10 minutes.".to_string());
                    }
                }
            }
            .await;
            tell_job(&app, "backup", &instance.name, "done", 0, 0);
            let made = made?;
            api.restore_backup(&target, &file_name).await?;
            record_audit(&app, &id, "Backup", "Restore backup (panel)", &file_name);
            return Ok(Some(backups::BackupFile {
                size_mib: made.bytes / 1_048_576.0,
                created_at: made.created_at,
                file_name: made.uuid,
                note: made.name,
                worlds_only: false,
                whole_mib: None,
            }));
        }
        if serving(&state, &id) {
            return wait_restore(&app, &instance, &ask).await.map(|()| None);
        }
        if !instance.remote_host.is_empty() {
            ensure_remote_stopped(&app, &state, &instance).await?;
            return restore_there(&app, &instance, &ask).await.map(Some);
        }
    }
    let _hold = app::locks::hold_server(&id)?;
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    restore_here(&app, &instance, &ask).map(Some)
}

const PANEL_WHOLE: &str = "Panel backups can only be restored whole.";

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn backup_contents(app: AppHandle, id: String, file_name: String) -> Result<backups::BackupContents, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err(PANEL_WHOLE.into());
    }
    if !instance.remote_host.is_empty() {
        let (then, now) = remote::backup_listing(&app, &instance.remote_host, &instance.path, &file_name).await?;
        let entries = backups::compare(then, now, backups::is_partial(&file_name), |_, _| true);
        return Ok(backups::BackupContents { entries, exact: false });
    }
    let vault = backup_folder(&app, &instance)?;
    let task = app::progress::begin(&app, "backupContents", &id);
    off_runtime(|| backups::contents(Path::new(&instance.path), &vault, &file_name, &task))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn backup_entry_text(app: AppHandle, id: String, file_name: String, path: String) -> Result<Option<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err(PANEL_WHOLE.into());
    }
    let inside = backups::clean_picks(std::slice::from_ref(&path))?.remove(0);
    if !instance.remote_host.is_empty() {
        return remote::backup_entry_text(&app, &instance.remote_host, &instance.path, &file_name, &inside).await;
    }
    let vault = backup_folder(&app, &instance)?;
    off_runtime(|| backups::entry_text(&vault, &file_name, &inside))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restore_backup_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_name: String,
    paths: Vec<String>,
) -> Result<Option<backups::BackupFile>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err(PANEL_WHOLE.into());
    }
    let ask = RestoreAsk { file_name, paths: backups::clean_picks(&paths)? };
    if serving(&state, &id) {
        return wait_restore(&app, &instance, &ask).await.map(|()| None);
    }
    if !instance.remote_host.is_empty() {
        ensure_remote_stopped(&app, &state, &instance).await?;
        return restore_there(&app, &instance, &ask).await.map(Some);
    }
    let _hold = app::locks::hold_server(&id)?;
    ensure_stopped(&state, &id)?;
    restore_here(&app, &instance, &ask).map(Some)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_backup(app: AppHandle, id: String, file_name: String) -> Result<(), String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            api.delete_backup(&target, &file_name).await?;
            record_audit(&app, &id, "Backup", "Delete backup (panel)", &file_name);
            return Ok(());
        }
        if !instance.remote_host.is_empty() {
            let name = plain_name(&file_name)?;
            let vault = remote::backup_vault(&instance.path);
            let conn = remote::connect(&app, &instance.remote_host).await?;
            conn.run(&format!("rm -f {}", remote::quote(&format!("{vault}/{name}")))).await?.ok()?;
            record_audit(&app, &id, "Backup", "Delete backup (SSH)", name);
            return Ok(());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let vault = backup_folder(&app, &instance)?;
    off_runtime(|| backups::remove(&vault, &file_name))?;
    record_audit(&app, &id, "Server", "Backup deleted", &file_name);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cloud_info(app: AppHandle) -> backups::cloud::CloudInfo {
    backups::cloud::info(&app)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn set_cloud(
    app: AppHandle,
    info: backups::cloud::CloudInfo,
    secret: Option<String>,
) -> Result<backups::cloud::CloudInfo, String> {
    backups::cloud::save(&app, info, secret)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn test_cloud(app: AppHandle) -> Result<String, String> {
    backups::cloud::test(&app)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn drive_info(app: AppHandle) -> backups::drive::DriveInfo {
    backups::drive::info(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn drive_sign_in(app: AppHandle, kind: String) -> Result<backups::drive::DriveInfo, String> {
    backups::drive::sign_in(&app, &kind)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn drive_cancel() {
    backups::drive::cancel()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn drive_sign_out(app: AppHandle) -> Result<backups::drive::DriveInfo, String> {
    backups::drive::sign_out(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn drive_keep(app: AppHandle, keep: u32) -> Result<backups::drive::DriveInfo, String> {
    backups::drive::set_keep(&app, keep)
}
