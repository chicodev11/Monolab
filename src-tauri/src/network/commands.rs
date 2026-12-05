use crate::*;

async fn has_fabric_proxy(app: &AppHandle, instance: &ServerInstance) -> bool {
    let names: Vec<String> = if is_far(instance) {
        far_list(app, instance, "mods").await.map(|rows| rows.into_iter().map(|row| row.name).collect()).unwrap_or_default()
    } else {
        fs::read_dir(Path::new(&instance.path).join("mods"))
            .map(|entries| entries.flatten().map(|one| one.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    };
    names.iter().any(|name| name.to_lowercase().contains("fabricproxy-lite") && name.ends_with(".jar"))
}

fn proxy_neighbors(app: &AppHandle, proxy: &ServerInstance) -> Result<Vec<ServerInstance>, String> {
    if !proxy.panel_host.is_empty() {
        return Err("Panel proxies can't be linked from the app yet.".into());
    }
    Ok(load_instances(app)?
        .into_iter()
        .filter(|one| {
            one.id != proxy.id
                && one.panel_host.is_empty()
                && (one.remote_host == proxy.remote_host || (proxy.remote_host.is_empty() && !one.remote_host.is_empty()))
        })
        .filter(|one| {
            server::kinds::minecraft(&one.core).is_some() && !server::kinds::is_proxy(&one.core) && !addons::pumpkin::is_pumpkin(&one.core)
        })
        .collect())
}

async fn proxy_secret(app: &AppHandle, proxy: &ServerInstance, file: &str, make: bool) -> Result<Option<String>, String> {
    if let Some(found) = server_text(app, proxy, file).await?.map(|text| text.trim().to_string()).filter(|text| !text.is_empty()) {
        return Ok(Some(found));
    }
    if !make {
        return Ok(None);
    }
    let fresh = network::proxy::new_secret()?;
    server_write_text(app, proxy, file, &fresh).await?;
    Ok(Some(fresh))
}

async fn backend_state(app: &AppHandle, backend: &ServerInstance, secret: Option<&str>) -> Result<String, String> {
    if server::kinds::addon_word(&backend.core) == "plugin" {
        let Some(yaml) = server_text(app, backend, "config/paper-global.yml").await? else {
            let started = server_text(app, backend, "server.properties").await?.is_some();
            return Ok(if started { "Unsupported" } else { "StartFirst" }.into());
        };
        let offline = server_text(app, backend, "server.properties")
            .await?
            .and_then(|text| network::proxy::property(&text, "online-mode"))
            .as_deref()
            == Some("false");
        let ready = secret.is_some_and(|secret| network::proxy::paper_velocity_on(&yaml, secret)) && offline;
        return Ok(if ready { "Ready" } else { "Setup" }.into());
    }
    if backend.core == "Fabric" {
        if !has_fabric_proxy(app, backend).await {
            return Ok("NeedsMod".into());
        }
        let config = server_text(app, backend, "config/FabricProxy-Lite.toml").await?.unwrap_or_default();
        let offline = server_text(app, backend, "server.properties")
            .await?
            .and_then(|text| network::proxy::property(&text, "online-mode"))
            .as_deref()
            == Some("false");
        let ready = secret.is_some_and(|secret| network::proxy::fabric_proxy_on(&config, secret)) && offline;
        return Ok(if ready { "Ready" } else { "Setup" }.into());
    }
    Ok("Unsupported".into())
}

async fn answers(address: &str) -> bool {
    let address = address.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        address
            .to_socket_addrs()
            .ok()
            .and_then(|mut all| all.next())
            .is_some_and(|spot| std::net::TcpStream::connect_timeout(&spot, Duration::from_secs(4)).is_ok())
    })
    .await
    .unwrap_or(false)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn proxy_network(app: AppHandle, id: String) -> Result<ProxyNetwork, String> {
    let instance = instance_by_id(&app, &id)?;
    if instance.core != "Velocity" {
        return Err("Only Velocity proxies can be linked from the app.".into());
    }
    let neighbors = proxy_neighbors(&app, &instance)?;
    let Some(text) = server_text(&app, &instance, "velocity.toml").await? else {
        return Err("Start the proxy once so it writes velocity.toml.".into());
    };
    let config = network::proxy::read_velocity(&text)?;
    let secret = proxy_secret(&app, &instance, &config.secret_file, false).await?;
    let mut backends = Vec::new();
    for one in neighbors {
        let port = backend_port(&one);
        let Ok(address) = backend_address(&app, &instance, &one) else { continue };
        let linked = config.servers.iter().any(|(_, listed)| same_backend(listed, &address, port));
        let state = backend_state(&app, &one, secret.as_deref()).await?;
        backends.push(ProxyBackend { id: one.id, name: one.name, core: one.core, port, address, linked, state });
    }
    let first = config
        .first
        .first()
        .and_then(|name| config.servers.iter().find(|(key, _)| key == name))
        .and_then(|(_, listed)| backends.iter().find(|one| same_backend(listed, &one.address, one.port)))
        .map(|one| one.id.clone())
        .unwrap_or_default();
    Ok(ProxyNetwork { modern: config.modern, first, proxy_port: backend_port(&instance), backends })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn link_proxy(app: AppHandle, id: String, servers: Vec<String>, first: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if instance.core != "Velocity" {
        return Err("Only Velocity proxies can be linked from the app.".into());
    }
    let neighbors = proxy_neighbors(&app, &instance)?;
    let Some(text) = server_text(&app, &instance, "velocity.toml").await? else {
        return Err("Start the proxy once so it writes velocity.toml.".into());
    };
    let config = network::proxy::read_velocity(&text)?;
    let secret = proxy_secret(&app, &instance, &config.secret_file, true).await?.unwrap_or_default();
    let proxy_port = backend_port(&instance);
    let mut notes = Vec::new();
    let mut entries: Vec<(String, String)> = Vec::new();
    let mut first_key = String::new();
    let everyone = load_instances(&app)?;
    let mut taken_ports: Vec<(String, u16)> = vec![(instance.remote_host.clone(), proxy_port)];
    for one in neighbors.iter().filter(|one| servers.contains(&one.id)) {
        let mut port = backend_port(one);
        if taken_ports.iter().any(|(host, used)| *host == one.remote_host && *used == port) {
            if is_far(one) {
                return Err(format!(
                    "{} uses port {port}, which the proxy or another linked server already has. Change one of the ports first.",
                    one.name
                ));
            }
            let mut next = next_free_port(&everyone, port.max(25565));
            while taken_ports.iter().any(|(host, used)| *host == one.remote_host && *used == next) || !port_free(next) {
                next = next_free_port(&everyone, next);
            }
            let props = server_text(&app, one, "server.properties").await?.unwrap_or_default();
            server_write_text(&app, one, "server.properties", &network::proxy::set_property(&props, "server-port", &next.to_string()))
                .await?;
            set_instance_port(&app, &one.id, next)?;
            notes.push(format!("{} used port {port}, which was taken, so it moved to {next}.", one.name));
            port = next;
        }
        taken_ports.push((one.remote_host.clone(), port));
        match backend_state(&app, one, Some(&secret)).await?.as_str() {
            "StartFirst" => {
                notes.push(format!("Start {} once, then link it again.", one.name));
                continue;
            }
            "Unsupported" => {
                notes.push(format!(
                    "{} can't take players from Velocity: it needs Paper or a fork of it, or Fabric with FabricProxy-Lite.",
                    one.name
                ));
                continue;
            }
            "NeedsMod" => {
                notes.push(format!("Add the FabricProxy-Lite mod to {}, then link it again.", one.name));
                continue;
            }
            _ => {}
        }
        if server::kinds::addon_word(&one.core) == "plugin" {
            let yaml = server_text(&app, one, "config/paper-global.yml").await?.unwrap_or_default();
            server_write_text(&app, one, "config/paper-global.yml", &network::proxy::paper_velocity(&yaml, true, &secret)).await?;
        } else {
            let toml = server_text(&app, one, "config/FabricProxy-Lite.toml").await?.unwrap_or_default();
            server_write_text(&app, one, "config/FabricProxy-Lite.toml", &network::proxy::fabric_proxy(&toml, &secret)?).await?;
        }
        let props = server_text(&app, one, "server.properties").await?.unwrap_or_default();
        server_write_text(&app, one, "server.properties", &network::proxy::set_property(&props, "online-mode", "false")).await?;
        let taken: Vec<String> = entries.iter().map(|(key, _)| key.clone()).collect();
        let key = network::proxy::server_key(&one.name, &taken);
        if one.id == first || first_key.is_empty() {
            first_key = key.clone();
        }
        let address = backend_address(&app, &instance, one)?;
        if !address.starts_with("127.0.0.1:") && !answers(&address).await {
            notes.push(format!(
                "{address} ({}) didn't answer from this PC. Open that port on the SSH server's firewall and start the server.",
                one.name
            ));
        }
        entries.push((key, address));
    }
    if entries.is_empty() && !servers.is_empty() {
        return Err(notes.first().cloned().unwrap_or_else(|| "Choose at least one server to link.".into()));
    }
    for one in neighbors.iter().filter(|one| !servers.contains(&one.id)) {
        let port = backend_port(one);
        let Ok(address) = backend_address(&app, &instance, one) else { continue };
        if !config.servers.iter().any(|(_, listed)| same_backend(listed, &address, port)) {
            continue;
        }
        if server::kinds::addon_word(&one.core) == "plugin" {
            if let Some(yaml) = server_text(&app, one, "config/paper-global.yml").await? {
                server_write_text(&app, one, "config/paper-global.yml", &network::proxy::paper_velocity(&yaml, false, "")).await?;
            }
        }
        if let Some(props) = server_text(&app, one, "server.properties").await? {
            server_write_text(&app, one, "server.properties", &network::proxy::set_property(&props, "online-mode", "true")).await?;
        }
    }
    server_write_text(&app, &instance, "velocity.toml", &network::proxy::write_velocity(&text, &entries, &first_key)?).await?;
    record_audit(
        &app,
        &id,
        "Server",
        "Link servers to the proxy",
        &entries.iter().map(|(key, address)| format!("{key}={address}")).collect::<Vec<_>>().join(", "),
    );
    notes.push("Restart the proxy and the linked servers to apply.".into());
    Ok(notes)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn lan_ip() -> String {
    lan_address()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn playit_state(app: AppHandle) -> network::playit::Status {
    network::playit::status(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn playit_claim(app: AppHandle) -> Result<String, String> {
    network::playit::begin_claim(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn playit_expose(app: AppHandle, id: String) -> Result<network::playit::Status, String> {
    network::playit::expose(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn playit_unexpose(app: AppHandle, id: String) -> Result<network::playit::Status, String> {
    network::playit::unexpose(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn playit_forget(app: AppHandle) -> Result<network::playit::Status, String> {
    network::playit::forget(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn vps_tunnel_state(app: AppHandle, id: String) -> network::vps_tunnel::VpsTunnel {
    network::vps_tunnel::state(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn vps_tunnel_start(app: AppHandle, id: String, host: String, port: u16) -> Result<network::vps_tunnel::VpsTunnel, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() || !instance.panel_host.is_empty() {
        return Err("A VPS tunnel is for servers on this PC. An SSH or panel server already has its own address.".into());
    }
    network::vps_tunnel::start(&app, &id, &host, port, instance.port)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn vps_tunnel_stop(app: AppHandle, id: String, forget: bool) -> Result<network::vps_tunnel::VpsTunnel, String> {
    if forget {
        network::vps_tunnel::forget(&app, &id)?;
    } else {
        network::vps_tunnel::stop(&id);
    }
    Ok(network::vps_tunnel::state(&app, &id))
}

fn port_free(port: u16) -> bool {
    std::net::TcpListener::bind(("0.0.0.0", port)).is_ok()
}

fn set_instance_port(app: &AppHandle, id: &str, port: u16) -> Result<(), String> {
    let mut all = load_instances(app)?;
    if let Some(one) = all.iter_mut().find(|one| one.id == id) {
        one.port = port;
        save_instances(app, &all)?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn public_address() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent(app::net::USER_AGENT)
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|error| error.to_string())?;
    let text = client
        .get("https://api.ipify.org")
        .send()
        .await
        .map_err(|_| "Could not look up the public address. Check the internet connection.".to_string())?
        .text()
        .await
        .map_err(|_| "Could not look up the public address. Check the internet connection.".to_string())?;
    let text = text.trim();
    text.parse::<std::net::IpAddr>().map(|ip| ip.to_string()).map_err(|_| "The lookup did not return an address.".to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn relay_state() -> network::names::RelayState {
    network::names::state()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn names_refresh(app: AppHandle) {
    network::names::refresh(&app);
}
