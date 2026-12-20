use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_panel_hosts(app: AppHandle) -> Result<Vec<remote::panel::PanelHostView>, String> {
    remote::panel::list_hosts(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_panel_host(
    app: AppHandle,
    mut host: remote::panel::PanelHost,
    key: Option<String>,
    app_key: Option<String>,
    detect: bool,
) -> Result<(), String> {
    if detect {
        let (saved_key, saved_app) = remote::panel::saved_keys(&app, &host.id);
        let filled = |given: &Option<String>, saved: Option<String>| given.clone().filter(|one| !one.trim().is_empty()).or(saved);
        if let Ok(api) =
            remote::panel::Api::new(&host.url, filled(&key, saved_key).as_deref(), filled(&app_key, saved_app).as_deref(), host.role)
        {
            let servers = if api.has_account_key() { api.servers().await.unwrap_or_default() } else { Vec::new() };
            host.kind = api.detect_kind(&servers).await;
        }
    }
    remote::panel::save_host(&app, host, key, app_key)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_panel_host(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<u32, String> {
    remote::panel::delete_host(&app, &id)?;
    let gone = drop_servers_of(&app, |one| one.panel_host == id)?;
    let mut live = state.panel_live.locked();
    live.retain(|key, _| !gone.contains(key));
    Ok(gone.len() as u32)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn test_panel_host(
    app: AppHandle,
    url: String,
    key: Option<String>,
    app_key: Option<String>,
    role: remote::panel::PanelRole,
    host_id: Option<String>,
) -> Result<PanelProbe, String> {
    let (saved_key, saved_app) = host_id.map(|id| remote::panel::saved_keys(&app, &id)).unwrap_or_default();
    let filled = |given: Option<String>, saved: Option<String>| given.filter(|one| !one.trim().is_empty()).or(saved);
    let (key, app_key) = (filled(key, saved_key), filled(app_key, saved_app));
    let api = remote::panel::Api::new(&url, key.as_deref(), app_key.as_deref(), role)?;
    if role == remote::panel::PanelRole::Admin {
        api.check_application().await?;
    }
    let account = if api.has_account_key() { Some(api.account().await?) } else { None };
    if let Some(account) = &account {
        if role == remote::panel::PanelRole::Admin && !account.admin {
            return Err(format!(
                "The account key's owner ({}) isn't a panel admin. Use an account key made by an admin account, or leave it empty.",
                if account.username.is_empty() { "?" } else { &account.username }
            ));
        }
    }
    let servers = api.servers().await?;
    let kind = api.detect_kind(&servers).await;
    let api = api.with_kind(kind);
    let (daemon, permissions) = match servers.first().filter(|_| api.has_account_key()) {
        Some(one) => (api.daemon(&one.identifier).await.unwrap_or_default(), api.permissions(&one.identifier).await.unwrap_or_default()),
        None => (String::new(), Vec::new()),
    };
    Ok(PanelProbe {
        servers,
        kind,
        daemon,
        permissions,
        account_key: account.is_some(),
        username: account.as_ref().map(|one| one.username.clone()).unwrap_or_default(),
        admin: account.is_some_and(|one| one.admin),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_create_options(app: AppHandle, host_id: String) -> Result<remote::panel::PanelCreateOptions, String> {
    remote::panel::api(&app, &host_id)?.create_options().await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_free_allocations(
    app: AppHandle,
    host_id: String,
    node: u32,
) -> Result<Vec<remote::panel::PanelAllocation>, String> {
    remote::panel::api(&app, &host_id)?.free_allocations(node).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_create_server(app: AppHandle, host_id: String, server: remote::panel::PanelNewServer) -> Result<String, String> {
    remote::panel::api(&app, &host_id)?.create_server(&server).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_startup(app: AppHandle, id: String) -> Result<remote::panel::PanelStartup, String> {
    let (_, api, target) = panel_instance(&app, &id)?.ok_or("Not a panel server.")?;
    api.startup(&target).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_panel_variable(app: AppHandle, id: String, env: String, value: String) -> Result<(), String> {
    let (_, api, target) = panel_instance(&app, &id)?.ok_or("Not a panel server.")?;
    api.set_variable(&target, &env, &value).await?;
    record_audit(&app, &id, "Settings", "Change startup variable (panel)", &format!("{env}={value}"));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_ssh_hosts(app: AppHandle) -> Result<Vec<remote::SshHostView>, String> {
    remote::list_hosts(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn probe_ssh_host(app: AppHandle, address: String, port: u16) -> Result<remote::HostKey, String> {
    remote::probe(&app, address.trim(), port).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_ssh_host(app: AppHandle, host: remote::SshHost, secret: Option<String>) -> Result<(), String> {
    remote::save_host(&app, host, secret)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn ensure_ssh_root(app: AppHandle, host_id: String) -> Result<String, String> {
    remote::server_root(&app, &host_id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_ssh_host(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<u32, String> {
    remote::delete_host(&app, &id)?;
    let gone = drop_servers_of(&app, |one| one.remote_host == id)?;
    state.remote_running.locked().retain(|key, _| !gone.contains(key));
    state.remote_starting.locked().retain(|key, _| !gone.contains(key));
    Ok(gone.len() as u32)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn scan_remote_servers(app: AppHandle, host_id: String) -> Result<Vec<remote::FoundFolder>, String> {
    remote::scan(&app, &host_id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn browse_remote_dir(app: AppHandle, host_id: String, path: String) -> Result<Vec<remote::RemoteEntry>, String> {
    remote::browse(&app, &host_id, &path).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn import_remote_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    folder: String,
) -> Result<InstanceView, String> {
    let host = remote::host(&app, &host_id)?;
    let folder = folder.trim().trim_end_matches('/').to_string();
    if folder.is_empty() {
        return Err("Please choose a server folder.".into());
    }
    let found = remote::detect(&app, &host_id, &folder).await?;

    let instance = {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        if instances.iter().any(|one| one.remote_host == host_id && one.path == folder) {
            return Err("This folder is already registered.".into());
        }
        let name = folder.rsplit('/').find(|bit| !bit.is_empty()).unwrap_or("Unnamed server").to_string();
        let instance = ServerInstance {
            id: instance_id(),
            name,
            path: folder,
            core: found.core,
            version: if found.version.is_empty() { "Needs review".into() } else { found.version },
            launch_mode: default_launch_mode(),
            server_jar: (!found.jar.is_empty()).then(|| found.jar.clone()),
            java_path: "java".into(),
            max_memory_mib: 4096,
            min_memory_mib: 4096,
            jvm_args: String::new(),
            port: found.port,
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
            remote_host: host.id,
            linked: true,
            panel_host: String::new(),
            panel_server: String::new(),
            panel_daemon: String::new(),
            named: false,
            memory_default: false,
            jvm_default: false,
        };
        instances.push(instance.clone());
        save_instances(&app, &instances)?;
        instance
    };
    adopt_remote(&app, &state, &instance).await;
    Ok(instance_view(instance, &state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sync_panel_servers(app: AppHandle, state: State<'_, AppState>) -> Result<PanelSync, String> {
    Ok(sync_panel_all(&app, &state).await)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_unhide(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    identifier: String,
) -> Result<PanelSync, String> {
    remote::panel::unhide_server(&app, &host_id, &identifier)?;
    Ok(sync_panel_all(&app, &state).await)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_list(app: AppHandle, side: remote::sftp::Side, path: String) -> Result<remote::sftp::Listing, String> {
    remote::sftp::list(&app, &side, &path).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_make_dir(app: AppHandle, side: remote::sftp::Side, dir: String, name: String) -> Result<(), String> {
    remote::sftp::make_dir(&app, &side, &dir, &name).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_rename(app: AppHandle, side: remote::sftp::Side, dir: String, from: String, to: String) -> Result<(), String> {
    remote::sftp::rename(&app, &side, &dir, &from, &to).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_read_text(app: AppHandle, side: remote::sftp::Side, dir: String, name: String) -> Result<String, String> {
    remote::sftp::read_text(&app, &side, &dir, &name).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_write_text(
    app: AppHandle,
    side: remote::sftp::Side,
    dir: String,
    name: String,
    text: String,
) -> Result<(), String> {
    remote::sftp::write_text(&app, &side, &dir, &name, &text).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sftp_delete(app: AppHandle, side: remote::sftp::Side, dir: String, names: Vec<String>) -> Result<(), String> {
    remote::sftp::delete(&app, &side, &dir, &names).await
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sftp_transfer(
    app: AppHandle,
    job: String,
    from: remote::sftp::Side,
    from_dir: String,
    names: Vec<String>,
    to: remote::sftp::Side,
    to_dir: String,
) -> Result<remote::sftp::TransferResult, String> {
    remote::sftp::transfer(&app, &job, &from, &from_dir, &names, &to, &to_dir).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn sftp_cancel(job: String) {
    remote::sftp::cancel(&job);
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn panel_call(
    app: AppHandle,
    host_id: String,
    method: String,
    path: String,
    body: Option<String>,
) -> Result<String, String> {
    let body = match body {
        Some(text) if !text.trim().is_empty() => {
            Some(serde_json::from_str(&text).map_err(|_| "The value to send is not JSON.".to_string())?)
        }
        _ => None,
    };
    let got = remote::panel::api(&app, &host_id)?.call(&method, &path, body).await?;
    Ok(got.to_string())
}

async fn adopt_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance) {
    let live = remote::live_state(app, &instance.remote_host, &[(instance.id.clone(), instance.path.clone())]).await;
    if !live.is_empty() {
        state.remote_running.locked().extend(live);
    }
    state.remote_kick.notify_one();
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn import_remote_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    archive_path: String,
    name: Option<String>,
) -> Result<InstanceView, String> {
    let archive = PathBuf::from(archive_path.trim());
    if !archive.is_file() {
        return Err("The chosen archive was not found.".into());
    }
    let wanted = name
        .as_deref()
        .map(str::trim)
        .filter(|one| !one.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| archive.file_stem().map(|one| one.to_string_lossy().to_string()).unwrap_or_else(|| "server".into()));
    tell_upload(&app, &wanted, "reading", 0, 0);
    let bytes = fs::read(&archive).map_err(|error| format!("Could not read the archive: {error}"));
    let bytes = match bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            tell_upload(&app, &wanted, "done", 0, 0);
            return Err(error);
        }
    };
    let made = send_zip_to_host(&app, &state, &host_id, &wanted, &ascii_folder_name(&wanted), &bytes).await;
    tell_upload(&app, &wanted, "done", 0, 0);
    made
}

async fn send_zip_to_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
    name: &str,
    folder: &str,
    bytes: &[u8],
) -> Result<InstanceView, String> {
    let root = remote::server_root(app, host_id).await?;
    let last = std::sync::atomic::AtomicU64::new(u64::MAX);
    let tick = |sent: u64, total: u64| {
        let step = (sent * 100).checked_div(total).unwrap_or(0);
        if last.swap(step, std::sync::atomic::Ordering::Relaxed) != step {
            tell_upload(app, name, "uploading", sent, total);
            if sent >= total {
                tell_upload(app, name, "unpacking", sent, total);
            }
        }
    };
    let dest = remote::unpack_zip(app, host_id, &root, folder, bytes, &tick).await?;
    register_remote_folder(app, state, host_id, &dest, name).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn upload_instance_to_host(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    host_id: String,
) -> Result<InstanceView, String> {
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        return Err("This server is already on the SSH server.".into());
    }
    let server = PathBuf::from(&instance.path);
    if !server.is_dir() {
        return Err("Server folder not found.".into());
    }
    let root = remote::server_root(&app, &host_id).await?;
    let folder = remote::free_folder(&app, &host_id, &root, &ascii_folder_name(&instance.name)).await?;
    let staging = upgrade_dir(&app, &instance.id)?.join("upload");
    tell_upload(&app, &instance.name, "packing", 0, 0);
    let bytes = backups::create(&server, "Upload", &staging, false).and_then(|packed| {
        let zip = staging.join(&packed.file_name);
        let bytes = fs::read(&zip).map_err(|error| format!("Could not read the packed file: {error}"));
        let _ = fs::remove_file(&zip);
        bytes
    });
    let made = match bytes {
        Ok(bytes) => send_zip_to_host(&app, &state, &host_id, &instance.name, &folder, &bytes).await,
        Err(error) => Err(error),
    };
    tell_upload(&app, &instance.name, "done", 0, 0);
    let made = made?;
    keep_settings(&app, &state, &made.instance.id, &instance).await
}

fn remote_free_port(instances: &[ServerInstance], made: &ServerInstance) -> u16 {
    let mut port = made.port;
    while port < u16::MAX && instances.iter().any(|one| one.id != made.id && one.remote_host == made.remote_host && one.port == port) {
        port += 1;
    }
    port
}

async fn keep_settings(app: &AppHandle, state: &AppState, made_id: &str, source: &ServerInstance) -> Result<InstanceView, String> {
    let made = instance_by_id(app, made_id)?;
    let java = if addons::pumpkin::is_pumpkin(&source.core) {
        None
    } else {
        let needs = server::java::required_java_major_for(&source.core, &source.version);
        remote::javas(app, &made.remote_host).await.ok().and_then(|found| remote::fitting_java(&found, needs))
    };
    let port = if server::kinds::is_proxy(&source.core) || addons::pumpkin::is_pumpkin(&source.core) {
        made.port
    } else {
        remote_free_port(&load_instances(app)?, &made)
    };
    if port != made.port {
        let current = match remote::read_text(app, &made.remote_host, &made.path, "server.properties").await {
            Ok(text) => text,
            Err(error) if remote::is_missing(&error) => String::new(),
            Err(error) => return Err(error),
        };
        remote::write_text(app, &made.remote_host, &made.path, "server.properties", &with_port(&current, port)).await?;
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let saved = instances.iter_mut().find(|one| one.id == made_id).ok_or("Server not found.")?;
    saved.port = port;
    saved.core = source.core.clone();
    if source.version != "Needs review" {
        saved.version = source.version.clone();
    }
    saved.core_build = source.core_build.clone();
    saved.min_memory_mib = source.min_memory_mib;
    saved.max_memory_mib = source.max_memory_mib;
    saved.jvm_args = source.jvm_args.clone();
    if let Some(java) = java {
        saved.java_path = java;
    }
    let saved = saved.clone();
    save_instances(app, &instances)?;
    drop(_store);
    Ok(instance_view(saved, state))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn move_instance_to_host(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    host_id: String,
) -> Result<InstanceView, String> {
    let instance = instance_by_id(&app, &id)?;
    if addons::pumpkin::is_pumpkin(&instance.core) {
        let conn = remote::connect(&app, &host_id).await?;
        let arch = conn.run("uname -m").await?.stdout;
        let arch = arch.trim().to_string();
        if !matches!(arch.as_str(), "x86_64" | "amd64" | "aarch64" | "arm64") {
            return Err(format!("Pumpkin has no Linux build for this SSH server's CPU ({arch})."));
        }
        let arm = matches!(arch.as_str(), "aarch64" | "arm64");
        let folder = PathBuf::from(&instance.path);
        let version = instance.version.clone();
        let target = folder.join("pumpkin");
        tauri::async_runtime::spawn_blocking(move || off_runtime(move || server::cores::pumpkin_linux_download(&version, arm, &target)))
            .await
            .map_err(|error| error.to_string())??;
        let _ = fs::remove_file(folder.join(server::cores::PUMPKIN_EXE));
        {
            let _store = lock_instance_store();
            let mut instances = load_instances(&app)?;
            if let Some(saved) = instances.iter_mut().find(|saved| saved.id == id) {
                saved.server_jar = Some("pumpkin".into());
            }
            save_instances(&app, &instances)?;
        }
    }
    let moved = upload_instance_to_host(app.clone(), state, id.clone(), host_id).await?;
    let local = PathBuf::from(&instance.path);
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
    }
    let root = managed_servers_root(&app)?;
    if local.starts_with(&root) && local != root {
        let _ = fs::remove_dir_all(&local);
    }
    Ok(moved)
}

async fn register_remote_folder(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
    folder: &str,
    name: &str,
) -> Result<InstanceView, String> {
    let found = remote::detect(app, host_id, folder).await?;
    let instance = {
        let _store = lock_instance_store();
        let mut instances = load_instances(app)?;
        if instances.iter().any(|one| one.remote_host == host_id && one.path == folder) {
            return Err("This folder is already registered.".into());
        }
        let instance = ServerInstance {
            id: instance_id(),
            name: name.to_string(),
            path: folder.to_string(),
            core: found.core,
            version: if found.version.is_empty() { "Needs review".into() } else { found.version },
            launch_mode: default_launch_mode(),
            server_jar: (!found.jar.is_empty()).then(|| found.jar.clone()),
            java_path: "java".into(),
            max_memory_mib: 4096,
            min_memory_mib: 4096,
            jvm_args: String::new(),
            port: found.port,
            sort_order: instances.len() as u32,
            group: String::new(),
            start_with_app: false,
            crash_restart: false,
            core_build: String::new(),
            created_at: unix_now(),
            last_run_at: 0,
            custom_command: String::new(),
            start_script: String::new(),
            start_script_hash: String::new(),
            remote_host: host_id.to_string(),
            linked: true,
            panel_host: String::new(),
            panel_server: String::new(),
            panel_daemon: String::new(),
            named: false,
            memory_default: false,
            jvm_default: false,
        };
        instances.push(instance.clone());
        save_instances(app, &instances)?;
        instance
    };
    adopt_remote(app, state, &instance).await;
    Ok(instance_view(instance, state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn test_ssh_host(app: AppHandle, id: String) -> Result<remote::BoxInfo, String> {
    remote::survey(&app, &id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn retry_ssh_host(app: AppHandle, id: String) {
    let state = app.state::<AppState>();
    state.remote_failures.locked().remove(&id);
    state.remote_kick.notify_one();
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn panel_usage(state: State<'_, AppState>, id: String) -> Option<remote::panel::PanelStats> {
    state.panel_live.locked().get(&id).map(|one| one.stats.clone())
}
