use crate::*;

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MsmpState {
    pub(crate) supported: bool,
    pub(crate) reason: String,
    pub(crate) ready: bool,
    pub(crate) running: bool,
    pub(crate) connected: bool,
    pub(crate) api_version: String,
    pub(crate) error: String,
}

pub(crate) fn studio_root(instance: &ServerInstance) -> Option<&'static str> {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        Some(studio::PUMPKIN_ROOT)
    } else {
        match server::events::addon_kind(&instance.core)? {
            server::events::AddonKind::Paper => Some(studio::PAPER_ROOT),
            server::events::AddonKind::Fabric | server::events::AddonKind::NeoForge => Some(studio::MOD_ROOT),
            server::events::AddonKind::Pumpkin => Some(studio::PUMPKIN_ROOT),
        }
    }
}

pub(crate) fn studio_in_mod(instance: &ServerInstance) -> bool {
    studio_root(instance) == Some(studio::MOD_ROOT)
}

pub(crate) fn block_log_supported(instance: &ServerInstance) -> bool {
    !matches!(server::events::addon_kind(&instance.core), None | Some(server::events::AddonKind::Pumpkin))
}

pub(crate) fn studio_supported(instance: &ServerInstance) -> bool {
    studio_root(instance).is_some()
}

pub(crate) fn studio_kinds(instance: &ServerInstance) -> &'static [&'static str] {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        &studio::PUMPKIN_KINDS
    } else if studio_in_mod(instance) {
        &studio::MOD_KINDS
    } else {
        &studio::KINDS
    }
}

pub(crate) fn studio_path(instance: &ServerInstance, kind: &str, name: &str) -> Result<String, String> {
    let root = studio_root(instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    if studio::valid_kind(kind) && !studio_kinds(instance).contains(&kind) {
        return Err("This server's add-on doesn't run this kind.".into());
    }
    studio::path_of(root, kind, name)
}

pub(crate) async fn server_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, limit: u64) -> Result<Vec<u8>, String> {
    if is_far(instance) {
        return far_read_bytes(app, instance, relative, limit).await;
    }
    let path = app::paths::resolve_in_server(Path::new(&instance.path), relative).map_err(|_| format!("Could not read {relative}."))?;
    if fs::metadata(&path).map(|one| one.len()).unwrap_or(0) > limit {
        return Err(format!("{relative} is too big."));
    }
    fs::read(path).map_err(|error| format!("Could not read {relative}: {error}"))
}

pub(crate) async fn server_write_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, bytes: &[u8]) -> Result<(), String> {
    if is_far(instance) {
        let shown = relative.rsplit('/').next().unwrap_or(relative).to_string();
        return far_upload(app, instance, relative, bytes, &shown).await;
    }
    let root = Path::new(&instance.path);
    let checked = app::paths::check_relative(relative).map_err(|_| format!("Could not write {relative}."))?;
    if let Some(parent) = checked.parent().filter(|one| !one.as_os_str().is_empty()) {
        fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not write {relative}: {error}"))?;
    }
    let path = app::paths::resolve_new_in_server(root, relative).map_err(|_| format!("Could not write {relative}."))?;
    let staging = path.with_extension("monolab-part");
    fs::write(&staging, bytes).map_err(|error| format!("Could not write {relative}: {error}"))?;
    fs::rename(&staging, &path).map_err(|error| format!("Could not write {relative}: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StudioAsset {
    pub(crate) folder: String,
    pub(crate) file: String,
    pub(crate) name: String,
    pub(crate) modified: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StudioAssetList {
    pub(crate) assets: Vec<StudioAsset>,
    pub(crate) pack: Option<studio::pack::PackInfo>,
}

pub(crate) async fn studio_asset_rows(app: &AppHandle, instance: &ServerInstance, root: &str) -> Vec<StudioAsset> {
    let mut out = Vec::new();
    for folder in studio::pack::FOLDERS {
        for (file, dir, modified) in server_names(app, instance, &format!("{root}/assets/{folder}")).await {
            if let Some(name) = studio::pack::asset_name(folder, &file).filter(|_| !dir) {
                out.push(StudioAsset { folder: folder.into(), name: name.into(), file, modified });
            }
        }
    }
    out.sort_by(|a, b| (&a.folder, &a.file).cmp(&(&b.folder, &b.file)));
    out
}

pub(crate) async fn studio_kind_files(
    app: &AppHandle,
    instance: &ServerInstance,
    root: &str,
    kind: &str,
) -> Vec<(String, serde_json::Map<String, serde_json::Value>)> {
    let mut out = Vec::new();
    for (file, dir, _) in server_names(app, instance, &format!("{root}/{kind}")).await {
        let Some(id) = file.strip_suffix(".json").filter(|id| !dir && studio::valid_id(id)) else { continue };
        if let Some(text) = server_text(app, instance, &format!("{root}/{kind}/{file}")).await.ok().flatten() {
            if let Ok(map) = studio_format::check(id, &text) {
                out.push((id.to_string(), map));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub(crate) async fn studio_pack_info(app: &AppHandle, instance: &ServerInstance, root: &str) -> Option<studio::pack::PackInfo> {
    let text = server_text(app, instance, &format!("{root}/pack/pack.json")).await.ok().flatten()?;
    serde_json::from_str(&text).ok()
}

pub(crate) async fn studio_pack_write(app: &AppHandle, instance: &ServerInstance, root: &str) -> Result<studio::pack::PackInfo, String> {
    let mut sources = Vec::new();
    for asset in studio_asset_rows(app, instance, root).await {
        let bytes =
            server_bytes(app, instance, &format!("{root}/assets/{}/{}", asset.folder, asset.file), studio::pack::MOST_SOUND as u64).await?;
        sources.push((asset.folder, asset.file, bytes));
    }
    let items = studio_kind_files(app, instance, root, "item").await;
    let fonts = studio_kind_files(app, instance, root, "font").await;
    let models = studio_kind_files(app, instance, root, "model").await;
    let blocks = studio_kind_files(app, instance, root, "block").await;
    let furniture = studio_kind_files(app, instance, root, "furniture").await;
    let paintings = studio_kind_files(app, instance, root, "painting").await;
    let mut ids: studio::pack::Ids = server_text(app, instance, &format!("{root}/pack/ids.json"))
        .await
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    ids.schema = 1;
    let ids_before = serde_json::to_string(&ids).unwrap_or_default();
    let version = if addons::pumpkin::is_pumpkin(&instance.core) {
        Some(pumpkin_game_version(&instance.version)).filter(|one| looks_like_version(one)).unwrap_or_else(|| "26.1".to_string())
    } else {
        instance.version.clone()
    };
    let (zip, mut info, ids, glyphs, rigs) = tauri::async_runtime::spawn_blocking(move || {
        let mut extra = studio::pack_items::item_files(&version, &items, &mut ids);
        for (texture, path) in studio::pack_items::item_copies(&version, &items) {
            if let Some((_, _, bytes)) = sources.iter().find(|(folder, file, _)| folder == "textures" && *file == format!("{texture}.png"))
            {
                extra.push((path, bytes.clone()));
            }
        }
        for (id, data) in paintings.iter().filter(|(_, data)| studio_format::enabled(data)) {
            let texture = studio_format::painting::texture(data);
            if let Some((_, _, bytes)) = sources.iter().find(|(folder, file, _)| folder == "textures" && *file == format!("{texture}.png"))
            {
                extra.push((studio_format::painting::pack_path(id), bytes.clone()));
            }
        }
        let more = studio::pack_blocks::block_files(&version, &blocks, &furniture, &mut ids);
        studio::pack_blocks::merge(&mut extra, more);
        let (table, fonts): (Vec<_>, Vec<_>) = studio::pack_fonts::font_files(&fonts, &sources, &mut ids)
            .into_iter()
            .partition(|(path, _)| path == studio::pack_fonts::TABLE_FILE);
        extra.extend(fonts);
        let modeled = studio::pack_models::model_files(&version, &models, &sources);
        extra.extend(modeled.files);
        let (zip, info) = studio::pack::build(&version, &sources, &extra)?;
        Ok::<_, String>((zip, info, ids, table.into_iter().next().map(|(_, bytes)| bytes), modeled.rigs))
    })
    .await
    .map_err(|error| error.to_string())??;
    let ids_text = serde_json::to_string_pretty(&ids).map_err(|error| error.to_string())?;
    if serde_json::to_string(&ids).unwrap_or_default() != ids_before {
        server_write_text(app, instance, &format!("{root}/pack/ids.json"), &ids_text).await?;
    }
    if let Some(glyphs) = glyphs {
        server_write_bytes(app, instance, &format!("{root}/pack/glyphs.json"), &glyphs).await?;
    }
    let rig_folder = format!("{root}/{}", studio::pack_models::RIG_FOLDER);
    for (id, bytes) in &rigs {
        server_write_bytes(app, instance, &format!("{rig_folder}/{id}.json"), bytes).await?;
    }
    for (file, dir, _) in server_names(app, instance, &rig_folder).await {
        if !dir && file.ends_with(".json") && !rigs.iter().any(|(id, _)| format!("{id}.json") == file) {
            let _ = server_remove_file(app, instance, &format!("{rig_folder}/{file}")).await;
        }
    }
    let before = studio_pack_info(app, instance, root).await;
    info.sending = before.as_ref().map(|one| one.sending.clone()).unwrap_or_default();
    info.built =
        if before.as_ref().is_some_and(|one| one.sha1 == info.sha1) { before.map(|one| one.built).unwrap_or_default() } else { unix_now() };
    server_write_bytes(app, instance, &format!("{root}/pack/monolab.zip"), &zip).await?;
    let text = serde_json::to_string_pretty(&info).map_err(|error| error.to_string())?;
    server_write_text(app, instance, &format!("{root}/pack/pack.json"), &text).await?;
    Ok(info)
}

pub(crate) async fn studio_guide(app: &AppHandle, instance: &ServerInstance, root: &str) {
    let path = format!("{root}/AGENTS.md");
    let next = studio::guide(root, studio_kinds(instance));
    let Ok(now) = server_text(app, instance, &path).await else { return };
    if studio::guide_update(now.as_deref(), &next) {
        let _ = server_write_text(app, instance, &path, &next).await;
    }
}

pub(crate) async fn server_remove_file(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return files::pfs::trash_path(&api, &target, relative).await;
    }
    if !instance.remote_host.is_empty() {
        return remote::trash_path(app, &instance.remote_host, &instance.path, relative).await;
    }
    let path = Path::new(&instance.path).join(relative);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove {relative}: {error}")),
    }
}

pub(crate) async fn pumpkin_reload(app: &AppHandle, instance: &ServerInstance) -> bool {
    let root = studio::PUMPKIN_ROOT;
    let at = |text: Option<String>| {
        text.and_then(|one| serde_json::from_str::<serde_json::Value>(&one).ok())
            .and_then(|one| one.get("at").and_then(serde_json::Value::as_f64))
            .unwrap_or(0.0)
    };
    let before = at(server_text(app, instance, &format!("{root}/status.json")).await.ok().flatten());
    if server_write_text(app, instance, &format!("{root}/live/reload"), "").await.is_err() {
        return false;
    }
    for _ in 0..10 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if at(server_text(app, instance, &format!("{root}/status.json")).await.ok().flatten()) > before {
            return true;
        }
    }
    false
}

pub(crate) async fn studio_line(
    app: &AppHandle,
    instance: &ServerInstance,
) -> Result<(Box<dyn studio::Line>, String, Option<Arc<remote::Conn>>), String> {
    if !instance.panel_host.is_empty() {
        return Err("Panel servers have no live line.".into());
    }
    let root = studio_root(instance).ok_or("This server has no studio.")?;
    let live = server_text(app, instance, &format!("{root}/live.json")).await?.ok_or("The add-on isn't listening.")?;
    let live = studio::read_live(&live)?;
    if instance.remote_host.is_empty() {
        return Ok((Box::new(studio::local_line(live.port).await?), live.token, None));
    }
    let conn = remote::connect(app, &instance.remote_host).await?;
    let tunnel = tokio::time::timeout(std::time::Duration::from_secs(4), conn.forward("127.0.0.1", live.port))
        .await
        .map_err(|_| "The SSH server didn't open a tunnel.".to_string())??;
    Ok((Box::new(tunnel), live.token, Some(conn)))
}

pub(crate) struct StudioWatch {
    pub(crate) stop: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) here: usize,
    pub(crate) guests: bool,
}

pub(crate) fn studio_watchers() -> &'static std::sync::Mutex<HashMap<String, StudioWatch>> {
    static ALL: std::sync::OnceLock<std::sync::Mutex<HashMap<String, StudioWatch>>> = std::sync::OnceLock::new();
    ALL.get_or_init(Default::default)
}

#[derive(Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StudioLiveEvent {
    pub(crate) server_id: String,
    pub(crate) data: String,
}

pub(crate) async fn studio_watch_for(app: AppHandle, id: String, guest: bool) -> Result<bool, String> {
    let instance = instance_by_id(&app, &id)?;
    if !studio_supported(&instance) || !instance.panel_host.is_empty() {
        return Ok(false);
    }
    let join = |all: &mut HashMap<String, StudioWatch>| match all.get_mut(&id) {
        Some(open) => {
            if guest {
                open.guests = true;
            } else {
                open.here += 1;
            }
            true
        }
        None => false,
    };
    if join(&mut studio_watchers().locked()) {
        return Ok(true);
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return Ok(studio_watch_pumpkin(app, instance, id, guest));
    }
    let Ok((line, token, conn)) = studio_line(&app, &instance).await else { return Ok(false) };
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut all = studio_watchers().locked();
        if join(&mut all) {
            return Ok(true);
        }
        all.insert(id.clone(), StudioWatch { stop: stop.clone(), here: usize::from(!guest), guests: guest });
    }
    tauri::async_runtime::spawn(async move {
        let tell = |data: String| {
            let event = StudioLiveEvent { server_id: id.clone(), data };
            remember_for_web(&app, "studio-live", &event);
            let _ = app.emit("studio-live", event);
        };
        let _ = studio::watch_on(line, &token, &stop, |message| tell(message.to_string())).await;
        drop(conn);
        let mut all = studio_watchers().locked();
        if all.get(&id).is_some_and(|now| Arc::ptr_eq(&now.stop, &stop)) {
            all.remove(&id);
            drop(all);
            tell(String::new());
        }
    });
    Ok(true)
}

pub(crate) fn studio_watch_pumpkin(app: AppHandle, instance: ServerInstance, id: String, guest: bool) -> bool {
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut all = studio_watchers().locked();
        if let Some(open) = all.get_mut(&id) {
            if guest {
                open.guests = true;
            } else {
                open.here += 1;
            }
            return true;
        }
        all.insert(id.clone(), StudioWatch { stop: stop.clone(), here: usize::from(!guest), guests: guest });
    }
    tauri::async_runtime::spawn(async move {
        let path = format!("{}/live/out.jsonl", studio::PUMPKIN_ROOT);
        let stamp = |line: &str| {
            serde_json::from_str::<serde_json::Value>(line)
                .ok()
                .and_then(|one| one.get("at").and_then(serde_json::Value::as_f64))
                .unwrap_or(0.0)
        };
        let mut seen = server_text(&app, &instance, &path).await.ok().flatten().unwrap_or_default().lines().map(stamp).fold(0.0, f64::max);
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let Ok(Some(text)) = server_text(&app, &instance, &path).await else { continue };
            for line in text.lines() {
                let at = stamp(line);
                if at > seen {
                    seen = at;
                    let event = StudioLiveEvent { server_id: id.clone(), data: line.to_string() };
                    remember_for_web(&app, "studio-live", &event);
                    let _ = app.emit("studio-live", event);
                }
            }
        }
    });
    true
}

#[derive(Serialize, specta::Type)]
pub(crate) struct StudioStructureInfo {
    pub(crate) blocks: u32,
    pub(crate) size: [i32; 3],
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StudioSyncTarget {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) core: String,
    pub(crate) network: bool,
}

#[derive(Default)]
pub(crate) struct PumpkinAsked {
    pub(crate) asked: HashMap<(String, String), Vec<String>>,
    pub(crate) reading: HashMap<String, String>,
}

pub(crate) fn pumpkin_asked() -> &'static Mutex<PumpkinAsked> {
    static ASKED: std::sync::OnceLock<Mutex<PumpkinAsked>> = std::sync::OnceLock::new();
    ASKED.get_or_init(Default::default)
}

pub(crate) fn pumpkin_permission_watch(app: &AppHandle, event: &ServerLogEvent) {
    if event.stream == "input" {
        return;
    }
    let Some(seen) = addons::pumpkin::permission_line(&event.line) else {
        if !event.line.trim().is_empty() {
            pumpkin_asked().locked().reading.remove(&event.server_id);
        }
        return;
    };
    let mut held = pumpkin_asked().locked();
    match seen {
        addons::pumpkin::PermissionLine::Asks(plugin) => {
            held.asked.insert((event.server_id.clone(), plugin.clone()), Vec::new());
            held.reading.insert(event.server_id.clone(), plugin);
        }
        addons::pumpkin::PermissionLine::Wants(permission) => {
            if let Some(plugin) = held.reading.get(&event.server_id).cloned() {
                let list = held.asked.entry((event.server_id.clone(), plugin)).or_default();
                if !list.contains(&permission) && list.len() < 32 {
                    list.push(permission);
                }
            }
        }
        addons::pumpkin::PermissionLine::Denied(plugin) => {
            held.reading.remove(&event.server_id);
            drop(held);
            let payload = serde_json::json!({ "serverId": event.server_id, "plugin": plugin });
            remember_for_web(app, "pumpkin-permission-denied", &payload);
            let _ = app.emit("pumpkin-permission-denied", payload);
        }
    }
}
