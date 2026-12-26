use crate::*;

pub(crate) fn msmp_reachable(instance: &ServerInstance) -> bool {
    instance.panel_host.is_empty()
}

pub(crate) async fn msmp_target(app: &AppHandle, id: &str) -> Result<(server::msmp::Link, String), String> {
    let instance = instance_by_id(app, id)?;
    if !msmp_reachable(&instance) {
        return Err("Live settings don't work on panel servers.".into());
    }
    let text = server_text(app, &instance, "server.properties").await?.unwrap_or_default();
    let config = server::msmp::read_config(&text);
    if !config.ready() {
        return Err("Live settings aren't set up for this server yet.".into());
    }
    let link = if instance.remote_host.is_empty() {
        server::msmp::Link::Local(config.port)
    } else {
        server::msmp::Link::Ssh(remote::connect(app, &instance.remote_host).await?, config.port)
    };
    Ok((link, config.secret))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_state(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<MsmpState, String> {
    let instance = instance_by_id(&app, &id)?;
    let running = is_running(&state, &id);
    let mut out = MsmpState {
        supported: false,
        reason: String::new(),
        ready: false,
        running,
        connected: false,
        api_version: String::new(),
        error: String::new(),
    };
    if server::kinds::is_proxy(&instance.core) || addons::pumpkin::is_pumpkin(&instance.core) {
        out.reason = "This server type has no live settings.".into();
        return Ok(out);
    }
    if !server::msmp::version_has_msmp(&instance.version) {
        out.reason = "Live settings need Minecraft 1.21.9 or newer.".into();
        return Ok(out);
    }
    if !msmp_reachable(&instance) {
        out.reason = "Live settings don't work on panel servers.".into();
        return Ok(out);
    }
    out.supported = true;
    let text = server_text(&app, &instance, "server.properties").await?.unwrap_or_default();
    let config = server::msmp::read_config(&text);
    out.ready = config.ready();
    if out.ready && running {
        let reached = match msmp_target(&app, &id).await {
            Ok((link, secret)) => server::msmp::api_version(&link, &secret).await,
            Err(error) => Err(error),
        };
        match reached {
            Ok(version) => {
                out.connected = true;
                out.api_version = version;
            }
            Err(error) => out.error = error,
        }
    }
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_setup(app: AppHandle, id: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !msmp_reachable(&instance) || !server::msmp::version_has_msmp(&instance.version) {
        return Err("Live settings can't be set up for this server.".into());
    }
    let text = server_text(&app, &instance, "server.properties").await?.ok_or("Start the server once so it makes server.properties.")?;
    let port = if instance.remote_host.is_empty() {
        std::net::TcpListener::bind(("127.0.0.1", 0))
            .and_then(|listener| listener.local_addr())
            .map(|address| address.port())
            .map_err(|error| format!("Could not find a free port: {error}"))?
    } else {
        let mut random = [0u8; 2];
        getrandom::fill(&mut random).map_err(|error| error.to_string())?;
        40_000 + u16::from_le_bytes(random) % 20_000
    };
    let changed = server::msmp::setup_properties(&text, port, &server::msmp::new_secret());
    if changed != text {
        server_write_text(&app, &instance, "server.properties", &changed).await?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_settings(app: AppHandle, id: String) -> Result<Vec<server::msmp::MsmpSetting>, String> {
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::settings(&link, &secret).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_set_setting(app: AppHandle, id: String, key: String, value: String) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| "That value can't be read.".to_string())?;
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::set_setting(&link, &secret, &key, value).await.map(|now| now.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_rules(app: AppHandle, id: String) -> Result<Vec<server::msmp::MsmpRule>, String> {
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::rules(&link, &secret).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_set_rule(app: AppHandle, id: String, key: String, value: String) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| "That value can't be read.".to_string())?;
    let (link, secret) = msmp_target(&app, &id).await?;
    let api = server::msmp::api_version(&link, &secret).await?;
    server::msmp::set_rule(&link, &secret, &api, &key, value).await
}
