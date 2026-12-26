use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_log(
    app: AppHandle,
    id: String,
    day: String,
    player: String,
    world: String,
) -> Result<server::block_log::BlockLogPage, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(server::block_log::BlockLogPage::default());
    }
    let mut want = server::history::Want::new(false, &day);
    want.player = player.trim().to_string();
    want.world = world.trim().to_string();
    want.limit = server::block_log::MOST;
    Ok(server::block_log::page(&read_history(&app, &instance, &want).await?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_film(
    app: AppHandle,
    id: String,
    world: String,
    area: [i32; 6],
    days: Vec<String>,
) -> Result<server::block_log::BlockLogPage, String> {
    const MOST_CHANGES: usize = 40_000;
    let instance = instance_by_id(&app, &id)?;
    let mut out = server::block_log::BlockLogPage::default();
    if !block_log_supported(&instance) {
        return Ok(out);
    }
    for day in days.iter().take(32) {
        let left = MOST_CHANGES - out.changes.len();
        if left == 0 {
            out.more = true;
            break;
        }
        let mut want = server::history::Want::new(false, day);
        want.world = world.trim().to_string();
        want.area = Some(area);
        want.limit = left;
        let found = read_history(&app, &instance, &want).await?;
        let (_, read, _) = found.day_names();
        if read != *day {
            continue;
        }
        let mut changes = found.blocks();
        out.more |= changes.len() > left;
        changes.truncate(left);
        out.changes.append(&mut changes);
        out.days.push(read);
    }
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn mining_report(app: AppHandle, id: String, days: u32) -> Result<server::mining::MiningReport, String> {
    use server::mining::{miners, MiningReport, MOST_DAYS, MOST_ROWS};
    let instance = instance_by_id(&app, &id)?;
    let mut out = MiningReport::default();
    if !block_log_supported(&instance) {
        return Ok(out);
    }
    let mut want = server::history::Want::new(false, "");
    want.limit = 1;
    let (all, _, _) = read_history(&app, &instance, &want).await?.day_names();
    let mut changes = Vec::new();
    for day in all.into_iter().take((days as usize).clamp(1, MOST_DAYS)) {
        let mut want = server::history::Want::new(false, &day);
        want.limit = MOST_ROWS;
        let mut found = read_history(&app, &instance, &want).await?.blocks();
        out.more |= found.len() > MOST_ROWS;
        changes.append(&mut found);
        out.days.push(day);
    }
    out.miners = off_runtime(|| miners(changes));
    Ok(out)
}

pub(crate) async fn read_history(
    app: &AppHandle,
    instance: &ServerInstance,
    want: &server::history::Want,
) -> Result<server::history::Found, String> {
    let folder = remote_addon_data_dir(instance);
    let kept = format!("{folder}/{}", server::history::FILE);
    if !is_far(instance) {
        let path = Path::new(&instance.path).join(&kept);
        return off_runtime(|| server::history::read(&path, want));
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    server_write_text(app, instance, &format!("{folder}/history/ask-{nonce}.json"), &serde_json::to_string(want).unwrap_or_default())
        .await?;
    let answer = format!("{folder}/history/answer-{nonce}.json");
    for _ in 0..16 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if let Ok(bytes) = far_read_bytes(app, instance, &answer, HISTORY_LIMIT).await {
            if let Ok(found) = serde_json::from_slice(&bytes) {
                return Ok(found);
            }
        }
    }
    let bytes = match far_read_bytes(app, instance, &kept, HISTORY_LIMIT).await {
        Ok(bytes) => bytes,
        Err(error) if remote::is_missing(&error) => return Ok(server::history::Found::default()),
        Err(error) => return Err(error),
    };
    let copy = std::env::temp_dir().join(format!("monolab-history-{nonce}.db"));
    let found = off_runtime(|| {
        fs::write(&copy, bytes).map_err(|error| format!("Could not read the block log: {error}"))?;
        server::history::read(&copy, want)
    });
    for end in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{end}", copy.display()));
    }
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn item_log(app: AppHandle, id: String, day: String, player: String) -> Result<server::block_log::ItemLogPage, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(server::block_log::ItemLogPage::default());
    }
    let mut want = server::history::Want::new(true, &day);
    want.player = player.trim().to_string();
    want.limit = server::block_log::MOST;
    Ok(server::block_log::item_page(&read_history(&app, &instance, &want).await?))
}

pub(crate) async fn ask_rollback(
    app: &AppHandle,
    instance: &ServerInstance,
    request: impl FnOnce(u64) -> serde_json::Value,
) -> Result<u64, String> {
    if !block_log_supported(instance) {
        return Err("Rolling back blocks needs a Paper, Purpur, Leaf, Folia, Fabric or NeoForge server.".into());
    }
    if !is_far(instance) && !is_running(&app.state::<AppState>(), &instance.id) {
        return Err("Start the server first. Blocks are put back while it runs.".into());
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let path = format!("{}/rollback/ask.json", remote_addon_data_dir(instance));
    server_write_text(app, instance, &path, &request(nonce).to_string()).await?;
    Ok(nonce)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn start_block_rollback(
    app: AppHandle,
    id: String,
    ask: server::block_log::RollbackAsk,
    preview: bool,
) -> Result<u64, String> {
    ask.checked()?;
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| ask.request(nonce, if preview { "preview" } else { "apply" }, "Monolab")).await?;
    if !preview {
        let who = if ask.player.is_empty() { "everyone" } else { &ask.player };
        record_audit(&app, &id, "World", "Block rollback", &format!("{} · {who}", ask.world));
    }
    Ok(nonce)
}

pub(crate) fn record_edit(app: &AppHandle, id: &str, ask: &server::block_log::BlockEditAsk, who: &str) {
    let blocks: std::collections::BTreeSet<&str> = ask.edits.iter().map(|one| one.block.split('[').next().unwrap_or_default()).collect();
    let names: Vec<&str> = blocks.into_iter().take(5).collect();
    let [x, y, z, ..] = ask.edits[0].area;
    record_audit(app, id, "World", "Blocks placed", &format!("{} · {} · {x} {y} {z} · {who}", ask.world, names.join(", ")));
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn start_block_edit(app: AppHandle, id: String, ask: server::block_log::BlockEditAsk) -> Result<u64, String> {
    ask.checked()?;
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| ask.request(nonce, "edit", "Monolab")).await?;
    record_edit(&app, &id, &ask, "Monolab");
    Ok(nonce)
}

pub(crate) async fn run_block_edit(
    app: &AppHandle,
    id: &str,
    ask: &server::block_log::BlockEditAsk,
    preview: bool,
) -> Result<server::block_log::RollbackResult, String> {
    const SILENT: std::time::Duration = std::time::Duration::from_secs(20);
    const LOST: std::time::Duration = std::time::Duration::from_secs(60);
    ask.checked()?;
    let instance = instance_by_id(app, id)?;
    let nonce = ask_rollback(app, &instance, |nonce| ask.request(nonce, if preview { "edit-preview" } else { "edit" }, "agent")).await?;
    if !preview {
        record_edit(app, id, ask, "agent");
    }
    let mut moved = std::time::Instant::now();
    let mut last = None;
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if let Ok(Some(state)) = block_rollback_state(app.clone(), id.to_string(), nonce).await {
            match state.step.as_str() {
                "done" => return Ok(state.result.unwrap_or_default()),
                "error" => return Err(state.error),
                _ => {}
            }
            if last != Some(state.done) {
                moved = std::time::Instant::now();
                last = Some(state.done);
            }
        }
        if last.is_none() && moved.elapsed() > SILENT {
            return Err("The add-on didn't answer. Update the Monolab add-on and restart the server.".into());
        }
        if moved.elapsed() > LOST {
            return Err("Placing the blocks stopped moving. Check the server console.".into());
        }
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn undo_block_rollback(app: AppHandle, id: String, job: String) -> Result<u64, String> {
    if job.is_empty() || !job.chars().all(|one| one.is_ascii_digit()) {
        return Err("That rollback isn't on the server anymore.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| serde_json::json!({ "nonce": nonce, "action": "undo", "id": job })).await?;
    record_audit(&app, &id, "World", "Block rollback undone", &job);
    Ok(nonce)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_rollback_state(
    app: AppHandle,
    id: String,
    nonce: u64,
) -> Result<Option<server::block_log::RollbackState>, String> {
    let instance = instance_by_id(&app, &id)?;
    let path = format!("{}/rollback/state.json", remote_addon_data_dir(&instance));
    Ok(server_text(&app, &instance, &path).await?.and_then(|text| server::block_log::rollback_state(&text, nonce)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_rollbacks(app: AppHandle, id: String) -> Result<Vec<server::block_log::RollbackJob>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(Vec::new());
    }
    let path = format!("{}/rollback/jobs.json", remote_addon_data_dir(&instance));
    Ok(server_text(&app, &instance, &path).await?.map(|text| server::block_log::rollback_jobs(&text)).unwrap_or_default())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_moves(
    app: AppHandle,
    id: String,
    world: String,
    days: Vec<String>,
    window: server::block_log::MoveWindow,
) -> Result<Vec<server::block_log::PlayerMove>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(Vec::new());
    }
    let folder = format!("{}/moves", remote_addon_data_dir(&instance));
    let mut out = Vec::new();
    for day in days.iter().take(4).filter_map(|one| server::block_log::is_day(&format!("{one}.jsonl"))) {
        let path = format!("{folder}/{day}.jsonl");
        let text = if is_far(&instance) {
            match far_read_bytes(&app, &instance, &path, 256 * 1024 * 1024).await {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => continue,
            }
        } else {
            let full = Path::new(&instance.path).join(&path);
            match off_runtime(move || fs::read_to_string(full).map_err(|error| error.to_string())) {
                Ok(text) => text,
                Err(_) => continue,
            }
        };
        server::block_log::moves_in(&text, world.trim(), window, &mut out);
    }
    out.sort_by_key(|one| one.at);
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn block_skins(app: AppHandle, id: String, names: Vec<String>) -> Result<world::textures::BlockSkins, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| skins_of(&app, &instance, &names))
}

pub(crate) fn skins_of(app: &AppHandle, instance: &ServerInstance, names: &[String]) -> Result<world::textures::BlockSkins, String> {
    let cache = mojang_cache_dir(app)?;
    let version = world::textures::art_version(app, &instance.version)?;
    let packs = world::mappacks::picked_packs(app, instance);
    world::textures::block_skins(app, &version, &packs, &world::modjars::mod_jars(app, instance), names, |key| {
        match key.split_once('.')? {
            ("skin", hash) => server::mojang::skin_by_hash(&cache, hash),
            (_, name) => server::mojang::skin_by_name(&cache, name).map(|found| found.0),
        }
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn armor_skins(app: AppHandle, id: String, keys: Vec<String>) -> Result<HashMap<String, String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::armor_skins(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance), &keys)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_skins(app: AppHandle, id: String, names: Vec<String>) -> Result<Vec<server::mojang::PlayerSkin>, String> {
    let instance = instance_by_id(&app, &id)?;
    let cache = mojang_cache_dir(&app)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version).ok();
        let mut out = Vec::new();
        for name in names.iter().take(64) {
            if let Some((bytes, slim)) = server::mojang::skin_by_name(&cache, name) {
                out.push(server::mojang::PlayerSkin { name: name.clone(), skin: server::mojang::skin_url(&bytes), slim, real: true });
                continue;
            }
            let slim = name.bytes().fold(0u32, |sum, one| sum.wrapping_mul(31).wrapping_add(u32::from(one))) % 2 == 1;
            if let Some(skin) = version.as_deref().and_then(|version| world::textures::skin_file(&app, version, slim)) {
                out.push(server::mojang::PlayerSkin { name: name.clone(), skin, slim, real: false });
            }
        }
        Ok(out)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn mob_skins(app: AppHandle, id: String, kinds: Vec<String>) -> Result<HashMap<String, String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let wanted = world::mobs::wanted(&kinds);
        let paths: Vec<String> = wanted.iter().flat_map(|(_, paths)| paths.clone()).collect();
        if paths.is_empty() {
            return Ok(HashMap::new());
        }
        let files = world::mappacks::mob_files(&app, &instance, &version, &paths)?;
        Ok(wanted.into_iter().filter_map(|(key, paths)| Some((key, paths.iter().find_map(|path| files.get(path))?.clone()))).collect())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn mod_mobs(app: AppHandle, id: String, kinds: Vec<String>) -> Result<HashMap<String, world::modmobs::ModMob>, String> {
    let instance = instance_by_id(&app, &id)?;
    let shelf = instance_cache_dir(&app, &id, "mod-mobs.json").ok();
    off_runtime(|| Ok(world::modmobs::mod_mobs(&world::modjars::mod_jars(&app, &instance), &kinds, shelf.as_deref())))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn watch_world(
    app: AppHandle,
    id: String,
    eyes: String,
    since: f64,
) -> Result<Option<server::events::WatchState>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !is_far(&instance) {
        return remote::feed::watch(&app, &id, remote::feed::Place::Here(instance.path.into()), &eyes, since).await;
    }
    if instance.remote_host.is_empty() {
        return Ok(None);
    }
    let place = remote::feed::Place::There { host: &instance.remote_host, folder: &instance.path, data: remote_addon_data_dir(&instance) };
    remote::feed::watch(&app, &id, place, &eyes, since).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_box(
    app: AppHandle,
    id: String,
    area: world::blockview::BlockArea,
    extra: Vec<String>,
) -> Result<world::blockview::BlockBox, String> {
    let instance = instance_by_id(&app, &id)?;
    read_area(&app, &instance, area, extra).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn filled_gaps(app: AppHandle, id: String, world: String, gaps: Vec<(i32, i32, u32)>) -> Result<Vec<(i32, i32)>, String> {
    let instance = instance_by_id(&app, &id)?;
    let spots: Vec<(i32, i32)> = gaps.iter().map(|one| (one.0, one.1)).collect();
    let mut out = remote::feed::ground_ask(&id, &world, &spots).await;
    if !is_far(&instance) {
        let level = level_name_any(&app, &instance).await;
        let folders = world::blockview::region_candidates(&level, &world);
        let (folder, _) = world::keep::regions(&app, &instance, &folders).await;
        if !folder.is_empty() {
            let root = Path::new(&instance.path).join(folder);
            out.extend(off_runtime(move || saved_gaps(&root, &gaps)));
        }
    }
    Ok(out.into_iter().collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn changed_chunks(
    app: AppHandle,
    id: String,
    world: String,
    chunks: Vec<(i32, i32)>,
) -> Result<Option<Vec<(i32, i32)>>, String> {
    instance_by_id(&app, &id)?;
    Ok(remote::feed::ground_changed(&id, &world, &chunks).await)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn watch_sight(app: AppHandle, id: String, world: String, from: (i32, i32), to: (i32, i32)) -> Result<(), String> {
    instance_by_id(&app, &id)?;
    remote::feed::ground_sight(&id, &world, from, to);
    Ok(())
}

pub(crate) fn saved_gaps(root: &Path, gaps: &[(i32, i32, u32)]) -> Vec<(i32, i32)> {
    use std::io::Read;
    let mut heads: HashMap<(i32, i32), Option<Vec<u8>>> = HashMap::new();
    let mut out = Vec::new();
    for (cx, cz, was) in gaps {
        let (rx, rz) = (cx >> 5, cz >> 5);
        let head = heads.entry((rx, rz)).or_insert_with(|| {
            let mut head = vec![0u8; 8192];
            fs::File::open(root.join(format!("r.{rx}.{rz}.mca"))).ok()?.read_exact(&mut head).ok()?;
            Some(head)
        });
        if head.as_ref().is_some_and(|head| world::blockview::saved_at(head, *cx, *cz) != *was) {
            out.push((*cx, *cz));
        }
    }
    out
}

pub(crate) async fn read_area(
    app: &AppHandle,
    instance: &ServerInstance,
    area: world::blockview::BlockArea,
    extra: Vec<String>,
) -> Result<world::blockview::BlockBox, String> {
    read_with(app, instance, area, move |_, _, reader, palette| reader.finish(palette, &extra)).await
}

pub(crate) async fn read_with<T: Send + 'static>(
    app: &AppHandle,
    instance: &ServerInstance,
    area: world::blockview::BlockArea,
    then: impl FnOnce(&AppHandle, &ServerInstance, world::blockview::Reader, &world::worldmap::Palette) -> T + Send + 'static,
) -> Result<T, String> {
    let bounds = world::blockview::Bounds::fit(area.x0, area.y0, area.z0, area.x1, area.y1, area.z1);
    let regions = area_regions(app, instance, bounds, &area.world, &area.past).await?;
    let (app, instance) = (app.clone(), instance.clone());
    let palettes = app.state::<AppState>().map_palettes.clone();
    let live = if area.past.is_empty() { remote::feed::ground_held(&instance.id, &area.world) } else { HashMap::new() };
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let (palette, _) = world::tiles::instance_palette(&app, &instance, &palettes);
            let (palette, _) = world::mappacks::packed_palette(&app, &instance, palette, &world::modjars::mod_jars(&app, &instance));
            then(&app, &instance, world::blockview::read_live_box(bounds, &regions, area.deep, &live).packed(area.packed), &palette)
        })
    })
    .await
    .map_err(|error| error.to_string())
}

pub(crate) async fn area_regions(
    app: &AppHandle,
    instance: &ServerInstance,
    bounds: world::blockview::Bounds,
    world: &str,
    past: &str,
) -> Result<Vec<world::blockview::RegionBytes>, String> {
    let level = level_name_any(app, instance).await;
    let folders = world::blockview::region_candidates(&level, world);
    if folders.is_empty() {
        return Err("This world name can't be read.".into());
    }
    let past = world::past::find(app, instance, world, past).await?;
    let mut regions: Vec<world::blockview::RegionBytes> = Vec::new();
    let (folder, stamps) = world::keep::regions(app, instance, &folders).await;
    for (rx, rz) in bounds.regions() {
        let mut found = None;
        if let Some(past) = &past {
            found = past.region(app, instance, rx, rz).await?;
        } else if folder.is_empty() {
            for folder in &folders {
                found = world::keep::region_file(app, instance, folder, rx, rz, None).await?;
                if found.is_some() {
                    break;
                }
            }
        } else {
            let stamp = stamps.get(&(rx, rz)).copied();
            if stamp.is_some() || !is_far(instance) {
                found = world::keep::region_file(app, instance, &folder, rx, rz, stamp).await?;
            }
        }
        regions.push(((rx, rz), found));
    }
    Ok(regions)
}
