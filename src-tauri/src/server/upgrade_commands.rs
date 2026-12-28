use crate::*;
use server::installed_core;

pub(crate) fn upgrade_history_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("upgrade-history.json"))
}

pub(crate) fn read_upgrade_history(app: &AppHandle) -> Vec<UpgradeHistoryEntry> {
    upgrade_history_path(app).map(|path| app::store::read_or_default(&path)).unwrap_or_default()
}

fn forget_upgrade(app: &AppHandle, done: &UpgradeHistoryEntry) {
    let mut history = read_upgrade_history(app);
    history.retain(|one| one.server_id != done.server_id || one.previous_jar != done.previous_jar);
    write_upgrade_history(app, history);
}

pub(crate) fn write_upgrade_history(app: &AppHandle, mut entries: Vec<UpgradeHistoryEntry>) {
    if entries.len() > 100 {
        entries.drain(..entries.len() - 100);
    }
    let Some(path) = upgrade_history_path(app).ok() else {
        return;
    };
    let _ = serde_json::to_string_pretty(&entries)
        .map_err(|error| error.to_string())
        .and_then(|text| app::store::write(&path, &text).map_err(|error| error.to_string()));
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn upgrade_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpgradeInput,
) -> Result<Option<UpgradeHistoryEntry>, String> {
    let remote = remote_instance(&app, &input.id)?;
    if serving(&state, &input.id) {
        let instance = instance_by_id(&app, &input.id)?;
        let core = upgrade_core(&instance, &input)?;
        let entry = files::pending::Waiting {
            action: files::pending::CORE.into(),
            file_name: files::pending::CORE.into(),
            display_name: format!("{core} {}", input.target_version.trim()),
            from_version: format!("{} {}", instance.core, instance.version),
            to_version: match input.target_build.as_deref().map(str::trim).filter(|one| !one.is_empty()) {
                Some(build) => format!("{core} {} · {build}", input.target_version.trim()),
                None => format!("{core} {}", input.target_version.trim()),
            },
            ..Default::default()
        };
        wait_with(&app, &input.id, entry, &input)?;
        return Ok(None);
    }
    if let Some(instance) = remote {
        ensure_remote_stopped(&app, &state, &instance).await?;
        return upgrade_remote(&app, instance, &input).await.map(Some);
    }
    let _hold = app::locks::hold_server(&input.id)?;
    upgrade_local(&app, &input).map(Some)
}

fn upgrade_core(instance: &ServerInstance, input: &UpgradeInput) -> Result<String, String> {
    if input.target_version.trim().is_empty() {
        return Err("Choose the Minecraft version to upgrade to.".into());
    }
    installed_core::check_command(instance)?;
    if !instance.remote_host.is_empty() && addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("Automatic upgrades aren't supported yet for Pumpkin on SSH servers.".into());
    }
    core_after(&instance.core, input.target_core.as_deref())
}

pub(crate) fn upgrade_local(app: &AppHandle, input: &UpgradeInput) -> Result<UpgradeHistoryEntry, String> {
    ensure_stopped(&app.state::<AppState>(), &input.id)?;
    let instance = instance_by_id(app, &input.id)?;
    let core = upgrade_core(&instance, input)?;
    let target = input.target_version.trim();
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    if installed_core::uses_installer(&core) {
        if !input.skip_backup {
            backups::create(&root, "Before upgrade", &backup_folder(app, &instance)?, false)?;
        }
        let stamp = unix_now();
        let build = asked_build(input);
        let previous = installed_core::change_here(app, &root, &core, target, build, &upgrade_dir(app, &instance.id)?, stamp)?;
        let launch = installed_core::launch_of(&root);
        return remember_upgrade(app, &instance, &core, input, previous.to_string_lossy().to_string(), stamp, "Server upgrade", |saved| {
            if let Some((mode, jar)) = launch {
                saved.launch_mode = mode;
                saved.server_jar = jar;
            }
        });
    }
    let current = instance
        .server_jar
        .as_ref()
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .or_else(|| find_jar(&root))
        .ok_or("The server jar to replace was not found.")?
        .canonicalize()
        .map(plain_path)
        .map_err(|error| error.to_string())?;
    if !current.starts_with(&root) {
        return Err("A jar outside the server folder cannot be upgraded automatically.".into());
    }
    if !input.skip_backup {
        backups::create(&root, "Before upgrade", &backup_folder(app, &instance)?, false)?;
    }
    let stamp = unix_now();
    let stash = upgrade_dir(app, &instance.id)?;
    let staging = stash.join(format!("upgrade-{stamp}"));
    fs::create_dir_all(&staging).map_err(|error| format!("Could not create the upgrade staging folder: {error}"))?;
    let wanted = asked_build(input);
    let downloaded = match download_server_jar(app, &core, target, wanted, &staging, "") {
        Ok(Some(path)) => path,
        Ok(None) => {
            let _ = fs::remove_dir_all(&staging);
            return Err("Automatic upgrades are not supported for this core yet.".into());
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };
    let current_name = current.file_name().and_then(|name| name.to_str()).ok_or("The current jar file name is malformed.")?.to_string();
    let previous = stash.join(format!("previous-{stamp}-{current_name}"));
    move_file(&current, &previous).map_err(|error| format!("Could not keep the existing jar: {error}"))?;
    let destination = root.join(core_file_name(&core));
    if let Err(error) = move_file(&downloaded, &destination) {
        let _ = move_file(&previous, &current);
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("Could not swap in the new jar, so the old one was restored: {error}"));
    }
    let _ = fs::remove_dir_all(&staging);
    remember_upgrade(app, &instance, &core, input, previous.to_string_lossy().to_string(), stamp, "Server upgrade", |saved| {
        saved.server_jar = Some(destination.to_string_lossy().to_string());
    })
}

fn asked_build(input: &UpgradeInput) -> Option<&str> {
    input.target_build.as_deref().map(str::trim).filter(|one| !one.is_empty())
}

#[allow(clippy::too_many_arguments)]
fn remember_upgrade(
    app: &AppHandle,
    instance: &ServerInstance,
    core: &str,
    input: &UpgradeInput,
    previous: String,
    stamp: u64,
    title: &str,
    change: impl FnOnce(&mut ServerInstance),
) -> Result<UpgradeHistoryEntry, String> {
    let target = input.target_version.trim();
    let switched = core != instance.core;
    let entry = UpgradeHistoryEntry {
        server_id: instance.id.clone(),
        from_version: instance.version.clone(),
        to_version: target.into(),
        previous_jar: previous,
        created_at: stamp,
        from_core: switched.then(|| instance.core.clone()),
        to_core: switched.then(|| core.to_string()),
        from_build: instance.core_build.clone(),
    };
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(app)?;
        let saved = instances.iter_mut().find(|saved| saved.id == instance.id).ok_or("Server not found.")?;
        saved.version = target.into();
        saved.core = core.to_string();
        saved.core_build = asked_build(input).unwrap_or("").to_string();
        change(saved);
        save_instances(app, &instances)?;
    }
    let mut history = read_upgrade_history(app);
    history.push(entry.clone());
    write_upgrade_history(app, history);
    record_audit(app, &entry.server_id, "Upgrade", title, &format!("{} → {}", entry.from_version, entry.to_version));
    Ok(entry)
}

pub(crate) async fn upgrade_remote(app: &AppHandle, instance: ServerInstance, input: &UpgradeInput) -> Result<UpgradeHistoryEntry, String> {
    let core = upgrade_core(&instance, input)?;
    let target = input.target_version.trim();
    if installed_core::uses_installer(&core) {
        let done = change_installed_there(app, &instance, &core, input).await;
        tell_job(app, "upgrade", &instance.name, "done", 0, 0);
        return done;
    }
    let jar = instance
        .server_jar
        .as_deref()
        .map(str::trim)
        .filter(|one| !one.is_empty())
        .ok_or("The server jar to replace was not found.")?
        .to_string();
    if !input.skip_backup {
        tell_job(app, "upgrade", &instance.name, "taring", 0, 0);
        remote::make_backup(app, &instance.remote_host, &instance.path, "before-upgrade", &[]).await?;
    }
    let stamp = unix_now();
    let stash = upgrade_dir(app, &instance.id)?;
    let staging = stash.join(format!("upgrade-{stamp}"));
    fs::create_dir_all(&staging).map_err(|error| format!("Could not create the upgrade staging folder: {error}"))?;
    tell_job(app, "upgrade", &instance.name, "fetching", 0, 0);
    let downloaded = download_server_jar(app, &core, target, asked_build(input), &staging, "");
    let bytes = match downloaded {
        Ok(Some(path)) => fs::read(&path).map_err(|error| error.to_string()),
        Ok(None) => Err("Automatic upgrades are not supported for this core yet.".into()),
        Err(error) => Err(error),
    };
    let _ = fs::remove_dir_all(&staging);
    let bytes = match bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            tell_job(app, "upgrade", &instance.name, "done", 0, 0);
            return Err(error);
        }
    };
    tell_job(app, "upgrade", &instance.name, "swapping", 0, 0);
    let previous = remote::swap_core(app, &instance.remote_host, &instance.path, &jar, &bytes, stamp).await;
    tell_job(app, "upgrade", &instance.name, "done", 0, 0);
    remember_upgrade(app, &instance, &core, input, previous?, stamp, "Upgrade server (SSH)", |_| {})
}

async fn change_installed_there(
    app: &AppHandle,
    instance: &ServerInstance,
    core: &str,
    input: &UpgradeInput,
) -> Result<UpgradeHistoryEntry, String> {
    if !input.skip_backup {
        tell_job(app, "upgrade", &instance.name, "taring", 0, 0);
        remote::make_backup(app, &instance.remote_host, &instance.path, "before-upgrade", &[]).await?;
    }
    tell_job(app, "upgrade", &instance.name, "fetching", 0, 0);
    let stamp = unix_now();
    let stash = upgrade_dir(app, &instance.id)?;
    let target = input.target_version.trim();
    let previous = installed_core::change_there(app, instance, core, target, asked_build(input), &stash, stamp).await?;
    remember_upgrade(app, instance, core, input, previous, stamp, "Upgrade server (SSH)", |saved| saved.server_jar = None)
}

pub(crate) async fn rollback_remote(app: &AppHandle, instance: ServerInstance) -> Result<UpgradeHistoryEntry, String> {
    let entry = list_upgrade_history(app.clone(), instance.id.clone()).into_iter().next().ok_or("No upgrade to roll back.")?;
    remote::make_backup(app, &instance.remote_host, &instance.path, "before-restore", &[]).await?;
    let (host, folder) = (&instance.remote_host, &instance.path);
    if installed_core::uses_installer(&instance.core) {
        remote::restore_core_parts(app, host, folder, &entry.previous_jar, unix_now()).await?;
    } else {
        let jar = instance.server_jar.as_deref().map(str::trim).filter(|one| !one.is_empty()).ok_or("Server jar file not found.")?;
        remote::restore_core(app, host, folder, jar, &entry.previous_jar, unix_now()).await?;
    }
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(app)?;
        let saved = instances.iter_mut().find(|saved| saved.id == instance.id).ok_or("Server not found.")?;
        saved.version = entry.from_version.clone();
        if let Some(core) = &entry.from_core {
            saved.core = core.clone();
        }
        saved.core_build = entry.from_build.clone();
        save_instances(app, &instances)?;
    }
    forget_upgrade(app, &entry);
    record_audit(app, &instance.id, "Upgrade", "Revert upgrade (SSH)", &format!("Rolled back to version {}", entry.from_version));
    Ok(entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_upgrade_history(app: AppHandle, id: String) -> Vec<UpgradeHistoryEntry> {
    let mut history = read_upgrade_history(&app).into_iter().filter(|entry| entry.server_id == id).collect::<Vec<_>>();
    history.sort_by_key(|a| std::cmp::Reverse(a.created_at));
    history
}

pub(crate) fn core_file_name(core: &str) -> &'static str {
    if addons::pumpkin::is_pumpkin(core) {
        server::cores::PUMPKIN_EXE
    } else {
        "server.jar"
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn rollback_last_upgrade(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<UpgradeHistoryEntry>, String> {
    let remote = remote_instance(&app, &id)?;
    if serving(&state, &id) {
        let last = list_upgrade_history(app.clone(), id.clone()).into_iter().next().ok_or("No upgrade to roll back.")?;
        let instance = instance_by_id(&app, &id)?;
        let named = |core: &str, version: &str, build: &str| {
            if build.is_empty() {
                format!("{core} {version}")
            } else {
                format!("{core} {version} · {build}")
            }
        };
        let core = last.from_core.as_deref().unwrap_or(&instance.core);
        let entry = files::pending::Waiting {
            action: files::pending::ROLLBACK.into(),
            file_name: files::pending::CORE.into(),
            display_name: format!("{core} {}", last.from_version),
            from_version: named(&instance.core, &instance.version, &instance.core_build),
            to_version: named(core, &last.from_version, &last.from_build),
            ..Default::default()
        };
        wait_with(&app, &id, entry, &last.previous_jar)?;
        return Ok(None);
    }
    if let Some(instance) = remote {
        ensure_remote_stopped(&app, &state, &instance).await?;
        return rollback_remote(&app, instance).await.map(Some);
    }
    let _hold = app::locks::hold_server(&id)?;
    rollback_local(&app, &id).map(Some)
}

pub(crate) fn rollback_local(app: &AppHandle, id: &str) -> Result<UpgradeHistoryEntry, String> {
    ensure_stopped(&app.state::<AppState>(), id)?;
    let entry = list_upgrade_history(app.clone(), id.to_string()).into_iter().next().ok_or("No upgrade to roll back.")?;
    let instance = instance_by_id(app, id)?;
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    let previous = PathBuf::from(&entry.previous_jar).canonicalize().map(plain_path).map_err(|_| "The previous jar was not found.")?;
    let stash = upgrade_dir(app, id)?;
    let stash_real = stash.canonicalize().map(plain_path).unwrap_or(stash);
    if !previous.starts_with(&root) && !previous.starts_with(&stash_real) {
        return Err("The previous jar path is malformed.".into());
    }
    backups::create(&root, "Before rollback", &backup_folder(app, &instance)?, false)?;
    let launch = if installed_core::uses_installer(&instance.core) {
        installed_core::put_back_here(&root, &previous, &stash_real, unix_now())?;
        installed_core::launch_of(&root)
    } else {
        let file_name = core_file_name(&instance.core);
        let current = root.join(file_name);
        let preserved = stash_real.join(format!("rollback-{}-{file_name}", unix_now()));
        if current.is_file() {
            move_file(&current, &preserved).map_err(|error| format!("Could not keep the current jar: {error}"))?;
        }
        if let Err(error) = move_file(&previous, &current) {
            if preserved.is_file() {
                let _ = move_file(&preserved, &current);
            }
            return Err(format!("Could not restore the previous jar: {error}"));
        }
        Some((instance.launch_mode.clone(), Some(current.to_string_lossy().to_string())))
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let saved = instances.iter_mut().find(|saved| saved.id == id).ok_or("Server not found.")?;
    saved.version = entry.from_version.clone();
    if let Some(core) = &entry.from_core {
        saved.core = core.clone();
    }
    saved.core_build = entry.from_build.clone();
    if let Some((mode, jar)) = launch {
        saved.launch_mode = mode;
        saved.server_jar = jar;
    }
    save_instances(app, &instances)?;
    forget_upgrade(app, &entry);
    record_audit(app, id, "Upgrade", "Upgrade rolled back", &format!("Rolled back to version {}", entry.from_version));
    Ok(entry)
}
