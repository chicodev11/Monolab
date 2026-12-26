use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_server_ping(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<PingSnapshot, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        let running = state.remote_running.locked().contains_key(&id);
        if !running {
            return Err("Player counts are only available for running servers.".into());
        }
        let host = remote::load_hosts(&app)?.into_iter().find(|one| one.id == instance.remote_host).ok_or("SSH connection not found.")?;
        return server::ping::query_at(&host.address, port_from_properties(&instance));
    }
    if !state.processes.locked().contains_key(&id) {
        return Err("Player counts are only available for servers started by the app.".into());
    }
    query_server_ping(port_from_properties(&instance))
}

pub(crate) fn read_player_file(path: PathBuf, source: &str) -> Vec<PlayerEntry> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    players_from_json(&text, source)
}

pub(crate) fn players_from_json(text: &str, source: &str) -> Vec<PlayerEntry> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let object = item.as_object()?;
            let name = object.get("name").or_else(|| object.get("Name"))?.as_str()?.to_string();
            let uuid = object.get("uuid").or_else(|| object.get("UUID")).and_then(|value| value.as_str()).unwrap_or("—").to_string();
            Some(PlayerEntry {
                name,
                uuid,
                whitelisted: source == "whitelist",
                operator: source == "ops",
                banned: source == "banned",
                source: source.into(),
            })
        })
        .collect()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_lists_dir(instance: &ServerInstance) -> PathBuf {
    let folder = Path::new(&instance.path);
    if addons::pumpkin::is_pumpkin(&instance.core) {
        addons::pumpkin::player_lists_dir(folder)
    } else {
        folder.to_path_buf()
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_players(app: AppHandle, id: String) -> Result<Vec<PlayerEntry>, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if is_far(&instance) {
            let base = if addons::pumpkin::is_pumpkin(&instance.core) { "data/" } else { "" };
            let mut by_uuid: HashMap<String, PlayerEntry> = HashMap::new();
            for (file, source) in
                [("usercache.json", "known"), ("whitelist.json", "whitelist"), ("ops.json", "ops"), ("banned-players.json", "banned")]
            {
                let text = far_read(&app, &instance, &format!("{base}{file}")).await.unwrap_or_default();
                for player in players_from_json(&text, source) {
                    let entry = by_uuid.entry(player.uuid.clone()).or_insert(player.clone());
                    entry.whitelisted |= player.whitelisted;
                    entry.operator |= player.operator;
                    entry.banned |= player.banned;
                    if entry.name.is_empty() {
                        entry.name = player.name;
                    }
                }
            }
            let mut players: Vec<_> = by_uuid.into_values().collect();
            players.sort_by_key(|one| one.name.to_lowercase());
            return Ok(players);
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let folder = player_lists_dir(&instance);
    let folder = folder.as_path();
    let mut by_uuid: HashMap<String, PlayerEntry> = HashMap::new();
    for (file, source) in
        [("usercache.json", "known"), ("whitelist.json", "whitelist"), ("ops.json", "ops"), ("banned-players.json", "banned")]
    {
        for player in read_player_file(folder.join(file), source) {
            let entry = by_uuid.entry(player.uuid.clone()).or_insert(player.clone());
            entry.whitelisted |= player.whitelisted;
            entry.operator |= player.operator;
            entry.banned |= player.banned;
            if entry.name.is_empty() {
                entry.name = player.name;
            }
        }
    }
    let mut players: Vec<_> = by_uuid.into_values().collect();
    players.sort_by_key(|a| a.name.to_lowercase());
    Ok(players)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_player_activity(app: AppHandle, id: String) -> Result<Vec<PlayerActivityEntry>, String> {
    let instance = instance_by_id(&app, &id)?;
    let (text, last_seen_at) = if is_far(&instance) {
        let seen =
            far_log_files(&app, &instance).await.into_iter().find(|one| one.name == "latest.log").map(|one| one.modified_at).unwrap_or(0);
        (far_read_log(&app, &instance, "latest.log", 20_000).await.unwrap_or_default(), seen)
    } else {
        let log = Path::new(&instance.path).join("logs").join("latest.log");
        let seen = fs::metadata(&log)
            .ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|time| time.as_secs())
            .unwrap_or(0);
        (fs::read_to_string(log).unwrap_or_default(), seen)
    };
    let mut sessions: HashMap<String, u32> = HashMap::new();
    {
        for line in text.lines() {
            let Some(prefix) = line.split(" joined the game").next() else {
                continue;
            };
            if !line.contains(" joined the game") {
                continue;
            }
            let name = prefix.rsplit("]: ").next().unwrap_or_default().trim();
            if !name.is_empty() && !name.contains(' ') {
                *sessions.entry(name.into()).or_default() += 1;
            }
        }
    }
    let mut activity =
        sessions.into_iter().map(|(name, sessions)| PlayerActivityEntry { name, sessions, last_seen_at }).collect::<Vec<_>>();
    activity.sort_by(|left, right| right.sessions.cmp(&left.sessions).then_with(|| left.name.cmp(&right.name)));
    Ok(activity)
}

pub(crate) fn update_player_list(
    folder: &Path,
    file_name: &str,
    name: &str,
    uuid: &str,
    action: &str,
    ban: &server::conduct::Ban,
) -> Result<bool, String> {
    if uuid == "—" || uuid.trim().is_empty() {
        return Err("This player's UUID was not found, so offline permissions cannot be changed.".into());
    }
    let path = folder.join(file_name);
    let before = fs::read_to_string(&path).unwrap_or_default();
    let (text, added) = player_list_edit(&before, name, uuid, action, ban)?;
    fs::write(path, text).map_err(|error| error.to_string())?;
    Ok(added)
}

pub(crate) async fn toggle_player_access_remote(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    input: &PlayerAccessInput,
) -> Result<PlayerAccessResult, String> {
    let name = input.name.trim();
    let running = if instance.panel_host.is_empty() {
        state.remote_running.locked().contains_key(&input.id)
    } else {
        state.panel_live.locked().get(&input.id).is_some_and(|one| one.stats.state == "running")
    };
    let send = async |line: String, what: &str| -> Result<(), String> {
        let line = server::launch::console_line(&line)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(app, instance)?;
            api.command(&target, &line).await?;
        } else {
            remote::send_line(app, &instance.remote_host, &input.id, &line, session_of(state, &input.id)).await?;
        }
        record_audit(app, &input.id, "Player", what, &line);
        Ok(())
    };
    if input.action == "kick" {
        if name.is_empty() {
            return Err("A player name is required to kick.".into());
        }
        if !running {
            return Err("Players can only be kicked while the server is running.".into());
        }
        send(format!("kick {name}"), "Kick (SSH)").await?;
        return Ok(PlayerAccessResult { via_console: true, added: false, failed: Vec::new() });
    }
    let (file_name, add_command, remove_command) = match input.action.as_str() {
        "whitelist" => ("whitelist.json", "whitelist add", "whitelist remove"),
        "operator" => ("ops.json", "op", "deop"),
        "ban" => ("banned-players.json", "ban", "pardon"),
        _ => return Err("Unsupported player permission action.".into()),
    };
    let relative = if addons::pumpkin::is_pumpkin(&instance.core) { format!("data/{file_name}") } else { file_name.to_string() };
    let text = far_read(app, instance, &relative).await.unwrap_or_default();
    let entries = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let present = entries.iter().any(|entry| {
        let uuid = entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str());
        (!input.uuid.trim().is_empty() && uuid == Some(input.uuid.as_str()))
            || (input.uuid.trim().is_empty()
                && !name.is_empty()
                && entry.get("name").and_then(|value| value.as_str()).is_some_and(|found| found.eq_ignore_ascii_case(name)))
    });
    if input.want == Some(present) {
        return Ok(PlayerAccessResult { via_console: running, added: present, failed: Vec::new() });
    }
    if running {
        if name.is_empty() {
            return Err("A player name is required while the server is running.".into());
        }
        let verb = if present { remove_command } else { add_command };
        let why = if verb == "ban" { server::conduct::reason_after(&input.reason) } else { String::new() };
        send(format!("{verb} {name}{why}"), "Change permissions (SSH)").await?;
        return Ok(PlayerAccessResult { via_console: true, added: !present, failed: Vec::new() });
    }
    let mut uuid = input.uuid.clone();
    if uuid.trim().is_empty() || uuid == "—" {
        if name.is_empty() {
            return Err("A player name is required.".into());
        }
        let cache = mojang_cache_dir(app)?;
        let looked = off_runtime(|| server::mojang::lookup_by_name(&cache, name))
            .map_err(|error| format!("No UUID found for {name}. Make sure it is a real account name. ({error})"))?;
        uuid = looked.uuid;
    }
    let (next, added) = player_list_edit(&text, name, &uuid, &input.action, &server::conduct::Ban::of(input))?;
    far_write(app, instance, &relative, &next).await?;
    record_audit(app, &input.id, "Player", "Change permissions (SSH)", &format!("{file_name} — {name}"));
    Ok(PlayerAccessResult { via_console: false, added, failed: Vec::new() })
}

pub(crate) fn player_list_edit(
    before: &str,
    name: &str,
    uuid: &str,
    action: &str,
    ban: &server::conduct::Ban,
) -> Result<(String, bool), String> {
    let mut entries =
        serde_json::from_str::<serde_json::Value>(before).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let position =
        entries.iter().position(|entry| entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str()) == Some(uuid));
    if let Some(index) = position {
        entries.remove(index);
    } else {
        let entry = match action {
            "operator" => {
                serde_json::json!({ "uuid": uuid, "name": name, "level": 4, "bypassesPlayerLimit": false })
            }
            "ban" => {
                let reason = if ban.reason.is_empty() { "Banned by Monolab" } else { &ban.reason };
                let created = server::conduct::list_time(unix_now());
                serde_json::json!({ "uuid": uuid, "name": name, "created": created, "source": "Monolab", "expires": server::conduct::until_text(ban.until), "reason": reason })
            }
            _ => serde_json::json!({ "uuid": uuid, "name": name }),
        };
        entries.push(entry);
    }
    let text = serde_json::to_string_pretty(&entries).map_err(|error| error.to_string())?;
    Ok((format!("{text}\n"), position.is_none()))
}

pub(crate) fn player_named_in_list(folder: &Path, file_name: &str, name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    fs::read_to_string(folder.join(file_name))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .any(|entry| entry.get("name").and_then(|value| value.as_str()).is_some_and(|found| found.eq_ignore_ascii_case(name)))
}

pub(crate) fn player_in_list(folder: &Path, file_name: &str, uuid: &str) -> bool {
    fs::read_to_string(folder.join(file_name))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .any(|entry| entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str()) == Some(uuid))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn toggle_player_access(
    app: AppHandle,
    state: State<'_, AppState>,
    input: PlayerAccessInput,
) -> Result<PlayerAccessResult, String> {
    let mut result = toggle_one(&app, &state, &input).await?;
    if input.action == "ban" {
        server::conduct::note_ban(&app, &input, result.added);
    }
    let Some(file_name) = server::shared_lists::file_of(&input.action) else { return Ok(result) };
    let lists = server::shared_lists::load(&app);
    let group = lists.group(&input.action);
    if !group.contains(&input.id) {
        return Ok(result);
    }
    let name = input.name.trim();
    for other in group.iter().filter(|one| **one != input.id) {
        let Ok(target) = instance_by_id(&app, other) else { continue };
        let text = if is_far(&target) {
            let relative = if addons::pumpkin::is_pumpkin(&target.core) { format!("data/{file_name}") } else { file_name.to_string() };
            far_read(&app, &target, &relative).await.unwrap_or_default()
        } else {
            fs::read_to_string(player_lists_dir(&target).join(file_name)).unwrap_or_default()
        };
        if server::shared_lists::has_player(&text, name, &input.uuid) == result.added {
            continue;
        }
        let one = PlayerAccessInput { id: other.clone(), ..input.clone() };
        match toggle_one(&app, &state, &one).await {
            Ok(done) if input.action == "ban" => server::conduct::note_ban(&app, &one, done.added),
            Ok(_) => {}
            Err(_) => result.failed.push(target.name.clone()),
        }
    }
    Ok(result)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn shared_lists(app: AppHandle) -> server::shared_lists::SharedLists {
    server::shared_lists::load(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_shared_list(app: AppHandle, kind: String, ids: Vec<String>) -> Result<server::shared_lists::SharedLists, String> {
    server::shared_lists::set(&app, &kind, ids)
}

pub(crate) async fn toggle_one(app: &AppHandle, state: &AppState, input: &PlayerAccessInput) -> Result<PlayerAccessResult, String> {
    let app = app.clone();
    let instance = instance_by_id(&app, &input.id)?;
    if is_far(&instance) {
        return toggle_player_access_remote(&app, state, &instance, input).await;
    }
    let folder = player_lists_dir(&instance);
    let folder = folder.as_path();
    let name = input.name.trim();

    if input.action == "kick" {
        if name.is_empty() {
            return Err("A player name is required to kick.".into());
        }
        if !send_process_command(state, &input.id, &format!("kick {name}"))? {
            return Err("Players can only be kicked while the server is running.".into());
        }
        record_audit(&app, &input.id, "Player", "Export", name);
        return Ok(PlayerAccessResult { via_console: true, added: false, failed: Vec::new() });
    }

    let (file_name, add_command, remove_command) = match input.action.as_str() {
        "whitelist" => ("whitelist.json", "whitelist add", "whitelist remove"),
        "operator" => ("ops.json", "op", "deop"),
        "ban" => ("banned-players.json", "ban", "pardon"),
        _ => return Err("Unsupported player permission action.".into()),
    };
    let present =
        player_in_list(folder, file_name, &input.uuid) || (input.uuid.trim().is_empty() && player_named_in_list(folder, file_name, name));
    let running = state.processes.locked().contains_key(&input.id);

    if input.want == Some(present) {
        return Ok(PlayerAccessResult { via_console: running, added: present, failed: Vec::new() });
    }
    if running {
        if name.is_empty() {
            return Err("A player name is required while the server is running.".into());
        }
        let verb = if present { remove_command } else { add_command };
        let why = if verb == "ban" { server::conduct::reason_after(&input.reason) } else { String::new() };
        if !send_process_command(state, &input.id, &format!("{verb} {name}{why}"))? {
            return Err("Could not send the command to the server console.".into());
        }
        record_audit(&app, &input.id, "Player", "Role change", &format!("{verb} {name}"));
        return Ok(PlayerAccessResult { via_console: true, added: !present, failed: Vec::new() });
    }

    let mut uuid = input.uuid.clone();
    if uuid.trim().is_empty() || uuid == "—" {
        if name.is_empty() {
            return Err("A player name is required.".into());
        }
        let cache = mojang_cache_dir(&app)?;
        let looked = off_runtime(|| server::mojang::lookup_by_name(&cache, name))
            .map_err(|error| format!("No UUID found for {name}. Make sure it is a real account name. ({error})"))?;
        uuid = looked.uuid;
    }
    let added = update_player_list(folder, file_name, name, &uuid, &input.action, &server::conduct::Ban::of(input))?;
    record_audit(&app, &input.id, "Player", "Role change", &format!("{file_name} · {}", if added { "Add" } else { "Remove" }));
    Ok(PlayerAccessResult { via_console: false, added, failed: Vec::new() })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_info(app: AppHandle, id: String, uuid: String, name: String) -> Result<server::player_info::PlayerInfo, String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = uuid.trim().to_ascii_lowercase();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    let name = name.trim().to_string();
    let name = if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') { name } else { String::new() };
    let mut info = if is_far(&instance) {
        far_player_info(&app, &instance, &uuid).await
    } else {
        let root = PathBuf::from(&instance.path);
        let level = level_name_of(&instance);
        let (uuid, name) = (uuid.clone(), name.clone());
        off_runtime(move || local_player_info(&root, &level, &uuid, &name))
    };
    let log = if is_far(&instance) {
        far_read_log(&app, &instance, "latest.log", 20_000).await.unwrap_or_default()
    } else {
        fs::read_to_string(Path::new(&instance.path).join("logs").join("latest.log")).unwrap_or_default()
    };
    let history_path = format!("{}/players/{uuid}.json", remote_addon_data_dir(&instance));
    info.history = if is_far(&instance) {
        far_read_bytes(&app, &instance, &history_path, 4 * 1024 * 1024)
            .await
            .ok()
            .and_then(|bytes| server::player_info::read_history(&String::from_utf8_lossy(&bytes)))
    } else {
        fs::read_to_string(Path::new(&instance.path).join(&history_path)).ok().and_then(|text| server::player_info::read_history(&text))
    };
    if !name.is_empty() {
        let (sessions, chats, commands) = server::player_info::read_log(&log, &name);
        info.sessions = sessions;
        info.chats = chats;
        info.commands = commands;
    }
    info.uuid = uuid;
    Ok(info)
}

pub(crate) fn local_player_info(root: &Path, level: &str, uuid: &str, name: &str) -> server::player_info::PlayerInfo {
    let mut info = server::player_info::PlayerInfo::default();
    let mut add = |path: &Path, kind: &str| {
        let Ok(meta) = fs::metadata(path) else { return };
        let modified_at = meta.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |time| time.as_secs());
        let relative = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        info.last_saved_at = info.last_saved_at.max(modified_at);
        info.files.push(server::player_info::PlayerDataFile { path: relative, kind: kind.into(), size: meta.len(), modified_at });
    };
    for file in [format!("{uuid}.dat"), format!("{uuid}.dat_old")] {
        if let Some(path) = player_file(root, level, "data", &file) {
            add(&path, "data");
        }
    }
    if let Some(path) = player_file(root, level, "stats", &format!("{uuid}.json")) {
        add(&path, "stats");
        let (play, stats) = server::player_info::read_stats(&fs::read_to_string(&path).unwrap_or_default());
        info.play_seconds = play;
        info.stats = stats;
    }
    if let Some(path) = player_file(root, level, "advancements", &format!("{uuid}.json")) {
        add(&path, "advancements");
        info.advancements = server::player_info::read_advancements(&fs::read_to_string(&path).unwrap_or_default());
    }
    let mut seen = 0;
    let mut found = Vec::new();
    fn look(dir: &Path, depth: u32, uuid: &str, name: &str, seen: &mut u32, found: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            *seen += 1;
            if *seen > 20_000 || found.len() >= 50 {
                return;
            }
            let path = entry.path();
            if path.is_dir() {
                if depth < 3 {
                    look(&path, depth + 1, uuid, name, seen, found);
                }
            } else if server::player_info::names_player(&entry.file_name().to_string_lossy(), uuid, name) {
                found.push(path);
            }
        }
    }
    look(&root.join("plugins"), 0, uuid, name, &mut seen, &mut found);
    for path in found {
        let plugin = path
            .strip_prefix(root.join("plugins"))
            .ok()
            .and_then(|rest| rest.components().next())
            .map(|one| one.as_os_str().to_string_lossy().to_string())
            .unwrap_or_default();
        add(&path, &plugin);
    }
    info
}

pub(crate) async fn far_player_info(app: &AppHandle, instance: &ServerInstance, uuid: &str) -> server::player_info::PlayerInfo {
    let mut info = server::player_info::PlayerInfo::default();
    let level = far_level_name(app, instance).await;
    for (modern, old, kind) in [
        ("players/data", "playerdata", "data"),
        ("players/stats", "stats", "stats"),
        ("players/advancements", "advancements", "advancements"),
    ] {
        let file = if kind == "data" { format!("{uuid}.dat") } else { format!("{uuid}.json") };
        for folder in [modern, old] {
            let path = format!("{level}/{folder}/{file}");
            let Ok(bytes) = far_read_bytes(app, instance, &path, 8 * 1024 * 1024).await else { continue };
            let text = String::from_utf8_lossy(&bytes);
            match kind {
                "stats" => {
                    let (play, stats) = server::player_info::read_stats(&text);
                    info.play_seconds = play;
                    info.stats = stats;
                }
                "advancements" => info.advancements = server::player_info::read_advancements(&text),
                _ => {}
            }
            info.files.push(server::player_info::PlayerDataFile { path, kind: kind.into(), size: bytes.len() as u64, modified_at: 0 });
            break;
        }
    }
    info
}

pub(crate) async fn far_level_name(app: &AppHandle, instance: &ServerInstance) -> String {
    far_read(app, instance, "server.properties")
        .await
        .ok()
        .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
        .unwrap_or_else(|| "world".into())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_advancements(app: AppHandle, id: String) -> Result<Vec<world::advancements::GameAdvancement>, String> {
    let instance = instance_by_id(&app, &id)?;
    let world = (!is_far(&instance)).then(|| Path::new(&instance.path).join(level_name_of(&instance)));
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        world::advancements::list(&app, &version, world.as_deref())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_ranks(app: AppHandle, id: String) -> Result<Vec<server::player_info::PlayerRank>, String> {
    const MOST_HERE: usize = 2_000;
    const MOST_FAR: usize = 60;
    let instance = instance_by_id(&app, &id)?;
    let mut ranks: HashMap<String, server::player_info::PlayerRank> = HashMap::new();
    if is_far(&instance) {
        let level = far_level_name(&app, &instance).await;
        for folder in ["players/stats", "stats"] {
            let dir = format!("{level}/{folder}");
            let mut files = far_list(&app, &instance, &dir).await.unwrap_or_default();
            files.sort_by_key(|one| std::cmp::Reverse(one.modified_at));
            for one in files.into_iter().take(MOST_FAR) {
                let Some(uuid) = server::player_info::uuid_of_file(&one.name).filter(|uuid| !ranks.contains_key(uuid)) else { continue };
                let Ok(bytes) = far_read_bytes(&app, &instance, &format!("{dir}/{}", one.name), 8 * 1024 * 1024).await else { continue };
                if let Some(rank) = server::player_info::rank_of(&uuid, &String::from_utf8_lossy(&bytes)) {
                    ranks.insert(uuid, rank);
                }
            }
        }
    } else {
        let world = Path::new(&instance.path).join(level_name_of(&instance));
        ranks = off_runtime(move || {
            let mut ranks = HashMap::new();
            for folder in ["players/stats", "stats"] {
                for entry in fs::read_dir(world.join(folder)).into_iter().flatten().flatten().take(MOST_HERE) {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let Some(uuid) = server::player_info::uuid_of_file(&name).filter(|uuid| !ranks.contains_key(uuid)) else { continue };
                    let text = fs::read_to_string(entry.path()).unwrap_or_default();
                    if let Some(rank) = server::player_info::rank_of(&uuid, &text) {
                        ranks.insert(uuid, rank);
                    }
                }
            }
            ranks
        });
    }
    Ok(ranks.into_values().collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn edit_player_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    uuid: String,
    ender: bool,
    slot: i32,
    count: i32,
) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = uuid.trim().to_string();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    change_player_file(&app, &state, &instance, &uuid, server::player_saves::PlayerFile::Data, |raw| {
        world::nbt::edit_player_item(raw, ender, slot as i64, count as i64)
    })
    .await?;
    record_audit(&app, &id, "Player", "Edit saved item", &format!("{uuid} slot {slot} count {count}"));
    Ok(())
}

pub(crate) fn mojang_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("mojang-cache");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn lookup_mojang_profile(app: AppHandle, name: String) -> Result<server::mojang::MojangProfile, String> {
    off_runtime(|| server::mojang::lookup_by_name(&mojang_cache_dir(&app)?, &name))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_player_heads(app: AppHandle, uuids: Vec<String>) -> Result<HashMap<String, String>, String> {
    off_runtime(|| {
        let cache = mojang_cache_dir(&app)?;
        let mut heads = HashMap::new();
        for uuid in uuids.into_iter().take(60) {
            if let Some(profile) = server::mojang::head_for_uuid(&cache, &uuid) {
                if !profile.head.is_empty() {
                    heads.insert(uuid, profile.head);
                }
            }
        }
        Ok(heads)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_heads_by_name(app: AppHandle, names: Vec<String>) -> Result<HashMap<String, String>, String> {
    off_runtime(|| {
        let cache = mojang_cache_dir(&app)?;
        let mut heads = HashMap::new();
        for name in names.into_iter().take(40) {
            if let Ok(profile) = server::mojang::lookup_by_name(&cache, &name) {
                if !profile.head.is_empty() {
                    heads.insert(name, profile.head);
                }
            }
        }
        Ok(heads)
    })
}
