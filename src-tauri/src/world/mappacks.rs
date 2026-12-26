use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use zip::ZipArchive;

use crate::app::data_root::MonolabDirs;
use crate::app::locks::LockExt;
use crate::app::store;
use crate::world::blockext::{self, About};
use crate::world::extcode::{self, BUILT_IN, BUILT_INS, MOST_CODE};
use crate::world::modjars::{layout_of, stamp_of, Assets, ModJars, Pack};
use crate::world::worldmap::Palette;
use crate::{instance_by_id, instance_data_dir, is_far, ServerInstance};

const OF_SERVER: &str = "server/";
const MOST_PACK: u64 = 2 * 1024 * 1024 * 1024;
const MOST_ICON: usize = 2 * 1024 * 1024;
const MOST_ON: usize = 16;

#[derive(Default, Serialize, Deserialize)]
struct Picked {
    #[serde(default)]
    on: Vec<String>,
    #[serde(default)]
    grants: HashMap<String, Grant>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Grant {
    print: String,
    permissions: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MapPack {
    pub id: String,
    pub name: String,
    pub about: String,
    pub icon: Option<String>,
    pub on: bool,
    pub of_server: bool,
    pub author: String,
    pub extension: bool,
    pub built_in: bool,
    pub code: Option<CodeNeeds>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct CodeNeeds {
    pub print: String,
    pub permissions: Vec<String>,
    pub granted: Option<Vec<String>>,
}

struct Code {
    text: String,
    print: String,
    permissions: Vec<String>,
}

#[derive(Clone, Default)]
pub struct PickedPacks {
    pub paths: Vec<PathBuf>,
    pub stamp: String,
}

fn library(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("map-packs"))
}

fn picks_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("map-packs.json"))
}

fn is_pack_name(name: &str) -> bool {
    name.len() > 4 && name.to_ascii_lowercase().ends_with(".zip") && !name.starts_with('.') && !name.contains(['/', '\\', ':'])
}

fn place_of(library: &Path, server: Option<&Path>, id: &str) -> Option<PathBuf> {
    let (folder, name) = match id.strip_prefix(OF_SERVER) {
        Some(name) => (server?, name),
        None => (library, id),
    };
    is_pack_name(name).then(|| folder.join(name))
}

fn server_folder(instance: &ServerInstance) -> Option<PathBuf> {
    (!is_far(instance)).then(|| Path::new(&instance.path).join("resourcepacks"))
}

fn packs_in(folder: &Path) -> Vec<String> {
    let mut found: Vec<String> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|one| one.metadata().is_ok_and(|meta| meta.is_file()))
        .map(|one| one.file_name().to_string_lossy().into_owned())
        .filter(|name| is_pack_name(name))
        .collect();
    found.sort_by_key(|name| name.to_lowercase());
    found
}

fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut letters = text.chars();
    while let Some(one) = letters.next() {
        if one == '§' {
            letters.next();
        } else {
            out.push(if one.is_control() { ' ' } else { one });
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn words(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(list) => list.iter().map(words).collect(),
        Value::Object(one) => {
            let first = ["text", "fallback", "translate"].iter().find_map(|key| one.get(*key)?.as_str()).unwrap_or_default();
            format!("{first}{}", one.get("extra").map(words).unwrap_or_default())
        }
        _ => String::new(),
    }
}

struct Described {
    name: String,
    about: String,
    author: String,
    icon: Option<String>,
    extension: bool,
    code: Option<Code>,
}

fn code_of(about: &About, text: String) -> Code {
    let print = Sha256::digest(format!("{}\n{text}", about.permissions.join("\n")));
    Code { print: print.iter().map(|one| format!("{one:02x}")).collect(), permissions: about.permissions.clone(), text }
}

fn built_in(id: &str) -> Option<(About, Code)> {
    let one = BUILT_INS.iter().find(|one| one.id == id)?;
    let about: About = serde_json::from_str(one.about).ok()?;
    let code = code_of(&about, one.code.to_string());
    Some((about, code))
}

fn describe(path: &Path) -> Option<Described> {
    let mut zip = ZipArchive::new(fs::File::open(path).ok()?).ok()?;
    let names: Vec<String> = zip.file_names().filter_map(|name| name.ok().map(|one| one.into_owned())).collect();
    let layout = layout_of(&mut zip, &names, 0);
    let own = zip.bytes(&format!("{}{}", layout.root, blockext::ABOUT)).and_then(|bytes| serde_json::from_slice::<About>(&bytes).ok());
    let code = own.as_ref().filter(|own| own.main.ends_with(".js")).and_then(|own| {
        let bytes = zip.bytes(&format!("{}{}", layout.root, own.main)).filter(|bytes| bytes.len() <= MOST_CODE)?;
        Some(code_of(own, String::from_utf8(bytes).ok()?))
    });
    if layout.files.is_empty() && code.is_none() {
        return None;
    }
    let extension = own.is_some() || layout.files.iter().any(|(inside, _)| blockext::is_shape(inside));
    let own = own.unwrap_or_default();
    let about = match own.description.is_empty() {
        true => layout.meta.pointer("/pack/description").map(words).unwrap_or_default(),
        false => own.description,
    };
    let icon = zip.bytes(&format!("{}pack.png", layout.root)).filter(|bytes| bytes.len() <= MOST_ICON).and_then(|bytes| {
        let small = image::load_from_memory(&bytes).ok()?.thumbnail(64, 64).to_rgba8();
        let mut out = std::io::Cursor::new(Vec::new());
        small.write_to(&mut out, image::ImageFormat::Png).ok()?;
        Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
    });
    let name = plain(&own.name);
    let version = plain(&own.version);
    let name = if name.is_empty() || version.is_empty() { name } else { format!("{name} {version}") };
    Some(Described { name, about: plain(&about), author: plain(&own.author), icon, extension, code })
}

fn broken_shape(path: &Path) -> Option<String> {
    let mut zip = ZipArchive::new(fs::File::open(path).ok()?).ok()?;
    let names: Vec<String> = zip.file_names().filter_map(|name| name.ok().map(|one| one.into_owned())).collect();
    names.into_iter().filter(|name| blockext::is_shape(name)).find_map(|name| {
        let error = blockext::read(&zip.bytes(&name)?).err()?;
        Some(format!("{name}: {error}"))
    })
}

fn list(app: &AppHandle, instance: &ServerInstance) -> Result<Vec<MapPack>, String> {
    let library = library(app)?;
    let server = server_folder(instance);
    let picked: Picked = store::read_or_default(&picks_file(app, &instance.id)?);
    let mut ids: Vec<String> = packs_in(&library);
    ids.extend(server.iter().flat_map(|folder| packs_in(folder)).map(|name| format!("{OF_SERVER}{name}")));
    let mut found: Vec<MapPack> = ids
        .into_iter()
        .filter_map(|id| {
            let Described { name, about, author, icon, extension, code } = describe(&place_of(&library, server.as_deref(), &id)?)?;
            let file = id.strip_prefix(OF_SERVER).unwrap_or(&id);
            let name = if name.is_empty() { plain(&file[..file.len() - 4]) } else { name };
            Some(MapPack {
                name,
                about,
                icon,
                on: picked.on.contains(&id),
                of_server: id.starts_with(OF_SERVER),
                author,
                extension,
                built_in: false,
                code: code.map(|code| picked.needs(&id, code)),
                id,
            })
        })
        .collect();
    found.extend(BUILT_INS.iter().filter(|one| picked.on.iter().any(|id| id == one.id) || extcode::seen_here(instance, one)).filter_map(
        |one| {
            let (about, code) = built_in(one.id)?;
            Some(MapPack {
                id: one.id.into(),
                name: about.name,
                about: about.description,
                icon: None,
                on: picked.on.iter().any(|id| id == one.id),
                of_server: false,
                author: about.author,
                extension: true,
                built_in: true,
                code: Some(picked.needs(one.id, code)),
            })
        },
    ));
    found.sort_by_key(|one| picked.on.iter().position(|id| *id == one.id).unwrap_or(usize::MAX));
    Ok(found)
}

pub fn picked_packs(app: &AppHandle, instance: &ServerInstance) -> PickedPacks {
    let (Ok(library), Ok(file)) = (library(app), picks_file(app, &instance.id)) else { return PickedPacks::default() };
    let picked: Picked = store::read_or_default(&file);
    let server = server_folder(instance);
    let mut rows = Vec::new();
    let mut paths = Vec::new();
    for id in picked.on.iter().take(MOST_ON) {
        let Some(path) = place_of(&library, server.as_deref(), id) else { continue };
        let Ok(meta) = fs::metadata(&path) else { continue };
        let at = meta.modified().ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |at| at.as_secs());
        rows.push((id.clone(), meta.len(), at));
        paths.push(path);
    }
    PickedPacks { stamp: if rows.is_empty() { String::new() } else { stamp_of(&rows) }, paths }
}

fn print_of(palette: &Palette) -> u64 {
    palette.blocks.iter().fold((palette.blocks.len() + palette.biomes.len()) as u64, |sum, (name, (color, _))| {
        let name = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, one| (hash ^ u64::from(one)).wrapping_mul(0x0100_0000_01b3));
        sum.wrapping_add(name.wrapping_mul(u64::from(*color) | 1))
    })
}

type Painted = HashMap<String, (String, Arc<Palette>)>;
static PAINTED: Mutex<Option<Painted>> = Mutex::new(None);

pub fn packed_palette(app: &AppHandle, instance: &ServerInstance, base: Arc<Palette>, mods: &ModJars) -> (Arc<Palette>, String) {
    let packs = picked_packs(app, instance);
    if packs.paths.is_empty() {
        return (base, String::new());
    }
    let Ok(version) = super::textures::art_version(app, &instance.version) else { return (base, String::new()) };
    let Ok(jar) = super::textures::client_jar(app, &version) else { return (base, String::new()) };
    let key = format!("{version}|{}|{}|{:x}", packs.stamp, mods.stamp, print_of(&base));
    let short = stamp_of(&[(key.clone(), 0, 0)]);
    let mut held = PAINTED.locked();
    let all = held.get_or_insert_with(HashMap::new);
    if let Some((_, found)) = all.get(&instance.id).filter(|(at, _)| *at == key) {
        return (found.clone(), short);
    }
    let mut jars = vec![jar];
    jars.extend(mods.jars.iter().cloned());
    let mut pack = Pack::layered(&packs.paths, super::textures::pack_format_of(&jars[0]), &jars);
    let painted = super::textures::pack_colors(&mut pack);
    let mut next = (*base).clone();
    next.blocks.extend(painted.blocks);
    next.grass = painted.grass.or(next.grass);
    next.foliage = painted.foliage.or(next.foliage);
    let next = Arc::new(next);
    all.insert(instance.id.clone(), (key, next.clone()));
    (next, short)
}

pub fn mob_files(app: &AppHandle, instance: &ServerInstance, version: &str, paths: &[String]) -> Result<HashMap<String, String>, String> {
    let packs = picked_packs(app, instance);
    let mut found = HashMap::new();
    if !packs.paths.is_empty() {
        let jar = super::textures::client_jar(app, version)?;
        let mut pack = Pack::layered(&packs.paths, super::textures::pack_format_of(&jar), &[]);
        for path in paths.iter().filter(|path| super::textures::safe_texture_path(path)) {
            if let Some(bytes) = pack.bytes(&format!("assets/minecraft/textures/{path}")) {
                found.insert(path.clone(), format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
            }
        }
    }
    let rest: Vec<String> = paths.iter().filter(|path| !found.contains_key(*path)).cloned().collect();
    found.extend(super::textures::files(app, version, &rest)?);
    Ok(found)
}

fn same_file(one: &Path, other: &Path) -> bool {
    let size = |path: &Path| fs::metadata(path).map(|meta| meta.len()).ok();
    if size(one).is_none() || size(one) != size(other) {
        return false;
    }
    let (Ok(mut a), Ok(mut b)) = (fs::File::open(one), fs::File::open(other)) else { return false };
    let (mut left, mut right) = (vec![0u8; 64 * 1024], vec![0u8; 64 * 1024]);
    loop {
        let Ok(count) = a.read(&mut left) else { return false };
        if count == 0 {
            return true;
        }
        if b.read_exact(&mut right[..count]).is_err() || left[..count] != right[..count] {
            return false;
        }
    }
}

fn keep_copy(library: &Path, from: &Path) -> Result<String, String> {
    let name = from.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let meta = fs::metadata(from).map_err(|error| format!("Could not read the resource pack: {error}"))?;
    if !is_pack_name(&name) || !meta.is_file() || meta.len() > MOST_PACK || describe(from).is_none() {
        return Err(format!("{name} is not a resource pack."));
    }
    let asks = describe(from).and_then(|one| one.code).map(|code| code.permissions).unwrap_or_default();
    if let Some(ask) = extcode::bad_ask(&asks) {
        return Err(format!("The extension asks for a permission Monolab doesn't have: {ask}"));
    }
    if let Some(problem) = broken_shape(from) {
        return Err(format!("The extension has a mistake in {problem}"));
    }
    fs::create_dir_all(library).map_err(|error| format!("Could not save the resource pack: {error}"))?;
    let stem = &name[..name.len() - 4];
    let mut picked = name.clone();
    let mut turn = 2;
    while library.join(&picked).exists() {
        if same_file(from, &library.join(&picked)) {
            return Ok(picked);
        }
        picked = format!("{stem} ({turn}).zip");
        turn += 1;
    }
    let staging = library.join(format!(".{picked}.part"));
    let done = fs::copy(from, &staging).and_then(|_| fs::rename(&staging, library.join(&picked)));
    if let Err(error) = done {
        let _ = fs::remove_file(&staging);
        return Err(format!("Could not save the resource pack: {error}"));
    }
    Ok(picked)
}

impl Picked {
    fn granted(&self, id: &str, code: &Code) -> Option<Vec<String>> {
        let grant = self.grants.get(id).filter(|grant| grant.print == code.print)?;
        Some(grant.permissions.iter().filter(|one| code.permissions.contains(one)).cloned().collect())
    }

    fn needs(&self, id: &str, code: Code) -> CodeNeeds {
        CodeNeeds { granted: self.granted(id, &code), print: code.print, permissions: code.permissions }
    }
}

fn find_code(app: &AppHandle, instance: &ServerInstance, id: &str) -> Result<Code, String> {
    let found = match id.starts_with(BUILT_IN) {
        true => built_in(id).map(|(_, code)| code),
        false => place_of(&library(app)?, server_folder(instance).as_deref(), id).and_then(|path| describe(&path)?.code),
    };
    found.ok_or_else(|| "Could not find that extension.".to_string())
}

pub fn allowed_code(app: &AppHandle, instance: &ServerInstance, id: &str) -> Result<(String, Vec<String>), String> {
    let picked: Picked = store::read_or_default(&picks_file(app, &instance.id)?);
    let code = find_code(app, instance, id)?;
    let granted = picked.granted(id, &code).filter(|_| picked.on.iter().any(|one| one == id));
    granted.map(|granted| (code.text, granted)).ok_or_else(|| "Allow this extension first.".to_string())
}

fn save_picked(app: &AppHandle, id: &str, picked: &Picked) -> Result<(), String> {
    let text = serde_json::to_string(picked).map_err(|error| error.to_string())?;
    store::write(&picks_file(app, id)?, &text).map_err(|error| format!("Could not save the resource pack: {error}"))
}

fn save_picks(app: &AppHandle, id: &str, on: Vec<String>) -> Result<(), String> {
    let mut seen = HashSet::new();
    let on: Vec<String> = on.into_iter().filter(|one| seen.insert(one.clone())).take(MOST_ON).collect();
    let Picked { grants, .. } = store::read_or_default(&picks_file(app, id)?);
    save_picked(app, id, &Picked { on, grants })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn allow_extension(
    app: AppHandle,
    id: String,
    pack: String,
    print: String,
    permissions: Vec<String>,
) -> Result<Vec<MapPack>, String> {
    let instance = instance_by_id(&app, &id)?;
    let code = find_code(&app, &instance, &pack)?;
    if code.print != print || extcode::bad_ask(&code.permissions).is_some() {
        return Err("The extension changed. Look at its permissions again.".into());
    }
    let mut picked: Picked = store::read_or_default(&picks_file(&app, &id)?);
    let permissions = permissions.into_iter().filter(|one| code.permissions.contains(one)).collect();
    picked.grants.insert(pack.clone(), Grant { print, permissions });
    if !picked.on.contains(&pack) {
        picked.on.insert(0, pack);
        picked.on.truncate(MOST_ON);
    }
    save_picked(&app, &id, &picked)?;
    list(&app, &instance)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn map_packs(app: AppHandle, id: String) -> Result<Vec<MapPack>, String> {
    let instance = instance_by_id(&app, &id)?;
    list(&app, &instance)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_map_packs(app: AppHandle, id: String, on: Vec<String>) -> Result<Vec<MapPack>, String> {
    let instance = instance_by_id(&app, &id)?;
    let (library, server) = (library(&app)?, server_folder(&instance));
    let real = |one: &String| {
        BUILT_INS.iter().any(|known| known.id == one) || place_of(&library, server.as_deref(), one).is_some_and(|path| path.is_file())
    };
    save_picks(&app, &id, on.into_iter().filter(real).collect())?;
    list(&app, &instance)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn add_map_packs(app: AppHandle, id: String, paths: Vec<String>) -> Result<Vec<MapPack>, String> {
    let instance = instance_by_id(&app, &id)?;
    let library = library(&app)?;
    let mut on = Vec::new();
    for path in &paths {
        on.push(keep_copy(&library, Path::new(path))?);
    }
    let picked: Picked = store::read_or_default(&picks_file(&app, &id)?);
    on.extend(picked.on);
    save_picks(&app, &id, on)?;
    list(&app, &instance)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn remove_map_pack(app: AppHandle, id: String, pack: String) -> Result<Vec<MapPack>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !is_pack_name(&pack) {
        return Err("Could not find that resource pack.".into());
    }
    let path = library(&app)?.join(&pack);
    if path.is_file() {
        fs::remove_file(&path).map_err(|error| format!("Could not remove the resource pack: {error}"))?;
    }
    let mut picked: Picked = store::read_or_default(&picks_file(&app, &id)?);
    picked.on.retain(|one| *one != pack);
    picked.grants.remove(&pack);
    save_picked(&app, &id, &picked)?;
    list(&app, &instance)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn pack(path: &Path, files: &[(&str, &str)]) {
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        for (name, text) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("monolab-mappacks-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    const META: &str = r#"{"pack":{"pack_format":84,"description":[{"text":"§6Nice "},{"text":"look"}]},
        "overlays":{"entries":[{"directory":"low","formats":[80,88]},{"directory":"high","min_format":90,"max_format":[104,0]},{"directory":"top","formats":{"min_inclusive":95,"max_inclusive":200}}]}}"#;

    #[test]
    fn packs_win_over_the_game_and_use_the_right_overlay() {
        let root = folder("layers");
        pack(
            &root.join("a.zip"),
            &[
                ("My Pack/pack.mcmeta", META),
                ("My Pack/assets/minecraft/textures/block/stone.png", "base"),
                ("My Pack/assets/minecraft/textures/block/dirt.png", "dirt"),
                ("My Pack/low/assets/minecraft/textures/block/stone.png", "low"),
                ("My Pack/high/assets/minecraft/textures/block/stone.png", "high"),
                ("My Pack/top/assets/minecraft/textures/block/sand.png", "top"),
                ("My Pack/high/assets/minecraft/textures/block/sand.png", "high"),
            ],
        );
        pack(
            &root.join("game.jar"),
            &[("assets/minecraft/textures/block/stone.png", "game"), ("assets/minecraft/textures/block/clay.png", "clay")],
        );
        let read = |format: u32, name: &str| {
            let mut all = Pack::layered(&[root.join("a.zip")], format, &[root.join("game.jar")]);
            all.bytes(&format!("assets/minecraft/textures/block/{name}.png")).map(|bytes| String::from_utf8(bytes).unwrap())
        };
        assert_eq!(read(84, "stone").unwrap(), "low");
        assert_eq!(read(89, "stone").unwrap(), "base");
        assert_eq!(read(104, "stone").unwrap(), "high");
        assert_eq!(read(104, "sand").unwrap(), "top");
        assert_eq!(read(84, "sand"), None);
        assert_eq!(read(84, "dirt").unwrap(), "dirt");
        assert_eq!(read(84, "clay").unwrap(), "clay");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn reads_the_description_and_refuses_other_zips() {
        let root = folder("add");
        let library = root.join("library");
        let stone = "assets/minecraft/textures/block/stone.png";
        pack(&root.join("Nice.zip"), &[("pack.mcmeta", META), (stone, "x")]);
        pack(&root.join("world.zip"), &[("level.dat", "x")]);
        assert_eq!(describe(&root.join("Nice.zip")).unwrap().about, "Nice look");
        assert_eq!(keep_copy(&library, &root.join("Nice.zip")).unwrap(), "Nice.zip");
        assert_eq!(keep_copy(&library, &root.join("Nice.zip")).unwrap(), "Nice.zip");
        assert!(keep_copy(&library, &root.join("world.zip")).is_err());
        pack(&root.join("Nice.zip"), &[("pack.mcmeta", META), (stone, "other")]);
        assert_eq!(keep_copy(&library, &root.join("Nice.zip")).unwrap(), "Nice (2).zip");
        assert_eq!(packs_in(&library), ["Nice (2).zip", "Nice.zip"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn knows_an_extension_and_its_mistakes() {
        let root = folder("extension");
        let library = root.join("library");
        let about = r#"{"name":"Lamp shapes","version":"1.2","author":"Someone","description":"Lamps"}"#;
        let shape = "assets/lamp/monolab/blocks/post.json";
        pack(&root.join("lamps.zip"), &[("monolab.json", about), (shape, r#"{"like":"minecraft:stone"}"#)]);
        pack(&root.join("bad.zip"), &[("monolab.json", about), (shape, r#"{"likes":"minecraft:stone"}"#)]);
        let found = describe(&root.join("lamps.zip")).unwrap();
        assert_eq!((found.name.as_str(), found.author.as_str(), found.extension), ("Lamp shapes 1.2", "Someone", true));
        assert!(keep_copy(&library, &root.join("lamps.zip")).is_ok());
        assert!(keep_copy(&library, &root.join("bad.zip")).unwrap_err().contains("post.json"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn keeps_to_its_own_folders() {
        let (library, server) = (Path::new("/lib"), Path::new("/srv"));
        assert_eq!(place_of(library, Some(server), "a.zip").unwrap(), library.join("a.zip"));
        assert_eq!(place_of(library, Some(server), "server/a.zip").unwrap(), server.join("a.zip"));
        for bad in ["../a.zip", "server/../a.zip", "a.jar", ".zip", "c:a.zip", "server/x/a.zip"] {
            assert!(place_of(library, Some(server), bad).is_none(), "{bad}");
        }
        assert!(place_of(library, None, "server/a.zip").is_none());
    }
}
