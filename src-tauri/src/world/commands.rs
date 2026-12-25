use crate::app::locks::LockExt;
use crate::*;

fn directory_size(path: &Path) -> u64 {
    fs::read_dir(path)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| {
            let path = entry.path();
            if path.is_dir() {
                directory_size(&path)
            } else {
                entry.metadata().map(|metadata| metadata.len()).unwrap_or(0)
            }
        })
        .sum()
}

fn world_entry(path: &Path, name: String, world: String, realm: &str, has_level_data: bool, inside_parent: bool) -> Option<WorldEntry> {
    let modified_at = fs::metadata(path).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(WorldEntry {
        name,
        size_mib: directory_size(path) as f64 / 1024.0 / 1024.0,
        modified_at,
        has_level_data,
        realm: realm.to_string(),
        world,
        inside_parent,
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_worlds(app: AppHandle, id: String) -> Result<Vec<WorldEntry>, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            return Ok(files::pfs::worlds(&api, &target)
                .await
                .into_iter()
                .map(|(name, at)| {
                    let realm = if name.ends_with("_nether") {
                        "nether"
                    } else if name.ends_with("_the_end") {
                        "end"
                    } else {
                        "overworld"
                    };
                    WorldEntry {
                        size_mib: f64::NAN,
                        modified_at: at,
                        has_level_data: realm == "overworld",
                        realm: realm.into(),
                        world: name.clone(),
                        inside_parent: false,
                        name,
                    }
                })
                .collect());
        }
        if !instance.remote_host.is_empty() {
            return Ok(remote::worlds(&app, &instance.remote_host, &instance.path)
                .await
                .into_iter()
                .map(|one| WorldEntry {
                    size_mib: one.kib as f64 / 1024.0,
                    modified_at: one.at,
                    has_level_data: one.level,
                    realm: one.realm,
                    world: one.world,
                    inside_parent: one.inside,
                    name: one.name,
                })
                .collect());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let root = Path::new(&instance.path);
    let mut worlds = Vec::new();
    for entry in fs::read_dir(root).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !path.is_dir() {
            continue;
        }
        let has_level_data = path.join("level.dat").is_file();
        let sibling = matches!(name.as_str(), "world_nether" | "world_the_end");
        if !has_level_data && !sibling {
            continue;
        }
        let realm = if name.ends_with("_nether") {
            "nether"
        } else if name.ends_with("_the_end") {
            "end"
        } else {
            "overworld"
        };
        let owner = if sibling { name.trim_end_matches("_nether").trim_end_matches("_the_end").to_string() } else { name.clone() };
        if let Some(one) = world_entry(&path, name.clone(), owner, realm, has_level_data, false) {
            worlds.push(one);
        }
        if !has_level_data {
            continue;
        }
        for (realm, kind, label) in [(world::worldmap::Realm::Nether, "nether", "Nether"), (world::worldmap::Realm::End, "end", "End")] {
            let Some(region) = world::worldmap::region_dir(root, &name, realm) else {
                continue;
            };
            if !region.starts_with(&path) {
                continue;
            }
            let Some(dim) = region.parent() else { continue };
            if let Some(one) = world_entry(dim, format!("{name} ({label})"), name.clone(), kind, false, true) {
                worlds.push(one);
            }
        }
        for (key, dim) in world::worldmap::modded_dims(&path) {
            if let Some(one) = world_entry(&dim, format!("{name} ({key})"), name.clone(), &key, false, true) {
                worlds.push(one);
            }
        }
    }
    worlds.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(worlds)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn render_map_tile(
    app: AppHandle,
    id: String,
    realm: Option<String>,
    z: i32,
    tx: i32,
    ty: i32,
    night: Option<bool>,
) -> Result<String, String> {
    let (png, partial) = map_tile_png(app, id, realm, z, tx, ty, night.unwrap_or(false)).await?;
    use base64::Engine;
    let url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.as_slice()));
    Ok(if partial { format!("partial:{url}") } else { url })
}

async fn map_stamps(app: &AppHandle, instance: &ServerInstance, realm: &str) -> Option<RegionStamps> {
    let folder = map_tile_folder(instance, realm);
    let rows: Option<Vec<(String, u64, u64)>> = if is_far(instance) {
        far_list(app, instance, &folder)
            .await
            .ok()
            .map(|rows| rows.into_iter().map(|row| (row.name, row.modified_at, row.size_bytes)).collect())
    } else {
        fs::read_dir(&folder).ok().map(|entries| {
            entries
                .flatten()
                .map(|one| {
                    let meta = one.metadata().ok();
                    let at = meta
                        .as_ref()
                        .and_then(|meta| meta.modified().ok())
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|gap| gap.as_secs())
                        .unwrap_or(0);
                    (one.file_name().to_string_lossy().into_owned(), at, meta.map(|meta| meta.len()).unwrap_or(0))
                })
                .collect()
        })
    };
    rows.map(|rows| {
        rows.iter().filter_map(|(name, at, size)| world::worldmap::tile_coords(name).map(|spot| (spot, (*at, *size)))).collect()
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn map_changes(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    realm: Option<String>,
) -> Result<Vec<(i32, i32)>, String> {
    let instance = instance_by_id(&app, &id)?;
    let realm = world::worldmap::realm_key(realm.as_deref().unwrap_or("overworld"));
    let Some(fresh) = map_stamps(&app, &instance, &realm).await else {
        return Ok(Vec::new());
    };
    let index_key = (id.clone(), realm.clone());
    let old = state.map_index.locked().get(&index_key).cloned();
    let old = match old {
        Some(old) => old,
        None => {
            state.map_index.locked().insert(index_key, Arc::new(fresh));
            return Ok(Vec::new());
        }
    };
    let changed = changed_regions(&old, &fresh);
    if changed.is_empty() {
        return Ok(changed);
    }
    let night = format!("{realm}#night");
    state.map_cells.locked().retain(|key, _| key.0 != id || key.1 != realm || !changed.contains(&(key.2, key.3)));
    state.map_tiles.locked().retain(|key, _| {
        key.0 != id
            || (key.1 != realm && key.1 != night)
            || !changed.iter().any(|(rx, rz)| tile_touches_region(key.2, key.3, key.4, *rx, *rz))
    });
    state.map_index.locked().insert(index_key, Arc::new(fresh));
    Ok(changed)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn world_map_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    realm: Option<String>,
) -> Result<(i32, i32, i32, i32), String> {
    let instance = instance_by_id(&app, &id)?;
    let realm = world::worldmap::realm_key(realm.as_deref().unwrap_or("overworld"));
    let realm = realm.as_str();
    forget_chunk_stats(state.inner(), &id);
    let fresh = map_stamps(&app, &instance, realm).await;
    let index_key = (id.clone(), realm.to_string());
    let old = state.map_index.locked().get(&index_key).cloned();
    {
        let mut cells = state.map_cells.locked();
        cells.retain(|key, _| {
            if key.0 != id || key.1 != realm {
                return true;
            }
            match (&old, &fresh) {
                (Some(old), Some(fresh)) => old.get(&(key.2, key.3)) == fresh.get(&(key.2, key.3)),
                _ => false,
            }
        });
    }
    let changed = match (&old, &fresh) {
        (Some(old), Some(fresh)) => Some(changed_regions(old, fresh)),
        _ => None,
    };
    let night = format!("{realm}#night");
    state.map_tiles.locked().retain(|key, _| {
        if key.0 != id || (key.1 != realm && key.1 != night) {
            return true;
        }
        changed.as_ref().is_some_and(|changed| !changed.iter().any(|(rx, rz)| tile_touches_region(key.2, key.3, key.4, *rx, *rz)))
    });
    state.map_palettes.locked().remove(&id);
    {
        let mut index = state.map_index.locked();
        match &fresh {
            Some(fresh) => {
                index.insert(index_key, Arc::new(fresh.clone()));
            }
            None => {
                index.remove(&index_key);
            }
        }
    }
    let spots = fresh.map(|fresh| fresh.into_iter().map(|(spot, (_, size))| (spot, size)).collect()).unwrap_or_default();
    let Some((min_x, min_z, max_x, max_z)) = world::worldmap::main_area(&spots) else {
        return Err(
            "No map drawn yet. Keep the server running with the Monolab mod/plugin installed and it starts drawing within 1–2 minutes."
                .into(),
        );
    };
    Ok((min_x * 512, min_z * 512, (max_x + 1) * 512, (max_z + 1) * 512))
}

fn loaded_from_text(text: &str) -> Option<LoadedChunks> {
    let found: LoadedChunks = serde_json::from_str(text).ok()?;
    let age = unix_now() as f64 * 1000.0 - found.at;
    (age < 30_000.0).then_some(found)
}

async fn chunky_folder_and_jar(app: &AppHandle, instance: &ServerInstance) -> (String, String) {
    for folder in ["plugins", "mods"] {
        let names: Vec<String> = if is_far(instance) {
            far_list(app, instance, folder).await.unwrap_or_default().into_iter().filter(|one| !one.directory).map(|one| one.name).collect()
        } else {
            fs::read_dir(Path::new(&instance.path).join(folder))
                .into_iter()
                .flatten()
                .flatten()
                .map(|one| one.file_name().to_string_lossy().to_string())
                .collect()
        };
        if names.iter().any(|name| world::chunky::is_chunksmith_jar(name)) {
            return (folder.to_string(), "chunksmith".into());
        }
        if names.iter().any(|name| world::chunky::is_chunky_jar(name)) {
            return (folder.to_string(), "chunky".into());
        }
    }
    let folder = if matches!(instance.core.as_str(), "Paper" | "Purpur" | "Folia" | "Leaf") { "plugins" } else { "mods" };
    (folder.to_string(), String::new())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn chunky_status(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<ChunkyStatus, String> {
    let instance = instance_by_id(&app, &id)?;
    let (folder, tool) = chunky_folder_and_jar(&app, &instance).await;
    let installed = !tool.is_empty();
    let level = if is_far(&instance) {
        far_read(&app, &instance, "server.properties")
            .await
            .ok()
            .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "world".into())
    } else {
        level_name_of(&instance)
    };
    let worlds = ["overworld", "nether", "end"].iter().map(|realm| world::chunky::world_name(&instance.core, &level, realm)).collect();
    let spawn = if is_far(&instance) {
        None
    } else {
        world::nbt::read_level_data(&Path::new(&instance.path).join(&level).join("level.dat"))
            .ok()
            .map(|data| [data.spawn[0], data.spawn[2]])
    };
    let progress = state.chunky.locked().get(&id).cloned();
    Ok(ChunkyStatus { installed, tool, folder, worlds, spawn, progress })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn chunky_progress(state: State<'_, AppState>, id: String) -> Option<world::chunky::ChunkyProgress> {
    let found = state.chunky.locked().get(&id).cloned()?;
    (found.state != "finished" || unix_now().saturating_sub(found.at) < 10).then_some(found).filter(|one| one.state != "cancelled")
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn chunky_run(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    action: String,
    world: String,
    x: i32,
    z: i32,
    radius: u32,
    radius_z: u32,
    shape: String,
) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !server_on(&app, state.inner(), &id)? {
        return Err("Start the server first. The pre-generator runs inside the server.".into());
    }
    let (_, tool) = chunky_folder_and_jar(&app, &instance).await;
    let root = world::chunky::command_root(&tool);
    let world = world.trim().to_string();
    if world.is_empty() || world.chars().any(|one| one.is_whitespace() || one.is_control()) {
        return Err("The world name is malformed.".into());
    }
    let lines: Vec<String> = match action.as_str() {
        "start" => {
            let radius_z = if radius_z == 0 { radius } else { radius_z };
            if radius == 0 || radius > 100_000 || radius_z > 100_000 {
                return Err("Choose a radius between 1 and 100,000 blocks.".into());
            }
            let shape = match shape.as_str() {
                "circle" => "circle",
                "rectangle" if radius_z != radius => "rectangle",
                _ => "square",
            };
            let size = if shape == "rectangle" { format!("{radius} {radius_z}") } else { radius.to_string() };
            vec![
                format!("{root} world {world}"),
                format!("{root} center {x} {z}"),
                format!("{root} radius {size}"),
                format!("{root} shape {shape}"),
                format!("{root} start"),
            ]
        }
        "pause" => vec![format!("{root} pause")],
        "continue" => vec![format!("{root} continue")],
        "cancel" => vec![format!("{root} cancel"), format!("{root} confirm")],
        _ => return Err("Unknown pre-generation action.".into()),
    };
    for line in &lines {
        say_to(&app, state.inner(), &instance.id, line);
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    if action == "cancel" {
        state.chunky.locked().remove(&id);
    }
    if action == "start" {
        state.chunky.locked().insert(
            id.clone(),
            world::chunky::ChunkyProgress {
                world: world.clone(),
                state: "running".into(),
                at: unix_now(),
                area: Some(world::chunky::ChunkyArea {
                    x,
                    z,
                    rx: radius,
                    rz: if radius_z == 0 { radius } else { radius_z },
                    round: shape == "circle",
                }),
                ..Default::default()
            },
        );
    }
    record_audit(&app, &id, "Server", "Chunk pre-generation", &format!("{action} · {world}"));
    Ok(())
}

async fn map_web_read(app: &AppHandle, instance: &ServerInstance, name: &str) -> Option<String> {
    if is_far(instance) {
        return far_read(app, instance, &format!("{}/{name}", remote_addon_data_dir(instance))).await.ok();
    }
    fs::read_to_string(server::events::event_folder(Path::new(&instance.path)).join(name)).ok()
}

async fn map_web_write(app: &AppHandle, instance: &ServerInstance, name: &str, text: &str) -> Result<(), String> {
    if is_far(instance) {
        return far_write(app, instance, &format!("{}/{name}", remote_addon_data_dir(instance)), text).await;
    }
    let target = server::events::event_folder(Path::new(&instance.path)).join(name);
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    fs::write(target, text).map_err(|error| error.to_string())
}

async fn map_web_view(app: &AppHandle, state: &AppState, instance: &ServerInstance) -> MapWebView {
    let kind = server::events::addon_kind(&instance.core);
    let supported =
        matches!(kind, Some(server::events::AddonKind::Paper | server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric));
    let settings = map_web_read(app, instance, "web.json")
        .await
        .map(|text| world::mapshare::read_settings(&text))
        .unwrap_or_else(|| world::mapshare::read_settings(""));
    let status =
        map_web_read(app, instance, "web-status.json").await.and_then(|text| world::mapshare::read_status(&text)).unwrap_or_default();
    let (addon_ready, reason) = if !supported {
        (
            false,
            "The web map runs inside the Monolab add-on, which is available for Paper, Purpur, Folia, NeoForge and Fabric servers."
                .to_string(),
        )
    } else if is_far(instance) {
        (true, String::new())
    } else {
        let addon = addon_status_of(state, instance);
        let ready = addon.installed && addon.installed_version.unwrap_or(0) >= world::mapshare::FIRST_ADDON;
        (ready, if ready { String::new() } else { "Install or update the Monolab add-on first. The web map comes with it.".to_string() })
    };
    let alive = is_far(instance) || state.processes.locked().contains_key(&instance.id);
    MapWebView {
        supported,
        reason,
        addon_ready,
        enabled: settings.enabled,
        port: settings.port,
        private: !settings.token.is_empty(),
        players: settings.players,
        running: settings.enabled && status.running && alive,
        error: if settings.enabled { status.error.unwrap_or_default() } else { String::new() },
        path: world::mapshare::path_of(&settings),
        lan_url: if is_far(instance) {
            String::new()
        } else {
            format!("http://{}:{}{}", lan_address(), settings.port, world::mapshare::path_of(&settings))
        },
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn map_web_state(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<MapWebView, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(map_web_view(&app, &state, &instance).await)
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn map_web_set(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
    port: u16,
    secret: bool,
    players: bool,
    renew: bool,
    labels: HashMap<String, String>,
) -> Result<MapWebView, String> {
    let instance = instance_by_id(&app, &id)?;
    if !world::mapshare::port_ok(port) {
        return Err("Use a port between 1024 and 65535.".into());
    }
    let old = map_web_read(&app, &instance, "web.json")
        .await
        .map(|text| world::mapshare::read_settings(&text))
        .unwrap_or_else(|| world::mapshare::read_settings(""));
    let token = match (secret, old.token.is_empty() || renew) {
        (false, _) => String::new(),
        (true, true) => world::mapshare::make_token(),
        (true, false) => old.token.clone(),
    };
    let labels = if labels.is_empty() {
        old.labels
    } else {
        labels.into_iter().filter(|(key, value)| key.len() <= 64 && value.len() <= 200).take(64).collect()
    };
    let settings = world::mapshare::Settings { enabled, port, token, players, name: instance.name.clone(), labels };
    let text = serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?;
    map_web_write(&app, &instance, "web.json", &text).await?;
    record_audit(&app, &id, "Server", if enabled { "Web map on" } else { "Web map off" }, &port.to_string());
    Ok(map_web_view(&app, &state, &instance).await)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn map_web_probe(host: String, port: u16) -> Result<bool, String> {
    use std::net::ToSocketAddrs;
    let host = host.trim().trim_matches(['[', ']']).to_string();
    if host.is_empty() {
        return Err("That is not an address.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        (host.as_str(), port)
            .to_socket_addrs()
            .is_ok_and(|mut all| all.any(|one| std::net::TcpStream::connect_timeout(&one, Duration::from_secs(4)).is_ok()))
    })
    .await
    .map_err(|error| error.to_string())
}

fn forget_chunk_stats(state: &AppState, id: &str) {
    state.chunk_stats.locked().retain(|key, _| key.0 != id);
    state.chunk_entities.locked().retain(|key, _| key.0 != id);
    state.chunk_folders.locked().retain(|key, _| key.0 != id);
}

async fn chunk_folder(app: &AppHandle, state: &AppState, instance: &ServerInstance, realm: &str) -> ChunkFolder {
    let key = (instance.id.clone(), realm.to_string());
    if let Some(found) = state.chunk_folders.locked().get(&key) {
        return found.clone();
    }
    let level = level_name_any(app, instance).await;
    let mut candidates = trim_candidates(&level, realm);
    if let Some((space, path)) = realm.split_once('.') {
        candidates = vec![format!("{level}/dimensions/{space}/{}", path.replace('.', "/"))];
    }
    let mut found = ChunkFolder::default();
    for candidate in candidates {
        let regions: HashMap<String, (u64, u64)> = stamp_list(app, instance, &format!("{candidate}/region"))
            .await
            .into_iter()
            .filter(|(name, _)| world::trim::region_coords(name).is_some())
            .collect();
        if !regions.is_empty() {
            let entities = stamp_list(app, instance, &format!("{candidate}/entities")).await.into_iter().collect();
            found = ChunkFolder { folder: candidate, regions, entities };
            break;
        }
    }
    state.chunk_folders.locked().insert(key, found.clone());
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn chunk_stats(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    realm: String,
    metric: String,
    rx: i32,
    rz: i32,
) -> Result<Option<Vec<Option<f64>>>, String> {
    if !world::chunkstats::METRICS.contains(&metric.as_str()) {
        return Err("Unknown map view.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let realm = world::worldmap::realm_key(&realm);
    let key = (id.clone(), realm.clone(), rx, rz);
    let cached_grid = |state: &AppState| -> Option<Vec<Option<f64>>> {
        if metric == "entities" {
            state.chunk_entities.locked().get(&key).map(|grid| grid.as_ref().clone())
        } else {
            state.chunk_stats.locked().get(&key).and_then(|one| one.get(&metric).cloned())
        }
    };
    if let Some(grid) = cached_grid(state.inner()) {
        return Ok(Some(grid));
    }
    let tried = key.clone();
    {
        let file = format!("{realm}/r.{rx}.{rz}.mst");
        let app_for = app.clone();
        let instance_for = instance.clone();
        let read = tauri::async_runtime::spawn_blocking(move || off_runtime(move || map_file_bytes(&app_for, &instance_for, &file)))
            .await
            .map_err(|error| error.to_string())?;
        if let Ok(Some(bytes)) = read {
            if let Some((stats, entities)) = world::chunkstats::read_mst(&bytes) {
                state.chunk_stats.locked().insert(tried.clone(), Arc::new(stats));
                state.chunk_entities.locked().insert(tried, Arc::new(entities));
                return Ok(cached_grid(state.inner()));
            }
        }
    }
    let found = chunk_folder(&app, state.inner(), &instance, &realm).await;
    let name = format!("r.{rx}.{rz}.mca");
    if metric == "entities" {
        if let Some(grid) = state.chunk_entities.locked().get(&key) {
            return Ok(Some(grid.as_ref().clone()));
        }
        let Some(stamp) = found.entities.get(&name).copied() else {
            return Ok(None);
        };
        let cache = stats_cache_file(&app, &id, &realm, &format!("{name}.entities"));
        let grid = match read_cached::<world::chunkstats::Grid>(&cache, stamp) {
            Some(grid) => Arc::new(grid),
            None => {
                let Some(bytes) = trim_read(&app, &instance, &format!("{}/entities/{name}", found.folder)).await else { return Ok(None) };
                let grid = tauri::async_runtime::spawn_blocking(move || world::chunkstats::read_entities(&bytes))
                    .await
                    .map_err(|error| error.to_string())?;
                write_cached(&cache, stamp, &grid);
                Arc::new(grid)
            }
        };
        state.chunk_entities.locked().insert(key, grid.clone());
        return Ok(Some(grid.as_ref().clone()));
    }
    let held = state.chunk_stats.locked().get(&key).cloned();
    let stats = match held {
        Some(one) => one,
        None => {
            let Some(stamp) = found.regions.get(&name).copied() else {
                return Ok(None);
            };
            let cache = stats_cache_file(&app, &id, &realm, &name);
            let one = match read_cached::<world::chunkstats::RegionStats>(&cache, stamp) {
                Some(stats) => Arc::new(stats),
                None => {
                    let Some(bytes) = trim_read(&app, &instance, &format!("{}/region/{name}", found.folder)).await else { return Ok(None) };
                    let stats = tauri::async_runtime::spawn_blocking(move || world::chunkstats::read_region(&bytes))
                        .await
                        .map_err(|error| error.to_string())?;
                    write_cached(&cache, stamp, &stats);
                    Arc::new(stats)
                }
            };
            state.chunk_stats.locked().insert(key, one.clone());
            one
        }
    };
    Ok(stats.get(&metric).cloned())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn map_surface_height(state: State<'_, AppState>, id: String, realm: Option<String>, x: i32, z: i32) -> Option<i32> {
    let realm = world::worldmap::realm_key(realm.as_deref().unwrap_or("overworld"));
    let tile = state.map_cells.locked().get(&(id, realm, x.div_euclid(512), z.div_euclid(512))).cloned()?;
    let at = z.rem_euclid(512) as usize * world::worldmap::SPAN + x.rem_euclid(512) as usize;
    let block = *tile.block.get(at)?;
    if !tile.present || block == u16::MAX {
        return None;
    }
    Some(i32::from(*tile.height.get(at)?) + 1)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_loaded_chunks(app: AppHandle, id: String) -> Result<Option<LoadedChunks>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let at = format!("{}/loaded.json", remote_addon_data_dir(&instance));
        return Ok(far_read(&app, &instance, &at).await.ok().and_then(|text| loaded_from_text(&text)));
    }
    let file = server::events::event_folder(Path::new(&instance.path)).join("loaded.json");
    Ok(fs::read_to_string(file).ok().and_then(|text| loaded_from_text(&text)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_player_nbt(app: AppHandle, id: String, uuid: String) -> Result<world::nbt::PlayerSnapshot, String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = uuid.trim();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    let saved = read_saved_player(&app, &instance, uuid).await;
    let Some(live) = read_live_inventory(&app, &instance, uuid).await else {
        return saved;
    };
    let mut snapshot = saved.unwrap_or_else(|_| world::nbt::PlayerSnapshot::blank(uuid));
    let seen_at = live.at;
    snapshot.inventory = server::liveinv::merge(live.items, &snapshot.inventory);
    snapshot.ender_items = server::liveinv::merge(live.ender, &snapshot.ender_items);
    if let Ok(Some(state)) = read_live_inner(&app, &id).await {
        if let Some(person) = state.players.iter().find(|one| one.name == live.name) {
            snapshot.position = [person.x, person.y, person.z];
            snapshot.health = person.health as f32;
            snapshot.food = person.food as i32;
            if let Some(world) = &person.world {
                snapshot.dimension = world.clone();
            }
        }
    }
    snapshot.live = true;
    snapshot.modified_at = seen_at;
    Ok(snapshot)
}

async fn read_live_inventory(app: &AppHandle, instance: &ServerInstance, uuid: &str) -> Option<server::liveinv::LiveInventory> {
    if instance_view(instance.clone(), &app.state::<AppState>()).status != "running" {
        return None;
    }
    let text = if is_far(instance) {
        far_read(app, instance, &format!("{}/inventories.json", remote_addon_data_dir(instance))).await.ok()?
    } else {
        fs::read_to_string(server::events::event_folder(Path::new(&instance.path)).join("inventories.json")).ok()?
    };
    server::liveinv::find(&text, uuid, unix_now() as f64 * 1000.0)
}

async fn read_saved_player(app: &AppHandle, instance: &ServerInstance, uuid: &str) -> Result<world::nbt::PlayerSnapshot, String> {
    let app = app.clone();
    let instance = instance.clone();
    if is_far(&instance) {
        let level = far_read(&app, &instance, "server.properties")
            .await
            .ok()
            .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
            .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
            .unwrap_or_else(|| "world".into());
        for folder in ["players/data", "playerdata"] {
            if let Ok(raw) = far_read_bytes(&app, &instance, &format!("{level}/{folder}/{uuid}.dat"), 8 * 1024 * 1024).await {
                return world::nbt::read_player_bytes(raw, uuid);
            }
        }
        return Err("No saved data. The server creates the file after a player joins and leaves once.".into());
    }
    let path = player_file(Path::new(&instance.path), &level_name_of(&instance), "data", &format!("{uuid}.dat"))
        .ok_or("No saved data. The server creates the file after a player joins and leaves once.")?;
    world::nbt::read_player_data(&path, uuid)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_player_spots(app: AppHandle, id: String) -> Result<Vec<PlayerSpot>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let people = list_players(app.clone(), id.clone()).await?;
        let mut found = Vec::new();
        for player in people.into_iter().filter(|one| one.uuid.len() == 36).take(60) {
            let Ok(snapshot) = read_saved_player(&app, &instance, &player.uuid).await else {
                continue;
            };
            found.push(PlayerSpot {
                name: player.name,
                uuid: player.uuid,
                dimension: snapshot.dimension,
                x: snapshot.position[0],
                y: snapshot.position[1],
                z: snapshot.position[2],
                saved_at: snapshot.modified_at,
                last_death: snapshot.last_death,
            });
        }
        return Ok(found);
    }
    let people = list_players(app.clone(), id.clone()).await?;
    off_runtime(move || {
        let server = Path::new(&instance.path);
        let level = level_name_of(&instance);
        let mut found = Vec::new();
        for player in people {
            let Some(path) = player_file(server, &level, "data", &format!("{}.dat", player.uuid)) else {
                continue;
            };
            let Ok(snapshot) = world::nbt::read_player_data(&path, &player.uuid) else {
                continue;
            };
            found.push(PlayerSpot {
                name: player.name,
                uuid: player.uuid,
                dimension: snapshot.dimension,
                x: snapshot.position[0],
                y: snapshot.position[1],
                z: snapshot.position[2],
                saved_at: snapshot.modified_at,
                last_death: snapshot.last_death,
            });
        }
        Ok(found)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_deaths(app: AppHandle, id: String) -> Result<Vec<server::deaths::Death>, String> {
    let instance = instance_by_id(&app, &id)?;
    let text = if is_far(&instance) {
        far_read(&app, &instance, &format!("{}/{}", remote_addon_data_dir(&instance), server::deaths::FILE)).await.unwrap_or_default()
    } else {
        fs::read_to_string(server::events::event_folder(Path::new(&instance.path)).join(server::deaths::FILE)).unwrap_or_default()
    };
    Ok(server::deaths::read(&text))
}

fn hidden_deaths_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("hidden-deaths.json"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn hidden_deaths(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let mut all: HashMap<String, Vec<String>> = app::store::read_or_default(&hidden_deaths_path(&app)?);
    Ok(all.remove(&id).unwrap_or_default())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn hide_deaths(app: AppHandle, id: String, keys: Vec<String>) -> Result<Vec<String>, String> {
    instance_by_id(&app, &id)?;
    let path = hidden_deaths_path(&app)?;
    let mut all: HashMap<String, Vec<String>> = app::store::read_or_default(&path);
    let kept = all.entry(id).or_default();
    server::deaths::hide(kept, keys);
    let kept = kept.clone();
    let text = serde_json::to_string(&all).map_err(|error| error.to_string())?;
    app::store::write(&path, &text).map_err(|error| error.to_string())?;
    Ok(kept)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_world_settings(app: AppHandle, id: String, world: String) -> Result<world::nbt::WorldSettings, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        let level = pull_remote_world(&app, &instance, &world).await?;
        return world::nbt::read_level_data(&level);
    }
    only_local(&app, &id, "World settings")?;
    let path = safe_world_level_path(&instance, &world)?;
    world::nbt::read_level_data(&path)
}

fn trim_candidates(level: &str, realm: &str) -> Vec<String> {
    match realm {
        "nether" => vec![format!("{level}/dimensions/minecraft/the_nether"), format!("{level}/DIM-1"), format!("{level}_nether/DIM-1")],
        "end" => vec![format!("{level}/dimensions/minecraft/the_end"), format!("{level}/DIM1"), format!("{level}_the_end/DIM1")],
        _ => vec![format!("{level}/dimensions/minecraft/overworld"), level.to_string()],
    }
}

async fn stamp_list(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Vec<(String, (u64, u64))> {
    if is_far(instance) {
        return far_list(app, instance, relative)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|one| !one.directory)
            .map(|one| (one.name, (one.size_bytes, one.modified_at)))
            .collect();
    }
    fs::read_dir(Path::new(&instance.path).join(relative))
        .map(|entries| {
            entries
                .flatten()
                .filter(|one| one.file_type().is_ok_and(|kind| kind.is_file()))
                .map(|one| {
                    let meta = one.metadata().ok();
                    let size = meta.as_ref().map(|meta| meta.len()).unwrap_or(0);
                    let modified = meta
                        .and_then(|meta| meta.modified().ok())
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|time| time.as_secs())
                        .unwrap_or(0);
                    (one.file_name().to_string_lossy().to_string(), (size, modified))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn stats_cache_file(app: &AppHandle, id: &str, realm: &str, name: &str) -> Option<PathBuf> {
    Some(instance_data_dir(app, id).ok()?.join("chunk-stats").join(realm).join(format!("{name}.json")))
}

fn read_cached<T: serde::de::DeserializeOwned>(path: &Option<PathBuf>, stamp: (u64, u64)) -> Option<T> {
    let text = fs::read_to_string(path.as_ref()?).ok()?;
    let (saved, value): ((u64, u64), T) = serde_json::from_str(&text).ok()?;
    (saved == stamp).then_some(value)
}

fn write_cached<T: Serialize>(path: &Option<PathBuf>, stamp: (u64, u64), value: &T) {
    let Some(path) = path else { return };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&(stamp, value)) {
        let _ = fs::write(path, text);
    }
}

async fn trim_list(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Vec<(String, u64)> {
    if is_far(instance) {
        return far_list(app, instance, relative)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|one| !one.directory)
            .map(|one| (one.name, one.size_bytes))
            .collect();
    }
    fs::read_dir(Path::new(&instance.path).join(relative))
        .map(|entries| {
            entries
                .flatten()
                .filter(|one| one.file_type().is_ok_and(|kind| kind.is_file()))
                .map(|one| (one.file_name().to_string_lossy().to_string(), one.metadata().map(|meta| meta.len()).unwrap_or(0)))
                .collect()
        })
        .unwrap_or_default()
}

async fn trim_side_names(app: &AppHandle, instance: &ServerInstance, folder: &str, side: &str) -> Result<HashSet<String>, String> {
    if is_far(instance) {
        let parent = far_list(app, instance, folder).await.map_err(|error| format!("Could not list {}: {}", folder, error))?;
        if !parent.iter().any(|one| one.directory && one.name == side) {
            return Ok(HashSet::new());
        }
        let inside = format!("{folder}/{side}");
        let rows = far_list(app, instance, &inside).await.map_err(|error| format!("Could not list {}: {}", inside, error))?;
        return Ok(rows.into_iter().filter(|one| !one.directory).map(|one| one.name).collect());
    }
    match fs::read_dir(Path::new(&instance.path).join(folder).join(side)) {
        Ok(entries) => Ok(entries.flatten().map(|one| one.file_name().to_string_lossy().to_string()).collect()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashSet::new()),
        Err(error) => Err(format!("Could not list {}/{}: {}", folder, side, error)),
    }
}

async fn trim_read(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Option<Vec<u8>> {
    if is_far(instance) {
        return far_read_bytes(app, instance, relative, 256 * 1024 * 1024).await.ok();
    }
    fs::read(Path::new(&instance.path).join(relative)).ok()
}

async fn trim_write(app: &AppHandle, instance: &ServerInstance, relative: &str, bytes: Option<Vec<u8>>) -> Result<(), String> {
    if is_far(instance) {
        let body = bytes.unwrap_or_else(|| vec![0u8; 8192]);
        return remote::upload(app, &instance.remote_host, &instance.path, relative, &body).await;
    }
    let path = Path::new(&instance.path).join(relative);
    match bytes {
        Some(body) => {
            let temp = path.with_extension("mca.trimming");
            fs::write(&temp, body).map_err(|error| format!("Could not write {relative}: {error}"))?;
            fs::rename(&temp, &path).map_err(|error| format!("Could not replace {relative}: {error}"))
        }
        None => fs::remove_file(&path).map_err(|error| format!("Could not delete {relative}: {error}")),
    }
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn trim_chunks(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    realm: String,
    max_minutes: u32,
    keep_radius: u32,
    apply: bool,
    area: Option<Vec<i32>>,
) -> Result<TrimReport, String> {
    let area = match area.as_deref() {
        Some([x0, z0, x1, z1]) => {
            Some(((*x0.min(x1)).div_euclid(16), (*z0.min(z1)).div_euclid(16), (*x0.max(x1)).div_euclid(16), (*z0.max(z1)).div_euclid(16)))
        }
        Some(_) => return Err("The area is malformed.".into()),
        None => None,
    };
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Chunk cleanup isn't available for panel servers yet.".into());
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        let config = if is_far(&instance) {
            far_read(&app, &instance, addons::pumpkin::CONFIG).await.ok()
        } else {
            std::fs::read_to_string(Path::new(&instance.path).join(addons::pumpkin::CONFIG)).ok()
        };
        if let Some(kind) = config.as_deref().and_then(addons::pumpkin::chunk_format).filter(|kind| kind != "anvil") {
            return Err(format!("Chunk cleanup only works with Anvil (.mca) worlds. This server stores chunks as {}.", kind));
        }
    }
    let level = if is_far(&instance) {
        far_read(&app, &instance, "server.properties")
            .await
            .ok()
            .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
            .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
            .unwrap_or_else(|| "world".into())
    } else {
        level_name_of(&instance)
    };
    let spawn = if is_far(&instance) {
        world::nbt::read_level_data(&pull_remote_world(&app, &instance, &level).await?)?.spawn
    } else {
        world::nbt::read_level_data(&Path::new(&instance.path).join(&level).join("level.dat"))?.spawn
    };
    let mut folder = None;
    for candidate in trim_candidates(&level, &realm) {
        let regions = trim_list(&app, &instance, &format!("{candidate}/region")).await;
        if regions.iter().any(|(name, _)| world::trim::region_coords(name).is_some()) {
            folder = Some((candidate, regions));
            break;
        }
    }
    let Some((folder, regions)) = folder else {
        return Err("This dimension has no region files yet.".into());
    };
    let regions: Vec<(String, u64)> = regions
        .into_iter()
        .filter(|(name, _)| match (world::trim::region_coords(name), area) {
            (None, _) => false,
            (Some(_), None) => true,
            (Some((rx, rz)), Some((x0, z0, x1, z1))) => rx * 32 + 31 >= x0 && rx * 32 <= x1 && rz * 32 + 31 >= z0 && rz * 32 <= z1,
        })
        .collect();
    let rule = world::trim::Rule {
        max_minutes,
        spawn: (spawn[0].div_euclid(16), spawn[2].div_euclid(16)),
        keep_radius: keep_radius.min(512) as i32,
        area,
    };
    let mut backup = String::new();
    if apply {
        if is_far(&instance) {
            ensure_remote_stopped(&app, state.inner(), &instance).await?;
            backup = remote_backup(&app, &instance, "before-chunk-trim", false, &[]).await?;
        } else {
            ensure_stopped(state.inner(), &id)?;
            let vault = backup_folder(&app, &instance)?;
            let server = PathBuf::from(&instance.path);
            backup = tauri::async_runtime::spawn_blocking(move || backups::create(&server, "Before chunk trim", &vault, true))
                .await
                .map_err(|error| error.to_string())??
                .file_name;
        }
        record_audit(
            &app,
            &id,
            "Server",
            if area.is_some() { "Area chunks deleted" } else { "Chunk cleanup" },
            &format!("{folder} · {backup}"),
        );
    }
    let mut sides = Vec::new();
    if apply {
        for side in ["entities", "poi"] {
            sides.push((side, trim_side_names(&app, &instance, &folder, side).await?));
        }
    }
    let saved = backup.clone();
    let mut report =
        TrimReport { regions: regions.len() as u32, chunks: 0, removed: 0, bytes_before: 0.0, bytes_after: 0.0, applied: apply, backup };
    let total = regions.len();
    for (done, (name, _)) in regions.into_iter().enumerate() {
        let _ = app.emit("trim-progress", serde_json::json!({ "serverId": id, "done": done, "total": total }));
        let (rx, rz) = world::trim::region_coords(&name).unwrap_or((0, 0));
        let relative = format!("{folder}/region/{name}");
        let Some(bytes) = trim_read(&app, &instance, &relative).await else { continue };
        let before = bytes.len();
        let (plan, smaller) = tauri::async_runtime::spawn_blocking(move || {
            let plan = world::trim::plan(&bytes, rx, rz, &rule);
            let smaller = if plan.removed.is_empty() { Some(bytes) } else { world::trim::strip(&bytes, &plan.removed) };
            (plan, smaller)
        })
        .await
        .map_err(|error| error.to_string())?;
        report.chunks += plan.total as u32;
        report.removed += plan.removed.len() as u32;
        report.bytes_before += before as f64;
        report.bytes_after += smaller.as_ref().map_or(0, Vec::len) as f64;
        if !apply || plan.removed.is_empty() {
            continue;
        }
        let mut extras = Vec::new();
        for (side, names) in &sides {
            if !names.contains(&name) {
                continue;
            }
            let other = format!("{folder}/{side}/{name}");
            let Some(extra) = trim_read(&app, &instance, &other).await else {
                return Err(format!(
                    "Could not read {}, so cleanup stopped here. Earlier regions are already trimmed. Backup: {}",
                    other, saved
                ));
            };
            extras.push((other, extra));
        }
        let stopped = |error: String| format!("{} Cleanup stopped here. Backup: {}", error, saved);
        trim_write(&app, &instance, &relative, smaller).await.map_err(stopped)?;
        for (other, extra) in extras {
            let removed = plan.removed.clone();
            let cut = tauri::async_runtime::spawn_blocking(move || world::trim::strip(&extra, &removed))
                .await
                .map_err(|error| error.to_string())?;
            trim_write(&app, &instance, &other, cut).await.map_err(stopped)?;
        }
    }
    let _ = app.emit("trim-progress", serde_json::json!({ "serverId": id, "done": total, "total": total }));
    if apply {
        let cache = app.state::<AppState>();
        forget_chunk_stats(cache.inner(), &id);
        cache.map_cells.locked().clear();
        cache.map_coarse.locked().clear();
        cache.map_tiles.locked().clear();
    }
    Ok(report)
}

const WORLD_SIDE_FILES: [&str; 2] = [
    "dimensions/minecraft/overworld/data/minecraft/game_rules.dat",
    "dimensions/minecraft/overworld/data/minecraft/world_gen_settings.dat",
];

async fn pull_remote_world(app: &AppHandle, instance: &ServerInstance, world: &str) -> Result<PathBuf, String> {
    let world = world.trim();
    if world.is_empty() || world.contains(['/', '\\', ':']) || world.starts_with('.') {
        return Err("The world name is malformed.".into());
    }
    let mirror = instance_data_dir(app, &instance.id)?.join("world-mirror").join(world);
    let _ = fs::remove_dir_all(&mirror);
    fs::create_dir_all(&mirror).map_err(|error| error.to_string())?;
    const LIMIT: u64 = 16 * 1024 * 1024;
    let level = remote::read_bytes(app, &instance.remote_host, &instance.path, &format!("{world}/level.dat"), LIMIT)
        .await
        .map_err(|error| format!("Could not download level.dat: {error}"))?;
    fs::write(mirror.join("level.dat"), level).map_err(|error| error.to_string())?;
    for side in WORLD_SIDE_FILES {
        if let Ok(bytes) = remote::read_bytes(app, &instance.remote_host, &instance.path, &format!("{world}/{side}"), LIMIT).await {
            let target = mirror.join(side);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::write(target, bytes).map_err(|error| error.to_string())?;
        }
    }
    Ok(mirror.join("level.dat"))
}

fn safe_world_level_path(instance: &ServerInstance, world: &str) -> Result<PathBuf, String> {
    let world = world.trim();
    if world.is_empty() || world.contains(['/', '\\', ':']) || world.starts_with('.') {
        return Err("The world name is malformed.".into());
    }
    app::paths::resolve_in_server(Path::new(&instance.path), &format!("{world}/level.dat")).map_err(|error| match error {
        app::paths::PathError::Missing => "level.dat was not found.".to_string(),
        app::paths::PathError::Escape => "Worlds outside the server folder cannot be opened.".to_string(),
        other => other.to_string(),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_world_settings(app: AppHandle, state: State<'_, AppState>, input: WorldSettingsInput) -> Result<(), String> {
    {
        let instance = instance_by_id(&app, &input.id)?;
        if !instance.remote_host.is_empty() {
            ensure_remote_stopped(&app, &state, &instance).await?;
            let level = pull_remote_world(&app, &instance, &input.world).await?;
            let original_hash = world::nbt::write_level_data(&level, input.difficulty, input.hardcore, input.spawn, &input.game_rules)?;
            let mirror = level.parent().map(Path::to_path_buf).unwrap_or_default();
            for side in ["level.dat", WORLD_SIDE_FILES[0]] {
                let local = mirror.join(side);
                if !local.is_file() {
                    continue;
                }
                let bytes = fs::read(&local).map_err(|error| error.to_string())?;
                remote::upload_watched(
                    &app,
                    &instance.remote_host,
                    &instance.path,
                    &format!("{}/{side}", input.world.trim()),
                    &bytes,
                    &|_, _| {},
                )
                .await?;
            }
            record_audit(
                &app,
                &input.id,
                "World",
                "Save level.dat (SSH)",
                &format!("{} · original SHA‑256 {}", input.world, &original_hash[..original_hash.len().min(16)]),
            );
            return Ok(());
        }
    }
    only_local(&app, &input.id, "Save world settings")?;
    ensure_stopped(&state, &input.id)?;
    let instance = instance_by_id(&app, &input.id)?;
    let path = safe_world_level_path(&instance, &input.world)?;
    let original_hash = world::nbt::write_level_data(&path, input.difficulty, input.hardcore, input.spawn, &input.game_rules)?;
    record_audit(
        &app,
        &input.id,
        "World",
        "level.dat save",
        &format!("{} · original SHA‑256 {}", input.world, &original_hash[..original_hash.len().min(16)]),
    );
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_bookmarks(app: AppHandle, id: String) -> Result<Vec<Bookmark>, String> {
    let mut found = load_bookmarks(&app).into_iter().filter(|bookmark| bookmark.server_id == id).collect::<Vec<_>>();
    found.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(found)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_bookmark(app: AppHandle, input: BookmarkInput) -> Result<Bookmark, String> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > 60 {
        return Err("Bookmark names are 1–60 characters.".into());
    }
    if !matches!(input.dimension.as_str(), "overworld" | "nether" | "end") {
        return Err("The dimension must be Overworld, Nether or End.".into());
    }
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let mut all = load_bookmarks(&app);
    let id = input.id.filter(|value| !value.trim().is_empty()).unwrap_or_else(|| format!("mark-{millis}"));
    let entry = Bookmark {
        created_at: all.iter().find(|mark| mark.id == id).map(|mark| mark.created_at).unwrap_or_else(unix_now),
        id: id.clone(),
        server_id: input.server_id,
        name: name.into(),
        dimension: input.dimension,
        x: input.x,
        y: input.y,
        z: input.z,
        note: input.note.trim().chars().take(300).collect(),
    };
    match all.iter().position(|mark| mark.id == id) {
        Some(index) => all[index] = entry.clone(),
        None => all.push(entry.clone()),
    }
    let text = serde_json::to_string_pretty(&all).map_err(|error| error.to_string())?;
    app::store::write(&bookmarks_path(&app)?, &text).map_err(|error| format!("Could not save the bookmark: {error}"))?;
    Ok(entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_bookmark(app: AppHandle, id: String) -> Result<(), String> {
    let mut all = load_bookmarks(&app);
    let before = all.len();
    all.retain(|mark| mark.id != id);
    if all.len() == before {
        return Err("Bookmark not found.".into());
    }
    let text = serde_json::to_string_pretty(&all).map_err(|error| error.to_string())?;
    app::store::write(&bookmarks_path(&app)?, &text).map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_film(target: String, film: String) -> Result<(), String> {
    use base64::Engine;
    let destination = PathBuf::from(target.trim());
    if destination.extension().is_none_or(|ext| !(ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("webm"))) {
        return Err("The file name must end with .mp4 or .webm.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(film.trim()).map_err(|_| "The video data is damaged.".to_string())?;
    fs::write(&destination, bytes).map_err(|error| format!("Could not save the video: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_map_png(target: String, png: String) -> Result<(), String> {
    use base64::Engine;
    let destination = PathBuf::from(target.trim());
    if destination.extension().is_none_or(|ext| !ext.eq_ignore_ascii_case("png")) {
        return Err("The file name must end with .png.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(png.trim()).map_err(|_| "The picture data is damaged.".to_string())?;
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err("The picture data is damaged.".into());
    }
    fs::write(&destination, bytes).map_err(|error| format!("Could not save the picture: {error}"))
}
