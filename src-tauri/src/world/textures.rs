use crate::app::data_root::MonolabDirs;
use crate::app::locks::LockExt;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use base64::Engine;
use image::{ImageFormat, RgbaImage};
use tauri::{AppHandle, Manager};
use zip::ZipArchive;

use super::blockext;
use super::createdeco;
use super::createparts;
use super::deco;
use super::mappacks::PickedPacks;
use super::modjars::{Assets, ModJars, Pack};
use super::obj;

const SIZE: u32 = 64;

const TOP: f32 = 1.0;
const LEFT: f32 = 0.80;
const RIGHT: f32 = 0.62;

static DRAWN: Mutex<Option<(String, HashMap<String, String>)>> = Mutex::new(None);
static ITEM_IDS: Mutex<Option<(String, Vec<String>)>> = Mutex::new(None);
static FILES: Mutex<Option<(String, HashMap<String, String>)>> = Mutex::new(None);
static RELEASES: Mutex<Option<(u64, Vec<String>, String)>> = Mutex::new(None);
const RELEASES_FRESH_SECONDS: u64 = 6 * 60 * 60;

fn cache_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().monolab_data_dir().ok()?.join("client-jars");
    fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

pub(crate) fn client_jar(app: &AppHandle, version: &str) -> Result<PathBuf, String> {
    let dir = cache_dir(app).ok_or("App folder not found.")?;
    let path = dir.join(format!("client-{version}.jar"));
    if path.is_file() {
        return Ok(path);
    }
    let client = crate::addons::client()?;
    let get = |url: &str| -> Result<serde_json::Value, String> {
        client.get(url).send().map_err(|error| error.to_string())?.json::<serde_json::Value>().map_err(|error| error.to_string())
    };
    let manifest = get("https://launchermeta.mojang.com/mc/game/version_manifest_v2.json")?;
    let entry = manifest
        .get("versions")
        .and_then(|value| value.as_array())
        .ok_or("Could not read the version list.")?
        .iter()
        .find(|one| one.get("id").and_then(|value| value.as_str()) == Some(version))
        .ok_or("This version is not in Mojang's list.")?;
    let url = entry.get("url").and_then(|value| value.as_str()).ok_or("The version has no URL.")?;
    let detail = get(url)?;
    let download = detail.pointer("/downloads/client").ok_or("This version has no client file.")?;
    let jar_url = download.get("url").and_then(|value| value.as_str()).ok_or("The client has no URL.")?;
    let want = download.get("sha1").and_then(|value| value.as_str()).unwrap_or_default().to_string();

    let staging = dir.join(format!(".client-{version}.part"));
    crate::download_file(&client, jar_url, &staging)?;
    if !want.is_empty() {
        if let Err(error) = crate::app::hashes::verify_sha1(&staging, &want) {
            let _ = fs::remove_file(&staging);
            return Err(error);
        }
    }
    fs::rename(&staging, &path).map_err(|error| error.to_string())?;
    Ok(path)
}

fn releases(app: &AppHandle) -> Result<(Vec<String>, String), String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|at| at.as_secs()).unwrap_or(0);
    let mut held = RELEASES.locked();
    if let Some((at, ids, latest)) = held.as_ref() {
        if now.saturating_sub(*at) < RELEASES_FRESH_SECONDS {
            return Ok((ids.clone(), latest.clone()));
        }
    }
    let saved = cache_dir(app).map(|dir| dir.join("versions.json"));
    let fetched = crate::addons::client().and_then(|client| {
        client
            .get("https://launchermeta.mojang.com/mc/game/version_manifest_v2.json")
            .send()
            .map_err(|error| error.to_string())?
            .json::<serde_json::Value>()
            .map_err(|error| error.to_string())
    });
    let manifest = match fetched {
        Ok(manifest) => {
            if let Some(path) = &saved {
                let _ = fs::write(path, manifest.to_string());
            }
            manifest
        }
        Err(error) => saved
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .ok_or_else(|| format!("Could not reach Mojang to see which version is needed: {error}"))?,
    };
    let ids: Vec<String> = manifest
        .get("versions")
        .and_then(|value| value.as_array())
        .map(|all| all.iter().filter_map(|one| one.get("id").and_then(|id| id.as_str()).map(str::to_string)).collect())
        .unwrap_or_default();
    let latest =
        manifest.pointer("/latest/release").and_then(|value| value.as_str()).ok_or("Could not read the version list.")?.to_string();
    *held = Some((now, ids.clone(), latest.clone()));
    Ok((ids, latest))
}

pub(crate) fn art_version(app: &AppHandle, version: &str) -> Result<String, String> {
    let version = version.trim();
    let (ids, latest) = releases(app)?;
    Ok(if ids.iter().any(|one| one == version) { version.to_string() } else { latest })
}

pub(crate) fn has_client(app: &AppHandle, version: &str) -> bool {
    cache_dir(app).is_some_and(|dir| dir.join(format!("client-{version}.jar")).is_file())
}

pub(crate) fn safe_texture_path(path: &str) -> bool {
    path.ends_with(".png")
        && !path.contains("..")
        && !path.starts_with('/')
        && path.len() <= 160
        && path.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || matches!(one, b'_' | b'-' | b'/' | b'.'))
}

pub fn files(app: &AppHandle, version: &str, paths: &[String]) -> Result<HashMap<String, String>, String> {
    let mut held = FILES.locked();
    if held.as_ref().map(|(at, _)| at.as_str()) != Some(version) {
        *held = Some((version.to_string(), HashMap::new()));
    }
    let (_, cache) = held.as_mut().expect("Just added");
    let missing: Vec<&String> = paths.iter().filter(|one| safe_texture_path(one) && !cache.contains_key(*one)).collect();
    if !missing.is_empty() {
        let mut zip = Pack::layered(&[], 0, &[client_jar(app, version)?]);
        for one in missing {
            let bytes = read(&mut zip, &format!("assets/minecraft/textures/{one}"));
            let url = bytes.map(|bytes| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
            cache.insert(one.clone(), url.unwrap_or_default());
        }
    }
    Ok(paths.iter().filter_map(|one| cache.get(one).filter(|url| !url.is_empty()).map(|url| (one.clone(), url.clone()))).collect())
}

fn read<A: Assets>(zip: &mut A, name: &str) -> Option<Vec<u8>> {
    zip.bytes(name)
}

fn model_textures<A: Assets>(zip: &mut A, start: &str) -> HashMap<String, String> {
    let mut found: HashMap<String, String> = HashMap::new();
    let mut next = Some(start.to_string());
    for _ in 0..5 {
        let Some(name) = next.take() else { break };
        let (space, at) = split_id(&name);
        let path = format!("assets/{space}/models/{at}.json");
        let Some(raw) = read(zip, &path) else { break };
        let Ok(model) = serde_json::from_slice::<serde_json::Value>(&raw) else {
            break;
        };
        if let Some(map) = model.get("textures").and_then(|one| one.as_object()) {
            for (key, value) in map {
                found.entry(key.clone()).or_insert_with(|| value.as_str().unwrap_or_default().to_string());
            }
        }
        next = model.get("parent").and_then(|one| one.as_str()).map(|one| one.trim_start_matches("minecraft:").to_string());
    }
    found
}

fn resolve(map: &HashMap<String, String>, key: &str) -> Option<String> {
    let mut at = map.get(key)?.clone();
    for _ in 0..5 {
        let Some(rest) = at.strip_prefix('#') else {
            return Some(at.trim_start_matches("minecraft:").to_string());
        };
        at = map.get(rest)?.clone();
    }
    None
}

fn face<A: Assets>(zip: &mut A, name: &str) -> Option<RgbaImage> {
    let (namespace, path) = split_id(name);
    let (path, cut) = path.split_once('+').map_or((path, None), |(path, cut)| (path, Some(cut)));
    let raw = read(zip, &format!("assets/{namespace}/textures/{path}.png"))?;
    let full = image::load_from_memory(&raw).ok()?.to_rgba8();
    let width = full.width();
    if let Some((side, cell)) = cut.and_then(|one| one.split_once('.')) {
        let (side, cell): (u32, u32) = (side.parse().ok()?, cell.parse().ok()?);
        let wide = width.checked_div(side).filter(|one| *one > 0 && cell < side * side && full.height() >= width)?;
        return Some(image::imageops::crop_imm(&full, cell % side * wide, cell / side * wide, wide, wide).to_image());
    }
    if full.height() > width {
        return Some(image::imageops::crop_imm(&full, 0, 0, width, width).to_image());
    }
    Some(full)
}

fn shade(pixel: image::Rgba<u8>, amount: f32) -> image::Rgba<u8> {
    let go = |one: u8| (f32::from(one) * amount).round().clamp(0.0, 255.0) as u8;
    image::Rgba([go(pixel[0]), go(pixel[1]), go(pixel[2]), pixel[3]])
}

fn invert(a: (f32, f32), b: (f32, f32), point: (f32, f32)) -> Option<(f32, f32)> {
    let det = a.0 * b.1 - a.1 * b.0;
    if det.abs() < f32::EPSILON {
        return None;
    }
    let u = (point.0 * b.1 - point.1 * b.0) / det;
    let v = (a.0 * point.1 - a.1 * point.0) / det;
    Some((u, v))
}

fn cube(top: &RgbaImage, left: &RgbaImage, right: &RgbaImage) -> RgbaImage {
    let s = SIZE as f32;
    let mut out = RgbaImage::new(SIZE, SIZE);
    #[allow(clippy::type_complexity)]
    let faces: [((f32, f32), (f32, f32), (f32, f32), &RgbaImage, f32); 3] = [
        ((0.0, s / 4.0), (s / 2.0, -s / 4.0), (s / 2.0, s / 4.0), top, TOP),
        ((0.0, s / 4.0), (s / 2.0, s / 4.0), (0.0, s / 2.0), left, LEFT),
        ((s / 2.0, s / 2.0), (s / 2.0, -s / 4.0), (0.0, s / 2.0), right, RIGHT),
    ];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let point = (x as f32 + 0.5, y as f32 + 0.5);
            for (origin, along, down, texture, amount) in &faces {
                let moved = (point.0 - origin.0, point.1 - origin.1);
                let Some((u, v)) = invert(*along, *down, moved) else {
                    continue;
                };
                if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                    continue;
                }
                let tx = ((u * texture.width() as f32) as u32).min(texture.width() - 1);
                let ty = ((v * texture.height() as f32) as u32).min(texture.height() - 1);
                let pixel = *texture.get_pixel(tx, ty);
                if pixel[3] == 0 {
                    continue;
                }
                out.put_pixel(x, y, shade(pixel, *amount));
                break;
            }
        }
    }
    out
}

fn flat(texture: &RgbaImage) -> RgbaImage {
    image::imageops::resize(texture, SIZE, SIZE, image::imageops::FilterType::Nearest)
}

fn to_data_url(image: &RgbaImage) -> Option<String> {
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
}

fn item_model<A: Assets>(zip: &mut A, id: &str) -> (String, Option<String>) {
    fn find(value: &serde_json::Value) -> Option<(Option<String>, Option<String>)> {
        match value {
            serde_json::Value::Object(map) => {
                let kind = map.get("type").and_then(|one| one.as_str()).unwrap_or_default();
                let named =
                    |key: &str| map.get(key).and_then(|one| one.as_str()).map(|one| one.trim_start_matches("minecraft:").to_string());
                if kind == "minecraft:model" || kind == "model" {
                    if let Some(model) = named("model") {
                        return Some((Some(model), None));
                    }
                }
                if kind == "minecraft:special" || kind == "special" {
                    let special = map.get("model").and_then(|one| one.get("type")).and_then(|one| one.as_str());
                    return Some((named("base"), special.map(|one| one.trim_start_matches("minecraft:").to_string())));
                }
                map.values().find_map(find)
            }
            serde_json::Value::Array(list) => list.iter().find_map(find),
            _ => None,
        }
    }
    let (space, path) = split_id(id);
    let found = json_at(zip, &format!("assets/{space}/items/{path}.json")).and_then(|one| find(&one));
    let (model, special) = found.unwrap_or((None, None));
    let model = model.unwrap_or_else(|| {
        let item = format!("item/{path}");
        if zip.has(&format!("assets/{space}/models/{item}.json")) {
            format!("{space}:{item}")
        } else {
            format!("{space}:block/{path}")
        }
    });
    (model, special)
}

fn shield<A: Assets>(zip: &mut A) -> Option<RgbaImage> {
    let raw = ["entity/shield/shield_base_nopattern", "entity/shield_base_nopattern"]
        .iter()
        .find_map(|name| read(zip, &format!("assets/minecraft/textures/{name}.png")))?;
    let full = image::load_from_memory(&raw).ok()?.to_rgba8();
    let unit = full.width() / 64;
    if unit == 0 {
        return None;
    }
    let front = image::imageops::crop_imm(&full, unit, unit, 12 * unit, 22 * unit).to_image();
    let mut square = RgbaImage::new(22 * unit, 22 * unit);
    image::imageops::overlay(&mut square, &front, i64::from(5 * unit), 0);
    Some(flat(&square))
}

struct Jar<'a, A>(&'a mut A);

impl<A: Assets> crate::studio::model_icon::Source for Jar<'_, A> {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        read(self.0, path)
    }
}

fn draw<A: Assets>(zip: &mut A, cache: &mut HashMap<String, Option<RgbaImage>>, id: &str) -> Option<RgbaImage> {
    if let Some(image) = crate::studio::model_icon::draw_item(&mut Jar(zip), cache, id, SIZE) {
        return Some(image);
    }
    let (space, path) = split_id(id);
    if let Some(texture) = face(zip, &format!("{space}:item/{path}")) {
        return Some(flat(&texture));
    }
    let (model, special) = item_model(zip, id);
    if special.as_deref() == Some("shield") {
        if let Some(image) = shield(zip) {
            return Some(image);
        }
    }
    let map = model_textures(zip, &model);
    let pick = |keys: &[&str]| -> Option<String> { keys.iter().find_map(|key| resolve(&map, key)) };
    if let Some(texture) = pick(&["layer0"]).and_then(|name| face(zip, &name)) {
        return Some(flat(&texture));
    }
    if model.ends_with("_bed_head") {
        if let Some(texture) = pick(&["up"]).and_then(|name| face(zip, &name)) {
            return Some(flat(&texture));
        }
    }
    let particle = pick(&["particle"]);
    let top = pick(&["up", "top", "end", "all", "texture"]);
    let side = pick(&["side", "north", "all", "texture"]);
    let Some(top) = top.or_else(|| {
        ["_top", ""].iter().find_map(|tail| {
            let name = format!("{space}:block/{path}{tail}");
            face(zip, &name).is_some().then_some(name)
        })
    }) else {
        return particle.and_then(|name| face(zip, &name)).map(|texture| flat(&texture));
    };
    let side = side.unwrap_or_else(|| top.clone());
    let top_image = face(zip, &top)?;
    let side_image = face(zip, &side)?;
    Some(cube(&top_image, &side_image, &side_image))
}

pub fn icons(app: &AppHandle, version: &str, ids: &[String]) -> Result<HashMap<String, String>, String> {
    let mut held = DRAWN.locked();
    if held.as_ref().map(|(at, _)| at.as_str()) != Some(version) {
        *held = Some((version.to_string(), HashMap::new()));
    }
    let (_, cache) = held.as_mut().expect("Just added");

    let missing: Vec<String> =
        ids.iter().map(|one| one.trim_start_matches("minecraft:").to_string()).filter(|one| !cache.contains_key(one)).collect();
    if !missing.is_empty() {
        let mut zip = Pack::layered(&[], 0, &[client_jar(app, version)?]);
        let mut pictures = HashMap::new();
        for id in missing {
            let drawn = draw(&mut zip, &mut pictures, &id).and_then(|one| to_data_url(&one));
            cache.insert(id, drawn.unwrap_or_default());
        }
    }
    Ok(ids
        .iter()
        .filter_map(|one| {
            let key = one.trim_start_matches("minecraft:").to_string();
            let found = cache.get(&key)?;
            (!found.is_empty()).then(|| (one.clone(), found.clone()))
        })
        .collect())
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
pub struct ItemPictures {
    pub icons: HashMap<String, String>,
    pub waiting: bool,
}

const MOST_ITEMS: usize = 400;

pub fn server_icons(app: &AppHandle, version: &str, packs: &PickedPacks, mods: &ModJars, ids: &[String]) -> Result<ItemPictures, String> {
    let wanted: Vec<&String> = ids.iter().filter(|one| safe_item(one)).take(MOST_ITEMS).collect();
    let mut shaped: Vec<String> = Vec::new();
    {
        let mut held = LOOKS.locked();
        let LookCache { pack, items, .. } = look_cache(&mut held, app, version, packs, mods)?;
        let mut pictures = HashMap::new();
        for id in &wanted {
            let key = id.trim_start_matches("minecraft:");
            if items.contains_key(key) {
                continue;
            }
            match plain_picture(pack, &mut pictures, key) {
                Some(image) => {
                    items.insert(key.to_string(), to_data_url(&image).unwrap_or_default());
                }
                None => shaped.push(key.to_string()),
            }
        }
        pack.close();
    }
    let looks = if shaped.is_empty() { BlockSkins::default() } else { block_skins(app, version, packs, mods, &shaped, |_| None)? };
    let mut held = LOOKS.locked();
    let LookCache { pack, items, .. } = look_cache(&mut held, app, version, packs, mods)?;
    let mut pictures = HashMap::new();
    for key in shaped {
        let drawn = looks.looks.get(&key).and_then(|look| look_picture(look, &looks.files)).or_else(|| draw(pack, &mut pictures, &key));
        items.insert(key, drawn.and_then(|one| to_data_url(&one)).unwrap_or_default());
    }
    let mut out = ItemPictures { waiting: mods.waiting, ..ItemPictures::default() };
    for id in wanted {
        if let Some(found) = items.get(id.trim_start_matches("minecraft:")).filter(|one| !one.is_empty()) {
            out.icons.insert(id.clone(), found.clone());
        }
    }
    pack.close();
    Ok(out)
}

fn plain_picture<A: Assets>(zip: &mut A, cache: &mut HashMap<String, Option<RgbaImage>>, id: &str) -> Option<RgbaImage> {
    if let Some(image) = crate::studio::model_icon::draw_item(&mut Jar(zip), cache, id, SIZE) {
        return Some(image);
    }
    let (space, path) = split_id(id);
    face(zip, &format!("{space}:item/{path}")).map(|texture| flat(&texture))
}

fn look_picture(look: &BlockLook, files: &HashMap<String, String>) -> Option<RgbaImage> {
    let sheets: HashMap<&str, RgbaImage> = look_textures(look)
        .iter()
        .filter_map(|name| {
            let (name, url) = files.get_key_value(name)?;
            let raw = base64::engine::general_purpose::STANDARD.decode(url.split_once(',')?.1).ok()?;
            Some((name.as_str(), image::load_from_memory(&raw).ok()?.to_rgba8()))
        })
        .collect();
    let paint = |tint: u32| [16, 8, 0].map(|shift| ((tint >> shift) & 255) as f32 / 255.0);
    let middle = |points: [[f32; 3]; 4]| points.map(|point| point.map(|one| one / 16.0 - 0.5));
    let mut patches = Vec::new();
    for part in &look.boxes {
        let ([x0, y0, z0], [x1, y1, z1]) =
            (<[f32; 3]>::try_from(part.from.as_slice()).ok()?, <[f32; 3]>::try_from(part.to.as_slice()).ok()?);
        for face in &part.faces {
            let Some(image) = sheets.get(face.texture.as_str()) else { continue };
            let mut points = match face.dir {
                0 => [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
                1 => [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
                2 => [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
                3 => [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]],
                4 => [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
                _ => [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
            };
            if let Some(spin) = &part.spin {
                let pivot = <[f32; 3]>::try_from(spin.origin.as_slice()).unwrap_or([8.0; 3]);
                points = points.map(|point| spun(point, spin.axis, spin.angle, pivot));
            }
            let [u0, v0, u1, v1] = <[f32; 4]>::try_from(face.uv.as_slice()).unwrap_or([0.0, 0.0, 16.0, 16.0]);
            let round = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
            let uvs = [0, 1, 2, 3].map(|at| round[(at + face.turn as usize) % 4]);
            patches.push(crate::studio::model_icon::Patch { points: middle(points), uvs, image, tint: paint(face.tint) });
        }
    }
    for quad in &look.quads {
        let (Some(image), Ok(p), Ok(uv)) =
            (sheets.get(quad.texture.as_str()), <[f32; 12]>::try_from(quad.points.as_slice()), <[f32; 8]>::try_from(quad.uvs.as_slice()))
        else {
            continue;
        };
        let round = [0, 1, 3, 2];
        let points = round.map(|at| [p[at * 3], p[at * 3 + 1], p[at * 3 + 2]]);
        let uvs = round.map(|at| [uv[at * 2] * 16.0, uv[at * 2 + 1] * 16.0]);
        patches.push(crate::studio::model_icon::Patch { points: middle(points), uvs, image, tint: paint(quad.tint) });
    }
    crate::studio::model_icon::draw_patches(&patches, SIZE)
}

fn spun(point: [f32; 3], axis: u8, angle: f32, pivot: [f32; 3]) -> [f32; 3] {
    let (sin, cos) = angle.to_radians().sin_cos();
    let [x, y, z] = [point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]];
    let [x, y, z] = match axis {
        0 => [x, y * cos - z * sin, y * sin + z * cos],
        1 => [x * cos + z * sin, y, z * cos - x * sin],
        _ => [x * cos - y * sin, x * sin + y * cos, z],
    };
    [x + pivot[0], y + pivot[1], z + pivot[2]]
}

fn safe_item(id: &str) -> bool {
    id.len() <= 200
        && !id.contains("..")
        && id.bytes().all(|one| one.is_ascii_lowercase() || one.is_ascii_digit() || matches!(one, b'_' | b'-' | b'.' | b'/' | b':'))
}

pub fn server_item_ids(app: &AppHandle, version: &str, packs: &PickedPacks, mods: &ModJars) -> Result<Vec<String>, String> {
    let mut held = LOOKS.locked();
    let pack = &look_cache(&mut held, app, version, packs, mods)?.pack;
    let names: Vec<&str> = pack.names().map(|(name, _)| name.as_str()).collect();
    let mut ids = ids_from(&names);
    ids.extend(mod_ids_from(&names));
    Ok(ids)
}

pub fn server_block_ids(app: &AppHandle, version: &str, packs: &PickedPacks, mods: &ModJars) -> Result<Vec<String>, String> {
    let mut held = LOOKS.locked();
    let pack = &look_cache(&mut held, app, version, packs, mods)?.pack;
    let mut own = Vec::new();
    let mut other = Vec::new();
    for (name, _) in pack.names() {
        let Some((space, rest)) = name.strip_prefix("assets/").and_then(|one| one.split_once('/')) else { continue };
        let Some(id) = rest.strip_prefix("blockstates/").and_then(|one| one.strip_suffix(".json")) else { continue };
        if id.is_empty() || id.contains('/') {
            continue;
        }
        if space == "minecraft" {
            own.push(id.to_string());
        } else {
            other.push(format!("{space}:{id}"));
        }
    }
    for list in [&mut own, &mut other] {
        list.sort();
        list.dedup();
    }
    own.extend(other);
    Ok(own)
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockProp {
    pub name: String,
    pub values: Vec<String>,
}

const FACINGS: [&str; 6] = ["north", "east", "south", "west", "up", "down"];

fn props_in<A: Assets>(zip: &mut A, block: &str) -> Vec<BlockProp> {
    let (block, _) = state_props(block);
    let (namespace, name) = split_id(&block);
    let Some(file) = json_at(zip, &format!("assets/{namespace}/blockstates/{name}.json")) else {
        return Vec::new();
    };
    let mut out: Vec<BlockProp> = Vec::new();
    let mut add = |name: &str, value: &str| {
        if name.is_empty() || value.is_empty() || value.starts_with('!') {
            return;
        }
        let at = out.iter().position(|one| one.name == name).unwrap_or_else(|| {
            out.push(BlockProp { name: name.to_string(), values: Vec::new() });
            out.len() - 1
        });
        if !out[at].values.iter().any(|one| one == value) {
            out[at].values.push(value.to_string());
        }
    };
    if let Some(variants) = file.get("variants").and_then(|one| one.as_object()) {
        for (name, value) in variants.keys().flat_map(|key| key.split(',')).filter_map(|pair| pair.split_once('=')) {
            add(name, value);
        }
    }
    fn walk(when: &serde_json::Value, add: &mut impl FnMut(&str, &str)) {
        for (key, value) in when.as_object().into_iter().flatten() {
            match value.as_array() {
                Some(list) => list.iter().for_each(|one| walk(one, add)),
                None => json_text(value).split('|').for_each(|one| add(key, one)),
            }
        }
    }
    for part in file.get("multipart").and_then(|one| one.as_array()).into_iter().flatten() {
        if let Some(when) = part.get("when") {
            walk(when, &mut add);
        }
    }
    for one in &mut out {
        if one.values.len() == 1 && matches!(one.values[0].as_str(), "true" | "false") {
            one.values = vec!["false".into(), "true".into()];
        }
        let place = |value: &String| FACINGS.iter().position(|side| side == value).map_or((1, 0), |at| (0, at as i64));
        one.values.sort_by_key(|value| value.parse::<i64>().map_or(place(value), |number| (0, number)));
    }
    out
}

pub fn block_props(app: &AppHandle, version: &str, packs: &PickedPacks, mods: &ModJars, block: &str) -> Result<Vec<BlockProp>, String> {
    if !safe_block_name(block) {
        return Ok(Vec::new());
    }
    let mut held = LOOKS.locked();
    let pack = &mut look_cache(&mut held, app, version, packs, mods)?.pack;
    let found = props_in(pack, block);
    pack.close();
    Ok(found)
}

fn mod_ids_from(names: &[&str]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let split = |name: &str, dir: &str| -> Option<String> {
        let (space, rest) = name.strip_prefix("assets/")?.split_once('/')?;
        let path = rest.strip_prefix(dir)?.strip_suffix(".json")?;
        (space != "minecraft" && !path.is_empty() && !path.contains('/')).then(|| format!("{space}:{path}"))
    };
    let modern: std::collections::HashSet<&str> = names
        .iter()
        .filter(|name| split(name, "items/").is_some())
        .filter_map(|name| name.strip_prefix("assets/")?.split_once('/').map(|one| one.0))
        .collect();
    for name in names {
        let space = name.strip_prefix("assets/").and_then(|one| one.split_once('/')).map_or("", |one| one.0);
        let found = if modern.contains(space) { split(name, "items/") } else { split(name, "models/item/") };
        out.extend(found);
    }
    out.sort();
    out.dedup();
    out
}

pub fn item_ids(app: &AppHandle, version: &str) -> Result<Vec<String>, String> {
    let mut held = ITEM_IDS.locked();
    if let Some((at, ids)) = held.as_ref() {
        if at == version {
            return Ok(ids.clone());
        }
    }
    let pack = Pack::layered(&[], 0, &[client_jar(app, version)?]);
    let names: Vec<&str> = pack.names().map(|(name, _)| name.as_str()).collect();
    let ids = ids_from(&names);
    *held = Some((version.to_string(), ids.clone()));
    Ok(ids)
}

pub fn block_ids(app: &AppHandle, version: &str) -> Result<Vec<String>, String> {
    let pack = Pack::layered(&[], 0, &[client_jar(app, version)?]);
    let mut ids: Vec<String> = pack
        .names()
        .filter_map(|(name, _)| name.strip_prefix("assets/minecraft/blockstates/")?.strip_suffix(".json"))
        .map(str::to_string)
        .collect();
    ids.sort();
    ids.dedup();
    Ok(ids)
}

fn ids_from(names: &[&str]) -> Vec<String> {
    let under = |dir: &str| -> Vec<String> {
        names
            .iter()
            .filter_map(|name| name.strip_prefix(dir)?.strip_suffix(".json"))
            .filter(|id| !id.is_empty() && !id.contains('/'))
            .map(str::to_string)
            .collect()
    };
    let mut ids = under("assets/minecraft/items/");
    if ids.is_empty() {
        ids = under("assets/minecraft/models/item/")
            .into_iter()
            .filter(|id| {
                !matches!(id.as_str(), "generated" | "handheld" | "handheld_rod" | "handheld_mace") && !id.starts_with("template_")
            })
            .collect();
    }
    ids.sort();
    ids.dedup();
    ids
}

pub(crate) struct MapPalette {
    pub json: String,
    pub grass: Option<Vec<u8>>,
    pub foliage: Option<Vec<u8>>,
}

const MAP_KEYS: [&str; 11] = ["top", "end", "up", "all", "texture", "cross", "plant", "crop", "layer0", "particle", "side"];

fn split_id(id: &str) -> (&str, &str) {
    id.split_once(':').unwrap_or(("minecraft", id))
}

fn json_at<A: Assets>(zip: &mut A, path: &str) -> Option<serde_json::Value> {
    let raw = read(zip, path)?;
    serde_json::from_slice(&raw).ok().or_else(|| serde_json::from_str(&plain_json(&String::from_utf8_lossy(&raw))).ok())
}

fn plain_json(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut letters = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut quoted = false;
    while let Some(one) = letters.next() {
        if quoted {
            out.push(one);
            match one {
                '\\' => out.extend(letters.next()),
                '"' => quoted = false,
                _ => {}
            }
            continue;
        }
        match one {
            '"' => {
                quoted = true;
                out.push(one);
            }
            '/' if letters.peek() == Some(&'/') => while letters.next_if(|next| *next != '\n').is_some() {},
            '/' if letters.peek() == Some(&'*') => {
                letters.next();
                let mut last = ' ';
                for next in letters.by_ref() {
                    if last == '*' && next == '/' {
                        break;
                    }
                    last = next;
                }
            }
            ']' | '}' => {
                let kept = out.trim_end().len();
                if out[..kept].ends_with(',') {
                    out.truncate(kept - 1);
                }
                out.push(one);
            }
            _ => out.push(one),
        }
    }
    out
}

fn map_model<A: Assets>(zip: &mut A, id: &str, textures: &mut HashMap<String, serde_json::Value>, tinted: &mut bool, depth: u32) {
    if depth > 12 {
        return;
    }
    let (namespace, path) = split_id(id);
    let Some(model) = json_at(zip, &format!("assets/{namespace}/models/{path}.json")) else {
        return;
    };
    if let Some(parent) = model.get("parent").and_then(|one| one.as_str()) {
        map_model(zip, parent, textures, tinted, depth + 1);
    }
    if let Some(own) = model.get("textures").and_then(|one| one.as_object()) {
        for (key, value) in own {
            textures.insert(key.clone(), value.clone());
        }
    }
    if let Some(elements) = model.get("elements").and_then(|one| one.as_array()) {
        *tinted = elements.iter().any(|element| element.pointer("/faces/up/tintindex").is_some_and(|one| !one.is_null()));
    }
}

fn texture_ref(value: Option<&serde_json::Value>) -> Option<String> {
    let value = value?;
    let value = if value.is_object() { value.get("sprite").or_else(|| value.get("texture"))? } else { value };
    value.as_str().map(str::to_string)
}

fn average_color<A: Assets>(zip: &mut A, id: &str) -> Option<u32> {
    let (namespace, path) = split_id(id);
    let raw = read(zip, &format!("assets/{namespace}/textures/{path}.png"))?;
    let image = image::load_from_memory(&raw).ok()?.to_rgba8();
    let side = image.width().min(image.height());
    let (mut r, mut g, mut b, mut n) = (0u64, 0u64, 0u64, 0u64);
    for y in 0..side {
        for x in 0..image.width() {
            let pixel = image.get_pixel(x, y);
            if pixel[3] < 30 {
                continue;
            }
            r += u64::from(pixel[0]);
            g += u64::from(pixel[1]);
            b += u64::from(pixel[2]);
            n += 1;
        }
    }
    (n > 0).then(|| ((r / n) as u32) << 16 | ((g / n) as u32) << 8 | (b / n) as u32)
}

fn block_entry<A: Assets>(zip: &mut A, colors: &mut HashMap<String, Option<u32>>, path: &str, block: &str) -> Option<serde_json::Value> {
    let state = json_at(zip, path)?;
    let first = |value: &serde_json::Value| -> Option<String> {
        let value = value.as_array().map_or(Some(value), |list| list.first())?;
        value.get("model")?.as_str().map(str::to_string)
    };
    let variants = state.get("variants").and_then(|one| one.as_object()).filter(|one| !one.is_empty());
    let model = match (variants, state.get("multipart").and_then(|one| one.as_array())) {
        (Some(variants), _) => first(variants.values().next()?)?,
        (None, Some(parts)) => first(parts.first()?.get("apply")?)?,
        _ => return None,
    };
    let mut textures = HashMap::new();
    let mut tinted = false;
    map_model(zip, &model, &mut textures, &mut tinted, 0);
    let mut color = None;
    for key in MAP_KEYS {
        let mut reference = texture_ref(textures.get(key));
        for _ in 0..8 {
            match reference.as_deref().and_then(|one| one.strip_prefix('#')) {
                Some(rest) => reference = texture_ref(textures.get(rest)),
                None => break,
            }
        }
        let Some(reference) = reference.filter(|one| !one.starts_with('#')) else {
            continue;
        };
        let found = match colors.get(&reference) {
            Some(known) => *known,
            None => {
                let found = average_color(zip, &reference);
                colors.insert(reference, found);
                found
            }
        };
        if found.is_some() {
            color = found;
            break;
        }
    }
    let color = color?;
    let tint = tint_kind(zip, block, tinted);
    Some(serde_json::json!([format!("{color:06x}"), tint]))
}

fn tint_kind<A: Assets>(zip: &mut A, block: &str, tinted: bool) -> String {
    let (namespace, name) = split_id(block);
    let known = if namespace == "minecraft" {
        match name {
            "grass_block" | "short_grass" | "tall_grass" | "fern" | "large_fern" | "sugar_cane" | "bush" | "potted_fern"
            | "pink_petals" | "wildflowers" => Some("grass"),
            "cherry_leaves" | "pale_oak_leaves" | "azalea_leaves" | "flowering_azalea_leaves" => Some("none"),
            "vine" => Some("foliage"),
            "birch_leaves" => Some("fixed:80a755"),
            "spruce_leaves" => Some("fixed:619961"),
            "mangrove_leaves" => Some("fixed:92c648"),
            "water" | "bubble_column" => Some("water"),
            "lily_pad" => Some("fixed:208030"),
            "redstone_wire" => Some("fixed:a00000"),
            "pumpkin_stem" | "melon_stem" | "attached_pumpkin_stem" | "attached_melon_stem" => Some("fixed:e0c71c"),
            _ => None,
        }
    } else {
        None
    };
    if let Some(kind) = known {
        return kind.to_string();
    }
    if !tinted {
        return "none".to_string();
    }
    if name.contains("litter") || name.contains("dry") {
        let color = colormap_at(zip, "assets/minecraft/textures/colormap/dry_foliage.png").unwrap_or(0x7b_5d_3c);
        format!("fixed:{color:06x}")
    } else if name.contains("leaves") || name.contains("leaf") {
        "foliage".to_string()
    } else if name.contains("water") {
        "water".to_string()
    } else {
        "grass".to_string()
    }
}

fn colormap_at<A: Assets>(zip: &mut A, path: &str) -> Option<u32> {
    let image = image::load_from_memory(&read(zip, path)?).ok()?.to_rgb8();
    let (temp, rain) = (0.8_f32, 0.4_f32 * 0.8);
    let x = (((1.0 - temp) * 255.0) as u32).min(image.width().checked_sub(1)?);
    let y = (((1.0 - rain) * 255.0) as u32).min(image.height().checked_sub(1)?);
    let [r, g, b] = image.get_pixel(x, y).0;
    Some(u32::from(r) << 16 | u32::from(g) << 8 | u32::from(b))
}

fn tint_color(kind: &str) -> u32 {
    match kind {
        "grass" => 0x91_bd_59,
        "foliage" => 0x77_ab_2f,
        "water" => 0x3f_76_e4,
        _ => kind.strip_prefix("fixed:").and_then(|hex| u32::from_str_radix(hex, 16).ok()).unwrap_or(0xff_ff_ff),
    }
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LookJoin {
    pub up: u8,
    pub right: u8,
    pub open: bool,
    pub sheets: Vec<String>,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LookFace {
    pub join: Option<LookJoin>,
    pub dir: u8,
    pub texture: String,
    pub tint: u32,
    #[specta(type = Vec<f64>)]
    pub uv: Vec<f32>,
    pub turn: u8,
    pub biome: u8,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LookBox {
    #[specta(type = Vec<f64>)]
    pub from: Vec<f32>,
    #[specta(type = Vec<f64>)]
    pub to: Vec<f32>,
    pub faces: Vec<LookFace>,
    pub spin: Option<LookSpin>,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LookSpin {
    pub axis: u8,
    #[specta(type = f64)]
    pub angle: f32,
    #[specta(type = Vec<f64>)]
    pub origin: Vec<f32>,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LookQuad {
    pub texture: String,
    pub tint: u32,
    pub biome: u8,
    #[specta(type = Vec<f64>)]
    pub points: Vec<f32>,
    #[specta(type = Vec<f64>)]
    pub uvs: Vec<f32>,
}

#[derive(serde::Deserialize)]
struct StatueSide {
    points: Vec<f32>,
    uvs: Vec<f32>,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockLook {
    pub boxes: Vec<LookBox>,
    pub quads: Vec<LookQuad>,
    pub clear: u8,
    pub cross: String,
    pub cross_tint: u32,
    pub cross_biome: u8,
    pub full: bool,
    pub hidden: bool,
    #[serde(skip)]
    pub guessed: bool,
}

#[derive(Clone, Debug, Default, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockSkins {
    pub version: String,
    pub waiting: bool,
    pub looks: HashMap<String, BlockLook>,
    pub files: HashMap<String, String>,
}

struct LookCache {
    key: String,
    pack: Pack,
    looks: HashMap<String, Option<BlockLook>>,
    files: HashMap<String, (String, u8)>,
    coded: HashMap<String, Option<super::modmobs::ModBlock>>,
    items: HashMap<String, String>,
}

static LOOKS: Mutex<Vec<LookCache>> = Mutex::new(Vec::new());
const MOST_LOOK_CACHES: usize = 3;
const FACE_KEYS: [&str; 6] = ["east", "west", "up", "down", "south", "north"];
const FACE_DIRS: [[i32; 3]; 6] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const MOST_LOOKS: usize = 2048;
const MOST_SKINS: usize = 64;

fn whole_model<A: Assets>(
    zip: &mut A,
    id: &str,
    textures: &mut HashMap<String, serde_json::Value>,
    elements: &mut Option<Vec<serde_json::Value>>,
    cross: &mut bool,
    solid: &mut Option<(String, bool)>,
    depth: u32,
) {
    if depth > 12 {
        return;
    }
    let (namespace, path) = split_id(id);
    if path.ends_with("cross") && !path.contains("pot") {
        *cross = true;
    }
    let Some(model) = json_at(zip, &format!("assets/{namespace}/models/{path}.json")) else {
        return;
    };
    if let Some(parent) = model.get("parent").and_then(|one| one.as_str()) {
        whole_model(zip, parent, textures, elements, cross, solid, depth + 1);
    }
    inner_model(zip, &model, textures, elements, solid, depth);
    if let Some(own) = model.get("textures").and_then(|one| one.as_object()) {
        for (key, value) in own {
            textures.insert(key.clone(), value.clone());
        }
    }
    if let Some(list) = model.get("elements").and_then(|one| one.as_array()) {
        *elements = Some(list.clone());
    }
    let is_obj = model.get("loader").and_then(|one| one.as_str()).is_some_and(|one| one.ends_with(":obj"));
    if let Some(file) = model.get("model").and_then(|one| one.as_str()).filter(|_| is_obj) {
        *solid = Some((file.to_string(), model.get("flip_v").and_then(|one| one.as_bool()).unwrap_or(false)));
    }
}

fn follow(textures: &HashMap<String, serde_json::Value>, value: Option<&serde_json::Value>) -> Option<String> {
    let mut reference = texture_ref(value);
    for _ in 0..8 {
        match reference.as_deref().and_then(|one| one.strip_prefix('#')) {
            Some(rest) => reference = texture_ref(textures.get(rest)),
            None => break,
        }
    }
    let reference = reference.filter(|one| !one.starts_with('#'))?;
    let (namespace, path) = split_id(&reference);
    Some(if namespace == "minecraft" { path.to_string() } else { format!("{namespace}:{path}") })
}

fn obj_quads<A: Assets>(
    zip: &mut A,
    (file, flip): &(String, bool),
    textures: &HashMap<String, serde_json::Value>,
    placing: &Placing,
) -> Vec<LookQuad> {
    let (namespace, path) = split_id(file);
    let Some(raw) = read(zip, &format!("assets/{namespace}/{path}")) else { return Vec::new() };
    let model = obj::parse(&String::from_utf8_lossy(&raw));
    let library = model.library.as_deref().map(|name| match name.split_once(':') {
        Some((space, rest)) => format!("assets/{space}/{rest}"),
        None => format!("assets/{namespace}/{}/{name}", path.rsplit_once('/').map_or("", |(folder, _)| folder)),
    });
    let sheets = library.and_then(|at| read(zip, &at)).map(|raw| obj::materials(&String::from_utf8_lossy(&raw))).unwrap_or_default();
    let mut known: HashMap<String, Option<String>> = HashMap::new();
    let mut out = Vec::new();
    for quad in model.quads {
        let texture = known.entry(quad.material.clone()).or_insert_with(|| {
            let named = sheets.get(&quad.material).map(|one| match textures.get(one) {
                Some(found) => found.clone(),
                None => serde_json::Value::String(one.clone()),
            });
            follow(textures, named.as_ref()).or_else(|| follow(textures, textures.get("particle")))
        });
        let Some(texture) = texture.clone() else { continue };
        let points = quad.points.iter().flat_map(|spot| spin_point(spot.map(|one| one * 16.0), placing, 8.0)).collect();
        let base = [0, 1].map(|at| (quad.uvs.iter().map(|uv| uv[at]).fold(f32::INFINITY, f32::min) + 0.001).floor());
        let uvs = quad
            .uvs
            .iter()
            .flat_map(|uv| {
                let (u, v) = (uv[0] - base[0], uv[1] - base[1]);
                [u, if *flip { 1.0 - v } else { v }]
            })
            .collect();
        out.push(LookQuad { texture, tint: 0xff_ff_ff, biome: 0, points, uvs });
    }
    out
}

fn state_props(state: &str) -> (String, HashMap<String, String>) {
    let (name, inner) = state.split_once('[').map_or((state, ""), |(name, rest)| (name, rest.trim_end_matches(']')));
    let mut props: HashMap<String, String> =
        inner.split(',').filter_map(|one| one.split_once('=').map(|(key, value)| (key.to_string(), value.to_string()))).collect();
    if props.keys().all(|key| key == "deco") {
        props.extend(left_out(name).iter().map(|(key, value)| ((*key).to_string(), (*value).to_string())));
    }
    (name.to_string(), props)
}

fn left_out(name: &str) -> &'static [(&'static str, &'static str)] {
    let turned = ["_sign", "_banner"].iter().any(|end| name.ends_with(end)) && !name.contains("_wall_");
    match name.strip_prefix("minecraft:").unwrap_or(name) {
        _ if turned => &[("rotation", "8")],
        "brown_mushroom_block" | "red_mushroom_block" | "mushroom_stem" => {
            &[("down", "true"), ("east", "true"), ("north", "true"), ("south", "true"), ("up", "true"), ("west", "true")]
        }
        "sculk_sensor" | "calibrated_sculk_sensor" => &[("sculk_sensor_phase", "inactive")],
        "creaking_heart" => &[("creaking_heart_state", "uprooted")],
        "trial_spawner" => &[("trial_spawner_state", "inactive")],
        "vault" => &[("vault_state", "inactive")],
        "pale_hanging_moss" => &[("tip", "true")],
        "pale_moss_carpet" => &[("bottom", "true")],
        "structure_block" => &[("mode", "load")],
        "test_block" => &[("mode", "start")],
        _ => &[],
    }
}

fn json_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn when_matches(block: &str, when: &serde_json::Value, props: &HashMap<String, String>) -> bool {
    let Some(map) = when.as_object() else { return true };
    if let Some(list) = map.get("OR").and_then(|one| one.as_array()) {
        return list.iter().any(|one| when_matches(block, one, props));
    }
    if let Some(list) = map.get("AND").and_then(|one| one.as_array()) {
        return list.iter().all(|one| when_matches(block, one, props));
    }
    map.iter().all(|(key, value)| {
        let wanted = json_text(value);
        match props.get(key) {
            Some(have) => wanted.split('|').any(|one| one == have),
            None => wanted.split('|').any(|one| usual(block, key).contains(&one)),
        }
    })
}

const POINTS_UP: [&str; 6] = ["end_rod", "lightning_rod", "amethyst_cluster", "amethyst_bud", "shulker_box", "pointed_dripstone"];

fn usual(block: &str, key: &str) -> &'static [&'static str] {
    let ends = |all: &[&str]| all.iter().any(|one| block.ends_with(one));
    match key {
        "axis" => &["y"],
        "facing" if ends(&POINTS_UP) => &["up"],
        "facing" if ends(&["hopper"]) => &["down"],
        "facing" if ends(&["observer"]) => &["south"],
        "facing" => &["north"],
        "half" => &["bottom", "lower"],
        "type" => &["bottom", "single", "normal"],
        "shape" if block.contains(":track") => &["none"],
        "shape" => &["straight", "north_south"],
        "hinge" => &["left"],
        "part" => &["foot"],
        "face" => &["wall"],
        "attachment" => &["floor"],
        "mode" => &["compare"],
        "orientation" => &["north_up"],
        "vertical_direction" => &["up"],
        "thickness" => &["tip"],
        "layers" | "candles" | "delay" | "eggs" | "pickles" | "flower_amount" | "segment_amount" => &["1"],
        "lit" if ends(&["campfire", "redstone_torch", "redstone_wall_torch"]) => &["true"],
        "up" if ends(&["_wall"]) => &["true"],
        _ => &["false", "none", "0"],
    }
}

fn variant_matches(key: &str, props: &HashMap<String, String>) -> bool {
    key.split(',').filter(|one| !one.is_empty()).all(|pair| match pair.split_once('=') {
        Some((name, value)) => props.get(name).is_none_or(|have| have == value),
        None => true,
    })
}

fn state_models<A: Assets>(zip: &mut A, state: &str) -> Vec<serde_json::Value> {
    let (block, props) = state_props(state);
    let (namespace, name) = split_id(&block);
    let Some(file) = json_at(zip, &format!("assets/{namespace}/blockstates/{name}.json")) else {
        return Vec::new();
    };
    let first = |value: &serde_json::Value| value.as_array().map_or(Some(value), |list| list.first()).cloned();
    if let Some(variants) = file.get("variants").and_then(|one| one.as_object()).filter(|one| !one.is_empty()) {
        let like = |key: &str| {
            key.split(',')
                .filter_map(|pair| pair.split_once('='))
                .filter(|(name, value)| !props.contains_key(*name) && usual(&block, name).contains(value))
                .count()
        };
        let mut pick: Option<(usize, &serde_json::Value)> = None;
        for (key, value) in variants.iter().filter(|(key, _)| variant_matches(key, &props)) {
            let fits = like(key);
            if pick.is_none_or(|(most, _)| fits > most) {
                pick = Some((fits, value));
            }
        }
        let pick = pick.map(|(_, value)| value);
        return pick.and_then(first).into_iter().collect();
    }
    let Some(parts) = file.get("multipart").and_then(|one| one.as_array()) else {
        return Vec::new();
    };
    let pick = |props: &HashMap<String, String>| -> Vec<serde_json::Value> {
        parts
            .iter()
            .filter(|part| part.get("when").is_none_or(|when| when_matches(&block, when, props)))
            .filter_map(|part| part.get("apply").and_then(first))
            .collect()
    };
    let found = pick(&props);
    if !found.is_empty() || !props.is_empty() {
        return found;
    }
    let guess: HashMap<String, String> = parts
        .iter()
        .find_map(|part| part.get("when").and_then(|one| one.as_object()).filter(|one| !one.contains_key("OR") && !one.contains_key("AND")))
        .map(|when| {
            when.iter().map(|(key, value)| (key.clone(), json_text(value).split('|').next().unwrap_or_default().to_string())).collect()
        })
        .unwrap_or_default();
    pick(&guess)
}

fn turn_x(point: [f32; 3], center: f32) -> [f32; 3] {
    [point[0], point[2], 2.0 * center - point[1]]
}

fn turn_y(point: [f32; 3], center: f32) -> [f32; 3] {
    [2.0 * center - point[2], point[1], point[0]]
}

fn auto_uv(dir: usize, from: [f32; 3], to: [f32; 3]) -> [f32; 4] {
    let [x0, y0, z0] = from;
    let [x1, y1, z1] = to;
    match dir {
        0 => [16.0 - z1, 16.0 - y1, 16.0 - z0, 16.0 - y0],
        1 => [z0, 16.0 - y1, z1, 16.0 - y0],
        2 => [x0, z0, x1, z1],
        3 => [x0, 16.0 - z1, x1, 16.0 - z0],
        4 => [x0, 16.0 - y1, x1, 16.0 - y0],
        _ => [16.0 - x1, 16.0 - y1, 16.0 - x0, 16.0 - y0],
    }
}

fn dir_of(vector: [f32; 3]) -> usize {
    FACE_DIRS.iter().position(|one| (0..3).all(|at| (one[at] as f32 - vector[at]).abs() < 0.5)).unwrap_or(2)
}

fn point_of(element: &serde_json::Value, key: &str) -> Option<[f32; 3]> {
    let list = element.get(key)?.as_array()?;
    let at = |n: usize| list.get(n).and_then(|one| one.as_f64()).map(|one| one as f32);
    Some([at(0)?, at(1)?, at(2)?])
}

struct RawFace {
    start: usize,
    texture: String,
    tint: u32,
    uv: Option<[f32; 4]>,
    turn: i64,
    biome: u8,
}

struct Placing {
    x_steps: usize,
    y_steps: usize,
    uvlock: bool,
}

fn spin_point(mut point: [f32; 3], placing: &Placing, center: f32) -> [f32; 3] {
    for _ in 0..placing.x_steps {
        point = turn_x(point, center);
    }
    for _ in 0..placing.y_steps {
        point = turn_y(point, center);
    }
    point
}

fn place_box(
    from: [f32; 3],
    to: [f32; 3],
    faces: Vec<RawFace>,
    placing: &Placing,
    spin: Option<(usize, f32, [f32; 3])>,
) -> Option<LookBox> {
    let (a, b) = (spin_point(from, placing, 8.0), spin_point(to, placing, 8.0));
    let low = [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])];
    let high = [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])];
    let mut out = Vec::new();
    for face in faces {
        let mut vector = FACE_DIRS[face.start].map(|one| one as f32);
        for _ in 0..placing.x_steps {
            vector = turn_x(vector, 0.0);
        }
        let after_x = dir_of(vector);
        for _ in 0..placing.y_steps {
            vector = turn_y(vector, 0.0);
        }
        let dir = dir_of(vector);
        let uv = if placing.uvlock { auto_uv(dir, low, high) } else { face.uv.unwrap_or_else(|| auto_uv(face.start, from, to)) };
        let mut turn = face.turn;
        if !placing.uvlock {
            if face.start < 2 {
                turn += placing.x_steps as i64;
            }
            if after_x == 2 {
                turn += placing.y_steps as i64;
            } else if after_x == 3 {
                turn += 4 - placing.y_steps as i64;
            }
        }
        out.push(LookFace {
            join: None,
            dir: dir as u8,
            texture: face.texture,
            tint: face.tint,
            uv: uv.to_vec(),
            turn: turn.rem_euclid(4) as u8,
            biome: face.biome,
        });
    }
    if out.is_empty() {
        return None;
    }
    let spin = spin.and_then(|(axis, angle, origin)| {
        let mut vector = [0.0f32; 3];
        vector[axis] = 1.0;
        let vector = spin_point(vector, placing, 0.0);
        let axis = (0..3).find(|at| vector[*at].abs() > 0.5)?;
        let angle = if vector[axis] < 0.0 { -angle } else { angle };
        (angle != 0.0).then(|| LookSpin { axis: axis as u8, angle, origin: spin_point(origin, placing, 8.0).to_vec() })
    });
    Some(LookBox { from: low.to_vec(), to: high.to_vec(), faces: out, spin })
}

fn entity_faces(texture: &str, at: (f32, f32), size: [f32; 3], sheet: (f32, f32)) -> Vec<RawFace> {
    let (u, v) = at;
    let [w, h, d] = size;
    let rect = |x: f32, y: f32, rw: f32, rh: f32| {
        Some([x * 16.0 / sheet.0, y * 16.0 / sheet.1, (x + rw) * 16.0 / sheet.0, (y + rh) * 16.0 / sheet.1])
    };
    let face = |start: usize, uv: Option<[f32; 4]>, turn: i64| RawFace {
        start,
        texture: texture.to_string(),
        tint: 0xff_ff_ff,
        uv,
        turn,
        biome: 0,
    };
    vec![
        face(0, rect(u + d + w, v + d, d, h), 2),
        face(1, rect(u, v + d, d, h), 2),
        face(2, rect(u + d + w, v, w, d), 0),
        face(3, rect(u + d, v, w, d), 0),
        face(4, rect(u + 2.0 * d + w, v + d, w, h), 2),
        face(5, rect(u + d, v + d, w, h), 2),
    ]
}

fn chest_look<A: Assets>(zip: &mut A, block: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    let (_, name) = split_id(block);
    let plain = name.trim_start_matches("waxed_");
    let sheet = match plain {
        "chest" => "normal",
        "trapped_chest" => "trapped",
        "ender_chest" => "ender",
        "copper_chest" => "copper",
        "exposed_copper_chest" => "copper_exposed",
        "weathered_copper_chest" => "copper_weathered",
        "oxidized_copper_chest" => "copper_oxidized",
        _ => return None,
    };
    let kind = props.get("type").map(String::as_str).unwrap_or("single");
    let texture = match kind {
        "left" | "right" if plain != "ender_chest" => format!("entity/chest/{sheet}_{kind}"),
        _ => format!("entity/chest/{sheet}"),
    };
    if !zip.has(&format!("assets/minecraft/textures/{texture}.png")) {
        return None;
    }
    let placing = Placing { x_steps: 0, y_steps: facing_steps(props), uvlock: false };
    let sheet_size = (64.0, 64.0);
    let (x0, x1, lock0, wide, lock_wide) = match kind {
        "left" if plain != "ender_chest" => (0.0, 15.0, 0.0, 15.0, 1.0),
        "right" if plain != "ender_chest" => (1.0, 16.0, 15.0, 15.0, 1.0),
        _ => (1.0, 15.0, 7.0, 14.0, 2.0),
    };
    let boxes = [
        place_box([x0, 0.0, 1.0], [x1, 10.0, 15.0], entity_faces(&texture, (0.0, 19.0), [wide, 10.0, 14.0], sheet_size), &placing, None),
        place_box([x0, 9.0, 1.0], [x1, 14.0, 15.0], entity_faces(&texture, (0.0, 0.0), [wide, 5.0, 14.0], sheet_size), &placing, None),
        place_box(
            [lock0, 7.0, 15.0],
            [lock0 + lock_wide, 11.0, 16.0],
            entity_faces(&texture, (0.0, 0.0), [lock_wide, 4.0, 1.0], sheet_size),
            &placing,
            None,
        ),
    ];
    made(boxes.into_iter().collect())
}

fn facing_steps(props: &HashMap<String, String>) -> usize {
    match props.get("facing").map(String::as_str) {
        Some("west") => 1,
        Some("north") | None => 2,
        Some("east") => 3,
        _ => 0,
    }
}

fn made(boxes: Vec<Option<LookBox>>) -> Option<BlockLook> {
    let boxes: Vec<LookBox> = boxes.into_iter().flatten().collect();
    (!boxes.is_empty()).then(|| BlockLook { boxes, cross_tint: 0xff_ff_ff, ..BlockLook::default() })
}

fn skin_faces(texture: &str, at: (f32, f32), size: [f32; 3], sheet: (f32, f32), tint: u32) -> Vec<RawFace> {
    let (u, v) = at;
    let [w, h, d] = size;
    let rect = |x: f32, y: f32, rw: f32, rh: f32| {
        Some([x * 16.0 / sheet.0, y * 16.0 / sheet.1, (x + rw) * 16.0 / sheet.0, (y + rh) * 16.0 / sheet.1])
    };
    let face = |start: usize, uv: Option<[f32; 4]>| RawFace { start, texture: texture.to_string(), tint, uv, turn: 0, biome: 0 };
    vec![
        face(0, rect(u + d + w, v + d, d, h)),
        face(1, rect(u, v + d, d, h)),
        face(2, rect(u + d, v, w, d)),
        face(3, rect(u + d + w, v, w, d)),
        face(4, rect(u + d, v + d, w, h)),
        face(5, rect(u + 2.0 * d + w, v + d, w, h)),
    ]
}

fn plain_faces(texture: &str, uv: [f32; 4]) -> Vec<RawFace> {
    (0..6).map(|start| RawFace { start, texture: texture.to_string(), tint: 0xff_ff_ff, uv: Some(uv), turn: 0, biome: 0 }).collect()
}

fn find_texture<A: Assets>(zip: &mut A, list: &[&str]) -> Option<String> {
    list.iter().find(|one| zip.has(&format!("assets/minecraft/textures/{one}.png"))).map(|one| one.to_string())
}

fn dye_color(name: &str) -> Option<u32> {
    Some(match name {
        "white" => 0xf9fffe,
        "orange" => 0xf9801d,
        "magenta" => 0xc74ebd,
        "light_blue" => 0x3ab3da,
        "yellow" => 0xfed83d,
        "lime" => 0x80c71f,
        "pink" => 0xf38baa,
        "gray" => 0x474f52,
        "light_gray" => 0x9d9d97,
        "cyan" => 0x169c9c,
        "purple" => 0x8932b8,
        "blue" => 0x3c44aa,
        "brown" => 0x835432,
        "green" => 0x5e7c16,
        "red" => 0xb02e26,
        "black" => 0x1d1d21,
        _ => return None,
    })
}

fn standing_spin(props: &HashMap<String, String>) -> Option<(usize, f32, [f32; 3])> {
    let turn = props.get("rotation").and_then(|one| one.parse::<f32>().ok()).unwrap_or(0.0);
    Some((1, -22.5 * turn, [8.0, 8.0, 8.0]))
}

fn shift(point: [f32; 3], by: [f32; 3]) -> [f32; 3] {
    [point[0] + by[0], point[1] + by[1], point[2] + by[2]]
}

fn statue_look<A: Assets>(zip: &mut A, age: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    static POSES: LazyLock<HashMap<String, Vec<StatueSide>>> =
        LazyLock::new(|| serde_json::from_str(include_str!("statue.json")).unwrap_or_default());
    let tail = if age.is_empty() { String::new() } else { format!("_{age}") };
    let texture =
        find_texture(zip, &[&format!("entity/copper_golem/copper_golem{tail}"), &format!("entity/copper_golem/{age}_copper_golem")])?;
    let pose = props.get("copper_golem_pose").map_or("standing", String::as_str);
    let turns = match props.get("facing").map(String::as_str) {
        Some("east") => 1,
        Some("south") => 2,
        Some("west") => 3,
        _ => 0,
    };
    let quads = POSES
        .get(pose)?
        .iter()
        .map(|side| LookQuad {
            texture: texture.clone(),
            tint: 0xff_ff_ff,
            biome: 0,
            points: side.points.as_chunks::<3>().0.iter().flat_map(|one| (0..turns).fold(*one, |[x, y, z], _| [16.0 - z, y, x])).collect(),
            uvs: side.uvs.clone(),
        })
        .collect();
    Some(BlockLook { cross_tint: 0xff_ff_ff, quads, ..BlockLook::default() })
}

fn entity_look<A: Assets>(zip: &mut A, block: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    let (namespace, name) = split_id(block);
    if namespace != "minecraft" {
        return None;
    }
    if matches!(name, "barrier" | "light" | "structure_void" | "moving_piston") {
        return Some(BlockLook { cross_tint: 0xff_ff_ff, hidden: true, ..BlockLook::default() });
    }
    let white = 0xff_ff_ff;
    if name == "shulker_box" || name.ends_with("_shulker_box") {
        let texture = match name.strip_suffix("_shulker_box") {
            Some(color) => format!("entity/shulker/shulker_{color}"),
            None => "entity/shulker/shulker".to_string(),
        };
        let texture = find_texture(zip, &[&texture])?;
        let (x_steps, y_steps) = match props.get("facing").map(String::as_str) {
            Some("down") => (2, 0),
            Some("north") => (1, 0),
            Some("south") => (1, 2),
            Some("east") => (1, 1),
            Some("west") => (1, 3),
            _ => (0, 0),
        };
        let placing = Placing { x_steps, y_steps, uvlock: false };
        return made(vec![
            place_box(
                [0.05, 0.0, 0.05],
                [15.95, 8.0, 15.95],
                skin_faces(&texture, (0.0, 28.0), [16.0, 8.0, 16.0], (64.0, 64.0), white),
                &placing,
                None,
            ),
            place_box(
                [0.0, 4.0, 0.0],
                [16.0, 16.0, 16.0],
                skin_faces(&texture, (0.0, 0.0), [16.0, 12.0, 16.0], (64.0, 64.0), white),
                &placing,
                None,
            ),
        ]);
    }
    let banner =
        name.strip_suffix("_wall_banner").map(|color| (color, true)).or_else(|| name.strip_suffix("_banner").map(|color| (color, false)));
    if let Some((color, wall)) = banner {
        let dye = dye_color(color)?;
        let wood = find_texture(zip, &["entity/banner/banner_base", "entity/banner_base"])?;
        let plain = find_texture(zip, &["entity/banner/base"])?;
        let (flag, dye) = match props.get("deco") {
            Some(patterns) => (deco::flag_texture(color, patterns), white),
            None => (plain, dye),
        };
        let third = 4.0 / 3.0;
        let sheet = (64.0, 64.0);
        if wall {
            let placing = Placing { x_steps: 0, y_steps: facing_steps(props), uvlock: false };
            return made(vec![
                place_box(
                    [third, 12.0 + 1.0 / 3.0, 1.0 / 3.0],
                    [16.0 - third, 13.0 + 2.0 / 3.0, 1.0 + 2.0 / 3.0],
                    skin_faces(&wood, (0.0, 42.0), [20.0, 2.0, 2.0], sheet, white),
                    &placing,
                    None,
                ),
                place_box(
                    [third, -14.0 - 1.0 / 3.0, 1.0 + 2.0 / 3.0],
                    [16.0 - third, 12.0 + 1.0 / 3.0, 2.0 + 1.0 / 3.0],
                    skin_faces(&flag, (0.0, 0.0), [20.0, 40.0, 1.0], sheet, dye),
                    &placing,
                    None,
                ),
            ]);
        }
        let placing = Placing { x_steps: 0, y_steps: 0, uvlock: false };
        let spin = standing_spin(props);
        return made(vec![
            place_box(
                [8.0 - 2.0 / 3.0, 0.0, 8.0 - 2.0 / 3.0],
                [8.0 + 2.0 / 3.0, 28.0, 8.0 + 2.0 / 3.0],
                skin_faces(&wood, (44.0, 0.0), [2.0, 42.0, 2.0], sheet, white),
                &placing,
                spin,
            ),
            place_box(
                [third, 28.0, 8.0 - 2.0 / 3.0],
                [16.0 - third, 29.0 + 1.0 / 3.0, 8.0 + 2.0 / 3.0],
                skin_faces(&wood, (0.0, 42.0), [20.0, 2.0, 2.0], sheet, white),
                &placing,
                spin,
            ),
            place_box(
                [third, third, 8.0 + 2.0 / 3.0],
                [16.0 - third, 28.0, 9.0 + 1.0 / 3.0],
                skin_faces(&flag, (0.0, 0.0), [20.0, 40.0, 1.0], sheet, dye),
                &placing,
                spin,
            ),
        ]);
    }
    let wall = name.contains("_wall_");
    let kind = name.replace("_wall_", "_");
    let head = match kind.as_str() {
        "skeleton_skull" => Some((vec!["entity/skeleton/skeleton"], (64.0, 32.0), 8.0, false)),
        "wither_skeleton_skull" => Some((vec!["entity/skeleton/wither_skeleton"], (64.0, 32.0), 8.0, false)),
        "zombie_head" => Some((vec!["entity/zombie/zombie"], (64.0, 64.0), 8.0, true)),
        "player_head" => Some((vec!["entity/player/wide/steve", "entity/steve"], (64.0, 64.0), 8.0, true)),
        "creeper_head" => Some((vec!["entity/creeper/creeper"], (64.0, 32.0), 8.0, false)),
        "piglin_head" => Some((vec!["entity/piglin/piglin"], (64.0, 64.0), 10.0, false)),
        _ => None,
    };
    if let Some((list, sheet, wide, hat)) = head {
        let texture = match props.get("deco") {
            Some(skin) if kind == "player_head" => deco::skin_texture(skin),
            _ => find_texture(zip, &list)?,
        };
        let (placing, spin, low, back) = if wall {
            (Placing { x_steps: 0, y_steps: facing_steps(props), uvlock: false }, None, 4.0, 0.0)
        } else {
            (Placing { x_steps: 0, y_steps: 0, uvlock: false }, standing_spin(props), 0.0, 4.0)
        };
        let from = [8.0 - wide / 2.0, low, back];
        let to = [8.0 + wide / 2.0, low + 8.0, back + 8.0];
        let mut boxes = vec![place_box(from, to, skin_faces(&texture, (0.0, 0.0), [wide, 8.0, 8.0], sheet, white), &placing, spin)];
        if hat {
            boxes.push(place_box(
                shift(from, [-0.25; 3]),
                shift(to, [0.25; 3]),
                skin_faces(&texture, (32.0, 0.0), [8.0, 8.0, 8.0], sheet, white),
                &placing,
                spin,
            ));
        }
        return made(boxes);
    }
    if let Some(age) = name.trim_start_matches("waxed_").strip_suffix("copper_golem_statue") {
        return statue_look(zip, age.trim_end_matches('_'), props);
    }
    if kind == "dragon_head" {
        let texture = find_texture(zip, &["entity/enderdragon/dragon"])?;
        let sheet = (256.0, 256.0);
        let (placing, spin, by) = if wall {
            (Placing { x_steps: 0, y_steps: facing_steps(props), uvlock: false }, None, [0.0, 4.0, -2.0])
        } else {
            (Placing { x_steps: 0, y_steps: 0, uvlock: false }, standing_spin(props), [0.0, 0.0, 0.0])
        };
        let part = |from: [f32; 3], to: [f32; 3], at: (f32, f32), size: [f32; 3]| {
            place_box(shift(from, by), shift(to, by), skin_faces(&texture, at, size, sheet, white), &placing, spin)
        };
        return made(vec![
            part([2.0, 0.0, 2.0], [14.0, 12.0, 14.0], (112.0, 30.0), [16.0, 16.0, 16.0]),
            part([3.5, 3.0, 14.0], [12.5, 6.75, 26.0], (176.0, 44.0), [12.0, 5.0, 16.0]),
            part([3.5, 0.0, 14.0], [12.5, 3.0, 26.0], (176.0, 65.0), [12.0, 4.0, 16.0]),
        ]);
    }
    let placing = Placing { x_steps: 0, y_steps: 0, uvlock: false };
    match name {
        "decorated_pot" => {
            let base = find_texture(zip, &["entity/decorated_pot/decorated_pot_base"])?;
            let side = find_texture(zip, &["entity/decorated_pot/decorated_pot_side"])?;
            let mut body: Vec<RawFace> = plain_faces(&side, [1.0, 0.0, 15.0, 16.0]);
            body[2] = RawFace { start: 2, texture: base.clone(), tint: white, uv: Some([0.0, 6.5, 7.0, 13.5]), turn: 0, biome: 0 };
            body[3] = RawFace { start: 3, texture: base.clone(), tint: white, uv: Some([7.0, 6.5, 14.0, 13.5]), turn: 0, biome: 0 };
            made(vec![
                place_box([1.0, 0.0, 1.0], [15.0, 16.0, 15.0], body, &placing, None),
                place_box(
                    [5.0, 16.0, 5.0],
                    [11.0, 17.0, 11.0],
                    skin_faces(&base, (0.0, 0.0), [6.0, 1.0, 6.0], (32.0, 32.0), white),
                    &placing,
                    None,
                ),
                place_box(
                    [4.0, 17.0, 4.0],
                    [12.0, 20.0, 12.0],
                    skin_faces(&base, (0.0, 0.0), [8.0, 3.0, 8.0], (32.0, 32.0), white),
                    &placing,
                    None,
                ),
            ])
        }
        "conduit" => {
            let texture = find_texture(zip, &["entity/conduit/base"])?;
            made(vec![place_box(
                [5.0, 5.0, 5.0],
                [11.0, 11.0, 11.0],
                skin_faces(&texture, (0.0, 0.0), [6.0, 6.0, 6.0], (32.0, 16.0), white),
                &placing,
                None,
            )])
        }
        "end_portal" | "end_gateway" => {
            let texture = find_texture(zip, &["entity/end_portal/end_portal", "entity/end_portal"])?;
            let top = if name == "end_portal" { 12.0 } else { 16.0 };
            let mut look =
                made(vec![place_box([0.0; 3], [16.0, top, 16.0], plain_faces(&texture, [0.0, 0.0, 16.0, 16.0]), &placing, None)])?;
            look.full = name == "end_gateway";
            Some(look)
        }
        _ => None,
    }
}

fn spare_models<A: Assets>(zip: &mut A, block: &str, model: &str, props: &HashMap<String, String>) -> Vec<String> {
    let (space, name) = split_id(block);
    let mut out = Vec::new();
    if let Some(folder) = model.strip_suffix("/particle") {
        let half = if props.get("half").is_some_and(|half| half == "upper") { "top" } else { "bottom" };
        out.extend(["block".to_string(), format!("block_{half}"), "middle".to_string()].map(|one| format!("{folder}/{one}")));
    }
    if let Some(plain) = model.strip_suffix("_particle") {
        out.push(plain.to_string());
    }
    let item = json_at(zip, &format!("assets/{space}/items/{name}.json"));
    if let Some(shown) = item.as_ref().and_then(|one| one.pointer("/model/model")).and_then(|one| one.as_str()) {
        out.push(shown.to_string());
    }
    out.push(format!("{space}:item/{name}"));
    out
}

fn spare_placing(block: &str, props: &HashMap<String, String>) -> Placing {
    let axis = props.get("axis").map(String::as_str);
    let facing = props.get("facing").or_else(|| props.get("horizontal_facing")).map(String::as_str);
    let (x_steps, y_steps) = match (axis, facing) {
        (Some(axis), _) if ["shaft", "flywheel", "crushing_wheel"].iter().any(|one| block.ends_with(one)) => createparts::along(axis),
        (Some("x"), _) | (_, Some("east")) => (0, 1),
        (_, Some("south")) => (0, 2),
        (_, Some("west")) => (0, 3),
        _ => (0, 0),
    };
    Placing { x_steps, y_steps, uvlock: false }
}

fn copycat_placing(block: &str, props: &HashMap<String, String>) -> Option<(Placing, [f32; 3])> {
    let facing = props.get("facing").map(String::as_str);
    match block {
        "create:copycat_panel" => {
            let (x_steps, y_steps) = match facing {
                Some("down") => (2, 0),
                Some("north") => (1, 0),
                Some("east") => (1, 1),
                Some("south") => (1, 2),
                Some("west") => (1, 3),
                _ => (0, 0),
            };
            Some((Placing { x_steps, y_steps, uvlock: false }, [0.0; 3]))
        }
        "create:copycat_step" => {
            let high = if props.get("half").is_some_and(|half| half == "top") { 8.0 } else { 0.0 };
            let y_steps = if facing.is_some() { facing_steps(props) } else { 0 };
            Some((Placing { x_steps: 0, y_steps, uvlock: false }, [0.0, high, 4.0]))
        }
        _ => None,
    }
}

fn element_boxes(
    elements: &[serde_json::Value],
    textures: &HashMap<String, serde_json::Value>,
    placing: &Placing,
    (tint, biome): (u32, u8),
    by: [f32; 3],
) -> Vec<LookBox> {
    let mut out = Vec::new();
    for element in elements {
        let (Some(from), Some(to)) = (point_of(element, "from"), point_of(element, "to")) else { continue };
        let mut faces = Vec::new();
        for (start, key) in FACE_KEYS.iter().enumerate() {
            let Some(face) = element.get("faces").and_then(|one| one.get(*key)) else { continue };
            let Some(texture) = follow(textures, face.get("texture")) else { continue };
            let uv = face.get("uv").and_then(|one| one.as_array()).filter(|one| one.len() == 4).map(|one| {
                let at = |n: usize| one[n].as_f64().unwrap_or(0.0) as f32;
                [at(0), at(1), at(2), at(3)]
            });
            let tinted = face.get("tintindex").is_some_and(|one| !one.is_null());
            faces.push(RawFace {
                start,
                texture,
                tint: if tinted { tint } else { 0xff_ff_ff },
                uv,
                turn: face.get("rotation").and_then(|one| one.as_i64()).unwrap_or(0).rem_euclid(360) / 90,
                biome: if tinted { biome } else { 0 },
            });
        }
        let spin = element.get("rotation").and_then(|turn| {
            let axis = ["x", "y", "z"].iter().position(|one| turn.get("axis").and_then(|value| value.as_str()) == Some(*one))?;
            let angle = turn.get("angle").and_then(|one| one.as_f64())? as f32;
            Some((axis, angle, shift(point_of(turn, "origin").unwrap_or([8.0, 8.0, 8.0]), by)))
        });
        if let Some(found) = place_box(shift(from, by), shift(to, by), faces, placing, spin) {
            out.push(found);
        }
    }
    out
}

fn turn_free(point: [f32; 3], degrees: [f32; 3]) -> [f32; 3] {
    let [x, y, z] = point.map(|one| one - 8.0);
    let [(sx, cx), (sy, cy), (sz, cz)] = degrees.map(|one| one.to_radians().sin_cos());
    let (y, z) = (y * cx - z * sx, y * sx + z * cx);
    let (x, y) = (x * cz - y * sz, x * sz + y * cz);
    let (x, z) = (x * cy + z * sy, z * cy - x * sy);
    [x + 8.0, y + 8.0, z + 8.0]
}

fn moved_by(mut point: [f32; 3], moves: &[createparts::Move]) -> [f32; 3] {
    for one in moves.iter().rev() {
        point = one.put(point);
    }
    point
}

fn spin_about(point: [f32; 3], axis: usize, degrees: f32, pivot: [f32; 3]) -> [f32; 3] {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
    let (first, second) = (point[a] - pivot[a], point[b] - pivot[b]);
    let mut out = point;
    out[a] = first * cos - second * sin + pivot[a];
    out[b] = first * sin + second * cos + pivot[b];
    out
}

fn box_quads(part: &LookBox) -> Vec<LookQuad> {
    let ends = [&part.from, &part.to];
    let corners: [[[usize; 3]; 4]; 6] = [
        [[1, 1, 1], [1, 1, 0], [1, 0, 1], [1, 0, 0]],
        [[0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]],
        [[0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
        [[0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 0, 0]],
        [[0, 1, 1], [1, 1, 1], [0, 0, 1], [1, 0, 1]],
        [[1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]],
    ];
    let place = |corner: &[usize; 3]| {
        let point = [0, 1, 2].map(|at| ends[corner[at]][at]);
        match &part.spin {
            Some(spin) => spin_about(point, spin.axis as usize, spin.angle, [spin.origin[0], spin.origin[1], spin.origin[2]]),
            None => point,
        }
    };
    let quad = |face: &LookFace| {
        let [u0, v0, u1, v1] = [0, 1, 2, 3].map(|at| face.uv[at] / 16.0);
        let round = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
        let turned = |at: usize| round[(at + face.turn as usize) % 4];
        LookQuad {
            texture: face.texture.clone(),
            tint: face.tint,
            biome: face.biome,
            points: corners[face.dir as usize].iter().flat_map(place).collect(),
            uvs: [turned(0), turned(1), turned(3), turned(2)].concat(),
        }
    };
    part.faces.iter().map(quad).collect()
}

const LINKS: [&str; 2] = ["block/iron_chain", "block/chain"];

fn letter_width<A: Assets>(zip: &mut A, code: u8) -> Option<f32> {
    let sheet = image::load_from_memory(&read(zip, "assets/minecraft/textures/font/ascii.png")?).ok()?.to_rgba8();
    let cell = sheet.width() / 16;
    let (left, top) = (u32::from(code % 16) * cell, u32::from(code / 16) * cell);
    if cell == 0 || top + cell > sheet.height() {
        return None;
    }
    let last = (0..cell).rev().find(|x| (0..cell).any(|y| sheet.get_pixel(left + x, top + y).0[3] > 0))?;
    Some((last + 1) as f32 * 8.0 / cell as f32)
}

fn fluid_sheet<A: Assets>(zip: &mut A, id: &str) -> Option<String> {
    let (space, name) = split_id(id);
    let paths =
        [format!("block/{name}_still"), format!("block/fluid/{name}_still"), format!("fluid/{name}_still"), format!("block/{name}")];
    let found = paths.into_iter().find(|one| zip.has(&format!("assets/{space}/textures/{one}.png")))?;
    Some(if space == "minecraft" { found } else { format!("{space}:{found}") })
}

fn extra_quads<A: Assets>(zip: &mut A, extra: &createdeco::Extra) -> Vec<LookQuad> {
    let quad = |texture: &str, (tint, biome): (u32, u8), points: [[f32; 3]; 4], uvs: [[f32; 2]; 4]| LookQuad {
        texture: texture.to_string(),
        tint,
        biome,
        points: points.concat(),
        uvs: uvs.concat(),
    };
    match extra {
        createdeco::Extra::Fluid { id, from, to } => {
            let Some(texture) = fluid_sheet(zip, id) else { return Vec::new() };
            let paint = if id == "minecraft:water" { (tint_color("water"), 3) } else { (0xff_ff_ff, 0) };
            createdeco::fluid_faces(*from, *to).into_iter().map(|(points, uvs)| quad(&texture, paint, points, uvs)).collect()
        }
        createdeco::Extra::Letter { code, top, bright, dark } => {
            let Some(wide) = letter_width(zip, *code) else { return Vec::new() };
            createdeco::letter_faces(*code, *top, wide)
                .into_iter()
                .map(|((points, uvs), shade)| quad("font/ascii", ([*bright, *dark][shade], 0), points, uvs))
                .collect()
        }
    }
}

fn add_part<A: Assets>(zip: &mut A, look: &mut BlockLook, part: &createparts::Part) {
    if let Some(extra) = &part.extra {
        let quads = extra_quads(zip, extra);
        look.quads.extend(posed(quads, &part.moves));
        return;
    }
    if let Some(size) = part.links {
        let Some(texture) = find_texture(zip, &LINKS) else { return };
        let faces = super::rails::link_faces(size).into_iter().map(|(points, uvs)| LookQuad {
            texture: texture.clone(),
            tint: 0xff_ff_ff,
            biome: 0,
            points: points.concat(),
            uvs: uvs.to_vec(),
        });
        look.quads.extend(posed(faces.collect(), &part.moves));
        return;
    }
    let mut textures = HashMap::new();
    let mut elements = None;
    let mut cross = false;
    let mut solid = None;
    whole_model(zip, &part.model, &mut textures, &mut elements, &mut cross, &mut solid, 0);
    let placing = Placing { x_steps: part.steps.0, y_steps: part.steps.1, uvlock: false };
    if let Some(solid) = &solid {
        let mut quads = obj_quads(zip, solid, &textures, &placing);
        if let Some(turn) = part.turn {
            for quad in &mut quads {
                quad.points = quad.points.as_chunks::<3>().0.iter().flat_map(|one| turn_free(*one, turn)).collect();
            }
        }
        look.quads.extend(posed(quads, &part.moves));
        return;
    }
    let mut boxes = element_boxes(&elements.unwrap_or_default(), &textures, &placing, (0xff_ff_ff, 0), part.shift);
    if let Some(tint) = part.tint {
        boxes.iter_mut().flat_map(|one| &mut one.faces).for_each(|face| face.tint = tint);
    }
    if part.moves.is_empty() {
        look.boxes.extend(boxes);
    } else {
        look.quads.extend(posed(boxes.iter().flat_map(box_quads).collect(), &part.moves));
    }
}

fn posed(mut quads: Vec<LookQuad>, moves: &[createparts::Move]) -> Vec<LookQuad> {
    for quad in &mut quads {
        quad.points = quad.points.as_chunks::<3>().0.iter().flat_map(|one| moved_by(*one, moves)).collect();
    }
    quads
}

fn join_of<A: Assets>(zip: &mut A, block: &str, props: &HashMap<String, String>, face: &LookFace) -> Option<LookJoin> {
    let found = createparts::joined(block, props, face.dir as usize, &face.texture)?;
    let known = |zip: &mut A, sheet: &str| {
        let (namespace, path) = split_id(sheet);
        zip.has(&format!("assets/{namespace}/textures/{path}.png"))
    };
    let first = found.sheets.iter().find(|one| !one.is_empty()).cloned();
    if first.is_some_and(|one| !known(zip, &one)) {
        let cut: Vec<Option<(String, String)>> = (0..found.sheets.len()).map(|mask| createparts::cut_from(&found.sheets, mask)).collect();
        if cut.iter().flatten().next().is_some_and(|(sheet, _)| known(zip, sheet)) {
            let sheets = cut.into_iter().map(|one| one.map(|(_, piece)| piece).unwrap_or_default()).collect();
            return Some(LookJoin { up: found.up as u8, right: found.right as u8, open: found.open, sheets });
        }
    }
    if found.open && !found.sheets.iter().filter(|one| !one.is_empty()).all(|one| known(zip, one)) {
        return None;
    }
    Some(LookJoin { up: found.up as u8, right: found.right as u8, open: found.open, sheets: found.sheets })
}

fn sheet_size<A: Assets>(zip: &mut A, texture: &str) -> Option<(f32, f32)> {
    let (namespace, path) = split_id(texture);
    let image = image::load_from_memory(&read(zip, &format!("assets/{namespace}/textures/{path}.png"))?).ok()?;
    Some((image.width() as f32, image.height() as f32))
}

fn backpack_look<A: Assets>(zip: &mut A, name: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    let known = |zip: &mut A, one: &String| zip.has(&format!("assets/travelersbackpack/textures/{one}.png"));
    let folders = ["model", "model/travelers_backpack", "models", "entity", "block/backpack", "block"];
    let kinds = [name, "standard"];
    let path = kinds.iter().flat_map(|kind| folders.map(|folder| format!("{folder}/{kind}"))).find(|one| known(zip, one))?;
    let texture = format!("travelersbackpack:{path}");
    let sheet = sheet_size(zip, &texture)?;
    let placing = Placing { x_steps: 0, y_steps: facing_steps(props), uvlock: false };
    let small = sheet.0 < 64.0 || sheet.1 < 32.0;
    let part = |from: [f32; 3], to: [f32; 3], at: (f32, f32)| {
        let size = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
        let faces = if small { plain_faces(&texture, [0.0, 0.0, 16.0, 16.0]) } else { skin_faces(&texture, at, size, sheet, 0xff_ff_ff) };
        place_box(from, to, faces, &placing, None)
    };
    made(vec![
        part([3.0, 1.0, 5.0], [13.0, 10.0, 10.0], (0.0, 9.0)),
        part([3.0, 10.0, 5.0], [13.0, 11.0, 10.0], (0.0, 3.0)),
        part([3.0, 0.0, 6.0], [13.0, 1.0, 10.0], (0.0, 34.0)),
        part([4.0, 1.5, 10.0], [12.0, 7.5, 12.0], (0.0, 24.0)),
    ])
}

fn sign_look<A: Assets>(zip: &mut A, space: &str, name: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    let (rest, hanging) = match name.strip_suffix("_hanging_sign") {
        Some(rest) => (rest, true),
        None => (name.strip_suffix("_sign")?, false),
    };
    let (wood, wall) = rest.strip_suffix("_wall").map_or((rest, false), |wood| (wood, true));
    let path = format!("entity/signs/{}{wood}", if hanging { "hanging/" } else { "" });
    if !zip.has(&format!("assets/{space}/textures/{path}.png")) {
        return None;
    }
    let texture = format!("{space}:{path}");
    let steps = if wall { facing_steps(props) } else { 0 };
    let placing = Placing { x_steps: 0, y_steps: steps, uvlock: false };
    let spin = if wall { None } else { standing_spin(props) };
    let part = |from: [f32; 3], to: [f32; 3], at: (f32, f32), size: [f32; 3]| {
        place_box(from, to, skin_faces(&texture, at, size, (64.0, 32.0), 0xff_ff_ff), &placing, spin)
    };
    let third = 2.0 / 3.0;
    if hanging {
        let mut boxes = vec![
            part([1.0, 0.0, 7.0], [15.0, 10.0, 9.0], (0.0, 12.0), [14.0, 10.0, 2.0]),
            part([2.0, 10.0, 8.0], [14.0, 16.0, 8.0], (14.0, 6.0), [12.0, 6.0, 0.0]),
        ];
        if wall {
            boxes.push(part([0.0, 14.0, 6.0], [16.0, 16.0, 10.0], (0.0, 0.0), [16.0, 2.0, 4.0]));
        }
        return made(boxes);
    }
    if wall {
        let low = 13.0 / 3.0;
        return made(vec![part([0.0, low, 1.0 - third], [16.0, low + 8.0, 1.0 + third], (0.0, 0.0), [24.0, 12.0, 2.0])]);
    }
    let low = 28.0 / 3.0;
    made(vec![
        part([0.0, low, 8.0 - third], [16.0, low + 8.0, 8.0 + third], (0.0, 0.0), [24.0, 12.0, 2.0]),
        part([8.0 - third, 0.0, 8.0 - third], [8.0 + third, low, 8.0 + third], (0.0, 14.0), [2.0, 14.0, 2.0]),
    ])
}

fn needs_code(name: &str, look: Option<&BlockLook>) -> bool {
    !name.starts_with("minecraft:") && look.is_none_or(|one| one.guessed)
}

fn mod_block_look<A: Assets>(zip: &mut A, name: &str, found: &super::modmobs::ModBlock) -> Option<BlockLook> {
    let (_, props) = state_props(name);
    let (wide, tall) = sheet_size(zip, &found.picture)?;
    let mut sides = super::shapes::sides(&found.shape, tall / wide.max(1.0));
    for side in &mut sides {
        side.points = side.points.map(|[x, y, z]| [8.0 - x, 24.0 - y, 8.0 + z]);
    }
    let heights = || sides.iter().flat_map(|one| one.points.iter().map(|point| point[1]));
    let (low, high) = (heights().fold(f32::MAX, f32::min), heights().fold(f32::MIN, f32::max));
    let lift = if low < -33.0 || low > 15.0 { -low } else { 0.0 };
    if sides.is_empty() || high - low > 160.0 {
        return None;
    }
    let facing = props.get("facing").map(String::as_str);
    let turns = match facing {
        Some("east") => 1,
        Some("south") => 2,
        Some("west") => 3,
        _ => 0,
    };
    let quads = sides
        .iter()
        .map(|side| LookQuad {
            texture: found.picture.clone(),
            tint: 0xff_ff_ff,
            biome: 0,
            points: side
                .points
                .iter()
                .flat_map(|[x, y, z]| {
                    let from = if facing == Some("down") { [*x, 16.0 - y - lift, 16.0 - z] } else { [*x, y + lift, *z] };
                    (0..turns).fold(from, |[x, y, z], _| [16.0 - z, y, x])
                })
                .collect(),
            uvs: side.uvs.to_vec(),
        })
        .collect();
    Some(BlockLook { cross_tint: 0xff_ff_ff, quads, ..BlockLook::default() })
}

fn code_drawn<A: Assets>(zip: &mut A, block: &str, state: &str, props: &HashMap<String, String>) -> Option<BlockLook> {
    let (space, name) = split_id(block);
    if let Some(sign) = sign_look(zip, space, name, props) {
        return Some(sign);
    }
    if ["_structure", "_footprint", "_collision", "_satellite", "_part"].iter().any(|end| name.ends_with(end)) {
        return Some(BlockLook { hidden: true, ..BlockLook::default() });
    }
    if space == "travelersbackpack" {
        return backpack_look(zip, name, props);
    }
    if space != "lootr" {
        return None;
    }
    let plain = name.strip_prefix("lootr_").unwrap_or(name);
    let twin = match plain {
        "barrel" | "chest" | "trapped_chest" | "shulker_box" | "decorated_pot" | "suspicious_sand" | "suspicious_gravel" => plain,
        "shulker" => "shulker_box",
        "inventory" => "chest",
        _ => return None,
    };
    let rest = state.find('[').map_or("", |at| &state[at..]);
    block_look(zip, &format!("minecraft:{twin}{rest}"))
}

fn inner_model<A: Assets>(
    zip: &mut A,
    model: &serde_json::Value,
    textures: &mut HashMap<String, serde_json::Value>,
    elements: &mut Option<Vec<serde_json::Value>>,
    solid: &mut Option<(String, bool)>,
    depth: u32,
) {
    let custom = model.get("loader").is_some() && model.get("elements").is_none() && model.get("parent").is_none();
    let Some(map) = model.as_object().filter(|_| custom) else { return };
    let first = ["unopened", "closed", "base", "default", "vanilla", "model"].iter().filter_map(|key| map.get(*key));
    for one in first {
        let parent = one.as_str().or_else(|| one.get("parent").and_then(|value| value.as_str()));
        let Some(parent) = parent.filter(|id| !id.ends_with(".obj")) else { continue };
        whole_model(zip, parent, textures, elements, &mut false, solid, depth + 1);
        if let Some(own) = one.get("textures").and_then(|value| value.as_object()) {
            textures.extend(own.iter().map(|(key, value)| (key.clone(), value.clone())));
        }
        if elements.is_some() || solid.is_some() {
            return;
        }
    }
}

fn block_look<A: Assets>(zip: &mut A, block: &str) -> Option<BlockLook> {
    let Some((state, worn)) = super::blockview::undressed(block) else { return own_look(zip, block) };
    let mut look = own_look(zip, &state)?;
    if let Some(cloth) = own_look(zip, &worn) {
        wear(&mut look, &cloth);
    }
    Some(look)
}

fn wear(look: &mut BlockLook, cloth: &BlockLook) {
    let size = |one: &LookBox| (0..3).map(|at| one.to[at] - one.from[at]).product::<f32>();
    let mut boxes: Vec<&LookBox> = cloth.boxes.iter().collect();
    boxes.sort_by(|a, b| size(b).total_cmp(&size(a)));
    let any = boxes.iter().flat_map(|one| &one.faces).next();
    for part in &mut look.boxes {
        for face in &mut part.faces {
            let Some(from) = boxes.iter().flat_map(|one| &one.faces).find(|one| one.dir == face.dir).or(any) else { return };
            let ends = [&part.from, &part.to].map(|one| [0, 1, 2].map(|at| (one[at] / 16.0).clamp(0.0, 1.0)));
            let [[x0, y0, z0], [x1, y1, z1]] = ends;
            let [s0, t0, s1, t1] = match face.dir {
                0 => [1.0 - z1, 1.0 - y1, 1.0 - z0, 1.0 - y0],
                1 => [z0, 1.0 - y1, z1, 1.0 - y0],
                2 => [x0, z0, x1, z1],
                3 => [x0, 1.0 - z1, x1, 1.0 - z0],
                4 => [x0, 1.0 - y1, x1, 1.0 - y0],
                _ => [1.0 - x1, 1.0 - y1, 1.0 - x0, 1.0 - y0],
            };
            let [u0, v0, u1, v1] = match from.turn % 4 {
                1 => [1.0 - t1, s0, 1.0 - t0, s1],
                2 => [1.0 - s1, 1.0 - t1, 1.0 - s0, 1.0 - t0],
                3 => [t0, 1.0 - s1, t1, 1.0 - s0],
                _ => [s0, t0, s1, t1],
            };
            let (wide, tall) = (from.uv[2] - from.uv[0], from.uv[3] - from.uv[1]);
            let uv = vec![from.uv[0] + u0 * wide, from.uv[1] + v0 * tall, from.uv[0] + u1 * wide, from.uv[1] + v1 * tall];
            *face = LookFace { dir: face.dir, uv, join: None, ..from.clone() };
        }
    }
    look.full &= cloth.full;
}

fn own_look<A: Assets>(zip: &mut A, block: &str) -> Option<BlockLook> {
    let (bare_name, props) = state_props(block);
    let Some(shape) = blockext::path_of(&bare_name).and_then(|path| read(zip, &path)).and_then(|bytes| blockext::read(&bytes).ok()) else {
        return game_look(zip, block);
    };
    let base = match &shape.like {
        Some(other) => game_look(zip, other),
        None if shape.replace => None,
        None => game_look(zip, block),
    };
    let mut look = base.unwrap_or_else(|| BlockLook { cross_tint: 0xff_ff_ff, ..BlockLook::default() });
    let parts = shape.parts(&props);
    if look.guessed && !parts.is_empty() {
        look = BlockLook { cross_tint: 0xff_ff_ff, ..BlockLook::default() };
    }
    for part in &parts {
        add_part(zip, &mut look, part);
    }
    look.hidden &= parts.is_empty();
    (look.hidden || !look.boxes.is_empty() || !look.quads.is_empty() || !look.cross.is_empty()).then_some(look)
}

fn game_look<A: Assets>(zip: &mut A, block: &str) -> Option<BlockLook> {
    let (bare_name, props) = state_props(block);
    if let Some(look) = chest_look(zip, &bare_name, &props).or_else(|| entity_look(zip, &bare_name, &props)) {
        return Some(look);
    }
    let picks = state_models(zip, block);
    let mut look = BlockLook { cross_tint: 0xff_ff_ff, ..BlockLook::default() };
    for pick in picks {
        let Some(model) = pick.get("model").and_then(|one| one.as_str()) else { continue };
        let steps = |key: &str| ((pick.get(key).and_then(|one| one.as_i64()).unwrap_or(0).rem_euclid(360)) / 90) as usize;
        let placing =
            Placing { x_steps: steps("x"), y_steps: steps("y"), uvlock: pick.get("uvlock").and_then(|one| one.as_bool()).unwrap_or(false) };
        let mut textures = HashMap::new();
        let mut elements = None;
        let mut cross = false;
        let mut solid = None;
        whole_model(zip, model, &mut textures, &mut elements, &mut cross, &mut solid, 0);
        let mut placing = placing;
        let mut by = [0.0; 3];
        if !bare_name.starts_with("minecraft:")
            && bare_name.contains(':')
            && elements.as_ref().is_none_or(Vec::is_empty)
            && solid.is_none()
            && !cross
        {
            elements = None;
            for other in spare_models(zip, &bare_name, model, &props) {
                let mut own = HashMap::new();
                whole_model(zip, &other, &mut own, &mut elements, &mut cross, &mut solid, 0);
                if elements.is_some() || solid.is_some() || cross {
                    textures = own;
                    (placing, by) = copycat_placing(&bare_name, &props).unwrap_or_else(|| (spare_placing(&bare_name, &props), by));
                    break;
                }
            }
            if elements.is_none() && solid.is_none() && !cross && split_id(model) == ("minecraft", "block/air") {
                look.hidden = true;
                continue;
            }
        }
        if let Some(solid) = &solid {
            let quads = obj_quads(zip, solid, &textures, &placing);
            if !quads.is_empty() {
                look.quads.extend(quads);
                continue;
            }
        }
        let elements = elements.unwrap_or_default();
        let tinted = elements.iter().any(|element| {
            element
                .get("faces")
                .and_then(|one| one.as_object())
                .is_some_and(|faces| faces.values().any(|face| face.get("tintindex").is_some_and(|one| !one.is_null())))
        });
        let kind = tint_kind(zip, &bare_name, tinted);
        let tint = tint_color(&kind);
        let biome = match kind.as_str() {
            "grass" => 1,
            "foliage" => 2,
            "water" => 3,
            _ => 0,
        };
        if cross {
            let texture = follow(&textures, textures.get("cross"))
                .or_else(|| follow(&textures, textures.get("plant")))
                .or_else(|| follow(&textures, textures.get("particle")));
            if let Some(texture) = texture {
                look.cross = texture;
                look.cross_tint = if kind == "none" { 0xff_ff_ff } else { tint };
                look.cross_biome = biome;
            }
            continue;
        }
        if elements.is_empty() {
            if let Some(found) = code_drawn(zip, &bare_name, block, &props) {
                return Some(found);
            }
            let Some(texture) = follow(&textures, textures.get("particle")) else { continue };
            let faces = (0..6)
                .map(|dir| LookFace {
                    join: None,
                    dir: dir as u8,
                    texture: texture.clone(),
                    tint: if kind == "none" { 0xff_ff_ff } else { tint },
                    uv: vec![0.0, 0.0, 16.0, 16.0],
                    turn: 0,
                    biome,
                })
                .collect();
            look.boxes.push(LookBox { from: vec![0.0; 3], to: vec![16.0; 3], faces, spin: None });
            look.guessed = true;
            continue;
        }
        look.boxes.extend(element_boxes(&elements, &textures, &placing, (tint, biome), by));
    }
    if let Some(extra) = createparts::parts(&bare_name, &props) {
        if createparts::alone(&bare_name, &props) {
            look = BlockLook { cross_tint: 0xff_ff_ff, ..BlockLook::default() };
        }
        for part in &extra {
            add_part(zip, &mut look, part);
        }
    }
    if let Some(casing) = props.get("deco").filter(|_| bare_name == "create:belt") {
        let faces = look.boxes.iter_mut().flat_map(|one| &mut one.faces).map(|one| &mut one.texture);
        for texture in faces.chain(look.quads.iter_mut().map(|one| &mut one.texture)) {
            if let Some(other) = createdeco::recased(casing, texture) {
                *texture = other;
            }
        }
    }
    for part in &mut look.boxes {
        for face in &mut part.faces {
            face.join = join_of(zip, &bare_name, &props, face);
        }
    }
    if look.boxes.is_empty() && look.cross.is_empty() && look.quads.is_empty() {
        return code_drawn(zip, &bare_name, block, &props).or_else(|| look.hidden.then_some(look));
    }
    look.hidden = false;
    look.full = look.cross.is_empty()
        && look.boxes.iter().any(|one| {
            one.spin.is_none() && one.from.iter().all(|at| *at <= 0.0) && one.to.iter().all(|at| *at >= 16.0) && one.faces.len() == 6
        });
    Some(look)
}

fn borrowed(name: &str, look: Option<&BlockLook>) -> bool {
    let (bare_name, _) = state_props(name);
    (bare_name.ends_with("_bed") || bare_name.ends_with("_sign"))
        && look.is_none_or(|one| one.boxes.iter().all(|part| part.faces.iter().all(|face| face.uv == [0.0, 0.0, 16.0, 16.0])))
}

fn safe_block_name(name: &str) -> bool {
    name.len() <= 600
        && name.bytes().all(|one| {
            one.is_ascii_lowercase() || one.is_ascii_digit() || matches!(one, b'_' | b'-' | b'/' | b'.' | b':' | b'[' | b']' | b'=' | b',')
        })
}

fn see_through(image: &RgbaImage) -> u8 {
    let mut found = 0;
    for pixel in image.pixels() {
        match pixel[3] {
            0..=29 => found = found.max(1),
            30..=249 => return 2,
            _ => {}
        }
    }
    found
}

fn trim_look(look: &BlockLook, files: &HashMap<String, (String, u8)>) -> Option<BlockLook> {
    let known = |texture: &String| files.get(texture).is_some_and(|(url, _)| !url.is_empty());
    let mut look = look.clone();
    let had_boxes = !look.boxes.is_empty() || !look.quads.is_empty();
    for part in &mut look.boxes {
        part.faces.retain(|face| known(&face.texture));
    }
    look.boxes.retain(|part| !part.faces.is_empty());
    look.quads.retain(|quad| known(&quad.texture));
    if !known(&look.cross) {
        look.cross.clear();
    }
    let empty = look.boxes.is_empty() && look.quads.is_empty();
    if !look.hidden && empty && (had_boxes || look.cross.is_empty()) {
        return None;
    }
    let whole = |part: &&LookBox| {
        part.spin.is_none() && part.faces.len() == 6 && part.from.iter().all(|at| *at <= 0.0) && part.to.iter().all(|at| *at >= 16.0)
    };
    if look.full {
        look.full = look.boxes.iter().any(|part| whole(&part));
    }
    let main: Vec<&LookFace> = match look.boxes.iter().find(whole) {
        Some(part) => part.faces.iter().collect(),
        None => look.boxes.iter().flat_map(|part| part.faces.iter()).collect(),
    };
    look.clear = main.iter().filter_map(|face| files.get(&face.texture)).map(|(_, clear)| *clear).max().unwrap_or(0);
    Some(look)
}

fn look_cache<'a>(
    held: &'a mut Vec<LookCache>,
    app: &AppHandle,
    version: &str,
    packs: &PickedPacks,
    mods: &ModJars,
) -> Result<&'a mut LookCache, String> {
    let key = format!("{version}|{}|{}", packs.stamp, mods.stamp);
    if let Some(at) = held.iter().position(|one| one.key == key) {
        let one = held.remove(at);
        held.push(one);
    } else {
        let mut jars = vec![client_jar(app, version)?];
        jars.extend(mods.jars.iter().cloned());
        let pack = Pack::layered(&packs.paths, pack_format_of(&jars[0]), &jars);
        if held.len() >= MOST_LOOK_CACHES {
            held.remove(0);
        }
        held.push(LookCache { key, pack, looks: HashMap::new(), files: HashMap::new(), coded: HashMap::new(), items: HashMap::new() });
    }
    Ok(held.last_mut().expect("Just added"))
}

pub fn armor_skins(
    app: &AppHandle,
    version: &str,
    packs: &PickedPacks,
    mods: &ModJars,
    keys: &[String],
) -> Result<HashMap<String, String>, String> {
    let mut held = LOOKS.locked();
    let pack = &mut look_cache(&mut held, app, version, packs, mods)?.pack;
    let found = super::armor::pictures(pack, keys, to_data_url);
    pack.close();
    Ok(found)
}

pub fn block_skins(
    app: &AppHandle,
    version: &str,
    packs: &PickedPacks,
    mods: &ModJars,
    names: &[String],
    skin: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<BlockSkins, String> {
    let mut out = BlockSkins { version: version.to_string(), waiting: mods.waiting, ..BlockSkins::default() };
    let mut skins: HashMap<String, Option<RgbaImage>> = HashMap::new();
    for key in names.iter().filter_map(|name| deco::skin_key(name)) {
        if skins.len() < MOST_SKINS && !skins.contains_key(key) {
            skins.insert(key.to_string(), skin(key).and_then(|bytes| deco::skin_sheet(&bytes)));
        }
    }
    let mut held = LOOKS.locked();
    let LookCache { pack, looks, files, coded, .. } = look_cache(&mut held, app, version, packs, mods)?;
    let mut lost: Vec<&String> = Vec::new();
    let wanted: Vec<&String> = names.iter().filter(|one| safe_block_name(one)).take(MOST_LOOKS).collect();
    let mut newer: Option<Option<Pack>> = None;
    let mut unknown: Vec<String> = Vec::new();
    for name in &wanted {
        let bare_name = state_props(name).0;
        if !looks.contains_key(*name) && !coded.contains_key(&bare_name) && !unknown.contains(&bare_name) {
            let look = if bare_name.starts_with("minecraft:") { continue } else { block_look(pack, name) };
            if needs_code(name, look.as_ref()) {
                unknown.push(bare_name);
            }
        }
    }
    if !unknown.is_empty() {
        let mut found = super::modmobs::mod_blocks(mods, &unknown);
        for name in unknown {
            let one = found.remove(&name);
            coded.insert(name, one);
        }
    }
    for name in &wanted {
        if looks.contains_key(*name) {
            continue;
        }
        let plain;
        let mut shown = *name;
        if deco::skin_key(name).is_some_and(|key| !matches!(skins.get(key), Some(Some(_)))) {
            plain = deco::without(name);
            shown = &plain;
            lost.push(name);
        }
        let mut look = block_look(pack, shown);
        if needs_code(name, look.as_ref()) {
            if let Some(Some(found)) = coded.get(&state_props(name).0) {
                look = mod_block_look(pack, name, found).or(look);
            }
        }
        let mut source = &mut *pack;
        if name.starts_with("minecraft:") && borrowed(name, look.as_ref()) {
            let other = newer.get_or_insert_with(|| {
                let latest = releases(app).ok().map(|(_, latest)| latest).filter(|latest| latest != version)?;
                let jar = client_jar(app, &latest).ok()?;
                Some(Pack::layered(&packs.paths, pack_format_of(&jar), &[jar]))
            });
            if let Some(other) = other.as_mut() {
                if let Some(found) = block_look(other, name).filter(|found| !borrowed(name, Some(found))) {
                    look = Some(found);
                    source = other;
                }
            }
        }
        if let Some(look) = &look {
            for face in look_textures(look) {
                if let std::collections::hash_map::Entry::Vacant(slot) = files.entry(face) {
                    let image = match slot.key().strip_prefix("deco/") {
                        Some(own) => match own.strip_prefix("head/") {
                            Some(key) => skins.get(key).cloned().flatten(),
                            None => deco::picture(source, slot.key(), dye_color),
                        },
                        None => face_image(source, slot.key()),
                    };
                    let clear = image.as_ref().map_or(0, see_through);
                    slot.insert((image.and_then(|image| to_data_url(&image)).unwrap_or_default(), clear));
                }
            }
        }
        looks.insert((*name).clone(), look.and_then(|look| trim_look(&look, files)));
    }
    pack.close();
    for name in wanted {
        let Some(Some(look)) = looks.get(name) else { continue };
        for face in look_textures(look) {
            if let Some((url, _)) = files.get(&face) {
                out.files.insert(face, url.clone());
            }
        }
        out.looks.insert(name.clone(), look.clone());
    }
    for name in lost {
        looks.remove(name);
    }
    Ok(out)
}

fn look_textures(look: &BlockLook) -> Vec<String> {
    let mut out: Vec<String> = look.boxes.iter().flat_map(|one| one.faces.iter().map(|face| face.texture.clone())).collect();
    let joins = look.boxes.iter().flat_map(|one| one.faces.iter().filter_map(|face| face.join.as_ref()));
    out.extend(joins.flat_map(|one| one.sheets.iter().filter(|sheet| !sheet.is_empty()).cloned()));
    out.extend(look.quads.iter().map(|one| one.texture.clone()));
    if !look.cross.is_empty() {
        out.push(look.cross.clone());
    }
    out.sort();
    out.dedup();
    out
}

fn face_image<A: Assets>(zip: &mut A, name: &str) -> Option<RgbaImage> {
    let image = face(zip, name)?;
    let most = if name.starts_with("entity/") || name.starts_with("font/") { 256 } else { 64 };
    if image.width() > most {
        return Some(image::imageops::resize(&image, most, most, image::imageops::FilterType::Nearest));
    }
    Some(image)
}

pub fn skin_file(app: &AppHandle, version: &str, slim: bool) -> Option<String> {
    let path = if slim { "entity/player/slim/alex.png" } else { "entity/player/wide/steve.png" };
    files(app, version, &[path.to_string()]).ok()?.remove(path)
}

fn biome_color(value: Option<&serde_json::Value>, otherwise: &str) -> String {
    match value {
        Some(serde_json::Value::Number(number)) => format!("{:06x}", number.as_i64().unwrap_or(0) & 0xFF_FF_FF),
        Some(serde_json::Value::String(text)) if text.starts_with('#') && text.len() >= 7 => text[1..7].to_lowercase(),
        _ => otherwise.to_string(),
    }
}

fn biome_entry<A: Assets>(zip: &mut A, path: &str) -> Option<serde_json::Value> {
    let biome = json_at(zip, path)?;
    let effects = biome.get("effects");
    let effect = |key: &str| effects.and_then(|one| one.get(key));
    Some(serde_json::json!([
        biome.get("temperature").and_then(|one| one.as_f64()).unwrap_or(0.8),
        biome.get("downfall").and_then(|one| one.as_f64()).unwrap_or(0.4),
        biome_color(effect("water_color"), "3f76e4"),
        biome_color(effect("grass_color"), ""),
        biome_color(effect("foliage_color"), ""),
        effect("grass_color_modifier").and_then(|one| one.as_str()).unwrap_or(""),
    ]))
}

pub fn pack_format_of(jar: &std::path::Path) -> u32 {
    let read = || -> Option<u32> {
        let mut zip = ZipArchive::new(fs::File::open(jar).ok()?).ok()?;
        let info: serde_json::Value = serde_json::from_slice(&zip.bytes("version.json")?).ok()?;
        let version = info.get("pack_version")?;
        let found = version.get("resource_major").or_else(|| version.get("resource")).unwrap_or(version);
        found.as_u64().and_then(|one| u32::try_from(one).ok())
    };
    static KNOWN: Mutex<Option<HashMap<PathBuf, u32>>> = Mutex::new(None);
    if let Some(found) = KNOWN.locked().as_ref().and_then(|all| all.get(jar)) {
        return *found;
    }
    let Some(found) = read() else { return 0 };
    KNOWN.locked().get_or_insert_with(HashMap::new).insert(jar.to_path_buf(), found);
    found
}

pub fn pack_colors(pack: &mut Pack) -> super::worldmap::Palette {
    let touched: std::collections::HashSet<String> = pack
        .names()
        .filter(|(_, packed)| *packed)
        .filter_map(|(name, _)| Some(name.strip_prefix("assets/")?.split_once('/')?.0.to_string()))
        .collect();
    let states: Vec<(String, String)> = pack
        .names()
        .filter_map(|(name, _)| {
            let (space, path) = name.strip_prefix("assets/")?.split_once("/blockstates/")?;
            let block = path.strip_suffix(".json")?;
            touched.contains(space).then(|| (name.clone(), format!("{space}:{block}")))
        })
        .collect();
    let mut blocks = serde_json::Map::new();
    let mut colors = HashMap::new();
    for (path, block) in states {
        if let Some(entry) = block_entry(pack, &mut colors, &path, &block) {
            blocks.insert(block, entry);
        }
    }
    let grass = pack.bytes("assets/minecraft/textures/colormap/grass.png");
    let foliage = pack.bytes("assets/minecraft/textures/colormap/foliage.png");
    pack.close();
    let json = serde_json::json!({ "blocks": blocks }).to_string();
    super::worldmap::Palette::parse(json.as_bytes(), grass.as_deref(), foliage.as_deref())
}

pub(crate) fn map_palette(jar: &std::path::Path) -> Result<MapPalette, String> {
    let file = fs::File::open(jar).map_err(|error| error.to_string())?;
    let mut zip = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let names: Vec<String> = zip.file_names().filter_map(|one| one.ok().map(|name| name.into_owned())).collect();
    let mut blocks = serde_json::Map::new();
    let mut biomes = serde_json::Map::new();
    let mut colors = HashMap::new();
    for name in &names {
        if let Some(rest) = name.strip_prefix("assets/") {
            let Some((namespace, path)) = rest.split_once("/blockstates/") else { continue };
            let Some(block) = path.strip_suffix(".json") else { continue };
            let block = format!("{namespace}:{block}");
            if !blocks.contains_key(&block) {
                if let Some(entry) = block_entry(&mut zip, &mut colors, name, &block) {
                    blocks.insert(block, entry);
                }
            }
        } else if let Some(rest) = name.strip_prefix("data/") {
            let Some((namespace, path)) = rest.split_once("/worldgen/biome/") else { continue };
            let Some(biome) = path.strip_suffix(".json") else { continue };
            let biome = format!("{namespace}:{biome}");
            if !biomes.contains_key(&biome) {
                if let Some(entry) = biome_entry(&mut zip, name) {
                    biomes.insert(biome, entry);
                }
            }
        }
    }
    if blocks.is_empty() {
        return Err("The client file has no block models.".into());
    }
    let json = serde_json::json!({ "key": "client", "vanilla": true, "blocks": blocks, "biomes": biomes }).to_string();
    Ok(MapPalette {
        json,
        grass: read(&mut zip, "assets/minecraft/textures/colormap/grass.png"),
        foliage: read(&mut zip, "assets/minecraft/textures/colormap/foliage.png"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn item_ids_from_the_items_folder_or_old_models() {
        let new = [
            "assets/minecraft/items/stone.json",
            "assets/minecraft/items/diamond.json",
            "assets/minecraft/models/item/generated.json",
            "assets/minecraft/items/x/y.json",
        ];
        assert_eq!(ids_from(&new), ["diamond", "stone"]);
        let old = [
            "assets/minecraft/models/item/generated.json",
            "assets/minecraft/models/item/template_spawn_egg.json",
            "assets/minecraft/models/item/apple.json",
        ];
        assert_eq!(ids_from(&old), ["apple"]);
    }

    #[test]
    fn previews_only_read_textures() {
        assert!(safe_texture_path("gui/container/generic_54.png"));
        assert!(safe_texture_path("font/ascii.png"));
        assert!(!safe_texture_path("../../../pack.mcmeta"));
        assert!(!safe_texture_path("gui/../../lang/en_us.json"));
        assert!(!safe_texture_path("/etc/passwd.png"));
        assert!(!safe_texture_path("gui/Widget.png"));
        assert!(!safe_texture_path("gui/widget.json"));
    }

    #[test]
    fn the_three_faces_fill_the_square() {
        let solid = |shade: u8| {
            let mut one = RgbaImage::new(16, 16);
            for pixel in one.pixels_mut() {
                *pixel = image::Rgba([shade, shade, shade, 255]);
            }
            one
        };
        let drawn = cube(&solid(255), &solid(255), &solid(255));
        let filled = drawn.pixels().filter(|one| one[3] != 0).count();
        let want = (SIZE * SIZE) as usize * 3 / 4;
        assert_eq!(filled, want, "there is a gap at the seam");

        let mut shades: Vec<u8> = drawn.pixels().filter(|one| one[3] != 0).map(|one| one[0]).collect();
        shades.sort_unstable();
        shades.dedup();
        assert_eq!(shades.len(), 3, "expected three shades: {shades:?}");

        for (x, y) in [(0, 0), (SIZE - 1, 0), (0, SIZE - 1), (SIZE - 1, SIZE - 1)] {
            assert_eq!(drawn.get_pixel(x, y)[3], 0, "corner ({x},{y}) is filled");
        }
    }

    #[test]
    #[ignore]
    fn reads_block_looks_from_a_real_jar() {
        let Ok(path) = std::env::var("SE_CLIENT_JAR") else {
            return;
        };
        let mut zip = ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let grass = block_look(&mut zip, "minecraft:grass_block[snowy=false]").unwrap();
        assert!(grass.full);
        let top = grass.boxes[0].faces.iter().find(|one| one.dir == 2).unwrap();
        assert_eq!(top.texture, "block/grass_block_top");
        assert_eq!(top.tint, 0x91_bd_59);
        let log = block_look(&mut zip, "minecraft:oak_log[axis=x]").unwrap();
        assert_eq!(log.boxes[0].faces.iter().find(|one| one.dir == 0).unwrap().texture, "block/oak_log_top");
        assert!(!block_look(&mut zip, "minecraft:poppy").unwrap().cross.is_empty());
        let litter = block_look(&mut zip, "minecraft:leaf_litter").unwrap();
        assert!(!litter.boxes.is_empty());
        assert!(litter.boxes.iter().flat_map(|one| &one.faces).any(|face| face.tint != 0xff_ff_ff));
        assert!(block_look(&mut zip, "minecraft:oak_fence").unwrap().boxes.len() == 1);
        let log = block_look(&mut zip, "minecraft:oak_log").unwrap();
        let standing = block_look(&mut zip, "minecraft:oak_log[axis=y]").unwrap();
        assert_eq!(serde_json::to_string(&log).unwrap(), serde_json::to_string(&standing).unwrap());
        let slab = block_look(&mut zip, "minecraft:stone_slab[type=bottom]").unwrap();
        assert_eq!(slab.boxes[0].to, vec![16.0, 8.0, 16.0]);
        let stairs = block_look(&mut zip, "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]").unwrap();
        assert_eq!(stairs.boxes.len(), 2);
        assert_eq!(stairs.boxes[1].from, vec![8.0, 8.0, 0.0]);
        let flipped = block_look(&mut zip, "minecraft:oak_stairs[facing=north,half=top,shape=straight]").unwrap();
        assert!(flipped.boxes.iter().any(|one| one.from[1] == 8.0 && one.to[1] == 16.0 && one.to[0] == 16.0 && one.to[2] == 16.0));
        let post = block_look(&mut zip, "minecraft:oak_fence[east=false,north=false,south=false,west=false]").unwrap();
        assert_eq!(post.boxes.len(), 1);
        let fence = block_look(&mut zip, "minecraft:oak_fence[east=true,north=true,south=false,west=false]").unwrap();
        assert!(fence.boxes.len() > 3);
        assert!(!fence.full);
        let water = block_look(&mut zip, "minecraft:water[level=0]").unwrap();
        assert_eq!(water.boxes[0].faces[0].texture, "block/water_still");
        assert_eq!(water.boxes[0].faces[0].tint, 0x3f_76_e4);
        assert!(face_image(&mut zip, "block/water_still").is_some_and(|image| image.width() == 16 && image.height() == 16));
        let chest = block_look(&mut zip, "minecraft:chest[facing=north,type=single]").unwrap();
        assert_eq!(chest.boxes.len(), 3);
        assert_eq!(chest.boxes[2].from, vec![7.0, 7.0, 0.0]);
        assert_eq!(chest.boxes[0].faces[0].texture, "entity/chest/normal");
        let left = block_look(&mut zip, "minecraft:chest[facing=south,type=left]").unwrap();
        assert_eq!(left.boxes[0].faces[0].texture, "entity/chest/normal_left");
        assert_eq!(left.boxes[0].from[0], 0.0);
        let sign = block_look(&mut zip, "minecraft:oak_sign[rotation=1]").unwrap();
        assert!(sign.boxes.iter().all(|one| one.spin.as_ref().is_some_and(|spin| spin.angle == -22.5)));
        assert!(!borrowed("minecraft:oak_sign[rotation=1]", Some(&sign)));
        let bed = block_look(&mut zip, "minecraft:red_bed[facing=east,part=head]").unwrap();
        assert!(!borrowed("minecraft:red_bed[facing=east,part=head]", Some(&bed)));
        assert!(face_image(&mut zip, "entity/chest/normal").is_some_and(|image| image.width() == 64));
        assert_eq!(top.biome, 1);
        assert!(block_look(&mut zip, "minecraft:barrier").unwrap().hidden);
        let shulker = block_look(&mut zip, "minecraft:red_shulker_box[facing=north]").unwrap();
        assert_eq!(shulker.boxes.len(), 2);
        assert_eq!(shulker.boxes[1].from, vec![0.0, 0.0, 0.0]);
        assert_eq!(shulker.boxes[1].to, vec![16.0, 16.0, 12.0]);
        let banner = block_look(&mut zip, "minecraft:blue_banner[rotation=4]").unwrap();
        assert_eq!(banner.boxes.len(), 3);
        assert_eq!(banner.boxes[2].faces[0].tint, 0x3c_44_aa);
        assert!(banner.boxes[0].spin.as_ref().is_some_and(|spin| spin.angle == -90.0));
        let wall_banner = block_look(&mut zip, "minecraft:red_wall_banner[facing=east]").unwrap();
        assert!(wall_banner.boxes[1].from[1] < 0.0);
        let skull = block_look(&mut zip, "minecraft:skeleton_wall_skull[facing=south]").unwrap();
        assert_eq!(skull.boxes[0].from, vec![4.0, 4.0, 0.0]);
        assert_eq!(block_look(&mut zip, "minecraft:player_head[rotation=0]").unwrap().boxes.len(), 2);
        assert!(block_look(&mut zip, "minecraft:dragon_head[rotation=0]").is_some());
        assert!(block_look(&mut zip, "minecraft:piglin_wall_head[facing=north]").is_some());
        assert_eq!(block_look(&mut zip, "minecraft:decorated_pot[facing=north]").unwrap().boxes.len(), 3);
        assert!(block_look(&mut zip, "minecraft:conduit").is_some());
        assert!(block_look(&mut zip, "minecraft:end_gateway").unwrap().full);
        assert_eq!(block_look(&mut zip, "minecraft:end_portal").unwrap().boxes[0].to[1], 12.0);
        assert!(face_image(&mut zip, "entity/enderdragon/dragon").is_some_and(|image| image.width() == 256));
    }

    #[test]
    fn reads_json_with_comments_and_spare_commas() {
        let text = "\u{feff}{ // note\n \"a\": [1, 2, ], /* x */ \"b\": \"http://x,]\", }";
        let value: serde_json::Value = serde_json::from_str(&plain_json(text)).unwrap();
        assert_eq!(value, serde_json::json!({"a": [1, 2], "b": "http://x,]"}));
    }

    #[derive(Default)]
    struct Made(HashMap<String, Vec<u8>>);

    impl Made {
        fn text(&mut self, path: &str, value: serde_json::Value) {
            self.0.insert(format!("assets/{path}.json"), value.to_string().into_bytes());
        }

        fn picture(&mut self, path: &str, size: (u32, u32)) {
            let mut out = Vec::new();
            RgbaImage::new(size.0, size.1).write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
            self.0.insert(format!("assets/{path}.png"), out);
        }
    }

    impl Assets for Made {
        fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
            self.0.get(path).cloned()
        }

        fn has(&mut self, path: &str) -> bool {
            self.0.contains_key(path)
        }
    }

    fn cube_model(texture: &str, to: [f32; 3]) -> serde_json::Value {
        let faces: serde_json::Map<String, serde_json::Value> =
            FACE_KEYS.iter().map(|key| (key.to_string(), serde_json::json!({"texture": "#all", "uv": [0, 0, 8, 16]}))).collect();
        serde_json::json!({"textures": {"all": texture}, "elements": [{"from": [0, 0, 0], "to": to, "faces": faces}]})
    }

    fn middle_of(quad: &LookQuad) -> [f32; 3] {
        [0, 1, 2].map(|axis| (quad.points.iter().skip(axis).step_by(3).sum::<f32>() / 4.0 * 100.0).round() / 100.0)
    }

    #[test]
    fn puts_free_parts_where_their_moves_say() {
        let mut zip = Made::default();
        zip.text("create/models/block/deployer/pole", cube_model("create:block/pole", [16.0, 16.0, 4.0]));
        let mut look = BlockLook::default();
        let spin = |axis, degrees| createparts::Move::Spin(axis, degrees, [8.0; 3]);
        let part = |moves| createparts::Part::of("create:block/deployer/pole".into(), moves);
        add_part(&mut zip, &mut look, &part(vec![spin(1, 90.0)]));
        assert!(look.boxes.is_empty());
        assert_eq!(look.quads.len(), 6);
        assert_eq!(middle_of(&look.quads[5]), [0.0, 8.0, 8.0]);
        assert_eq!(look.quads[4].uvs, [0.0, 0.0, 0.5, 0.0, 0.0, 1.0, 0.5, 1.0]);
        let mut look = BlockLook::default();
        add_part(&mut zip, &mut look, &part(vec![createparts::Move::Shift([0.0, 16.0, 0.0]), spin(0, 90.0)]));
        assert_eq!(middle_of(&look.quads[5]), [8.0, 32.0, 8.0]);
    }

    #[test]
    fn joins_casings_only_when_every_sheet_is_there() {
        let mut zip = Made::default();
        zip.text("create/blockstates/andesite_casing", serde_json::json!({"variants": {"": {"model": "create:block/andesite_casing"}}}));
        zip.text("create/models/block/andesite_casing", cube_model("create:block/andesite_casing", [16.0; 3]));
        let join = |zip: &mut Made| block_look(zip, "create:andesite_casing").unwrap().boxes[0].faces[0].join.clone();
        assert!(join(&mut zip).is_none());
        for at in 1..=46 {
            zip.picture(&format!("create/textures/block/andesite_casing_connected/{at}"), (16, 16));
        }
        let found = join(&mut zip).unwrap();
        assert!(found.open);
        assert_eq!(found.sheets.len(), 64);
    }

    #[test]
    fn gives_backpacks_a_body() {
        let mut zip = Made::default();
        zip.text("travelersbackpack/blockstates/blaze", serde_json::json!({"variants": {"": {"model": "travelersbackpack:block/blaze"}}}));
        zip.text("travelersbackpack/models/block/blaze", serde_json::json!({"textures": {"particle": "minecraft:block/stone"}}));
        assert!(block_look(&mut zip, "travelersbackpack:blaze[facing=east]").unwrap().full);
        zip.picture("travelersbackpack/textures/model/blaze", (64, 64));
        let look = block_look(&mut zip, "travelersbackpack:blaze[facing=east]").unwrap();
        assert_eq!(look.boxes.len(), 4);
        assert!(!look.full);
        assert_eq!(look.boxes[0].faces[0].texture, "travelersbackpack:model/blaze");
        assert_eq!(look.boxes[3].to[0], 12.0);
        zip.picture("travelersbackpack/textures/model/standard", (64, 64));
        assert_eq!(block_look(&mut zip, "travelersbackpack:cow").unwrap().boxes[0].faces[0].texture, "travelersbackpack:model/standard");
    }

    #[test]
    fn borrows_the_barrel_for_loot_barrels() {
        let mut zip = Made::default();
        zip.text(
            "minecraft/blockstates/barrel",
            serde_json::json!({"variants": {"facing=up,open=false": {"model": "minecraft:block/barrel"}, "facing=east,open=false": {"model": "minecraft:block/barrel", "x": 90, "y": 90}}}),
        );
        zip.text("minecraft/models/block/barrel", cube_model("minecraft:block/barrel_side", [16.0; 3]));
        assert_eq!(block_look(&mut zip, "lootr:barrel[facing=east,open=false]").unwrap().boxes[0].faces[0].texture, "block/barrel_side");
        zip.text("lootr/blockstates/barrel", serde_json::json!({"variants": {"": {"model": "lootr:block/barrel"}}}));
        zip.text(
            "lootr/models/block/barrel",
            serde_json::json!({"loader": "lootr:custom_barrel", "opened": {"parent": "lootr:block/open"}, "unopened": {"parent": "lootr:block/shut"}}),
        );
        zip.text("lootr/models/block/shut", cube_model("lootr:block/shut", [16.0; 3]));
        assert_eq!(block_look(&mut zip, "lootr:barrel[facing=up,open=false]").unwrap().boxes[0].faces[0].texture, "lootr:block/shut");
        assert!(block_look(&mut zip, "lootr:trophy").is_none());
    }

    #[test]
    fn copycats_wear_the_part_of_the_block_they_cover() {
        let mut zip = Made::default();
        zip.text("create/blockstates/copycat_step", serde_json::json!({"variants": {"": {"model": "create:block/step"}}}));
        zip.text("create/models/block/step", cube_model("create:block/copycat_base", [16.0, 8.0, 16.0]));
        zip.text("minecraft/blockstates/stone", serde_json::json!({"variants": {"": {"model": "minecraft:block/stone"}}}));
        zip.text("minecraft/models/block/stone", cube_model("minecraft:block/stone", [16.0; 3]));
        let look = block_look(&mut zip, "create:copycat_step[half=bottom,wears=minecraft:stone]").unwrap();
        assert!(look.boxes[0].faces.iter().all(|one| one.texture.ends_with("block/stone")));
        let side = look.boxes[0].faces.iter().find(|one| one.dir == 4).unwrap();
        assert_eq!(side.uv, vec![0.0, 8.0, 8.0, 16.0]);
        let plain = block_look(&mut zip, "create:copycat_step[half=bottom]").unwrap();
        assert!(plain.boxes[0].faces.iter().all(|one| one.texture.ends_with("copycat_base")));
    }

    #[test]
    fn hangs_copycats_the_way_they_face() {
        let mut zip = Made::default();
        for (name, to) in [("panel", [16.0, 3.0, 16.0]), ("step", [16.0, 8.0, 12.0])] {
            let nothing = serde_json::json!({"variants": {"": {"model": "minecraft:block/air"}}});
            zip.text(&format!("create/blockstates/copycat_{name}"), nothing);
            let shown = serde_json::json!({"model": {"type": "minecraft:model", "model": format!("create:block/copycat_base/{name}")}});
            zip.text(&format!("create/items/copycat_{name}"), shown);
            let mut model = cube_model("create:block/copycat_base", to);
            if name == "step" {
                model["elements"][0]["from"] = serde_json::json!([0, 0, 4]);
            }
            zip.text(&format!("create/models/block/copycat_base/{name}"), model);
        }
        let mut span = |state: &str| {
            let look = block_look(&mut zip, state).unwrap();
            (look.boxes[0].from.clone(), look.boxes[0].to.clone())
        };
        assert_eq!(span("create:copycat_panel"), (vec![0.0; 3], vec![16.0, 3.0, 16.0]));
        assert_eq!(span("create:copycat_panel[facing=down]"), (vec![0.0, 13.0, 0.0], vec![16.0; 3]));
        assert_eq!(span("create:copycat_panel[facing=south]"), (vec![0.0; 3], vec![16.0, 16.0, 3.0]));
        assert_eq!(span("create:copycat_panel[facing=north]"), (vec![0.0, 0.0, 13.0], vec![16.0; 3]));
        assert_eq!(span("create:copycat_panel[facing=east]"), (vec![0.0; 3], vec![3.0, 16.0, 16.0]));
        assert_eq!(span("create:copycat_panel[facing=west]"), (vec![13.0, 0.0, 0.0], vec![16.0; 3]));
        assert_eq!(span("create:copycat_step[facing=south,half=bottom]"), (vec![0.0, 0.0, 8.0], vec![16.0, 8.0, 16.0]));
        assert_eq!(span("create:copycat_step[facing=north,half=top]"), (vec![0.0, 8.0, 0.0], vec![16.0, 16.0, 8.0]));
        assert_eq!(span("create:copycat_step[facing=east,half=bottom]"), (vec![8.0, 0.0, 0.0], vec![16.0, 8.0, 16.0]));
    }

    #[test]
    #[ignore]
    fn finds_every_part_of_create() {
        let Ok(mods) = std::env::var("SE_MODS") else { return };
        let jars: Vec<PathBuf> = fs::read_dir(mods)
            .unwrap()
            .flatten()
            .map(|one| one.path())
            .filter(|one| one.extension().is_some_and(|end| end == "jar"))
            .collect();
        let mut pack = Pack::layered(&[], 0, &jars);
        let files: Vec<String> = pack.names().map(|(name, _)| name.to_string()).filter(|one| one.contains("/blockstates/")).collect();
        let mut lost = std::collections::BTreeSet::new();
        let mut seen = 0;
        for file in files {
            let Some((space, rest)) = file.strip_prefix("assets/").and_then(|one| one.split_once('/')) else { continue };
            let Some(name) = rest.strip_prefix("blockstates/").and_then(|one| one.strip_suffix(".json")) else { continue };
            if !space.starts_with("create") {
                continue;
            }
            let states: Vec<String> = json_at(&mut pack, &file)
                .and_then(|one| one.get("variants").and_then(|all| all.as_object()).map(|all| all.keys().cloned().collect()))
                .unwrap_or_else(|| vec![String::new()]);
            for state in states {
                let (block, props) = state_props(&format!("{space}:{name}[{state}]"));
                for part in createparts::parts(&block, &props).unwrap_or_default() {
                    seen += 1;
                    let mut look = BlockLook::default();
                    add_part(&mut pack, &mut look, &part);
                    let far = look.quads.iter().flat_map(|one| &one.points).any(|one| !(-32.0..=48.0).contains(one));
                    if far || (look.boxes.is_empty() && look.quads.is_empty()) {
                        lost.insert(format!("{block} {}", part.model));
                    }
                }
            }
        }
        println!("{seen} parts");
        lost.retain(|one| !one.ends_with("spout/top"));
        assert!(lost.is_empty(), "{lost:#?}");
    }

    #[test]
    fn lists_what_a_block_can_look_like() {
        let mut zip = Made::default();
        zip.text(
            "minecraft/blockstates/lamp",
            serde_json::json!({"variants": {"facing=up,lit=true": {}, "facing=north,lit=false": {}, "facing=west,lit=true": {}}}),
        );
        zip.text(
            "minecraft/blockstates/fence",
            serde_json::json!({"multipart": [{"apply": {}}, {"when": {"OR": [{"north": "true"}, {"rotation": "10|2"}]}, "apply": {}}]}),
        );
        let named = |list: Vec<BlockProp>| list.into_iter().map(|one| format!("{}={}", one.name, one.values.join("|"))).collect::<Vec<_>>();
        assert_eq!(named(props_in(&mut zip, "minecraft:lamp[lit=true]")), ["facing=north|west|up", "lit=false|true"]);
        assert_eq!(named(props_in(&mut zip, "fence")), ["north=false|true", "rotation=2|10"]);
        assert!(props_in(&mut zip, "minecraft:nothing").is_empty());
    }

    #[test]
    #[ignore]
    fn draws_blocks_saved_without_states_like_the_game() {
        let (Ok(client), Ok(report)) = (std::env::var("SE_CLIENT_JAR"), std::env::var("SE_BLOCKS")) else { return };
        let mut pack = Pack::layered(&[], 0, &[PathBuf::from(client)]);
        let all: serde_json::Value = serde_json::from_str(&fs::read_to_string(report).unwrap()).unwrap();
        let mut wrong = Vec::new();
        for (block, one) in all.as_object().unwrap() {
            let states = one["states"].as_array().unwrap();
            let Some(props) = states.iter().find(|state| state["default"] == true).and_then(|state| state["properties"].as_object()) else {
                continue;
            };
            let inner: Vec<String> = props.iter().map(|(key, value)| format!("{key}={}", json_text(value))).collect();
            let full = format!("{block}[{}]", inner.join(","));
            let same = serde_json::to_string(&block_look(&mut pack, block)).unwrap()
                == serde_json::to_string(&block_look(&mut pack, &full)).unwrap();
            if !same && block != "minecraft:sea_pickle" {
                wrong.push(full);
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn an_extension_gives_a_block_its_shape() {
        let mut zip = Made(HashMap::new());
        zip.text("lamp/blockstates/post", serde_json::json!({ "variants": { "": { "model": "lamp:block/post" } } }));
        zip.text("lamp/models/block/post", cube_model("lamp:block/post", [16.0, 16.0, 16.0]));
        zip.text("lamp/models/block/bulb", cube_model("lamp:block/bulb", [4.0, 4.0, 4.0]));
        zip.text(
            "lamp/monolab/blocks/post",
            serde_json::json!({ "parts": [{ "model": "lamp:block/bulb", "when": { "lit": "true" }, "tint": "#ff0000" }] }),
        );
        zip.text(
            "lamp/monolab/blocks/odd",
            serde_json::json!({ "parts": [{ "model": "lamp:block/bulb", "moves": [{ "shift": [0, 16, 0] }] }] }),
        );
        zip.text("lamp/monolab/blocks/copy", serde_json::json!({ "like": "lamp:post" }));
        let lit = block_look(&mut zip, "lamp:post[lit=true]").unwrap();
        assert_eq!((lit.boxes.len(), lit.full), (2, true));
        assert_eq!(lit.boxes[1].faces[0].tint, 0xff_00_00);
        assert_eq!(block_look(&mut zip, "lamp:post[lit=false]").unwrap().boxes.len(), 1);
        let odd = block_look(&mut zip, "lamp:odd").unwrap();
        assert!(odd.boxes.is_empty() && odd.quads.iter().flat_map(|one| &one.points).any(|one| *one == 20.0));
        assert_eq!(block_look(&mut zip, "lamp:copy").unwrap().boxes.len(), 1);
        assert!(block_look(&mut zip, "lamp:none").is_none());
    }

    #[test]
    #[ignore]
    fn draws_what_create_blocks_hold() {
        let (Ok(client), Ok(mods)) = (std::env::var("SE_CLIENT_JAR"), std::env::var("SE_MODS")) else {
            return;
        };
        let mut jars = vec![PathBuf::from(client)];
        jars.extend(
            fs::read_dir(mods).unwrap().flatten().map(|one| one.path()).filter(|one| one.extension().is_some_and(|end| end == "jar")),
        );
        let mut pack = Pack::layered(&[], 0, &jars);
        for (plain, held, wanted) in [
            ("create:nixie_tube[double_face=floor,facing=north", "nixie.72.105", "font/ascii"),
            ("create:red_nixie_tube[double_face=wall,facing=east", "nixie.49.53", "font/ascii"),
            ("create:fluid_tank[bottom=true,shape=window,top=true", "tank.minecraft.water.1.1.25", "block/water_still"),
            ("create:fluid_tank[bottom=true,shape=window,top=true", "tank.create.honey.3.4.40", "/honey_still"),
            ("create:track_station[assembling=false,facing=north", "flag.270.0", "create:block/indicator/0"),
            ("create:belt[casing=true,facing=east,part=middle,slope=horizontal", "casing.andesite.1", "create:block/andesite_belt_cover"),
            ("create:belt[casing=true,facing=north,part=middle,slope=horizontal", "casing.brass.1", "create:block/brass_belt_cover"),
        ] {
            let count = |look: &BlockLook| look.quads.len() + look.boxes.iter().map(|one| one.faces.len()).sum::<usize>();
            let bare = block_look(&mut pack, &format!("{plain}]")).unwrap();
            let look = block_look(&mut pack, &format!("{plain},deco={held}]")).unwrap();
            let textures = look_textures(&look);
            println!("{plain} {held}: {} -> {} {textures:?}", count(&bare), count(&look));
            assert!(count(&look) > count(&bare), "{plain} shows nothing new");
            assert!(textures.iter().any(|one| one.ends_with(wanted)), "{plain} lacks {wanted}: {textures:?}");
            assert!(textures.iter().all(|one| face_image(&mut pack, one).is_some()), "{plain} has a missing picture: {textures:?}");
            assert!(look.quads.iter().flat_map(|one| &one.points).all(|one| (-33.0..=65.0).contains(one)), "{plain} is out of place");
            if held.starts_with("casing.andesite") {
                assert!(!textures.iter().any(|one| one.contains("brass_casing") || one.contains("brass_belt_casing")), "{textures:?}");
            }
        }
    }

    #[test]
    #[ignore]
    fn lists_blocks_without_a_shape() {
        let (Ok(client), Ok(mods)) = (std::env::var("SE_CLIENT_JAR"), std::env::var("SE_MODS")) else {
            return;
        };
        let mut jars = vec![PathBuf::from(client)];
        jars.extend(
            fs::read_dir(mods).unwrap().flatten().map(|one| one.path()).filter(|one| one.extension().is_some_and(|end| end == "jar")),
        );
        let mut pack = Pack::layered(&[], 0, &jars);
        let mods = ModJars { jars: jars[1..].to_vec(), stamp: "x".into(), waiting: false };
        let mut blocks: Vec<String> = pack
            .names()
            .filter_map(|(name, _)| {
                let (space, rest) = name.strip_prefix("assets/")?.split_once('/')?;
                Some(format!("{space}:{}", rest.strip_prefix("blockstates/")?.strip_suffix(".json")?))
            })
            .collect();
        blocks.sort();
        let mut lost = 0;
        let looks: Vec<(String, Option<BlockLook>)> = blocks.iter().map(|one| (one.clone(), block_look(&mut pack, one))).collect();
        let unknown: Vec<(String, Option<BlockLook>)> = looks.into_iter().filter(|(name, look)| needs_code(name, look.as_ref())).collect();
        let names: Vec<String> = unknown.iter().map(|one| one.0.clone()).collect();
        let started = std::time::Instant::now();
        let coded = super::super::modmobs::mod_blocks(&mods, &names);
        println!("{} read in {:?}", coded.len(), started.elapsed());
        for (block, look) in &unknown {
            if let Some(made) = coded.get(block).and_then(|one| mod_block_look(&mut pack, block, one)) {
                let heights = || made.quads.iter().flat_map(|one| one.points.iter().skip(1).step_by(3).copied());
                let (low, high) = (heights().fold(99.0, f32::min), heights().fold(-99.0, f32::max));
                println!("drawn {block} {} {low}..{high} {}", made.quads.len(), made.quads[0].texture);
                continue;
            }
            let shape = if look.is_some() { "box" } else { "nothing" };
            lost += 1;
            println!("{shape} {block}");
        }
        println!("{lost} of {}", blocks.len());
    }

    #[test]
    #[ignore]
    fn draws_blocks_from_real_mods() {
        let (Ok(client), Ok(mods)) = (std::env::var("SE_CLIENT_JAR"), std::env::var("SE_MODS")) else {
            return;
        };
        let mut jars = vec![PathBuf::from(client)];
        jars.extend(
            fs::read_dir(mods).unwrap().flatten().map(|one| one.path()).filter(|one| one.extension().is_some_and(|end| end == "jar")),
        );
        let started = std::time::Instant::now();
        let mut pack = Pack::layered(&[], 0, &jars);
        println!("{} jars in {:?}", jars.len(), started.elapsed());
        let gear = block_look(&mut pack, "create:andesite_encased_shaft[axis=y]").unwrap();
        println!("gear quads {} boxes {}", gear.quads.len(), gear.boxes.len());
        assert!(!gear.quads.is_empty());
        for quad in &gear.quads {
            assert!(face_image(&mut pack, &quad.texture).is_some(), "{}", quad.texture);
            assert!(quad.uvs.iter().all(|one| (-0.01..=1.01).contains(one)), "{:?}", quad.uvs);
        }
        assert!(!block_look(&mut pack, "create:flywheel[axis=x]").unwrap().quads.is_empty());
        assert!(!block_look(&mut pack, "create:powered_shaft[axis=x]").unwrap().full);
        assert!(!block_look(&mut pack, "create:belt[casing=false,facing=east,part=middle,slope=horizontal]").unwrap().full);
        assert!(!block_look(&mut pack, "create:copycat_panel[facing=up]").unwrap().boxes.is_empty());
        assert!(block_look(&mut pack, "create:water_wheel_structure[facing=up]").unwrap().hidden);
        let size = |look: &BlockLook| {
            let spots = || look.quads.iter().flat_map(|one| one.points.as_chunks::<3>().0);
            [0, 1, 2].map(|at| {
                (spots().map(|one| one[at]).fold(99.0, f32::min).round(), spots().map(|one| one[at]).fold(-99.0, f32::max).round())
            })
        };
        for name in [
            "create:large_water_wheel[axis=x,extension=false]",
            "create:large_water_wheel[axis=z,extension=false]",
            "create:water_wheel[facing=east]",
            "create:flywheel[axis=x]",
            "create:belt[facing=east,part=middle,slope=upward]",
            "create:belt[facing=east,part=middle,slope=sideways]",
            "create:belt[facing=east,part=middle,slope=vertical]",
            "create:belt[facing=east,part=start,slope=horizontal]",
        ] {
            println!("{name} {:?}", size(&block_look(&mut pack, name).unwrap()));
        }
        for name in [
            "encased_fan",
            "mechanical_mixer",
            "mechanical_press",
            "andesite_funnel[facing=north]",
            "packager",
            "brown_toolbox",
            "mechanical_drill",
            "mechanical_pump",
            "package_frogport",
        ] {
            let look = block_look(&mut pack, &format!("create:{name}")).unwrap();
            println!("{name} boxes {} quads {}", look.boxes.len(), look.quads.len());
        }
        let vault = block_look(&mut pack, "create:item_vault[axis=z,large=true]").unwrap();
        for sheet in vault.boxes[0].faces.iter().flat_map(|one| &one.join.as_ref().unwrap().sheets).filter(|one| !one.is_empty()) {
            assert!(face_image(&mut pack, sheet).is_some(), "{sheet}");
        }
        let casing = block_look(&mut pack, "create:andesite_casing").unwrap();
        assert!(casing.full);
        assert!(casing.boxes[0].faces[0].texture.starts_with("create:"));
        assert!(face_image(&mut pack, &casing.boxes[0].faces[0].texture).is_some());
        assert!(casing.boxes[0].faces[0].join.is_some());
        for name in [
            "create:steam_engine[face=floor,facing=north]",
            "create:mechanical_arm[ceiling=false]",
            "create:speedometer[axis_along_first=true,facing=up]",
            "create:stressometer[axis_along_first=true,facing=up]",
            "create:blaze_burner[blaze=kindled,facing=north]",
            "create:andesite_tunnel[axis=x,shape=straight]",
            "create:rope_pulley[axis=x]",
            "create:hose_pulley[facing=north]",
            "create:elevator_pulley[facing=north]",
            "create:deployer[axis_along_first=true,facing=north]",
            "create:mechanical_harvester[facing=north]",
            "create:hand_crank[facing=up]",
            "create:weighted_ejector[facing=north]",
            "create:spout",
        ] {
            let (block, props) = state_props(name);
            for part in createparts::parts(&block, &props).unwrap() {
                let mut look = BlockLook::default();
                add_part(&mut pack, &mut look, &part);
                assert!(look.boxes.len() + look.quads.len() > 0, "{name} has no {}", part.model);
            }
            println!("{name} {:?}", size(&block_look(&mut pack, name).unwrap()));
        }
        for name in [
            "create:oak_window",
            "create:framed_glass",
            "create:layered_calcite",
            "create:calcite_pillar[axis=y]",
            "create:andesite_scaffolding",
        ] {
            let look = block_look(&mut pack, name).unwrap();
            assert!(look.boxes.iter().flat_map(|one| &one.faces).any(|face| face.join.is_some()), "{name}");
        }
        for name in ["standard", "blaze", "bookshelf"] {
            let look = block_look(&mut pack, &format!("travelersbackpack:{name}[facing=north]")).unwrap();
            assert!(!look.full, "{name}");
        }
        assert!(block_look(&mut pack, "lootr:barrel[facing=up,open=false]").is_some());
    }

    #[test]
    #[ignore]
    fn builds_a_map_palette_from_a_real_jar() {
        let Ok(path) = std::env::var("SE_CLIENT_JAR") else {
            return;
        };
        let palette = map_palette(std::path::Path::new(&path)).unwrap();
        let value: serde_json::Value = serde_json::from_str(&palette.json).unwrap();
        println!("{} blocks, {} biomes", value["blocks"].as_object().unwrap().len(), value["biomes"].as_object().unwrap().len());
        println!(
            "grass_block {} stone {} plains {}",
            value["blocks"]["minecraft:grass_block"], value["blocks"]["minecraft:stone"], value["biomes"]["minecraft:plains"]
        );
        assert_eq!(value["blocks"]["minecraft:grass_block"][1], "grass");
        assert!(palette.grass.is_some());
        if let Ok(out) = std::env::var("SE_PALETTE_OUT") {
            let out = std::path::Path::new(&out);
            std::fs::write(out.join("palette.json"), &palette.json).unwrap();
            std::fs::write(out.join("grass.png"), palette.grass.unwrap()).unwrap();
            std::fs::write(out.join("foliage.png"), palette.foliage.unwrap()).unwrap();
        }
    }

    #[test]
    fn a_block_saved_without_states_uses_its_usual_ones() {
        let one = |key: &str, block: &str, value: &str| usual(block, key).contains(&value);
        assert!(one("half", "minecraft:spruce_door", "lower") && one("half", "minecraft:spruce_stairs", "bottom"));
        assert!(one("facing", "minecraft:spruce_door", "north") && one("facing", "minecraft:hopper", "down"));
        assert!(one("lit", "minecraft:campfire", "true") && one("lit", "minecraft:furnace", "false"));
        let none = HashMap::new();
        let side = serde_json::json!({ "north": "false" });
        let post = serde_json::json!({ "up": "true" });
        assert!(when_matches("minecraft:glass_pane", &side, &none));
        assert!(when_matches("minecraft:cobblestone_wall", &post, &none));
        assert!(!when_matches("minecraft:oak_fence", &serde_json::json!({ "east": "true" }), &none));
    }

    #[test]
    #[ignore]
    fn draws_real_minecraft_items() {
        let dir = std::env::var("APPDATA").expect("APPDATA");
        let path = PathBuf::from(dir).join("com.monolab.desktop/client-jars/client-1.21.4.jar");
        if !path.is_file() {
            println!("no downloaded client jar: {}", path.display());
            return;
        }
        let file = fs::File::open(&path).unwrap();
        let mut zip = ZipArchive::new(file).unwrap();
        let mut pictures = HashMap::new();
        for id in ["diamond_sword", "stone", "grass_block", "oak_log", "gray_stained_glass_pane", "glass_pane", "some_mod_thing"] {
            let drawn = draw(&mut zip, &mut pictures, id);
            println!(
                "{id}: {}",
                match &drawn {
                    Some(one) => format!("{}x{}", one.width(), one.height()),
                    None => "not drawn".into(),
                }
            );
            if let (Some(one), Ok(out)) = (&drawn, std::env::var("SE_ICON_OUT")) {
                let _ = std::fs::create_dir_all(&out);
                let _ = one.save(PathBuf::from(&out).join(format!("{id}.png")));
            }
        }
        assert!(draw(&mut zip, &mut pictures, "stone").is_some(), "stone was not drawn");
        assert!(draw(&mut zip, &mut pictures, "some_mod_thing").is_none(), "drew something that isn't there");
    }
}
