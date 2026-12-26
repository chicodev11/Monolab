use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn import_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    copy: Option<bool>,
) -> Result<InstanceView, String> {
    let folder = normalized_existing_path(&folder)?;
    let folder = if copy.unwrap_or(false) { copy_into_managed_root(&app, &folder)? } else { folder };
    let pumpkin = folder.join(server::cores::PUMPKIN_EXE);
    let jar = if pumpkin.is_file() { Some(pumpkin) } else { find_jar(&folder) };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    if instances.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    let name = folder.file_name().and_then(|name| name.to_str()).unwrap_or("Unnamed server").to_string();
    let server::sniff::Sniffed { core, version } = server::sniff::sniff(&folder, jar.as_deref());
    let version = version.unwrap_or_else(|| "Needs review".into());
    let probe = ServerInstance {
        id: String::new(),
        name: String::new(),
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version: version.clone(),
        launch_mode: default_launch_mode(),
        server_jar: None,
        java_path: "java".into(),
        max_memory_mib: 4096,
        min_memory_mib: 4096,
        jvm_args: String::new(),
        port: if server::kinds::is_proxy(&core) { 25577 } else { 25565 },
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: String::new(),
        created_at: 0,
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    };
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version,
        launch_mode: detect_launch_mode(&core, &folder),
        server_jar: jar.map(|path| path.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: 4096,
        min_memory_mib: 4096,
        jvm_args: String::new(),
        port: port_from_properties(&probe),
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: String::new(),
        created_at: unix_now(),
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    };
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    Ok(instance_view(instance, &state))
}

pub(crate) fn copy_into_managed_root(app: &AppHandle, source: &Path) -> Result<PathBuf, String> {
    let root = managed_servers_root(app)?;
    let root_real = root.canonicalize().map(plain_path).unwrap_or(root.clone());
    if source.starts_with(&root_real) || source.starts_with(&root) {
        return Ok(source.to_path_buf());
    }
    if root_real.starts_with(source) || root.starts_with(source) || source.parent().is_none() {
        return Err("This folder holds the app's own server folder (or is a whole drive), so it can't be copied into it. Choose the server's own folder.".into());
    }
    let destination = free_folder(&root);
    let total = count_files(source);
    let mut done = 0usize;
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "copying", "done": 0, "total": total }));
    let copied = copy_instance_folder(source, &destination, &mut || {
        done += 1;
        if done.is_multiple_of(50) || done == total {
            let _ = app.emit("archive-import", serde_json::json!({ "stage": "copying", "done": done, "total": total }));
        }
    });
    if let Err(error) = copied {
        let _ = fs::remove_dir_all(&destination);
        return Err(error);
    }
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "complete" }));
    destination.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn import_instance_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    archive_path: String,
    into: Option<String>,
) -> Result<InstanceView, String> {
    let archive_path = PathBuf::from(archive_path.trim());
    if !archive_path.is_file() {
        return Err("The chosen archive was not found.".into());
    }
    let file = fs::File::open(&archive_path).map_err(|error| format!("Could not open the archive: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "Only zip archives can be imported.".to_string())?;
    let names = archive.file_names().filter_map(|name| name.ok().map(|name| name.into_owned())).collect::<Vec<String>>();
    if names.is_empty() {
        return Err("The archive is empty.".into());
    }
    let prefix = archive_root_prefix(&names);
    let root = match chosen_root(into.as_deref())? {
        Some(picked) => picked,
        None => managed_servers_root(&app)?,
    };
    let folder = free_folder(&root);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;
    let extract = (|| -> Result<(), String> {
        let total = archive.len();
        for index in 0..total {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            let Some(name) = entry.enclosed_name() else {
                continue;
            };
            let relative = match &prefix {
                Some(prefix) => match name.strip_prefix(prefix.trim_end_matches('/')) {
                    Ok(rest) => rest.to_path_buf(),
                    Err(_) => continue,
                },
                None => name,
            };
            if relative.as_os_str().is_empty() {
                continue;
            }
            let output = folder.join(&relative);
            if !output.starts_with(&folder) {
                return Err("The archive has a path pointing outside the server folder.".into());
            }
            if entry.is_dir() {
                fs::create_dir_all(&output).map_err(|error| error.to_string())?;
                continue;
            }
            if let Some(parent) = output.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut target = fs::File::create(&output).map_err(|error| error.to_string())?;
            std::io::copy(&mut entry, &mut target).map_err(|error| error.to_string())?;
            let _ = app.emit("archive-import", serde_json::json!({ "stage": "extracting", "done": index + 1, "total": total }));
        }
        Ok(())
    })();
    if let Err(error) = extract {
        let _ = fs::remove_dir_all(&folder);
        return Err(error);
    }
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "complete" }));
    import_instance(app, state, folder.to_string_lossy().to_string(), None)
}

pub(crate) async fn duplicate_remote(app: &AppHandle, state: &AppState, source: ServerInstance) -> Result<InstanceView, String> {
    ensure_remote_stopped(app, state, &source).await?;
    let made = remote::copy_folder(app, &source.remote_host, &source.path).await?;
    let mut duplicate = source.clone();
    duplicate.id = instance_id();
    duplicate.name = format!("{} copy", source.name);
    duplicate.path = made.clone();
    duplicate.created_at = unix_now();
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    duplicate.sort_order = instances.iter().map(|instance| instance.sort_order).max().unwrap_or(0).saturating_add(1);
    instances.push(duplicate.clone());
    save_instances(app, &instances)?;
    record_audit(app, &duplicate.id, "Server", "Duplicated (SSH)", &made);
    Ok(instance_view(duplicate, state))
}

pub(crate) fn duplicate_local(app: &AppHandle, source: ServerInstance) -> Result<ServerInstance, String> {
    let source_path = PathBuf::from(&source.path);
    let parent = source_path.parent().ok_or("Could not find the parent of the server folder.")?;
    let stem = source_path.file_name().and_then(|name| name.to_str()).ok_or("Could not read the server folder name.")?;
    let mut destination = parent.join(format!("{stem} - copy"));
    for number in 2..1000 {
        if !destination.exists() {
            break;
        }
        destination = parent.join(format!("{stem} - copy {number}"));
    }
    if destination.exists() {
        return Err("Could not create a folder name for the copy.".into());
    }
    copy_instance_folder(&source_path, &destination, &mut || {})?;
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let mut duplicate = source.clone();
    duplicate.id = instance_id();
    duplicate.name = format!("{} copy", source.name);
    duplicate.path = destination.to_string_lossy().to_string();
    duplicate.created_at = unix_now();
    duplicate.sort_order = instances.iter().map(|instance| instance.sort_order).max().unwrap_or(0).saturating_add(1);
    if let Some(jar) = &source.server_jar {
        if let Ok(relative) = Path::new(jar).strip_prefix(&source_path) {
            duplicate.server_jar = Some(destination.join(relative).to_string_lossy().to_string());
        }
    }
    instances.push(duplicate.clone());
    save_instances(app, &instances)?;
    Ok(duplicate)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_instance(app: AppHandle, state: State<'_, AppState>, input: CreateInstanceInput) -> Result<InstanceView, String> {
    let name = if input.name.trim().is_empty() { peek_next_server_name(&app) } else { input.name.trim().to_string() };
    if !input.eula_accepted {
        return Err("Creating a server requires accepting the Minecraft EULA.".into());
    }
    let defaults = read_app_settings(&app);
    let folder = free_folder(&managed_servers_root(&app)?);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;
    if load_instances(&app)?.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    fs::write(folder.join("eula.txt"), "eula=true\n").map_err(|error| format!("Could not create the EULA file: {error}"))?;
    if !input.operation_id.is_empty() {
        state.cancelled_downloads.locked().remove(&input.operation_id);
    }
    let jar = match download_server_jar(&app, &input.core, &input.version, picked_build(&input.core_build), &folder, &input.operation_id) {
        Ok(path) => path,
        Err(error) => {
            let _ = fs::remove_dir_all(&folder);
            return Err(error);
        }
    };
    fs::write(folder.join("eula.txt"), "eula=true\n").map_err(|error| format!("Could not create the EULA file: {error}"))?;
    let default_port = if server::kinds::is_proxy(&input.core) { 25577 } else { 25565 };
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: input.core,
        version: input.version,
        launch_mode: if jar.is_some() { "jar".into() } else { "script".into() },
        server_jar: jar.map(|path| path.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: input.max_memory_mib.clamp(512, 65536),
        min_memory_mib: sane_min_memory(input.min_memory_mib, input.max_memory_mib.clamp(512, 65536)),
        jvm_args: defaults.default_jvm_args.clone(),
        port: default_port,
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: input.core_build.trim().to_string(),
        created_at: unix_now(),
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: input.max_memory_mib == defaults.default_memory_mib,
        jvm_default: true,
        test_of: String::new(),
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    drop(_store);
    Ok(instance_view(instance, &state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_instance_from_jar(app: AppHandle, state: State<'_, AppState>, jar_path: String) -> Result<InstanceView, String> {
    let source = PathBuf::from(jar_path.trim());
    if !source.is_file() || source.extension().is_none_or(|extension| !extension.eq_ignore_ascii_case("jar")) {
        return Err("Choose a jar file.".into());
    }
    verify_java_archive(&source)?;

    let defaults = read_app_settings(&app);
    let name = peek_next_server_name(&app);
    let folder = free_folder(&managed_servers_root(&app)?);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;

    let destination = folder.join("server.jar");
    if let Err(error) = fs::copy(&source, &destination) {
        let _ = fs::remove_dir_all(&folder);
        return Err(format!("Could not copy the core file: {error}"));
    }
    fs::write(
        folder.join("eula.txt"),
        "eula=true
",
    )
    .map_err(|error| format!("Could not create the EULA file: {error}"))?;

    let server::sniff::Sniffed { core, version } = server::sniff::sniff(&folder, Some(&destination));
    let version = version.unwrap_or_else(|| "Needs review".into());
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version,
        launch_mode: default_launch_mode(),
        server_jar: Some(destination.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: defaults.default_memory_mib,
        min_memory_mib: defaults.default_memory_mib,
        jvm_args: defaults.default_jvm_args.clone(),
        port: if core == "Velocity" { 25577 } else { 25565 },
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: String::new(),
        created_at: unix_now(),
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: true,
        jvm_default: true,
        test_of: String::new(),
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    drop(_store);
    record_audit(&app, &instance.id, "Server", "Created from a core file", &source.to_string_lossy());
    Ok(instance_view(instance, &state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn cancel_create_download(state: State<'_, AppState>, operation_id: String) -> Result<(), String> {
    if operation_id.trim().is_empty() {
        return Err("No download to cancel.".into());
    }
    state.cancelled_downloads.locked().insert(operation_id);
    Ok(())
}
