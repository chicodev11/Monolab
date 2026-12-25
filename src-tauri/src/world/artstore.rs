use std::collections::HashSet;
use std::fs;
use std::io::{BufReader, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::de::DeserializeOwned;
use serde::Serialize;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::app::locks::LockExt;
use crate::world::modjars::wanted;

const FILE: &str = "art.db";
const BAD: &str = "art.db.bad";
const VERSION: i64 = 2;
const FACTS: u32 = 1;
const MOST_FILE: u64 = 512 * 1024 * 1024;
const MOST_ONE: u64 = 32 * 1024 * 1024;
const MOST_INNER: u64 = 256 * 1024 * 1024;
const BATCH: usize = 16 * 1024 * 1024;
const TIDY_AFTER: Duration = Duration::from_secs(90);

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS jar (path TEXT PRIMARY KEY, size INTEGER NOT NULL, at INTEGER NOT NULL, hash TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS source (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, done INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS art (id INTEGER PRIMARY KEY, print BLOB NOT NULL UNIQUE, packed INTEGER NOT NULL, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS entry (source INTEGER NOT NULL, path TEXT NOT NULL, art INTEGER NOT NULL, PRIMARY KEY (source, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS facts (hash TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (hash, kind)) WITHOUT ROWID;
";

pub struct Store {
    root: PathBuf,
    write: Mutex<Connection>,
    read: Mutex<Connection>,
    importing: Mutex<()>,
    broken: AtomicBool,
}

struct Piece {
    path: String,
    print: [u8; 16],
    packed: bool,
    body: Vec<u8>,
}

static STORE: OnceLock<Option<Store>> = OnceLock::new();

pub fn store() -> Option<&'static Store> {
    STORE
        .get_or_init(|| match Store::open(crate::app::db::root()?) {
            Ok(store) => Some(store),
            Err(error) => {
                eprintln!("[art] Could not open {FILE}: {error}");
                None
            }
        })
        .as_ref()
        .filter(|one| !one.broken.load(Ordering::Relaxed))
}

pub fn tidy_later() {
    std::thread::spawn(|| {
        std::thread::sleep(TIDY_AFTER);
        if let Some(Err(error)) = store().map(Store::tidy) {
            eprintln!("[art] Could not tidy {FILE}: {error}");
        }
    });
}

pub fn sha512(path: &Path) -> Result<String, String> {
    match store() {
        Some(store) => store.sha512(path),
        None => crate::addons::sha512_of(path),
    }
}

pub fn facts<T: Serialize + DeserializeOwned>(kind: &str, path: &Path, make: impl FnOnce() -> T) -> T {
    match store() {
        Some(store) => store.facts(kind, path, make),
        None => make(),
    }
}

pub fn sources(paths: &[PathBuf]) -> Vec<Option<i64>> {
    store().map_or_else(|| vec![None; paths.len()], |store| store.sources(paths))
}

pub fn index(source: i64) -> Option<Vec<(String, i64)>> {
    store()?.index(source)
}

pub fn body(art: i64) -> Option<Vec<u8>> {
    store()?.body(art)
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL;")?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    conn.execute_batch("PRAGMA synchronous = NORMAL;")?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != 0 && version != VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(&format!("PRAGMA user_version = {VERSION};"))?;
    Ok(conn)
}

fn clear(root: &Path) {
    for name in [FILE.to_string(), format!("{FILE}-wal"), format!("{FILE}-shm"), BAD.to_string()] {
        let _ = fs::remove_file(root.join(name));
    }
}

fn kept(name: &str) -> bool {
    if name == "version.json" {
        return true;
    }
    if let Some(root) = name.strip_suffix("pack.mcmeta") {
        return root.is_empty() || (root.ends_with('/') && root.matches('/').count() == 1);
    }
    let at = if name.starts_with("assets/") { Some(0) } else { name.find("/assets/").map(|at| at + 1) };
    at.is_some_and(|at| wanted(&name[at..]))
}

fn stamp(path: &Path) -> Option<(i64, i64)> {
    let meta = fs::metadata(path).ok()?;
    let at = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    meta.is_file().then_some((meta.len() as i64, at.as_nanos() as i64))
}

fn take(item: impl Read, most: u64) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    item.take(most + 1).read_to_end(&mut out).ok()?;
    (out.len() as u64 <= most).then_some(out)
}

fn piece(path: String, body: Vec<u8>) -> Piece {
    let mut print = [0u8; 16];
    print.copy_from_slice(&Sha256::digest(&body)[..16]);
    if path.ends_with(".png") || body.len() < 256 {
        return Piece { path, print, packed: false, body };
    }
    let mut out = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    match out.write_all(&body).and_then(|()| out.finish()) {
        Ok(small) if small.len() < body.len() => Piece { path, print, packed: true, body: small },
        _ => Piece { path, print, packed: false, body },
    }
}

impl Store {
    pub fn open(root: &Path) -> Result<Store, String> {
        fs::create_dir_all(root).map_err(|error| error.to_string())?;
        if root.join(BAD).exists() {
            clear(root);
        }
        let path = root.join(FILE);
        let write = match connect(&path) {
            Ok(conn) => conn,
            Err(_) => {
                clear(root);
                connect(&path).map_err(|error| error.to_string())?
            }
        };
        let read = connect(&path).map_err(|error| error.to_string())?;
        Ok(Store {
            root: root.to_path_buf(),
            write: Mutex::new(write),
            read: Mutex::new(read),
            importing: Mutex::new(()),
            broken: AtomicBool::new(false),
        })
    }

    fn checked<T>(&self, result: rusqlite::Result<T>) -> Result<T, String> {
        result.map_err(|error| {
            if matches!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt)) {
                self.broken.store(true, Ordering::Relaxed);
                let _ = fs::write(self.root.join(BAD), b"");
            }
            error.to_string()
        })
    }

    pub fn sha512(&self, path: &Path) -> Result<String, String> {
        let Some((size, at)) = stamp(path) else { return crate::addons::sha512_of(path) };
        let name = path.to_string_lossy();
        let known = self.checked(
            self.read
                .locked()
                .prepare_cached("SELECT hash FROM jar WHERE path = ?1 AND size = ?2 AND at = ?3")
                .and_then(|mut one| one.query_row(params![name, size, at], |row| row.get::<_, String>(0)).optional()),
        );
        if let Ok(Some(hash)) = known {
            return Ok(hash);
        }
        let hash = crate::addons::sha512_of(path)?;
        if stamp(path) == Some((size, at)) {
            let _ = self.checked(
                self.write
                    .locked()
                    .execute("INSERT OR REPLACE INTO jar (path, size, at, hash) VALUES (?1, ?2, ?3, ?4)", params![name, size, at, hash]),
            );
        }
        Ok(hash)
    }

    pub fn facts<T: Serialize + DeserializeOwned>(&self, kind: &str, path: &Path, make: impl FnOnce() -> T) -> T {
        let Ok(hash) = self.sha512(path) else { return make() };
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let kind = format!("{FACTS}|{kind}|{stem}");
        let known = self.checked(
            self.read
                .locked()
                .prepare_cached("SELECT body FROM facts WHERE hash = ?1 AND kind = ?2")
                .and_then(|mut one| one.query_row(params![hash, kind], |row| row.get::<_, String>(0)).optional()),
        );
        if let Some(found) = known.ok().flatten().and_then(|text| serde_json::from_str(&text).ok()) {
            return found;
        }
        let made = make();
        if let Ok(text) = serde_json::to_string(&made) {
            let _ = self.checked(
                self.write
                    .locked()
                    .execute("INSERT OR REPLACE INTO facts (hash, kind, body) VALUES (?1, ?2, ?3)", params![hash, kind, text]),
            );
        }
        made
    }

    fn done(&self, hash: &str) -> Option<i64> {
        self.checked(
            self.read
                .locked()
                .prepare_cached("SELECT id FROM source WHERE hash = ?1 AND done = 1")
                .and_then(|mut one| one.query_row([hash], |row| row.get(0)).optional()),
        )
        .ok()
        .flatten()
    }

    pub fn sources(&self, paths: &[PathBuf]) -> Vec<Option<i64>> {
        let fits = |path: &Path| fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() <= MOST_FILE);
        let hashes = crate::in_parallel(paths.to_vec(), |path| if fits(&path) { self.sha512(&path).ok() } else { None });
        let mut found: Vec<Option<i64>> = hashes.iter().map(|hash| self.done(hash.as_deref()?)).collect();
        let mut seen = HashSet::new();
        let missing: Vec<(PathBuf, String)> = (0..paths.len())
            .filter(|at| found[*at].is_none())
            .filter_map(|at| Some((paths[at].clone(), hashes[at].clone()?)))
            .filter(|(_, hash)| seen.insert(hash.clone()))
            .collect();
        if missing.is_empty() {
            return found;
        }
        let _turn = self.importing.locked();
        crate::in_parallel(missing, |(path, hash)| {
            if self.done(&hash).is_none() {
                if let Err(error) = self.import(&path, &hash) {
                    eprintln!("[art] Could not keep the art of {}: {error}", path.file_name().unwrap_or_default().to_string_lossy());
                }
            }
        });
        for (at, slot) in found.iter_mut().enumerate().filter(|(_, slot)| slot.is_none()) {
            *slot = hashes[at].as_deref().and_then(|hash| self.done(hash));
        }
        found
    }

    fn import(&self, path: &Path, hash: &str) -> Result<(), String> {
        let file = fs::File::open(path).map_err(|error| error.to_string())?;
        let mut zip = ZipArchive::new(BufReader::new(file)).map_err(|error| error.to_string())?;
        let source = {
            let conn = self.write.locked();
            self.checked((|| {
                conn.execute("INSERT INTO source (hash, done) VALUES (?1, 0) ON CONFLICT (hash) DO UPDATE SET done = 0", [hash])?;
                let id: i64 = conn.query_row("SELECT id FROM source WHERE hash = ?1", [hash], |row| row.get(0))?;
                conn.execute("DELETE FROM entry WHERE source = ?1", [id])?;
                Ok(id)
            })())?
        };
        let mut batch = Vec::new();
        self.gather(&mut zip, source, &mut batch)?;
        let inner: Vec<String> = zip
            .file_names()
            .filter_map(|name| name.ok())
            .filter(|name| name.starts_with("META-INF/") && name.ends_with(".jar"))
            .map(|name| name.into_owned())
            .collect();
        for name in inner {
            let Some(bytes) = zip.by_name(&name).ok().and_then(|item| take(item, MOST_INNER)) else { continue };
            let Ok(mut nested) = ZipArchive::new(Cursor::new(bytes)) else { continue };
            self.gather(&mut nested, source, &mut batch)?;
        }
        self.flush(source, &mut batch)?;
        self.checked(self.write.locked().execute("UPDATE source SET done = 1 WHERE id = ?1", [source])).map(|_| ())
    }

    fn gather<R: Read + Seek>(&self, zip: &mut ZipArchive<R>, source: i64, batch: &mut Vec<Piece>) -> Result<(), String> {
        let mut held: usize = batch.iter().map(|one| one.body.len()).sum();
        for at in 0..zip.len() {
            let Ok(item) = zip.by_index(at) else { continue };
            let Ok(name) = item.name().map(|name| name.into_owned()) else { continue };
            if !item.is_file() || !kept(&name) {
                continue;
            }
            let Some(bytes) = take(item, MOST_ONE) else { continue };
            let one = piece(name, bytes);
            held += one.body.len();
            batch.push(one);
            if held >= BATCH {
                self.flush(source, batch)?;
                held = 0;
            }
        }
        Ok(())
    }

    fn flush(&self, source: i64, batch: &mut Vec<Piece>) -> Result<(), String> {
        let mut conn = self.write.locked();
        let result = (|| {
            let turn = conn.transaction()?;
            {
                let mut find = turn.prepare_cached("SELECT id FROM art WHERE print = ?1")?;
                let mut keep = turn.prepare_cached("INSERT INTO art (print, packed, body) VALUES (?1, ?2, ?3)")?;
                let mut link = turn.prepare_cached("INSERT OR IGNORE INTO entry (source, path, art) VALUES (?1, ?2, ?3)")?;
                for one in batch.iter() {
                    let id = match find.query_row([&one.print[..]], |row| row.get::<_, i64>(0)).optional()? {
                        Some(id) => id,
                        None => keep.insert(params![&one.print[..], one.packed, one.body])?,
                    };
                    link.execute(params![source, one.path, id])?;
                }
            }
            turn.commit()
        })();
        batch.clear();
        self.checked(result)
    }

    pub fn index(&self, source: i64) -> Option<Vec<(String, i64)>> {
        let conn = self.read.locked();
        let rows = conn.prepare_cached("SELECT path, art FROM entry WHERE source = ?1").and_then(|mut one| {
            let rows = one.query_map([source], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        });
        self.checked(rows).ok()
    }

    pub fn body(&self, art: i64) -> Option<Vec<u8>> {
        let row = self.checked(
            self.read
                .locked()
                .prepare_cached("SELECT packed, body FROM art WHERE id = ?1")
                .and_then(|mut one| one.query_row([art], |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Vec<u8>>(1)?))).optional()),
        );
        let (packed, body) = row.ok()??;
        if !packed {
            return Some(body);
        }
        take(flate2::read::DeflateDecoder::new(&body[..]), MOST_ONE)
    }

    pub fn tidy(&self) -> Result<(), String> {
        let _turn = self.importing.locked();
        let paths = {
            let conn = self.read.locked();
            let rows = conn.prepare("SELECT path FROM jar").and_then(|mut one| {
                let rows = one.query_map([], |row| row.get::<_, String>(0))?;
                rows.collect::<rusqlite::Result<Vec<_>>>()
            });
            self.checked(rows)?
        };
        let gone: Vec<String> = paths.into_iter().filter(|path| !Path::new(path).exists()).collect();
        let mut conn = self.write.locked();
        let result = (|| {
            let turn = conn.transaction()?;
            for path in &gone {
                turn.execute("DELETE FROM jar WHERE path = ?1", [path])?;
            }
            turn.execute("DELETE FROM facts WHERE hash NOT IN (SELECT hash FROM jar)", [])?;
            let dropped = turn.execute("DELETE FROM source WHERE done = 0 OR hash NOT IN (SELECT hash FROM jar)", [])?;
            if dropped > 0 {
                turn.execute("DELETE FROM entry WHERE source NOT IN (SELECT id FROM source)", [])?;
                turn.execute("DELETE FROM art WHERE id NOT IN (SELECT art FROM entry)", [])?;
            }
            turn.commit()?;
            if dropped > 0 {
                conn.execute_batch("PRAGMA incremental_vacuum;")?;
            }
            Ok(())
        })();
        self.checked(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("monolab-art-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn jar(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn count(store: &Store, table: &str) -> i64 {
        store.read.locked().query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get(0)).unwrap()
    }

    fn look(store: &Store, source: i64, path: &str) -> Option<Vec<u8>> {
        let art = store.index(source)?.into_iter().find(|(name, _)| name == path)?.1;
        store.body(art)
    }

    #[test]
    fn keeps_the_same_art_once_and_forgets_removed_jars() {
        let root = folder("once");
        let store = Store::open(&root).unwrap();
        let long = b"{ \"textures\": \"stone\" }".repeat(40);
        let inner = jar(&[("assets/deep/models/gear.json", b"deep")]);
        let paths = [root.join("a.jar"), root.join("b.jar"), root.join("broken.jar")];
        fs::write(&paths[0], jar(&[("assets/a/models/one.json", &long), ("data/x.json", b"no")])).unwrap();
        fs::write(&paths[1], jar(&[("assets/b/models/two.json", &long), ("META-INF/jars/deep.jar", &inner)])).unwrap();
        fs::write(&paths[2], b"not a zip").unwrap();
        let found = store.sources(&paths);
        assert!(found[0].is_some() && found[1].is_some() && found[2].is_none());
        assert_eq!(count(&store, "art"), 2);
        assert_eq!(look(&store, found[0].unwrap(), "assets/a/models/one.json").unwrap(), long);
        assert_eq!(look(&store, found[1].unwrap(), "assets/deep/models/gear.json").unwrap(), b"deep");
        assert!(look(&store, found[0].unwrap(), "data/x.json").is_none());
        fs::remove_file(&paths[1]).unwrap();
        store.tidy().unwrap();
        assert_eq!((count(&store, "art"), count(&store, "source")), (1, 1));
        assert_eq!(store.sources(&paths[..1])[0], found[0]);
        drop(store);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn starts_over_when_the_file_is_damaged() {
        let root = folder("damaged");
        fs::write(root.join(FILE), b"this is not a database at all, not even close to one").unwrap();
        let store = Store::open(&root).unwrap();
        assert_eq!(count(&store, "art"), 0);
        drop(store);
        fs::write(root.join(BAD), b"").unwrap();
        let store = Store::open(&root).unwrap();
        assert!(!root.join(BAD).exists());
        drop(store);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn remembers_facts_until_the_file_changes() {
        let root = folder("facts");
        let store = Store::open(&root).unwrap();
        let path = root.join("a.jar");
        fs::write(&path, b"one").unwrap();
        assert_eq!(store.facts("name", &path, || "first".to_string()), "first");
        assert_eq!(store.facts("name", &path, || "again".to_string()), "first");
        fs::write(&path, b"another").unwrap();
        assert_eq!(store.facts("name", &path, || "second".to_string()), "second");
        drop(store);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn keeps_only_what_drawing_needs() {
        assert!(kept("version.json"));
        assert!(kept("pack.mcmeta") && kept("My Pack/pack.mcmeta"));
        assert!(!kept("a/b/pack.mcmeta"));
        assert!(kept("assets/minecraft/textures/block/stone.png"));
        assert!(kept("overlay_1/assets/minecraft/models/block/stone.json"));
        assert!(!kept("assets/minecraft/sounds/a.ogg"));
        assert!(!kept("assets/minecraft/lang/en_us.json"));
    }
}
