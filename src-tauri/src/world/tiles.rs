use crate::app::locks::LockExt;
use crate::*;

pub(crate) const TILE: u32 = 128;

#[derive(serde::Deserialize)]
struct MeshAsk {
    area: world::blockview::BlockArea,
    joined: bool,
}

pub(crate) fn map_tile_protocol(app: AppHandle, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    tauri::async_runtime::spawn(async move {
        let uri = request.uri();
        let probe = uri.query().is_some_and(|query| query.split('&').any(|one| one == "probe"));
        let parts: Vec<String> = uri.path().trim_start_matches('/').split('/').map(web::unescape).collect();
        if let [kind, id, ask] = parts.as_slice() {
            let answer = match kind.as_str() {
                "mesh" => match serde_json::from_str::<MeshAsk>(ask) {
                    Ok(ask) => drawn_tile(app, id, ask.area, ask.joined).await,
                    Err(_) => Err("Bad map tile address.".to_string()),
                },
                "redraw" => redrawn_tile(app, id, request.body().clone()).await,
                _ => Err("Bad map tile address.".to_string()),
            };
            let builder = tauri::http::Response::builder().header("Access-Control-Allow-Origin", "*").header("Cache-Control", "no-store");
            let response = match answer {
                Ok(bytes) => builder.status(200).header("Content-Type", "application/octet-stream").body(bytes),
                Err(error) => builder.status(500).header("Content-Type", "text/plain; charset=utf-8").body(error.into_bytes()),
            };
            responder.respond(response.unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
            return;
        }
        let answer = match parts.as_slice() {
            [id, layer, z, tx, ty, mode] => match (z.parse(), tx.parse(), ty.parse()) {
                (Ok(z), Ok(tx), Ok(ty)) => map_tile_png(app, id.clone(), Some(layer.clone()), z, tx, ty, mode == "n").await,
                _ => Err("Bad map tile address.".to_string()),
            },
            _ => Err("Bad map tile address.".to_string()),
        };
        let builder = tauri::http::Response::builder()
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Expose-Headers", "X-Partial");
        let response = match answer {
            Ok((png, partial)) => builder
                .status(if probe { 204 } else { 200 })
                .header("Content-Type", "image/png")
                .header("X-Partial", if partial { "1" } else { "0" })
                .body(if probe { Vec::new() } else { png.to_vec() }),
            Err(error) => builder.status(500).header("Content-Type", "text/plain; charset=utf-8").body(error.into_bytes()),
        };
        responder.respond(response.unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
    });
}

pub(crate) async fn map_tile_png(
    app: AppHandle,
    id: String,
    realm: Option<String>,
    z: i32,
    tx: i32,
    ty: i32,
    night: bool,
) -> Result<(Arc<Vec<u8>>, bool), String> {
    let z = z.clamp(-4, 5);
    let realm_name = world::worldmap::realm_key(realm.as_deref().unwrap_or("overworld"));
    let key = (id.clone(), if night { format!("{realm_name}#night") } else { realm_name.clone() }, z, tx, ty);
    let (cells, coarse, tiles, palettes, index) = {
        let state = app.state::<AppState>();
        if let Some(found) = state.map_tiles.locked().get(&key) {
            return Ok((found.clone(), false));
        }
        let index = state.map_index.locked().get(&(id.clone(), realm_name.clone())).cloned();
        (state.map_cells.clone(), state.map_coarse.clone(), state.map_tiles.clone(), state.map_palettes.clone(), index)
    };
    let instance = instance_by_id(&app, &id)?;

    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let bpp = 2f32.powi(z);
            let span = (TILE as f32 * bpp) as i32;
            let saved = index.as_ref().and_then(|known| {
                use std::hash::{Hash, Hasher};
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                ("tile-v2", night, z).hash(&mut hasher);
                for rz in (ty * span).div_euclid(512) - 1..=((ty + 1) * span - 1).div_euclid(512) + 1 {
                    for rx in (tx * span).div_euclid(512) - 1..=((tx + 1) * span - 1).div_euclid(512) + 1 {
                        if let Some(stamp) = known.get(&(rx, rz)) {
                            (rx, rz, format!("{stamp:?}")).hash(&mut hasher);
                        }
                    }
                }
                let dir = instance_data_dir(&app, &id).ok()?.join("map-tiles").join(&realm_name);
                let name = format!("{}{z}_{tx}_{ty}", if night { "n" } else { "d" });
                Some((dir.join(format!("{name}.png")), dir.join(format!("{name}.sig")), format!("{:016x}", hasher.finish())))
            });
            if let Some((png, sig, hash)) = &saved {
                if fs::read_to_string(sig).ok().as_deref() == Some(hash.as_str()) {
                    if let Ok(bytes) = fs::read(png) {
                        let bytes = Arc::new(bytes);
                        tiles.locked().insert(key, bytes.clone());
                        return Ok((bytes, false));
                    }
                }
            }
            let (palette, palette_failed) = instance_palette(&app, &instance, &palettes);
            let missed = std::cell::Cell::new(false);
            let scale = world::worldmap::shrink_for(z);
            let full = |rx: i32, rz: i32| -> Arc<world::worldmap::Tile> {
                let key = (id.clone(), realm_name.clone(), rx, rz);
                if let Some(found) = cells.locked().get(&key) {
                    return found.clone();
                }
                let stamp = match index.as_ref() {
                    Some(known) => match known.get(&(rx, rz)) {
                        Some(stamp) => Some(*stamp),
                        None => return world::worldmap::Tile::blank(),
                    },
                    None => None,
                };
                let read = map_region_bytes(&app, &instance, &realm_name, rx, rz, stamp);
                let Ok(found) = read else {
                    missed.set(true);
                    return world::worldmap::Tile::blank();
                };
                let one =
                    found.and_then(|bytes| world::worldmap::parse_tile(&bytes)).map(Arc::new).unwrap_or_else(world::worldmap::Tile::blank);
                if scale == 1 && one.present {
                    cells.locked().insert(key, one.clone());
                }
                one
            };
            let mut fetch = |rx: i32, rz: i32| -> Arc<world::worldmap::Tile> {
                if scale == 1 {
                    return full(rx, rz);
                }
                let stamp = index.as_ref().and_then(|known| known.get(&(rx, rz)).copied());
                let key = (id.clone(), realm_name.clone(), rx, rz, scale, stamp);
                if stamp.is_some() {
                    if let Some(found) = coarse.locked().get(&key) {
                        return found.clone();
                    }
                }
                let whole = full(rx, rz);
                if !whole.present {
                    return whole;
                }
                let small = Arc::new(whole.shrink(scale));
                if stamp.is_some() {
                    coarse.locked().insert(key, small.clone());
                }
                small
            };
            let map = Arc::new(world::worldmap::render_view(
                &mut fetch,
                &palette,
                tx * span,
                ty * span,
                TILE,
                TILE,
                bpp,
                night,
                world::worldmap::void_color(&realm_name),
            )?);
            if missed.get() || palette_failed {
                return Ok((map, true));
            }
            tiles.locked().insert(key, map.clone());
            if let Some((png, sig, hash)) = saved {
                if let Some(dir) = png.parent() {
                    let _ = fs::create_dir_all(dir);
                }
                if fs::write(&png, map.as_slice()).is_ok() {
                    let _ = fs::write(&sig, hash);
                }
            }
            Ok((map, false))
        })
    })
    .await
    .map_err(|error| format!("Could not draw the map tile: {error}"))?
}

pub(crate) fn instance_palette(
    app: &AppHandle,
    instance: &ServerInstance,
    palettes: &Arc<Mutex<HashMap<String, Arc<world::worldmap::Palette>>>>,
) -> (Arc<world::worldmap::Palette>, bool) {
    static PALETTE_LOAD: Mutex<()> = Mutex::new(());
    let _loading = PALETTE_LOAD.locked();
    if let Some(found) = palettes.locked().get(&instance.id).cloned() {
        return (found, false);
    }
    let mut failed = false;
    let mut read = |name: &str| {
        map_file_bytes(app, instance, name).unwrap_or_else(|_| {
            failed = true;
            None
        })
    };
    let grass = read("grass.png");
    let foliage = read("foliage.png");
    let palette_json = read("palette.json").unwrap_or_default();
    const DRAFT: &[u8] = b"\"vanilla\":false";
    if palette_json.windows(DRAFT.len()).any(|one| one == DRAFT) {
        supply_client_jar(app, instance);
    }
    let one = Arc::new(world::worldmap::Palette::parse(&palette_json, grass.as_deref(), foliage.as_deref()));
    if !failed {
        palettes.locked().insert(instance.id.clone(), one.clone());
    }
    (one, failed)
}

pub(crate) fn map_tile_folder(instance: &ServerInstance, realm: &str) -> String {
    let base = if is_far(instance) {
        format!("{}/map", remote_addon_data_dir(instance))
    } else {
        server::events::event_folder(Path::new(&instance.path)).join("map").to_string_lossy().into_owned()
    };
    if realm.is_empty() {
        base
    } else {
        format!("{base}/{realm}")
    }
}

pub(crate) fn supply_client_jar(app: &AppHandle, instance: &ServerInstance) {
    static TRIED: std::sync::OnceLock<Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    let version = if addons::pumpkin::is_pumpkin(&instance.core) {
        pumpkin_game_version(&instance.version)
    } else {
        instance.version.trim().to_string()
    };
    if !looks_like_version(&version) {
        return;
    }
    let tried = TRIED.get_or_init(Default::default);
    if !tried.locked().insert(format!("{}|{version}", instance.id)) {
        return;
    }
    let (app, instance) = (app.clone(), instance.clone());
    std::thread::spawn(move || {
        let done = (|| -> Result<(), String> {
            let jar = world::textures::client_jar(&app, &version)?;
            if addons::pumpkin::is_pumpkin(&instance.core) {
                return supply_map_palette(&app, &instance, &jar);
            }
            let name = format!("client-{version}.jar");
            let folder = map_tile_folder(&instance, "");
            if is_far(&instance) {
                let bytes = fs::read(&jar).map_err(|error| error.to_string())?;
                tauri::async_runtime::block_on(far_upload(&app, &instance, &format!("{folder}/{name}"), &bytes, &name))
            } else {
                let target = Path::new(&folder).join(&name);
                fs::copy(&jar, &target).map(|_| ()).map_err(|error| error.to_string())
            }
        })();
        if let Err(error) = done {
            eprintln!("[map] Could not supply the client jar: {error}");
        }
    });
}

pub(crate) fn pumpkin_game_version(version: &str) -> String {
    let version = match server::events::pumpkin_target(version) {
        Some(target) if version == addons::forks::PUMPKIN_FORK => target.games.first().map(String::as_str).unwrap_or(version),
        _ => version,
    };
    version.split('+').nth(1).and_then(|rest| rest.split('-').next()).unwrap_or_default().trim().to_string()
}

pub(crate) fn supply_map_palette(app: &AppHandle, instance: &ServerInstance, jar: &Path) -> Result<(), String> {
    let palette = world::textures::map_palette(jar)?;
    let folder = map_tile_folder(instance, "");
    let mut files = vec![("palette.json", palette.json.into_bytes())];
    files.extend(palette.grass.map(|bytes| ("grass.png", bytes)));
    files.extend(palette.foliage.map(|bytes| ("foliage.png", bytes)));
    for (name, bytes) in files.iter().rev() {
        if is_far(instance) {
            tauri::async_runtime::block_on(far_upload(app, instance, &format!("{folder}/{name}"), bytes, name))?;
        } else {
            fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
            fs::write(Path::new(&folder).join(name), bytes).map_err(|error| error.to_string())?;
        }
    }
    let state = app.state::<AppState>();
    state.map_palettes.locked().remove(&instance.id);
    state.map_tiles.locked().retain(|key, _| key.0 != instance.id);
    for (key, stamps) in state.map_index.locked().iter_mut() {
        if key.0 == instance.id {
            *stamps = Arc::new(RegionStamps::default());
        }
    }
    if let Ok(dir) = instance_data_dir(app, &instance.id) {
        let _ = fs::remove_dir_all(dir.join("map-tiles"));
    }
    Ok(())
}

pub(crate) fn map_file_bytes(app: &AppHandle, instance: &ServerInstance, name: &str) -> Result<Option<Vec<u8>>, String> {
    let folder = map_tile_folder(instance, "");
    if !is_far(instance) {
        return match fs::read(Path::new(&folder).join(name)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        };
    }
    const LIMIT: u64 = 16 * 1024 * 1024;
    let relative = format!("{folder}/{name}");
    let read = tauri::async_runtime::block_on(async {
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(app, instance)?;
            api.read_bytes(&target, &relative, LIMIT).await
        } else {
            remote::read_bytes(app, &instance.remote_host, &instance.path, &relative, LIMIT).await
        }
    });
    match read {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if remote::is_missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn map_region_bytes(
    app: &AppHandle,
    instance: &ServerInstance,
    realm: &str,
    rx: i32,
    rz: i32,
    stamp: Option<(u64, u64)>,
) -> Result<Option<Vec<u8>>, String> {
    let name = format!("{realm}/{}", world::worldmap::tile_name(rx, rz));
    let (Some((at, size)), true) = (stamp, is_far(instance)) else {
        return map_file_bytes(app, instance, &name);
    };
    let root = instance_data_dir(app, &instance.id)?.join("map-cache");
    let folder = root.join(realm);
    let kept = world::keep::file_name(rx, rz, (at, size), "mnm");
    if let Some(bytes) = world::keep::read(&folder.join(&kept)) {
        return Ok(Some(bytes));
    }
    let found = map_file_bytes(app, instance, &name)?;
    if let Some(bytes) = &found {
        world::keep::save(&folder, &world::keep::prefix(rx, rz), &kept, bytes);
        world::keep::trim(&root, world::keep::MOST_MAP);
    }
    Ok(found)
}

pub(crate) fn changed_regions(old: &RegionStamps, fresh: &RegionStamps) -> Vec<(i32, i32)> {
    let mut out: Vec<(i32, i32)> = fresh
        .iter()
        .filter(|(spot, stamp)| old.get(spot) != Some(stamp))
        .map(|(spot, _)| *spot)
        .chain(old.keys().filter(|spot| !fresh.contains_key(spot)).copied())
        .collect();
    out.sort_unstable();
    out
}

pub(crate) fn tile_touches_region(z: i32, tx: i32, ty: i32, rx: i32, rz: i32) -> bool {
    let span = (TILE as f64 * 2f64.powi(z)) as i64;
    let (left, top) = (tx as i64 * span, ty as i64 * span);
    let (rleft, rtop) = (rx as i64 * 512 - 1, rz as i64 * 512 - 1);
    left < rleft + 514 && rleft < left + span && top < rtop + 514 && rtop < top + span
}
