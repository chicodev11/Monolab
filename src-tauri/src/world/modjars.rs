use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::AppHandle;
use zip::ZipArchive;

use crate::app::locks::LockExt;
use crate::world::artstore;
use crate::{far_list, far_read_bytes, instance_cache_dir, is_far, remote, ServerInstance};

const FRESH: Duration = Duration::from_secs(300);
const RETRY: Duration = Duration::from_secs(30);
const MOST_JAR: u64 = 512 * 1024 * 1024;
const MOST_ENTRY: u64 = 256 * 1024 * 1024;

pub trait Assets {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>>;
    fn has(&mut self, path: &str) -> bool;
}

impl<R: Read + Seek> Assets for ZipArchive<R> {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        let item = self.by_name(path).ok()?;
        let mut out = Vec::new();
        item.take(MOST_ENTRY + 1).read_to_end(&mut out).ok()?;
        (out.len() as u64 <= MOST_ENTRY).then_some(out)
    }

    fn has(&mut self, path: &str) -> bool {
        self.by_name(path).is_ok()
    }
}

pub(super) trait Seekable: Read + Seek + Send {}
impl<T: Read + Seek + Send> Seekable for T {}
pub(super) type AnyZip = ZipArchive<Box<dyn Seekable>>;

struct Source {
    path: PathBuf,
    inner: Option<String>,
}

enum Spot {
    Zip(usize, Option<String>),
    Kept(usize, i64),
}

impl Spot {
    fn source(&self) -> usize {
        match self {
            Spot::Zip(at, _) | Spot::Kept(at, _) => *at,
        }
    }
}

struct Shelf(HashMap<String, i64>);

impl Assets for Shelf {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        artstore::body(*self.0.get(path)?)
    }

    fn has(&mut self, path: &str) -> bool {
        self.0.contains_key(path)
    }
}

pub struct Pack {
    sources: Vec<Source>,
    index: HashMap<String, Spot>,
    open: HashMap<usize, AnyZip>,
    packed: usize,
}

pub struct Layout {
    pub root: String,
    pub meta: Value,
    pub files: Vec<(String, String)>,
}

fn whole(value: Option<&Value>) -> Option<u32> {
    let value = value?;
    value.as_array().map_or(Some(value), |list| list.first())?.as_u64().and_then(|one| u32::try_from(one).ok())
}

fn overlay_fits(entry: &Value, format: u32) -> bool {
    let (low, high) = match entry.get("formats") {
        Some(Value::Array(list)) => (whole(list.first()), whole(list.last())),
        Some(Value::Object(one)) => (whole(one.get("min_inclusive")), whole(one.get("max_inclusive"))),
        other => (whole(other), whole(other)),
    };
    let low = whole(entry.get("min_format")).or(low);
    let high = whole(entry.get("max_format")).or(high);
    matches!((low, high), (Some(low), Some(high)) if (low..=high).contains(&format))
}

pub fn layout_of<A: Assets>(zip: &mut A, names: &[String], format: u32) -> Layout {
    let root = names
        .iter()
        .filter_map(|name| name.strip_suffix("pack.mcmeta"))
        .filter(|root| root.is_empty() || (root.ends_with('/') && root.matches('/').count() == 1))
        .min_by_key(|root| root.len())
        .unwrap_or_default()
        .to_string();
    let meta = zip
        .bytes(&format!("{root}pack.mcmeta"))
        .and_then(|bytes| serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes)).ok())
        .unwrap_or(Value::Null);
    let mut tops: Vec<String> = meta
        .pointer("/overlays/entries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|entry| overlay_fits(entry, format))
        .filter_map(|entry| Some(format!("{root}{}/", entry.get("directory")?.as_str()?)))
        .collect();
    tops.reverse();
    tops.push(root.clone());
    let mut files = Vec::new();
    for top in &tops {
        files.extend(names.iter().filter_map(|name| {
            let inside = name.strip_prefix(top.as_str())?;
            wanted(inside).then(|| (inside.to_string(), name.clone()))
        }));
    }
    Layout { root, meta, files }
}

pub fn wanted(name: &str) -> bool {
    name.starts_with("assets/")
        && (name.contains("/blockstates/")
            || name.contains("/items/")
            || name.contains("/equipment/")
            || name.contains("/models/")
            || name.contains("/textures/")
            || name.contains("/monolab/"))
        && [".json", ".png", ".obj", ".mtl"].iter().any(|end| name.ends_with(end))
}

pub(super) fn open_zip(path: &Path, inner: Option<&str>) -> Option<AnyZip> {
    let file: Box<dyn Seekable> = Box::new(fs::File::open(path).ok()?);
    let mut zip = ZipArchive::new(file).ok()?;
    let Some(inner) = inner else { return Some(zip) };
    let bytes: Box<dyn Seekable> = Box::new(Cursor::new(Assets::bytes(&mut zip, inner)?));
    ZipArchive::new(bytes).ok()
}

pub(super) fn names_of(zip: &AnyZip) -> Vec<String> {
    zip.file_names().filter_map(|name| name.ok().map(|one| one.into_owned())).collect()
}

impl Pack {
    pub fn layered(packs: &[PathBuf], format: u32, jars: &[PathBuf]) -> Pack {
        let mut pack = Pack { sources: Vec::new(), index: HashMap::new(), open: HashMap::new(), packed: 0 };
        let all: Vec<PathBuf> = packs.iter().chain(jars).cloned().collect();
        let mut kept = artstore::sources(&all).into_iter().map(|one| artstore::index(one?));
        for path in packs {
            let at = pack.sources.len();
            if let Some(rows) = kept.next().flatten() {
                let names: Vec<String> = rows.iter().map(|(name, _)| name.clone()).collect();
                let mut shelf = Shelf(rows.into_iter().collect());
                for (inside, name) in layout_of(&mut shelf, &names, format).files {
                    if let Some(art) = shelf.0.get(&name) {
                        pack.index.entry(inside).or_insert(Spot::Kept(at, *art));
                    }
                }
                pack.sources.push(Source { path: path.clone(), inner: None });
                continue;
            }
            let Some(mut zip) = open_zip(path, None) else { continue };
            let names = names_of(&zip);
            for (inside, name) in layout_of(&mut zip, &names, format).files {
                let real = (inside != name).then_some(name);
                pack.index.entry(inside).or_insert(Spot::Zip(at, real));
            }
            pack.sources.push(Source { path: path.clone(), inner: None });
        }
        pack.packed = pack.sources.len();
        for path in jars {
            if let Some(rows) = kept.next().flatten() {
                let at = pack.sources.len();
                for (name, art) in rows.into_iter().filter(|(name, _)| wanted(name)) {
                    pack.index.entry(name).or_insert(Spot::Kept(at, art));
                }
                pack.sources.push(Source { path: path.clone(), inner: None });
                continue;
            }
            let Some(mut zip) = open_zip(path, None) else { continue };
            let names = names_of(&zip);
            pack.add(path, None, &names);
            for inner in names.iter().filter(|name| name.starts_with("META-INF/") && name.ends_with(".jar")) {
                let Some(bytes) = Assets::bytes(&mut zip, inner) else { continue };
                let bytes: Box<dyn Seekable> = Box::new(Cursor::new(bytes));
                let Ok(nested) = ZipArchive::new(bytes) else { continue };
                pack.add(path, Some(inner), &names_of(&nested));
            }
        }
        pack
    }

    fn add(&mut self, path: &Path, inner: Option<&str>, names: &[String]) {
        let at = self.sources.len();
        let mut used = false;
        for name in names.iter().filter(|name| wanted(name)) {
            used = true;
            self.index.entry(name.clone()).or_insert(Spot::Zip(at, None));
        }
        if used {
            self.sources.push(Source { path: path.to_path_buf(), inner: inner.map(str::to_string) });
        }
    }

    pub fn names(&self) -> impl Iterator<Item = (&String, bool)> {
        self.index.iter().map(|(name, spot)| (name, spot.source() < self.packed))
    }

    pub fn close(&mut self) {
        self.open.clear();
    }
}

impl Assets for Pack {
    fn bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        let (at, real) = match self.index.get(path)? {
            Spot::Kept(_, art) => return artstore::body(*art),
            Spot::Zip(at, real) => (*at, real),
        };
        if let std::collections::hash_map::Entry::Vacant(slot) = self.open.entry(at) {
            let source = &self.sources[at];
            slot.insert(open_zip(&source.path, source.inner.as_deref())?);
        }
        Assets::bytes(self.open.get_mut(&at)?, real.as_deref().unwrap_or(path))
    }

    fn has(&mut self, path: &str) -> bool {
        self.index.contains_key(path)
    }
}

#[derive(Clone, Default)]
pub struct ModJars {
    pub jars: Vec<PathBuf>,
    pub stamp: String,
    pub waiting: bool,
}

struct Held {
    found: ModJars,
    next: Instant,
    busy: bool,
}

static FAR: Mutex<Option<HashMap<String, Held>>> = Mutex::new(None);

pub fn stamp_of(rows: &[(String, u64, u64)]) -> String {
    let text = rows.iter().map(|(name, size, at)| format!("{name}|{size}|{at}\n")).collect::<String>();
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |sum, one| (sum ^ u64::from(one)).wrapping_mul(0x0100_0000_01b3));
    format!("{}-{hash:016x}", rows.len())
}

fn local_jars(folder: &Path) -> ModJars {
    let mut rows: Vec<(String, u64, u64)> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().ok()?;
            let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).map_or(0, |one| one.as_secs());
            (meta.is_file() && name.ends_with(".jar")).then_some((name, meta.len(), at))
        })
        .collect();
    rows.sort();
    ModJars { stamp: stamp_of(&rows), jars: rows.iter().map(|(name, _, _)| folder.join(name)).collect(), waiting: false }
}

async fn fetch(app: &AppHandle, instance: &ServerInstance) -> Result<ModJars, String> {
    let rows = match far_list(app, instance, "mods").await {
        Ok(rows) => rows,
        Err(error) if remote::is_missing(&error) => Vec::new(),
        Err(error) => return Err(error),
    };
    let mut rows: Vec<(String, u64, u64)> = rows
        .into_iter()
        .filter(|row| !row.directory && row.name.ends_with(".jar") && !row.name.contains(['/', '\\']) && row.size_bytes <= MOST_JAR)
        .map(|row| (row.name, row.size_bytes, row.modified_at))
        .collect();
    rows.sort();
    let folder = instance_cache_dir(app, &instance.id, "mod-jars")?;
    if !rows.is_empty() {
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    }
    let mut jars = Vec::new();
    let mut kept = Vec::new();
    for row in &rows {
        let name = format!("{}.jar", stamp_of(std::slice::from_ref(row)));
        let path = folder.join(&name);
        kept.push(name);
        if !path.is_file() {
            let bytes = match far_read_bytes(app, instance, &format!("mods/{}", row.0), MOST_JAR).await {
                Ok(bytes) => bytes,
                Err(error) => {
                    eprintln!("[map] Could not read the mod {}: {error}", row.0);
                    continue;
                }
            };
            let part = path.with_extension("part");
            fs::write(&part, bytes).map_err(|error| error.to_string())?;
            fs::rename(&part, &path).map_err(|error| error.to_string())?;
        }
        jars.push(path);
    }
    for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
        if !kept.iter().any(|name| entry.file_name().to_string_lossy() == name.as_str()) {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(ModJars { stamp: format!("{}/{}", stamp_of(&rows), jars.len()), jars, waiting: false })
}

fn copy_name(name: &str, size: u64, at: u64) -> String {
    let plain = name.strip_suffix(".disabled").unwrap_or(name).to_string();
    format!("{}.jar", stamp_of(&[(plain, size, at)]))
}

pub fn kept_copy(app: &AppHandle, id: &str, name: &str, size: u64, at: u64) -> Option<PathBuf> {
    let path = instance_cache_dir(app, id, "mod-jars").ok()?.join(copy_name(name, size, at));
    path.is_file().then_some(path)
}

pub fn mod_jars(app: &AppHandle, instance: &ServerInstance) -> ModJars {
    if !is_far(instance) {
        return local_jars(&Path::new(&instance.path).join("mods"));
    }
    let mut held = FAR.locked();
    let one = held.get_or_insert_with(HashMap::new).entry(instance.id.clone()).or_insert_with(|| Held {
        found: ModJars { waiting: true, ..ModJars::default() },
        next: Instant::now(),
        busy: false,
    });
    if !one.busy && one.next <= Instant::now() {
        one.busy = true;
        let (app, instance) = (app.clone(), instance.clone());
        tauri::async_runtime::spawn(async move {
            let done = fetch(&app, &instance).await;
            let mut held = FAR.locked();
            let Some(one) = held.as_mut().and_then(|all| all.get_mut(&instance.id)) else { return };
            one.busy = false;
            one.next = Instant::now() + if done.is_ok() { FRESH } else { RETRY };
            match done {
                Ok(found) => one.found = found,
                Err(error) => {
                    eprintln!("[map] Could not read the mods folder: {error}");
                    one.found.waiting = false;
                }
            }
        });
    }
    one.found.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn jar(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn finds_the_copy_of_a_switched_off_mod() {
        let on = copy_name("Create-1.jar", 10, 20);
        assert_eq!(copy_name("Create-1.jar.disabled", 10, 20), on);
        assert_eq!(on, format!("{}.jar", stamp_of(&[("Create-1.jar".to_string(), 10, 20)])));
        assert_ne!(copy_name("Create-1.jar", 11, 20), on);
        assert_ne!(copy_name("Create-1.jar", 10, 21), on);
    }

    #[test]
    fn finds_files_in_order_and_inside_nested_jars() {
        let folder = std::env::temp_dir().join(format!("monolab-pack-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let inner = jar(&[("assets/deep/blockstates/gear.json", b"deep")]);
        fs::write(folder.join("a.jar"), jar(&[("assets/minecraft/models/block/stone.json", b"game")])).unwrap();
        fs::write(
            folder.join("b.jar"),
            jar(&[("assets/minecraft/models/block/stone.json", b"mod"), ("data/x.json", b"no"), ("META-INF/jars/deep.jar", &inner)]),
        )
        .unwrap();
        fs::write(folder.join("broken.jar"), b"not a zip").unwrap();
        let found = local_jars(&folder);
        assert_eq!(found.jars.len(), 3);
        let mut pack = Pack::layered(&[], 0, &found.jars);
        assert_eq!(pack.bytes("assets/minecraft/models/block/stone.json").unwrap(), b"game");
        assert_eq!(pack.bytes("assets/deep/blockstates/gear.json").unwrap(), b"deep");
        assert!(!pack.has("data/x.json"));
        pack.close();
        fs::remove_dir_all(&folder).unwrap();
    }
}
