use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_scan(app: AppHandle, id: String) -> Result<u32, String> {
    let (store, root) = rewind_store(&app, &id)?;
    if rewind_off_marker(&app, &id)?.exists() {
        return Ok(0);
    }
    let _held = REWIND_LOCK.lock().expect("rewind lock poisoned");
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
    let (store, _) = rewind_store(&app, &id)?;
    Ok(store.list(path.as_deref(), limit.clamp(1, backups::rewind::KEEP as u32) as usize))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_versions(app: AppHandle, id: String, entry: String) -> Result<backups::rewind::RewindVersions, String> {
    let (store, root) = rewind_store(&app, &id)?;
    store.versions(&root, &entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rewind_restore(app: AppHandle, id: String, entry: String, side: String) -> Result<backups::rewind::RewindEntry, String> {
    let (store, root) = rewind_store(&app, &id)?;
    let _held = REWIND_LOCK.lock().expect("rewind lock poisoned");
    store.scan(&root, &|path, at| files::authorship::who_changed(&id, path, at))?;
    let done = store.restore(&root, &entry, &side)?;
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
    backups::cloud::copy_after_backup(&app, vault.join(&made.file_name), &instance.name);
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
                    file_name: one.name,
                    note: "SSH".into(),
                    worlds_only: false,
                })
                .collect());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let vault = backup_folder(&app, &instance)?;
    Ok(off_runtime(|| backups::list(&vault)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restore_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_name: String,
) -> Result<backups::BackupFile, String> {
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
            return Ok(backups::BackupFile {
                size_mib: made.bytes / 1_048_576.0,
                created_at: made.created_at,
                file_name: made.uuid,
                note: made.name,
                worlds_only: false,
            });
        }
        if !instance.remote_host.is_empty() {
            ensure_remote_stopped(&app, &state, &instance).await?;
            let safety = remote::restore_backup(&app, &instance.remote_host, &instance.path, &file_name).await?;
            record_audit(&app, &id, "Backup", "Restore backup (SSH)", &file_name);
            let made = remote::backups(&app, &instance.remote_host, &instance.path).await.into_iter().find(|one| one.name == safety);
            return Ok(backups::BackupFile {
                size_mib: made.as_ref().map(|one| one.size_bytes as f64 / 1_048_576.0).unwrap_or(0.0),
                created_at: made.as_ref().map(|one| one.modified_at).unwrap_or(0),
                file_name: safety,
                note: "Before rollback".into(),
                worlds_only: false,
            });
        }
    }
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    let vault = backup_folder(&app, &instance)?;
    let made = off_runtime(|| backups::restore(Path::new(&instance.path), &file_name, &vault))?;
    record_audit(&app, &id, "Server", "Backup restore", &file_name);
    Ok(made)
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
) -> Result<backups::BackupFile, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err(PANEL_WHOLE.into());
    }
    let picks = backups::clean_picks(&paths)?;
    let detail = format!("{file_name}: {}", picks.join(", "));
    if !instance.remote_host.is_empty() {
        ensure_remote_stopped(&app, &state, &instance).await?;
        let safety = remote::restore_backup_paths(&app, &instance.remote_host, &instance.path, &file_name, &picks).await?;
        record_audit(&app, &id, "Backup", "Restore files from backup (SSH)", &detail);
        return Ok(backups::BackupFile {
            file_name: safety,
            size_mib: 0.0,
            created_at: unix_now(),
            note: "Before partial rollback".into(),
            worlds_only: false,
        });
    }
    ensure_stopped(&state, &id)?;
    let vault = backup_folder(&app, &instance)?;
    let made = off_runtime(|| backups::restore_paths(Path::new(&instance.path), &file_name, &vault, &picks))?;
    record_audit(&app, &id, "Server", "Restore files from backup", &detail);
    Ok(made)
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
