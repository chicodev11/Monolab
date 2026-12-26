use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn check_addon_updates(app: AppHandle, id: String) -> Result<Vec<addons::AddonUpdate>, String> {
    let remote_found = {
        let instance = instance_by_id(&app, &id)?;
        if !is_far(&instance) {
            None
        } else {
            Some(remote_addon_list(&app, &instance).await)
        }
    };
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = instance_loader(&instance)?;
        let mut found = match remote_found {
            Some(list) => list,
            None => addons::scan(Path::new(&instance.path)),
        };
        if found.is_empty() {
            return Ok(Vec::new());
        }
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        addons::find_updates(&client, &found, loader, &instance.version)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn apply_addon_updates(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_names: Vec<String>,
) -> Result<AddonUpdateResult, String> {
    if let Some(instance) = remote_instance(&app, &id)? {
        return apply_addon_updates_remote(&app, &state, &instance, &file_names).await;
    }
    off_runtime(|| {
        let running = is_running(&state, &id);
        let instance = instance_by_id(&app, &id)?;
        let (folder_name, loader) = instance_loader(&instance)?;
        let folder = Path::new(&instance.path).join(folder_name);
        let keep = addon_restore_dir(&app, &id)?;
        let resting = pending_dir(&app, &id)?;
        let mut found = addons::scan(Path::new(&instance.path));
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        let updates = addons::find_updates(&client, &found, loader, &instance.version)?;

        let mut result = AddonUpdateResult::default();
        for update in updates.into_iter().filter(|update| file_names.contains(&update.file_name)) {
            let current = folder.join(&update.file_name);
            if !current.is_file() {
                continue;
            }
            let staging = folder.join(format!(".{}.download", update.new_file_name));
            download_file(&client, &update.download_url, &staging)?;
            if let Err(error) = verify_sha512(&staging, &update.sha512) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }

            if running {
                files::pending::queue(
                    &resting,
                    files::pending::Waiting {
                        id: format!("{}-{}", unix_now(), result.queued),
                        replaces: update.file_name.clone(),
                        file_name: update.new_file_name.clone(),
                        display_name: update.display_name.clone(),
                        from_version: update.current_version.clone(),
                        to_version: update.new_version.clone(),
                        staged: String::new(),
                        queued_at: unix_now(),
                        source: "Repository".into(),
                        ..Default::default()
                    },
                    &staging,
                )?;
                record_audit(
                    &app,
                    &id,
                    "Mod",
                    "Update queued",
                    &format!("{} {} -> {} (applied on restart)", update.display_name, update.current_version, update.new_version),
                );
                result.queued += 1;
                continue;
            }

            let stamp = unix_now();
            move_file(&current, &keep.join(format!("{stamp}-{}", update.file_name)))
                .map_err(|error| format!("Could not keep the previous file: {error}"))?;
            fs::rename(&staging, folder.join(&update.new_file_name)).map_err(|error| format!("Could not install the new file: {error}"))?;
            record_audit(
                &app,
                &id,
                "Mod",
                "Update applied",
                &format!("{} {} -> {}", update.display_name, update.current_version, update.new_version),
            );
            result.applied += 1;
        }
        Ok(result)
    })
}

pub(crate) async fn apply_addon_updates_remote(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    file_names: &[String],
) -> Result<AddonUpdateResult, String> {
    let running = state.remote_running.locked().contains_key(&instance.id);
    let (folder_name, loader) = instance_loader(instance)?;
    let mut found = remote_addon_list(app, instance).await;
    if found.is_empty() {
        return Ok(AddonUpdateResult::default());
    }
    let version = instance.version.clone();
    let updates = tokio::task::spawn_blocking(move || -> Result<Vec<addons::AddonUpdate>, String> {
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        addons::find_updates(&client, &found, loader, &version)
    })
    .await
    .map_err(|error| error.to_string())??;
    let mut result = AddonUpdateResult::default();
    for update in updates.into_iter().filter(|update| file_names.contains(&update.file_name)) {
        let staging = std::env::temp_dir().join(format!("monolab-{}", update.new_file_name));
        let (url, sha512, place) = (update.download_url.clone(), update.sha512.clone(), staging.clone());
        let got = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let client = addons::client()?;
            download_file(&client, &url, &place)
                .and_then(|()| verify_sha512(&place, &sha512))
                .and_then(|()| fs::read(&place).map_err(|error| error.to_string()))
        })
        .await
        .map_err(|error| error.to_string())?;
        if running {
            let queued = got.and_then(|_| {
                files::pending::queue(
                    &pending_dir(app, &instance.id)?,
                    files::pending::Waiting {
                        id: format!("{}-{}", unix_now(), result.queued),
                        replaces: update.file_name.clone(),
                        file_name: update.new_file_name.clone(),
                        display_name: update.display_name.clone(),
                        from_version: update.current_version.clone(),
                        to_version: update.new_version.clone(),
                        staged: String::new(),
                        queued_at: unix_now(),
                        source: "Repository".into(),
                        ..Default::default()
                    },
                    &staging,
                )
            });
            let _ = fs::remove_file(&staging);
            queued?;
            result.queued += 1;
            continue;
        }
        let _ = fs::remove_file(&staging);
        let bytes = got?;
        if update.file_name != update.new_file_name {
            remote::drop_path(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", update.file_name)).await;
        }
        watched_upload(
            app,
            &instance.remote_host,
            &instance.path,
            &format!("{folder_name}/{}", update.new_file_name),
            &bytes,
            &update.new_file_name,
        )
        .await?;
        record_audit(
            app,
            &instance.id,
            "Mod",
            "Apply updates (SSH)",
            &format!("{} {} -> {}", update.display_name, update.current_version, update.new_version),
        );
        result.applied += 1;
    }
    Ok(result)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_pending_addons(app: AppHandle, id: String) -> Result<Vec<files::pending::Waiting>, String> {
    let _ = instance_by_id(&app, &id)?;
    Ok(files::pending::list(&pending_dir(&app, &id)?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn cancel_pending_addon(app: AppHandle, id: String, entry_id: String) -> Result<(), String> {
    let _ = instance_by_id(&app, &id)?;
    files::pending::cancel(&pending_dir(&app, &id)?, &entry_id)?;
    record_audit(&app, &id, "Mods & plugins", "Queue cancelled", &entry_id);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_addon_rollbacks(app: AppHandle, id: String) -> Result<Vec<AddonRollbackEntry>, String> {
    let _ = instance_by_id(&app, &id)?;
    let keep = addon_restore_dir(&app, &id)?;
    let mut entries = fs::read_dir(keep)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter_map(|entry| {
            let stored_name = entry.file_name().to_string_lossy().to_string();
            let (stamp, original) = stored_name.split_once('-')?;
            Some(AddonRollbackEntry {
                file_name: original.to_string(),
                stored_name: stored_name.clone(),
                created_at: stamp.parse().unwrap_or(0),
            })
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.created_at));
    entries.truncate(40);
    Ok(entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rollback_addon_update(app: AppHandle, state: State<'_, AppState>, id: String, stored_name: String) -> Result<String, String> {
    only_local(&app, &id, "Revert to previous version")?;
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    let (folder_name, _) = instance_loader(&instance)?;
    let keep = addon_restore_dir(&app, &id)?;
    if stored_name.contains(['/', '\\']) {
        return Err("The kept file name is malformed.".into());
    }
    let source = keep.join(&stored_name);
    if !source.is_file() {
        return Err("The kept previous file was not found.".into());
    }
    let original = stored_name.split_once('-').map(|(_, rest)| rest.to_string()).unwrap_or_else(|| stored_name.clone());
    let folder = Path::new(&instance.path).join(folder_name);
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    move_file(&source, &folder.join(&original)).map_err(|error| format!("Could not restore the previous file: {error}"))?;
    record_audit(&app, &id, "Mod", "Update rolled back", &original);
    Ok(original)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn plan_addon_install(
    app: AppHandle,
    id: String,
    project_id: String,
    installed: Option<Vec<String>>,
) -> Result<addons::InstallPlan, String> {
    off_runtime(|| {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = instance_loader(&instance)?;
        let client = addons::client()?;
        let installed = known_installed(&client, &instance, installed);
        addons::plan_install(&client, &project_id, loader, &instance.version, &installed)
    })
}
