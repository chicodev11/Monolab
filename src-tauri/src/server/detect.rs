use crate::*;

pub(crate) fn guess_java(command: &str) -> (String, Option<String>) {
    let flat = command.replace('\\', "/");
    let low = flat.to_lowercase();

    if low.contains("net.minecraft.client.main.main") || low.contains("--assetsdir") || low.contains("--gamedir") {
        return ("Minecraft game".into(), Some("Not a server".into()));
    }

    if low.contains("pumpkin.exe") {
        let folder = flat
            .split('"')
            .find(|piece| piece.to_lowercase().ends_with("pumpkin.exe"))
            .and_then(|piece| piece.rsplit_once('/').map(|(dir, _)| dir.to_string()))
            .and_then(|dir| dir.rsplit('/').next().map(str::to_owned));
        return ("Pumpkin server".into(), folder);
    }

    let jar_path = flat
        .split(|letter: char| letter.is_whitespace() || letter == '"')
        .rfind(|piece| piece.to_lowercase().ends_with(".jar"))
        .map(|one| one.to_string());
    let jar = jar_path.as_deref().map(|path| path.rsplit('/').next().unwrap_or(path).to_string());

    let name = jar.clone().unwrap_or_default().to_lowercase();
    let core = [
        ("folia", "Folia"),
        ("purpur", "Purpur"),
        ("leaf", "Leaf"),
        ("pufferfish", "Pufferfish"),
        ("paper", "Paper"),
        ("spigot", "Spigot"),
        ("craftbukkit", "CraftBukkit"),
        ("neoforge", "NeoForge"),
        ("fabric", "Fabric"),
        ("quilt", "Quilt"),
        ("forge", "Forge"),
        ("velocity", "Velocity"),
        ("waterfall", "Waterfall"),
        ("bungeecord", "BungeeCord"),
        ("minecraft_server", "Vanilla"),
    ]
    .into_iter()
    .find(|(key, _)| name.contains(key))
    .map(|(_, shown)| shown);

    let version = name
        .split(|letter: char| !letter.is_ascii_digit() && letter != '.')
        .map(|piece| piece.trim_matches('.'))
        .find(|piece| piece.contains('.') && piece.starts_with(|one: char| one.is_ascii_digit()))
        .map(|piece| piece.to_string());

    let folder = jar_path.as_deref().filter(|path| path.contains('/')).and_then(|path| path.rsplit('/').nth(1)).map(|one| one.to_string());

    let why: Vec<String> = folder.into_iter().chain(jar.clone()).collect();
    let why = (!why.is_empty()).then(|| why.join(" · "));

    if let Some(core) = core {
        return match version {
            Some(version) => (format!("{core} {version} server"), why),
            None => (format!("{core} server"), why),
        };
    }
    if low.contains("nogui") || name == "server.jar" {
        return ("Minecraft server".into(), why);
    }
    ("Other Java program".into(), why)
}

pub(crate) fn installed_args_file(folder: &Path) -> Option<String> {
    let mine = if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" };
    let exists = |relative: &str| folder.join(relative).is_file();
    for runner in ["run.bat", "run.sh"] {
        let Ok(text) = fs::read_to_string(folder.join(runner)) else {
            continue;
        };
        for token in text.split_whitespace().filter_map(|token| token.strip_prefix('@')) {
            let token = token.trim_matches(|c| c == '"' || c == '\'');
            for suffix in ["win_args.txt", "unix_args.txt"] {
                if let Some(stem) = token.strip_suffix(suffix) {
                    let wanted = format!("{stem}{mine}");
                    if exists(&wanted) {
                        return Some(wanted);
                    }
                }
            }
        }
    }
    let mut found: Vec<(Vec<u64>, String)> = Vec::new();
    for base in ["libraries/net/neoforged/neoforge", "libraries/net/neoforged/forge", "libraries/net/minecraftforge/forge"] {
        let Ok(entries) = fs::read_dir(folder.join(base)) else {
            continue;
        };
        for entry in entries.flatten() {
            let version = entry.file_name().to_string_lossy().to_string();
            let relative = format!("{base}/{version}/{mine}");
            if exists(&relative) {
                found.push((version_key(&version), relative));
            }
        }
    }
    found.sort();
    found.pop().map(|(_, path)| path)
}

pub(crate) fn version_key(version: &str) -> Vec<u64> {
    version.split(|c: char| !c.is_ascii_digit()).filter(|part| !part.is_empty()).map(|part| part.parse().unwrap_or(0)).collect()
}

pub(crate) fn script_args_file(folder: &Path) -> Result<String, String> {
    installed_args_file(folder).ok_or_else(|| {
        "The args file (libraries/…/win_args.txt) for this installed server could not be found. The server folder may have moved or installation did not finish.".into()
    })
}

pub(crate) fn update_script_memory(
    path: &Path,
    memory_mib: u32,
    min_memory_mib: u32,
    jvm_args: &str,
    previous_jvm_args: &str,
) -> Result<(), String> {
    let previous_arguments = previous_jvm_args.split_whitespace().collect::<HashSet<_>>();
    let current = fs::read_to_string(path).unwrap_or_default();
    let mut lines = current
        .lines()
        .filter(|line| {
            let value = line.trim();
            !value.starts_with("-Xms") && !value.starts_with("-Xmx") && !previous_arguments.contains(value)
        })
        .map(str::to_owned)
        .collect::<Vec<_>>();
    lines.push(format!("-Xms{}M", sane_min_memory(min_memory_mib, memory_mib)));
    lines.push(format!("-Xmx{memory_mib}M"));
    for argument in server::launch::jvm_arguments(jvm_args)? {
        if !lines.contains(&argument) {
            lines.push(argument);
        }
    }
    fs::write(path, format!("{}\n", lines.join("\n"))).map_err(|error| format!("Could not save the memory settings: {error}"))
}

pub(crate) fn ensure_port_available(port: u16) -> Result<(), String> {
    TcpListener::bind(("0.0.0.0", port)).map(drop).map_err(|_| format!("Port conflict: port {port} is already in use by another program or server. Change Connection port under Server settings → General, or stop that server first."))
}

pub(crate) fn level_name_of(instance: &ServerInstance) -> String {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::level_name(Path::new(&instance.path));
    }
    fs::read_to_string(Path::new(&instance.path).join("server.properties"))
        .ok()
        .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
        .unwrap_or_else(|| "world".into())
}

pub(crate) fn port_from_properties(instance: &ServerInstance) -> u16 {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::port(Path::new(&instance.path)).unwrap_or(instance.port);
    }
    if instance.core == "Velocity" {
        let config = Path::new(&instance.path).join("velocity.toml");
        if let Some(port) = fs::read_to_string(config).ok().and_then(|text| {
            text.lines()
                .find_map(|line| line.trim().strip_prefix("bind ="))
                .and_then(|value| value.trim().trim_matches('"').rsplit_once(':').and_then(|(_, port)| port.parse::<u16>().ok()))
        }) {
            return port;
        }
    }
    if instance.core == "BungeeCord" {
        let config = Path::new(&instance.path).join("config.yml");
        if let Some(port) = fs::read_to_string(config).ok().and_then(|text| {
            text.lines()
                .find_map(|line| line.trim().strip_prefix("host:"))
                .and_then(|value| value.trim().trim_matches('"').rsplit_once(':').and_then(|(_, port)| port.parse::<u16>().ok()))
        }) {
            return port;
        }
    }
    let properties = Path::new(&instance.path).join("server.properties");
    fs::read_to_string(properties).ok().and_then(|text| port_in(&text)).unwrap_or(instance.port)
}

pub(crate) fn port_in(properties: &str) -> Option<u16> {
    properties.lines().find_map(|line| {
        let (key, value) = line.trim().split_once('=')?;
        (key.trim() == "server-port").then(|| value.trim().parse::<u16>().ok()).flatten()
    })
}

pub(crate) fn needs_args_file(instance: &ServerInstance) -> bool {
    let root = Path::new(&instance.path);
    let has_jar = instance.server_jar.as_ref().map(|jar| root.join(jar).is_file()).unwrap_or(false) || find_jar(root).is_some();
    (!has_jar || matches!(instance.core.as_str(), "Forge" | "NeoForge")) && installed_args_file(root).is_some()
}

pub(crate) fn detect_launch_mode(_core: &str, folder: &Path) -> String {
    if installed_args_file(folder).is_some() {
        "script".into()
    } else {
        default_launch_mode()
    }
}

pub(crate) fn remote_still_starting(state: &AppState, id: &str) -> bool {
    state.remote_starting.locked().get(id).is_some_and(|since| since.elapsed() < Duration::from_secs(600))
}

pub(crate) fn instance_view(mut instance: ServerInstance, state: &AppState) -> InstanceView {
    instance.port = backend_port(&instance);
    let applying = applying_changes(&instance.id);
    if !instance.panel_host.is_empty() {
        let live = state.panel_live.locked().get(&instance.id).cloned();
        let checking = live.is_none() && !state.panel_checked.locked().contains(&instance.id);
        let unreachable = live.is_none() && state.panel_unreachable.locked().contains(&instance.id);
        let now = live.as_ref().map(|one| one.stats.state.as_str()).unwrap_or("offline");
        let status = match now {
            "running" | "starting" => "running",
            "stopping" => "stopping",
            _ => "stopped",
        };
        return InstanceView {
            uptime_seconds: live.as_ref().filter(|one| one.stats.uptime_ms > 0.0).map(|one| (one.stats.uptime_ms / 1000.0) as u64),
            crash_reason: None,
            ready: now == "running",
            checking,
            unreachable,
            missing: false,
            applying,
            status: status.into(),
            instance,
        };
    }
    if !instance.remote_host.is_empty() {
        let live = state.remote_running.locked().get(&instance.id).cloned();
        let starting = remote_still_starting(state, &instance.id);
        let unreachable = live.is_none() && state.remote_unreachable.locked().contains(&instance.remote_host);
        let checking = live.is_none() && !state.remote_checked.locked().contains(&instance.remote_host);
        let applying = applying && live.is_none();
        return InstanceView {
            instance,
            status: if live.is_some() { "running".into() } else { "stopped".into() },
            uptime_seconds: None,
            crash_reason: live.as_ref().and_then(|one| {
                if one.ours {
                    None
                } else if one.session.is_empty() {
                    Some(format!("Running outside the app (pid {}) · console can't attach", one.pid))
                } else {
                    Some(format!("Running outside the app · took over session {}", one.session))
                }
            }),
            ready: live.is_some() && !starting,
            checking,
            unreachable,
            missing: false,
            applying,
        };
    }
    let process_map = state.processes.locked();
    if let Some(process) = process_map.get(&instance.id) {
        let uptime = process.started_at.elapsed().ok().map(|duration| duration.as_secs());
        let status = if process.stop_requested_at.is_some() { "stopping" } else { "running" };
        return InstanceView {
            instance,
            status: status.into(),
            uptime_seconds: uptime,
            crash_reason: None,
            ready: process.ready,
            checking: false,
            unreachable: false,
            missing: false,
            applying,
        };
    }
    drop(process_map);
    let missing = !Path::new(&instance.path).is_dir();
    let crashed = state.crashed.locked().get(&instance.id).cloned();
    if let Some(reason) = crashed {
        return InstanceView {
            instance,
            status: "crashed".into(),
            uptime_seconds: None,
            crash_reason: Some(reason),
            ready: false,
            checking: false,
            unreachable: false,
            missing,
            applying,
        };
    }
    InstanceView {
        instance,
        status: "stopped".into(),
        uptime_seconds: None,
        crash_reason: None,
        ready: false,
        checking: false,
        unreachable: false,
        missing,
        applying,
    }
}

pub(crate) fn resniff_unknown_cores(instances: &mut [ServerInstance]) -> bool {
    let mut changed = false;
    for instance in instances
        .iter_mut()
        .filter(|instance| instance.core == server::sniff::UNKNOWN && instance.remote_host.is_empty() && instance.panel_host.is_empty())
    {
        let folder = Path::new(&instance.path);
        let pumpkin = folder.join(server::cores::PUMPKIN_EXE);
        let jar =
            instance.server_jar.clone().map(PathBuf::from).or_else(|| if pumpkin.is_file() { Some(pumpkin) } else { find_jar(folder) });
        let found = server::sniff::sniff(folder, jar.as_deref());
        if found.core == server::sniff::UNKNOWN {
            continue;
        }
        instance.core = found.core;
        if instance.version == "Needs review" {
            if let Some(version) = found.version {
                instance.version = version;
            }
        }
        changed = true;
    }
    changed
}

pub(crate) fn archive_root_prefix(names: &[String]) -> Option<String> {
    let markers = ["server.properties", "server.jar", "eula.txt", "run.bat", "velocity.toml", "bungeecord.jar"];
    let is_marker = |name: &str| markers.iter().any(|marker| name.eq_ignore_ascii_case(marker));
    if names.iter().any(|name| is_marker(name)) {
        return None;
    }
    names.iter().find_map(|name| {
        let (prefix, rest) = name.split_once('/')?;
        is_marker(rest).then(|| format!("{prefix}/"))
    })
}

pub(crate) fn chosen_root(into: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(picked) = into.map(str::trim).filter(|one| !one.is_empty()) else {
        return Ok(None);
    };
    let path = PathBuf::from(picked);
    if !path.is_dir() {
        return Err("The folder to extract into was not found.".into());
    }
    path.canonicalize().map(plain_path).map(Some).map_err(|error| format!("Could not verify the folder to extract into: {error}"))
}

pub(crate) fn count_files(folder: &Path) -> usize {
    fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| {
                    let path = entry.path();
                    if path.is_dir() {
                        if path.file_name().is_some_and(|name| name == ".monolab-backups") {
                            0
                        } else {
                            count_files(&path)
                        }
                    } else {
                        1
                    }
                })
                .sum()
        })
        .unwrap_or(0)
}

pub(crate) fn copy_instance_folder(source: &Path, destination: &Path, tick: &mut dyn FnMut()) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        let target = destination.join(entry.file_name());
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name == ".monolab-backups") {
                continue;
            }
            copy_instance_folder(&path, &target, tick)?;
        } else if path.is_file() {
            fs::copy(&path, &target).map_err(|error| format!("Could not duplicate the server files: {error}"))?;
            tick();
        }
    }
    Ok(())
}
