use crate::*;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PanelProbe {
    pub(crate) servers: Vec<remote::panel::PanelServer>,
    pub(crate) kind: remote::panel::PanelKind,
    pub(crate) daemon: String,
    pub(crate) permissions: Vec<String>,
    pub(crate) username: String,
    pub(crate) admin: bool,
    pub(crate) account_key: bool,
}

pub(crate) fn drop_servers_of(app: &AppHandle, matches: impl Fn(&ServerInstance) -> bool) -> Result<Vec<String>, String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let gone: Vec<String> = instances.iter().filter(|one| matches(one)).map(|one| one.id.clone()).collect();
    if gone.is_empty() {
        return Ok(gone);
    }
    instances.retain(|one| !matches(one));
    save_instances(app, &instances)?;
    for id in &gone {
        record_audit(
            app,
            id,
            "Server",
            "Remove from list (connection deleted)",
            "Removed from the list because the connection was deleted. Files are untouched.",
        );
    }
    Ok(gone)
}

pub(crate) fn game_version_of(text: &str) -> String {
    text.trim().split(['-', '@', '+', ' ']).next().unwrap_or_default().to_string()
}

pub(crate) fn is_game_version(text: &str) -> bool {
    let text = text.trim();
    text.contains('.') && text.starts_with(|c: char| c.is_ascii_digit()) && text.chars().all(|c| c.is_ascii_digit() || c == '.')
}

pub(crate) async fn panel_new_instance(api: &remote::panel::Api, host_id: &str, row: &remote::panel::PanelServer) -> ServerInstance {
    let ident = row.identifier.clone();
    let daemon = api.daemon(&ident).await.unwrap_or_else(|_| api.kind().fallback_daemon().into());
    let target = remote::panel::Target { ident: ident.clone(), daemon: daemon.clone() };
    let (core, version, jar) = panel_detect(api, &target).await;
    ServerInstance {
        id: instance_id(),
        name: row.name.clone(),
        path: format!("panel:{ident}"),
        core,
        version,
        launch_mode: default_launch_mode(),
        server_jar: (!jar.is_empty()).then_some(jar),
        java_path: "java".into(),
        max_memory_mib: row.memory_limit_mib,
        min_memory_mib: row.memory_limit_mib,
        jvm_args: String::new(),
        port: row.port,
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
        linked: true,
        panel_host: host_id.to_string(),
        panel_server: ident,
        panel_daemon: daemon,
        named: false,
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    }
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PanelSync {
    pub added: u32,
    pub removed: u32,
    pub failed: Vec<String>,
}

pub(crate) async fn sync_panel_all(app: &AppHandle, state: &AppState) -> PanelSync {
    let mut out = PanelSync::default();
    let Ok(hosts) = remote::panel::load_hosts(app) else { return out };
    for host in hosts {
        let Ok(api) = remote::panel::api(app, &host.id) else { continue };
        if !api.has_account_key() {
            continue;
        }
        let listed = match api.my_servers().await {
            Ok(list) => list,
            Err(error) => {
                out.failed.push(format!("{}: {error}", host.name));
                continue;
            }
        };
        let wanted: Vec<&remote::panel::PanelServer> =
            listed.iter().filter(|one| host.role != remote::panel::PanelRole::Admin || one.owner).collect();
        let have: Vec<ServerInstance> =
            load_instances(app).unwrap_or_default().into_iter().filter(|one| one.panel_host == host.id).collect();
        let mut made = Vec::new();
        for row in &wanted {
            if have.iter().any(|one| one.panel_server == row.identifier) || host.hidden.contains(&row.identifier) {
                continue;
            }
            made.push(panel_new_instance(&api, &host.id, row).await);
        }
        let mut learned: Vec<(String, String, String, String)> = Vec::new();
        for one in have.iter().filter(|one| {
            one.core == server::sniff::UNKNOWN
                || if addons::pumpkin::is_pumpkin(&one.core) { one.version == "Needs review" } else { !is_game_version(&one.version) }
        }) {
            let (core, version, jar) = panel_detect(&api, &remote::panel_live::target_of(one)).await;
            if core != one.core || version != one.version {
                learned.push((one.id.clone(), core, version, jar));
            }
        }
        let gone: Vec<String> =
            have.iter().filter(|one| !wanted.iter().any(|row| row.identifier == one.panel_server)).map(|one| one.id.clone()).collect();
        if made.is_empty()
            && gone.is_empty()
            && learned.is_empty()
            && !have.iter().any(|one| wanted.iter().any(|row| row.identifier == one.panel_server && row.name != one.name))
        {
            continue;
        }
        let _store = lock_instance_store();
        let Ok(mut instances) = load_instances(app) else { continue };
        instances.retain(|one| !gone.contains(&one.id));
        for one in instances.iter_mut().filter(|one| one.panel_host == host.id) {
            if let Some(row) = wanted.iter().find(|row| row.identifier == one.panel_server) {
                if !row.name.is_empty() {
                    one.name = row.name.clone();
                }
            }
            if let Some((_, core, version, jar)) = learned.iter().find(|each| each.0 == one.id) {
                if core != server::sniff::UNKNOWN {
                    one.core = core.clone();
                }
                if is_game_version(version) || (addons::pumpkin::is_pumpkin(core) && version != "Needs review") {
                    one.version = version.clone();
                }
                if !jar.is_empty() {
                    one.server_jar = Some(jar.clone());
                }
            }
        }
        out.added += made.len() as u32;
        out.removed += gone.len() as u32;
        instances.extend(made);
        if save_instances(app, &instances).is_ok() {
            for id in &gone {
                record_audit(app, id, "Server", "Removed from list (gone from panel)", &host.name);
            }
        }
    }
    if out.added > 0 {
        state.panel_kick.notify_one();
    }
    out
}

pub(crate) fn drop_orphan_servers(app: &AppHandle) {
    let (Ok(ssh), Ok(panels)) = (remote::load_hosts(app), remote::panel::load_hosts(app)) else { return };
    let ssh: Vec<String> = ssh.into_iter().map(|one| one.id).collect();
    let panels: Vec<String> = panels.into_iter().map(|one| one.id).collect();
    let orphan = |one: &ServerInstance| {
        (!one.remote_host.is_empty() && !ssh.contains(&one.remote_host))
            || (!one.panel_host.is_empty() && !panels.contains(&one.panel_host))
            || (one.panel_host.is_empty() && one.remote_host.is_empty() && one.path.starts_with("panel:"))
    };
    let _ = drop_servers_of(app, orphan);
}

pub(crate) fn start_panel_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            drop_orphan_servers(&app);
            let state = app.state::<AppState>();
            sync_panel_all(&app, &state).await;
            tokio::time::sleep(Duration::from_secs(5 * 60)).await;
        }
    });
}

pub(crate) async fn panel_detect(api: &remote::panel::Api, target: &remote::panel::Target) -> (String, String, String) {
    let mut core = String::new();
    let mut version = String::new();
    let mut jar = String::new();
    if let Ok(startup) = api.startup(target).await {
        for one in &startup.variables {
            let env = one.env.to_ascii_uppercase();
            let value = one.value.trim();
            if env.contains("JAR") && value.ends_with(".jar") {
                jar = value.to_string();
            }
            if (env == "MINECRAFT_VERSION" || env == "MC_VERSION" || env == "VERSION")
                && !value.is_empty()
                && !value.eq_ignore_ascii_case("latest")
            {
                version = value.to_string();
            }
        }
    }
    if let Ok(rows) = api.list(target, "").await {
        let jars: Vec<&str> = rows.iter().filter(|one| !one.directory && one.name.ends_with(".jar")).map(|one| one.name.as_str()).collect();
        if jar.is_empty() {
            jar = jars.iter().find(|one| **one == "server.jar").or(jars.first()).map(|one| one.to_string()).unwrap_or_default();
        }
        core = jars.iter().chain(std::iter::once(&jar.as_str())).find_map(|one| server::sniff::core_in_name(one)).unwrap_or_default();
    }
    if core.is_empty() {
        if let Some(egg) = api.egg_name(&target.ident).await {
            core = server::sniff::core_in_name(&egg)
                .or_else(|| egg.to_lowercase().contains("vanilla").then(|| "Vanilla".to_string()))
                .unwrap_or_default();
        }
    }
    if core.is_empty() {
        if let Ok(rows) = api.list(target, "").await {
            if rows.iter().any(|one| one.directory && one.name == "plugins") {
                core = "Paper".into();
            }
        }
    }
    if version.is_empty() {
        if let Ok(text) = api.read_text(target, "version_history.json").await {
            if let Some(at) = text.find("(MC: ") {
                version = text[at + 5..].chars().take_while(|one| *one != ')').collect();
            }
        }
    }
    if version.is_empty() {
        if let Ok(rows) = api.list(target, "versions").await {
            if let Some(found) = rows
                .iter()
                .filter(|one| one.directory && is_game_version(&one.name))
                .map(|one| one.name.clone())
                .max_by_key(|one| one.split('.').map(|part| part.parse::<u32>().unwrap_or(0)).collect::<Vec<_>>())
            {
                version = found;
            }
        }
    }
    if version.is_empty() {
        if let Ok(bytes) = api.read_head(target, "logs/latest.log", 128 * 1024).await {
            let text = String::from_utf8_lossy(&bytes);
            if let Some(found) = text.lines().find_map(|line| {
                let lower = line.to_lowercase();
                if !(line.contains("(MC: ")
                    || lower.contains("running")
                    || lower.contains("server version")
                    || lower.contains("starting pumpkin"))
                {
                    return None;
                }
                let one = remote::version_in_log(line)?;
                let one = if addons::pumpkin::is_pumpkin(&core) { one } else { game_version_of(&one) };
                (addons::pumpkin::is_pumpkin(&core) || is_game_version(&one)).then_some(one)
            }) {
                version = found;
            }
        }
    }
    (
        if core.is_empty() { server::sniff::UNKNOWN.to_string() } else { core },
        if version.is_empty() { "Needs review".into() } else { version },
        jar,
    )
}
