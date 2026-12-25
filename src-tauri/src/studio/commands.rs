use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn item_icons(app: AppHandle, version: String, ids: Vec<String>) -> Result<HashMap<String, String>, String> {
    off_runtime(|| world::textures::icons(&app, &version, &ids))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_item_icons(app: AppHandle, id: String, ids: Vec<String>) -> Result<world::textures::ItemPictures, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::server_icons(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance), &ids)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_item_ids(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::server_item_ids(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance))
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_block_ids(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::server_block_ids(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance))
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn block_props(app: AppHandle, id: String, block: String) -> Result<Vec<world::textures::BlockProp>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::block_props(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance), &block)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn item_ids(app: AppHandle, version: String) -> Result<Vec<String>, String> {
    off_runtime(|| world::textures::item_ids(&app, &version))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn block_ids(app: AppHandle, version: String) -> Result<Vec<String>, String> {
    off_runtime(|| world::textures::block_ids(&app, &version))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn game_files(app: AppHandle, version: String, paths: Vec<String>) -> Result<GameFiles, String> {
    off_runtime(|| {
        let version = version.trim().to_string();
        if !world::textures::has_client(&app, &version) {
            return Err("Download the game's pictures for this version first.".into());
        }
        let files = world::textures::files(&app, &version, &paths)?;
        Ok(GameFiles { version, files })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn game_sounds(
    app: AppHandle,
    version: String,
    ids: Vec<String>,
) -> Result<HashMap<String, Vec<client::launch::GameSound>>, String> {
    off_runtime(|| client::launch::game_sounds(&app, version.trim(), &ids))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn studio_assets(app: AppHandle, id: String) -> Result<StudioAssets, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let ready = world::textures::has_client(&app, &version);
        Ok(StudioAssets { version, ready })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn download_studio_assets(app: AppHandle, id: String) -> Result<StudioAssets, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        world::textures::client_jar(&app, &version)?;
        Ok(StudioAssets { ready: world::textures::has_client(&app, &version), version })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_asset_list(app: AppHandle, id: String) -> Result<StudioAssetList, String> {
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    Ok(StudioAssetList { assets: studio_asset_rows(&app, &instance, root).await, pack: studio_pack_info(&app, &instance, root).await })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_asset_add(
    app: AppHandle,
    id: String,
    folder: String,
    file: String,
    data: String,
) -> Result<studio::pack::PackInfo, String> {
    note_writes(&app, &id, "studio_asset_add_upload", &serde_json::json!({ "folder": folder, "file": file }), "host");
    use base64::Engine;
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "The file didn't arrive whole. Try again.".to_string())?;
    studio::pack::check_upload(&folder, &file, &bytes)?;
    server_write_bytes(&app, &instance, &format!("{root}/assets/{folder}/{file}"), &bytes).await?;
    studio_pack_write(&app, &instance, root).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_asset_add_upload(
    app: AppHandle,
    id: String,
    folder: String,
    file: String,
    upload: String,
) -> Result<studio::pack::PackInfo, String> {
    note_writes(&app, &id, "studio_asset_add_upload", &serde_json::json!({ "folder": folder, "file": file }), "host");
    let path = remote_upload_path(&app, &upload)?;
    let bytes = fs::read(&path).map_err(|error| format!("Could not read the upload: {error}"));
    unstash(Path::new(&path));
    let bytes = bytes?;
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    studio::pack::check_upload(&folder, &file, &bytes)?;
    server_write_bytes(&app, &instance, &format!("{root}/assets/{folder}/{file}"), &bytes).await?;
    let info = studio_pack_write(&app, &instance, root).await?;
    monolink::team::studio_asset_added(&app, &id, &file);
    monolink::team_notice::send(&app, &id, monolink::team_notice::NoticeKind::AssetAdded, None, &file);
    Ok(info)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_asset_remove(
    app: AppHandle,
    id: String,
    folder: String,
    file: String,
) -> Result<studio::pack::PackInfo, String> {
    note_writes(&app, &id, "studio_asset_remove", &serde_json::json!({ "folder": folder, "file": file }), "host");
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    if studio::pack::asset_name(&folder, &file).is_none() {
        return Err("There is no such asset.".into());
    }
    server_remove_file(&app, &instance, &format!("{root}/assets/{folder}/{file}")).await?;
    studio_pack_write(&app, &instance, root).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_asset_image(app: AppHandle, id: String, file: String) -> Result<String, String> {
    use base64::Engine;
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    if studio::pack::asset_name("textures", &file).is_none() || !file.ends_with(".png") {
        return Err("There is no such picture.".into());
    }
    let bytes = server_bytes(&app, &instance, &format!("{root}/assets/textures/{file}"), studio::pack::MOST_TEXTURE as u64).await?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_pack_build(app: AppHandle, id: String) -> Result<studio::pack::PackInfo, String> {
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    studio_pack_write(&app, &instance, root).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_pack_sending(
    app: AppHandle,
    id: String,
    sending: studio::pack::Sending,
) -> Result<studio::pack::PackInfo, String> {
    if !matches!(sending.mode.as_str(), "self" | "url" | "off") {
        return Err("Send the pack with the add-on, from an address, or not at all.".into());
    }
    if sending.mode == "url" && !(sending.address.starts_with("https://") || sending.address.starts_with("http://")) {
        return Err("The pack address must start with https:// or http://.".into());
    }
    if sending.mode == "self" && sending.port < 1024 {
        return Err("Pick a port from 1024 up.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    let mut info = match studio_pack_info(&app, &instance, root).await {
        Some(info) => info,
        None => studio_pack_write(&app, &instance, root).await?,
    };
    info.sending = sending;
    let text = serde_json::to_string_pretty(&info).map_err(|error| error.to_string())?;
    server_write_text(&app, &instance, &format!("{root}/pack/pack.json"), &text).await?;
    Ok(info)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_overview(app: AppHandle, id: String) -> Result<studio::StudioOverview, String> {
    let instance = instance_by_id(&app, &id)?;
    let Some(root) = studio_root(&instance) else { return Ok(studio::overview(None, &[], None, Vec::new())) };
    let status = server_text(&app, &instance, &format!("{root}/status.json")).await.ok().flatten();
    let mut files = Vec::new();
    for kind in studio::KINDS {
        for (name, dir, modified) in server_names(&app, &instance, &format!("{root}/{kind}")).await {
            match name.strip_suffix(".json") {
                Some(stem) if !dir && studio::valid_id(stem) => files.push((kind.to_string(), stem.to_string(), modified)),
                _ => {}
            }
        }
    }
    if status.is_some() || !files.is_empty() {
        studio_guide(&app, &instance, root).await;
    }
    let mut overview = studio::overview(Some(root), studio_kinds(&instance), status.as_deref(), files);
    if let Some(path) = addon_config_path(&instance) {
        let config = addons::integrations::parse(&server_text(&app, &instance, path).await.ok().flatten().unwrap_or_default());
        overview.off = studio::KINDS
            .iter()
            .filter(|kind| config.text(&format!("studio-{kind}")).as_deref() == Some("false"))
            .map(|kind| kind.to_string())
            .collect();
    }
    let names: Vec<String> =
        server_names(&app, &instance, "plugins").await.into_iter().filter(|(_, dir, _)| !dir).map(|(name, _, _)| name).collect();
    let jars: Vec<(String, Option<String>)> = if is_far(&instance) {
        names.into_iter().map(|name| (name, None)).collect()
    } else {
        let folder = Path::new(&instance.path).join("plugins");
        tauri::async_runtime::spawn_blocking(move || {
            names
                .into_iter()
                .map(|name| {
                    let declared = name.to_ascii_lowercase().ends_with(".jar").then(|| addons::jar_identity(&folder.join(&name)).1);
                    (name, declared)
                })
                .collect()
        })
        .await
        .unwrap_or_default()
    };
    overview.overlaps = studio::overlaps(&jars);
    if addons::pumpkin::is_pumpkin(&instance.core) {
        let _ = pumpkin_old_advancement_pack(&app, &instance).await;
    }
    Ok(overview)
}

fn pumpkin_pack_dir(instance: &ServerInstance) -> String {
    let level = if instance.remote_host.is_empty() && instance.panel_host.is_empty() {
        addons::pumpkin::level_name(Path::new(&instance.path))
    } else {
        "world".to_string()
    };
    format!("{level}/datapacks/monolab-studio")
}

async fn pumpkin_old_advancement_pack(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let pack = pumpkin_pack_dir(instance);
    if server_text(app, instance, &format!("{pack}/manifest.txt")).await.ok().flatten().is_none() {
        return Ok(());
    }
    let folder = format!("{pack}/data/{}/advancement", server::events::PUMPKIN_PLUGIN_NAME);
    for (name, dir, _) in server_names(app, instance, &folder).await {
        if !dir && name.ends_with(".json") {
            server_remove_file(app, instance, &format!("{folder}/{name}")).await?;
        }
    }
    server_remove_file(app, instance, &format!("{pack}/pack.mcmeta")).await?;
    server_remove_file(app, instance, &format!("{pack}/manifest.txt")).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_read(app: AppHandle, id: String, kind: String, name: String) -> Result<studio::StudioFile, String> {
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    let path = studio::path_of(root, &kind, &name)?;
    let text = server_text(&app, &instance, &path).await?.ok_or("This file is gone. It may have been deleted elsewhere.")?;
    Ok(studio::StudioFile { hash: studio::hash(&text), text })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_save(
    app: AppHandle,
    id: String,
    kind: String,
    name: String,
    text: String,
    hash: String,
) -> Result<studio::StudioSaved, String> {
    note_writes(&app, &id, "studio_save", &serde_json::json!({ "kind": kind, "name": name }), "host");
    let instance = instance_by_id(&app, &id)?;
    {
        let (app, instance) = (app.clone(), instance.clone());
        tauri::async_runtime::spawn_blocking(move || studio_assets_ready(&app, &instance)).await.map_err(|error| error.to_string())??;
    }
    let path = studio_path(&instance, &kind, &name)?;
    if let Some(problem) = studio::check(&name, &text) {
        return Err(problem);
    }
    if let Some(root) = studio_root(&instance) {
        studio_guide(&app, &instance, root).await;
    }
    match server_text(&app, &instance, &path).await? {
        Some(_) if hash.is_empty() => return Err("A file with this name already exists.".into()),
        Some(now) if studio::hash(&now) != hash => {
            return Err("This file changed elsewhere since you opened it. Reload it, then save again.".into())
        }
        None if !hash.is_empty() => return Err("This file is gone. It may have been deleted elsewhere.".into()),
        _ => {}
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        server_write_text(&app, &instance, &path, &text).await?;
        if kind == "world" {
            studio_main_world(&app, &instance).await?;
        }
        let applied = pumpkin_reload(&app, &instance).await;
        return Ok(studio::StudioSaved { hash: studio::hash(&text), applied });
    }
    server_write_text(&app, &instance, &path, &text).await?;
    if kind == "world" {
        studio_main_world(&app, &instance).await?;
    }
    if matches!(kind.as_str(), "item" | "font" | "model" | "block" | "furniture") {
        if let Some(root) = studio_root(&instance) {
            studio_pack_write(&app, &instance, root).await?;
        }
    }
    let apply = async {
        let (line, token, _conn) = studio_line(&app, &instance).await?;
        studio::reload_on(line, &token).await
    };
    let applied = matches!(tokio::time::timeout(std::time::Duration::from_secs(6), apply).await, Ok(Ok(_)));
    Ok(studio::StudioSaved { hash: studio::hash(&text), applied })
}

async fn studio_main_world(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let Some(root) = studio_root(instance).filter(|_| !studio_in_mod(instance)) else { return Ok(()) };
    let files = studio_kind_files(app, instance, root, "world").await;
    let main = studio::main_world(&files).map(str::to_string);
    let (file, before, after) = if addons::pumpkin::is_pumpkin(&instance.core) {
        let Some(before) = server_text(app, instance, addons::pumpkin::CONFIG).await? else {
            if main.is_some() {
                return Err(
                    "The file was saved, but pumpkin.toml is missing. Start the server once, then save again to use it for the main world."
                        .into(),
                );
            }
            return Ok(());
        };
        let after = addons::pumpkin::set_world_generator(&before, main.as_deref())?;
        (addons::pumpkin::CONFIG, before, after)
    } else {
        let level = server_text(app, instance, "server.properties")
            .await?
            .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
            .filter(|one| !one.is_empty())
            .unwrap_or_else(|| "world".into());
        let before = server_text(app, instance, "bukkit.yml").await?.unwrap_or_default();
        let after = studio::bukkit_generator(&before, &level, main.as_deref());
        ("bukkit.yml", before, after)
    };
    if after != before {
        server_write_text(app, instance, file, &after).await?;
        let what = match &main {
            Some(id) => format!("The main world uses the studio world {id} from the next start"),
            None => "The main world uses the server's own generator from the next start".into(),
        };
        record_audit(app, &instance.id, "Studio", "Main world generator", &what);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn studio_watch(app: AppHandle, id: String) -> Result<bool, String> {
    studio_watch_for(app, id, false).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn studio_unwatch(id: String) {
    let mut all = studio_watchers().locked();
    if let Some(open) = all.get_mut(&id) {
        open.here = open.here.saturating_sub(1);
        if open.here == 0 && !open.guests {
            open.stop.store(true, std::sync::atomic::Ordering::Relaxed);
            all.remove(&id);
        }
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_structure_import(
    app: AppHandle,
    id: String,
    name: String,
    file: String,
    data: String,
) -> Result<StudioStructureInfo, String> {
    use base64::Engine;
    note_writes(&app, &id, "studio_structure_import", &serde_json::json!({ "name": name, "file": file }), "host");
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    if !studio::valid_id(&name) {
        return Err("Names may only use a-z, 0-9, - and _ (up to 48).".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "The file didn't arrive whole. Try again.".to_string())?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("The file is over 64 MB.".into());
    }
    let structure = tauri::async_runtime::spawn_blocking(move || studio::structure::read(bytes, &file).map(|one| (one, file)))
        .await
        .map_err(|error| error.to_string())??;
    let (structure, file) = structure;
    server_write_text(&app, &instance, &format!("{root}/{}", studio_format::structure::data_path(&name)), &structure.to_json()).await?;
    let path = studio::path_of(root, "structure", &name)?;
    let mut map: serde_json::Map<String, serde_json::Value> = match server_text(&app, &instance, &path).await? {
        Some(text) => serde_json::from_str(&text).unwrap_or_default(),
        None => serde_json::from_str(&studio::template("structure", &name)).unwrap_or_default(),
    };
    map.insert("source".into(), serde_json::json!(file));
    map.insert("size".into(), serde_json::json!([structure.size.0, structure.size.1, structure.size.2]));
    map.insert("blocks".into(), serde_json::json!(structure.blocks.len()));
    let text = format!("{}\n", serde_json::to_string_pretty(&map).map_err(|error| error.to_string())?);
    server_write_text(&app, &instance, &path, &text).await?;
    if addons::pumpkin::is_pumpkin(&instance.core) {
        pumpkin_reload(&app, &instance).await;
    } else {
        let apply = async {
            let (line, token, _conn) = studio_line(&app, &instance).await?;
            studio::reload_on(line, &token).await
        };
        let _ = tokio::time::timeout(std::time::Duration::from_secs(6), apply).await;
    }
    Ok(StudioStructureInfo { blocks: structure.blocks.len() as u32, size: [structure.size.0, structure.size.1, structure.size.2] })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_sync_targets(app: AppHandle, id: String) -> Result<Vec<StudioSyncTarget>, String> {
    let instance = instance_by_id(&app, &id)?;
    let everyone = load_instances(&app)?;
    let mut network: Vec<String> = Vec::new();
    for proxy in everyone.iter().filter(|one| one.core == "Velocity" && one.panel_host.is_empty()) {
        let Some(text) = server_text(&app, proxy, "velocity.toml").await.ok().flatten() else { continue };
        let Ok(config) = network::proxy::read_velocity(&text) else { continue };
        let listed = |one: &ServerInstance| {
            let port = backend_port(one);
            backend_address(&app, proxy, one).is_ok_and(|address| config.servers.iter().any(|(_, at)| same_backend(at, &address, port)))
        };
        if listed(&instance) {
            network.extend(everyone.iter().filter(|one| one.id != instance.id && listed(one)).map(|one| one.id.clone()));
        }
    }
    let mut out: Vec<StudioSyncTarget> = everyone
        .into_iter()
        .filter(|one| one.id != instance.id && studio_supported(one))
        .map(|one| StudioSyncTarget { network: network.contains(&one.id), id: one.id, name: one.name, core: one.core })
        .collect();
    out.sort_by(|a, b| b.network.cmp(&a.network).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_sync(app: AppHandle, id: String, targets: Vec<String>, mirror: bool) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    let root = studio_root(&instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    let mut lines = Vec::new();
    for target in targets.iter().filter(|one| **one != id) {
        let Ok(to) = instance_by_id(&app, target) else { continue };
        note_writes(&app, &to.id, "studio_sync", &serde_json::json!({ "from": instance.id, "mirror": mirror }), "host");
        lines.push(match studio_copy_to(&app, &instance, root, &to, mirror).await {
            Ok(line) => line,
            Err(error) => format!("{}: {error}", to.name),
        });
    }
    Ok(lines)
}

async fn studio_copy_to(app: &AppHandle, from: &ServerInstance, root: &str, to: &ServerInstance, mirror: bool) -> Result<String, String> {
    let to_root = studio_root(to).ok_or("It has no studio (Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin only).")?;
    let (mut copied, mut removed) = (0usize, 0usize);
    for kind in studio_kinds(to) {
        let names: Vec<String> = server_names(app, from, &format!("{root}/{kind}"))
            .await
            .into_iter()
            .filter(|(name, dir, _)| !dir && name.strip_suffix(".json").is_some_and(studio::valid_id))
            .map(|(name, _, _)| name)
            .collect();
        for name in &names {
            if let Some(text) = server_text(app, from, &format!("{root}/{kind}/{name}")).await? {
                server_write_text(app, to, &format!("{to_root}/{kind}/{name}"), &text).await?;
                copied += 1;
            }
        }
        if mirror {
            for (name, dir, _) in server_names(app, to, &format!("{to_root}/{kind}")).await {
                if !dir && name.strip_suffix(".json").is_some_and(studio::valid_id) && !names.contains(&name) {
                    server_remove_file(app, to, &format!("{to_root}/{kind}/{name}")).await?;
                    removed += 1;
                }
            }
        }
    }
    let modded = studio_in_mod(to);
    let assets = if modded { Vec::new() } else { studio_asset_rows(app, from, root).await };
    for asset in &assets {
        let bytes =
            server_bytes(app, from, &format!("{root}/assets/{}/{}", asset.folder, asset.file), studio::pack::MOST_SOUND as u64).await?;
        server_write_bytes(app, to, &format!("{to_root}/assets/{}/{}", asset.folder, asset.file), &bytes).await?;
        copied += 1;
    }
    if mirror && !modded {
        for asset in studio_asset_rows(app, to, to_root).await {
            if !assets.iter().any(|one| one.folder == asset.folder && one.file == asset.file) {
                server_remove_file(app, to, &format!("{to_root}/assets/{}/{}", asset.folder, asset.file)).await?;
                removed += 1;
            }
        }
    }
    if !modded {
        if let Some(ids) = server_text(app, from, &format!("{root}/pack/ids.json")).await? {
            server_write_text(app, to, &format!("{to_root}/pack/ids.json"), &ids).await?;
        }
        studio_main_world(app, to).await?;
        studio_pack_write(app, to, to_root).await?;
    }
    let applied = if addons::pumpkin::is_pumpkin(&to.core) {
        pumpkin_reload(app, to).await
    } else {
        let apply = async {
            let (line, token, _conn) = studio_line(app, to).await?;
            studio::reload_on(line, &token).await
        };
        matches!(tokio::time::timeout(std::time::Duration::from_secs(6), apply).await, Ok(Ok(_)))
    };
    let mut line = format!("{}: copied {copied} files", to.name);
    if removed > 0 {
        line.push_str(&format!(", removed {removed}"));
    }
    line.push_str(if applied { ", running with them now." } else { ". It picks them up when it next runs." });
    Ok(line)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_held_item(app: AppHandle, id: String, player: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    studio_held_ask(&app, &instance, studio::held::ASK_FILE, |nonce| Ok(serde_json::json!({ "player": player, "nonce": nonce }))).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_set_held_item(app: AppHandle, id: String, player: String, item: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let pumpkin = addons::pumpkin::is_pumpkin(&instance.core);
    studio_held_ask(&app, &instance, studio::held::SET_FILE, |nonce| studio::held::set_request(&player, nonce, &item, pumpkin)).await
}

async fn studio_held_ask(
    app: &AppHandle,
    instance: &ServerInstance,
    file: &str,
    request: impl FnOnce(u64) -> Result<serde_json::Value, String>,
) -> Result<String, String> {
    let value = studio_live_ask(app, instance, file, studio::held::ANSWER_FILE, request).await?;
    studio::held::read_answer(&value)
}

async fn studio_live_ask(
    app: &AppHandle,
    instance: &ServerInstance,
    file: &str,
    answer_file: &str,
    request: impl FnOnce(u64) -> Result<serde_json::Value, String>,
) -> Result<serde_json::Value, String> {
    let root = studio_root(instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf, Fabric, NeoForge or Pumpkin server.")?;
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis() as u64).unwrap_or(1);
    let request = request(nonce)?;
    server_write_text(app, instance, &format!("{root}/{file}"), &request.to_string()).await?;
    let answer = format!("{root}/{answer_file}");
    for _ in 0..24 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let Some(text) = server_text(app, instance, &answer).await.ok().flatten() else { continue };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        if value.get("nonce").and_then(serde_json::Value::as_u64) == Some(nonce) {
            return Ok(value);
        }
    }
    Err("The add-on didn't answer. Is the server running with the Monolab add-on, and the player online?".into())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn studio_test_event(
    app: AppHandle,
    id: String,
    event: String,
    rule: String,
    player: String,
    vars: std::collections::BTreeMap<String, String>,
) -> Result<Vec<studio::held::TestRun>, String> {
    let instance = instance_by_id(&app, &id)?;
    let value = studio_live_ask(&app, &instance, studio::held::FIRE_FILE, studio::held::FIRED_FILE, |nonce| {
        Ok(serde_json::json!({ "nonce": nonce, "event": event, "rule": rule, "player": player, "vars": vars }))
    })
    .await?;
    studio::held::read_runs(&value)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn studio_template(kind: String, name: String) -> Result<String, String> {
    studio::path_of(studio::PAPER_ROOT, &kind, &name)?;
    Ok(studio::template(&kind, &name))
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) fn studio_worldgen_preview(
    generator: String,
    seed: String,
    world: String,
    x: i32,
    z: i32,
    size: u32,
    step: u32,
) -> Result<studio::WorldgenPreview, String> {
    studio::worldgen_preview(&generator, &seed, &world, x, z, size, step)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_texture_animation(app: AppHandle, id: String, path: String) -> Result<Option<TextureAnimation>, String> {
    let beside = format!("{path}.mcmeta");
    let instance = instance_by_id(&app, &id)?;
    let text = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        match api.read_text(&target, &beside).await {
            Ok(text) => text,
            Err(_) => return Ok(None),
        }
    } else if instance.remote_host.is_empty() {
        let at = match app::paths::resolve_in_server(Path::new(&instance.path), &beside) {
            Ok(at) => at,
            Err(_) => return Ok(None),
        };
        match fs::read_to_string(&at) {
            Ok(text) => text,
            Err(_) => return Ok(None),
        }
    } else {
        match far_read(&app, &instance, &beside).await {
            Ok(text) => text,
            Err(_) => return Ok(None),
        }
    };
    Ok(read_animation(&text))
}
