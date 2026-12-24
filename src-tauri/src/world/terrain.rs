use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::blockview::{kept_sections, whole_chunk};
use super::chunkstats::{location, payload};
use super::trim::region_coords;
use crate::app::locks::LockExt;
use crate::{instance_by_id, instance_data_dir, is_far, load_instances, off_runtime, AppState};

const FILE: &str = "terrain.db";
const MARK: &str = "terrain-on";
const SECTOR: usize = 4096;
const LIVED_TICKS: i64 = 200;
const LOOK: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(600);
const TIDY_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const DAY: i64 = 86_400;
const MOST_BYTES: i64 = 2 * 1024 * 1024 * 1024;
const REST: Duration = Duration::from_millis(5);

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS worlds (id INTEGER PRIMARY KEY, folder TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS sections (id INTEGER PRIMARY KEY, print BLOB NOT NULL UNIQUE, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS versions (
    world INTEGER NOT NULL, cx INTEGER NOT NULL, cz INTEGER NOT NULL, y INTEGER NOT NULL, at INTEGER NOT NULL, section INTEGER NOT NULL,
    PRIMARY KEY (world, cx, cz, y, at)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS chunks (
    world INTEGER NOT NULL, cx INTEGER NOT NULL, cz INTEGER NOT NULL, saved INTEGER NOT NULL, PRIMARY KEY (world, cx, cz)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS files (
    world INTEGER NOT NULL, rx INTEGER NOT NULL, rz INTEGER NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (world, rx, rz)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS scans (world INTEGER NOT NULL, at INTEGER NOT NULL, changed INTEGER NOT NULL, PRIMARY KEY (world, at)) WITHOUT ROWID;
";

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TerrainState {
    pub on: bool,
    pub busy: bool,
    pub size_mib: f64,
}

static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

struct Turn(String);

impl Turn {
    fn take(id: &str) -> Option<Turn> {
        BUSY.locked().get_or_insert_with(HashSet::new).insert(id.to_string()).then(|| Turn(id.to_string()))
    }

    fn held(id: &str) -> bool {
        BUSY.locked().as_ref().is_some_and(|all| all.contains(id))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(all) = BUSY.locked().as_mut() {
            all.remove(&self.0);
        }
    }
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |gap| gap.as_secs() as i64)
}

fn text(error: rusqlite::Error) -> String {
    format!("Could not use the terrain records: {error}")
}

fn connect(path: &Path) -> Result<Connection, String> {
    let open = || -> rusqlite::Result<Connection> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_secs(10))?;
        conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL;")?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
        conn.execute_batch("PRAGMA synchronous = NORMAL;")?;
        conn.execute_batch(SCHEMA)?;
        Ok(conn)
    };
    match open() {
        Err(error)
            if matches!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt)) =>
        {
            fs::rename(path, path.with_extension(format!("broken-{}", now()))).map_err(|error| error.to_string())?;
            for tail in ["-wal", "-shm"] {
                let _ = fs::remove_file(format!("{}{tail}", path.display()));
            }
            open().map_err(text)
        }
        other => other.map_err(text),
    }
}

pub fn db_of(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join(FILE))
}

pub fn region_folders(root: &Path) -> Vec<String> {
    fn walk(root: &Path, at: &str, depth: u32, out: &mut Vec<String>) {
        for entry in fs::read_dir(root.join(at)).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) || name.starts_with('.') {
                continue;
            }
            let path = format!("{at}/{name}");
            if name == "region" {
                out.push(path);
            } else if depth > 0
                && !matches!(name.as_str(), "entities" | "poi" | "data" | "playerdata" | "stats" | "advancements" | "datapacks")
            {
                walk(root, &path, depth - 1, out);
            }
        }
    }
    let mut out = Vec::new();
    for world in crate::backups::world_dirs(root) {
        walk(root, &world, 5, &mut out);
    }
    out.sort();
    out
}

fn world_id(conn: &Connection, folder: &str) -> rusqlite::Result<i64> {
    conn.execute("INSERT OR IGNORE INTO worlds (folder) VALUES (?1)", [folder])?;
    conn.query_row("SELECT id FROM worlds WHERE folder = ?1", [folder], |row| row.get(0))
}

fn saved_at(bytes: &[u8], index: usize) -> i64 {
    let at = SECTOR + index * 4;
    bytes.get(at..at + 4).map_or(0, |one| i64::from(u32::from_be_bytes([one[0], one[1], one[2], one[3]])))
}

fn lived(raw: &[u8]) -> bool {
    let needle = b"\x04\x00\x0DInhabitedTime";
    let found =
        raw.windows(needle.len()).position(|window| window == needle).and_then(|at| raw.get(at + needle.len()..at + needle.len() + 8));
    found.and_then(|value| value.try_into().ok()).is_some_and(|value| i64::from_be_bytes(value) > LIVED_TICKS)
}

fn record_region(conn: &mut Connection, world: i64, (rx, rz): (i32, i32), bytes: &[u8], at: i64) -> rusqlite::Result<usize> {
    let mut known: HashMap<(i32, i32), i64> = HashMap::new();
    {
        let mut find =
            conn.prepare_cached("SELECT cx, cz, saved FROM chunks WHERE world = ?1 AND cx BETWEEN ?2 AND ?3 AND cz BETWEEN ?4 AND ?5")?;
        let rows = find
            .query_map(params![world, rx * 32, rx * 32 + 31, rz * 32, rz * 32 + 31], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))?;
        for row in rows {
            let (spot, saved) = row?;
            known.insert(spot, saved);
        }
    }
    let mut changed = 0;
    let turn = conn.transaction()?;
    {
        let mut last =
            turn.prepare_cached("SELECT y, section, max(at) FROM versions WHERE world = ?1 AND cx = ?2 AND cz = ?3 GROUP BY y")?;
        let mut find = turn.prepare_cached("SELECT id FROM sections WHERE print = ?1")?;
        let mut keep = turn.prepare_cached("INSERT INTO sections (print, body) VALUES (?1, ?2)")?;
        let mut note =
            turn.prepare_cached("INSERT OR REPLACE INTO versions (world, cx, cz, y, at, section) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
        let mut mark = turn.prepare_cached("INSERT OR REPLACE INTO chunks (world, cx, cz, saved) VALUES (?1, ?2, ?3, ?4)")?;
        for index in 0..1024usize {
            let Some((offset, _)) = location(bytes, index) else { continue };
            let (cx, cz) = (rx * 32 + (index % 32) as i32, rz * 32 + (index / 32) as i32);
            let saved = saved_at(bytes, index);
            if known.get(&(cx, cz)) == Some(&saved) {
                continue;
            }
            let Some(raw) = payload(bytes, offset) else { continue };
            if lived(&raw) {
                let Some(sections) = kept_sections(&raw) else { continue };
                let mut held: HashMap<i32, i64> = HashMap::new();
                for row in last.query_map(params![world, cx, cz], |row| Ok((row.get(0)?, row.get(1)?)))? {
                    let (y, section) = row?;
                    held.insert(y, section);
                }
                for (y, body) in sections {
                    let print = &Sha256::digest(&body)[..16];
                    let id = match find.query_row([print], |row| row.get::<_, i64>(0)).optional()? {
                        Some(id) => id,
                        None => keep.insert(params![print, squeeze(&body)])?,
                    };
                    if held.get(&y) != Some(&id) {
                        note.execute(params![world, cx, cz, y, at, id])?;
                        changed += 1;
                    }
                }
            }
            mark.execute(params![world, cx, cz, if saved >= at - 2 { 0 } else { saved }])?;
        }
    }
    turn.commit()?;
    Ok(changed)
}

fn squeeze(bytes: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut out = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    let _ = out.write_all(bytes);
    out.finish().unwrap_or_default()
}

fn unsqueeze(bytes: &[u8]) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(bytes).read_to_end(&mut out).ok()?;
    Some(out)
}

pub fn scan(db: &Path, root: &Path, at: i64, going: impl Fn() -> bool) -> Result<usize, String> {
    let mut conn = connect(db)?;
    let mut total = 0;
    for folder in region_folders(root) {
        let world = world_id(&conn, &folder).map_err(text)?;
        let mut changed = 0;
        for entry in fs::read_dir(root.join(&folder)).into_iter().flatten().flatten() {
            if !going() {
                return Ok(total);
            }
            let Some((rx, rz)) = region_coords(&entry.file_name().to_string_lossy()) else { continue };
            let Ok(meta) = entry.metadata() else { continue };
            let stamp = meta.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map_or(0, |gap| gap.as_millis() as i64);
            let size = meta.len() as i64;
            let same = conn
                .query_row(
                    "SELECT 1 FROM files WHERE world = ?1 AND rx = ?2 AND rz = ?3 AND size = ?4 AND at = ?5",
                    params![world, rx, rz, size, stamp],
                    |_| Ok(()),
                )
                .optional()
                .map_err(text)?;
            if same.is_some() || size < 2 * SECTOR as i64 {
                continue;
            }
            let Ok(bytes) = fs::read(entry.path()) else { continue };
            changed += record_region(&mut conn, world, (rx, rz), &bytes, at).map_err(text)?;
            if stamp / 1000 < at - 2 {
                conn.execute(
                    "INSERT OR REPLACE INTO files (world, rx, rz, size, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![world, rx, rz, size, stamp],
                )
                .map_err(text)?;
            }
            std::thread::sleep(REST);
        }
        if changed > 0 {
            conn.execute("INSERT OR REPLACE INTO scans (world, at, changed) VALUES (?1, ?2, ?3)", params![world, at, changed as i64])
                .map_err(text)?;
        }
        total += changed;
    }
    Ok(total)
}

fn used(conn: &Connection) -> rusqlite::Result<i64> {
    let ask = |name: &str| conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0));
    Ok((ask("page_count")? - ask("freelist_count")?) * ask("page_size")?)
}

fn sweep(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM sections WHERE id NOT IN (SELECT section FROM versions)", [])?;
    conn.execute_batch("PRAGMA incremental_vacuum;")
}

pub fn thin(db: &Path, at: i64, most: i64) -> Result<(), String> {
    let conn = connect(db)?;
    let work = || -> rusqlite::Result<()> {
        let mut dropped = 0;
        for (age, step) in [(30 * DAY, DAY), (90 * DAY, 7 * DAY)] {
            let edge = (at - age) / step * step;
            dropped += conn.execute(
                "DELETE FROM versions WHERE at < ?1 AND EXISTS (
                    SELECT 1 FROM versions AS later WHERE later.world = versions.world AND later.cx = versions.cx AND later.cz = versions.cz
                    AND later.y = versions.y AND later.at > versions.at AND later.at / ?2 = versions.at / ?2)",
                [edge, step],
            )?;
            conn.execute(
                "DELETE FROM scans WHERE at < ?1 AND EXISTS (
                    SELECT 1 FROM scans AS later WHERE later.world = scans.world AND later.at > scans.at AND later.at / ?2 = scans.at / ?2)",
                [edge, step],
            )?;
        }
        if dropped > 0 {
            sweep(&conn)?;
        }
        for _ in 0..20 {
            if used(&conn)? <= most {
                break;
            }
            let count: i64 = conn.query_row("SELECT count(DISTINCT at) FROM scans", [], |row| row.get(0))?;
            if count < 2 {
                break;
            }
            let edge: i64 =
                conn.query_row("SELECT DISTINCT at FROM scans ORDER BY at LIMIT 1 OFFSET ?1", [(count / 10).max(1)], |row| row.get(0))?;
            conn.execute(
                "DELETE FROM versions WHERE at < ?1 AND EXISTS (
                    SELECT 1 FROM versions AS later WHERE later.world = versions.world AND later.cx = versions.cx AND later.cz = versions.cz
                    AND later.y = versions.y AND later.at > versions.at AND later.at <= ?1)",
                [edge],
            )?;
            conn.execute("DELETE FROM scans WHERE at < ?1", [edge])?;
            sweep(&conn)?;
        }
        Ok(())
    };
    work().map_err(text)
}

pub fn times(db: &Path, folders: &[String]) -> Vec<i64> {
    if !db.is_file() {
        return Vec::new();
    }
    let Ok(conn) = connect(db) else { return Vec::new() };
    for folder in folders {
        let found = conn
            .prepare("SELECT scans.at FROM scans JOIN worlds ON worlds.id = scans.world WHERE worlds.folder = ?1 ORDER BY scans.at")
            .and_then(|mut one| one.query_map([folder], |row| row.get(0))?.collect::<rusqlite::Result<Vec<i64>>>())
            .unwrap_or_default();
        if !found.is_empty() {
            return found;
        }
    }
    Vec::new()
}

pub fn region_at(db: &Path, folder: &str, (rx, rz): (i32, i32), at: i64, today: Option<&[u8]>) -> Result<Option<Vec<u8>>, String> {
    let conn = connect(db)?;
    let mut picked: BTreeMap<(i32, i32), BTreeMap<i32, i64>> = BTreeMap::new();
    let read = |picked: &mut BTreeMap<(i32, i32), BTreeMap<i32, i64>>| -> rusqlite::Result<()> {
        let mut find = conn.prepare(
            "SELECT cx, cz, y, versions.at, section FROM versions JOIN worlds ON worlds.id = versions.world
             WHERE worlds.folder = ?1 AND cx BETWEEN ?2 AND ?3 AND cz BETWEEN ?4 AND ?5 ORDER BY versions.at",
        )?;
        let mut rows = find.query(params![folder, rx * 32, rx * 32 + 31, rz * 32, rz * 32 + 31])?;
        while let Some(row) = rows.next()? {
            let chunk = picked.entry((row.get(0)?, row.get(1)?)).or_default();
            let (y, when, section): (i32, i64, i64) = (row.get(2)?, row.get(3)?, row.get(4)?);
            if when <= at {
                chunk.insert(y, section);
            } else {
                chunk.entry(y).or_insert(section);
            }
        }
        Ok(())
    };
    read(&mut picked).map_err(text)?;
    if picked.is_empty() {
        return Ok(today.map(<[u8]>::to_vec));
    }
    let mut bodies = conn.prepare("SELECT body FROM sections WHERE id = ?1").map_err(text)?;
    let mut trouble = None;
    let out = write_region((rx, rz), |index, spot| {
        if let Some(chunk) = picked.get(&spot) {
            let mut sections = Vec::new();
            for (y, id) in chunk {
                let body: Option<Vec<u8>> = bodies.query_row([id], |row| row.get(0)).optional().unwrap_or_else(|error| {
                    trouble = Some(text(error));
                    None
                });
                sections.extend(body.and_then(|body| unsqueeze(&body)).map(|body| (*y, body)));
            }
            whole_chunk(&sections).map(|raw| pack(&raw)).unwrap_or_default()
        } else {
            today.map(|bytes| packed_in(bytes, index)).unwrap_or_default()
        }
    });
    match trouble {
        Some(error) => Err(error),
        None => Ok(Some(out)),
    }
}

fn pack(raw: &[u8]) -> Vec<u8> {
    let data = squeeze(raw);
    let mut out = (data.len() as u32 + 1).to_be_bytes().to_vec();
    out.push(2);
    out.extend_from_slice(&data);
    out
}

fn packed_in(bytes: &[u8], index: usize) -> Vec<u8> {
    let Some((offset, count)) = location(bytes, index) else { return Vec::new() };
    let end = ((offset + count) * SECTOR).min(bytes.len());
    bytes.get(offset * SECTOR..end).unwrap_or_default().to_vec()
}

fn write_region((rx, rz): (i32, i32), mut chunk: impl FnMut(usize, (i32, i32)) -> Vec<u8>) -> Vec<u8> {
    let mut out = vec![0u8; SECTOR * 2];
    for index in 0..1024usize {
        let mut packed = chunk(index, (rx * 32 + (index % 32) as i32, rz * 32 + (index / 32) as i32));
        let count = packed.len().div_ceil(SECTOR);
        if count == 0 || count > 255 {
            continue;
        }
        packed.resize(count * SECTOR, 0);
        let offset = out.len() / SECTOR;
        out[index * 4..index * 4 + 4].copy_from_slice(&[(offset >> 16) as u8, (offset >> 8) as u8, offset as u8, count as u8]);
        out.extend_from_slice(&packed);
    }
    out
}

pub fn with_cells(bytes: &[u8], region: (i32, i32), cells: &HashMap<[i32; 3], String>) -> Vec<u8> {
    type Changed<'a> = Vec<([i32; 3], &'a str)>;
    let mut by_chunk: HashMap<(i32, i32), Changed> = HashMap::new();
    for (at, state) in cells {
        by_chunk.entry((at[0] >> 4, at[2] >> 4)).or_default().push((*at, state));
    }
    write_region(region, |index, spot| {
        let changed = by_chunk.get(&spot).and_then(|cells| {
            let (offset, _) = location(bytes, index)?;
            super::blockview::with_cells(&payload(bytes, offset)?, cells)
        });
        changed.map_or_else(|| packed_in(bytes, index), |raw| pack(&raw))
    })
}

pub fn known(db: &Path, folder: &str, at: i64) -> Result<Vec<(i32, i32)>, String> {
    let conn = connect(db)?;
    let read = || -> rusqlite::Result<Vec<(i32, i32)>> {
        conn.prepare(
            "SELECT cx, cz FROM versions JOIN worlds ON worlds.id = versions.world WHERE worlds.folder = ?1
             GROUP BY cx, cz HAVING min(versions.at) <= ?2",
        )?
        .query_map(params![folder, at], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
    };
    read().map_err(text)
}

fn marker(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join(MARK))
}

fn is_on(app: &AppHandle, id: &str) -> bool {
    marker(app, id).is_ok_and(|one| one.exists())
}

fn run(app: &AppHandle, id: &str, root: &Path, tidy: bool) {
    let Some(_turn) = Turn::take(id) else { return };
    let Ok(db) = db_of(app, id) else { return };
    let at = now();
    let done = scan(&db, root, at, || is_on(app, id)).and_then(|_| if tidy { thin(&db, at, MOST_BYTES) } else { Ok(()) });
    if let Err(error) = done {
        eprintln!("[terrain] {error}");
    }
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut seen: HashMap<String, (Instant, bool)> = HashMap::new();
        let mut tidied: HashMap<String, Instant> = HashMap::new();
        loop {
            std::thread::sleep(LOOK);
            for instance in load_instances(&app).unwrap_or_default() {
                if is_far(&instance) || !is_on(&app, &instance.id) {
                    seen.remove(&instance.id);
                    continue;
                }
                let running = app.state::<AppState>().processes.locked().contains_key(&instance.id);
                let due = match seen.get(&instance.id) {
                    None => true,
                    Some((last, was)) => (*was && !running) || (running && last.elapsed() >= EVERY),
                };
                if due {
                    let tidy = tidied.get(&instance.id).is_none_or(|last| last.elapsed() >= TIDY_EVERY);
                    if tidy {
                        tidied.insert(instance.id.clone(), Instant::now());
                    }
                    run(&app, &instance.id, Path::new(&instance.path), tidy);
                    seen.insert(instance.id.clone(), (Instant::now(), running));
                } else if let Some(one) = seen.get_mut(&instance.id) {
                    one.1 = running;
                }
            }
        }
    });
}

fn state_of(app: &AppHandle, id: &str) -> Result<TerrainState, String> {
    let db = db_of(app, id)?;
    let bytes: u64 =
        ["", "-wal"].iter().filter_map(|tail| fs::metadata(format!("{}{tail}", db.display())).ok()).map(|meta| meta.len()).sum();
    Ok(TerrainState { on: is_on(app, id), busy: Turn::held(id), size_mib: bytes as f64 / 1_048_576.0 })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn terrain_state(app: AppHandle, id: String) -> Result<TerrainState, String> {
    instance_by_id(&app, &id)?;
    state_of(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_terrain_record(app: AppHandle, id: String, on: bool) -> Result<TerrainState, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Err("Past terrain works only for servers on this computer.".into());
    }
    let marker = marker(&app, &id)?;
    if on {
        fs::write(&marker, b"").map_err(|error| error.to_string())?;
        let (app, id) = (app.clone(), id.clone());
        std::thread::spawn(move || run(&app, &id, Path::new(&instance.path), false));
    } else if marker.exists() {
        fs::remove_file(&marker).map_err(|error| error.to_string())?;
    }
    let mut state = state_of(&app, &id)?;
    state.busy = on;
    Ok(state)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn clear_terrain_record(app: AppHandle, id: String) -> Result<TerrainState, String> {
    instance_by_id(&app, &id)?;
    if is_on(&app, &id) {
        return Err("Stop recording before you delete the records.".into());
    }
    let _turn = Turn::take(&id).ok_or("The terrain is being recorded right now. Try again in a moment.")?;
    let db = db_of(&app, &id)?;
    off_runtime(|| {
        for tail in ["", "-wal", "-shm"] {
            let path = PathBuf::from(format!("{}{tail}", db.display()));
            if path.exists() {
                fs::remove_file(&path).map_err(|error| format!("Could not delete the terrain records: {error}"))?;
            }
        }
        Ok::<(), String>(())
    })?;
    let mut state = state_of(&app, &id)?;
    state.busy = false;
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::super::blockview::chunk_at;
    use super::*;
    use fastnbt::{LongArray, Value};

    fn map(rows: Vec<(&str, Value)>) -> Value {
        Value::Compound(rows.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    fn chunk(block: &str, lived: i64) -> Vec<u8> {
        let mut data = vec![0i64; 256];
        data[0] = 1;
        let names = ["minecraft:air", block].map(|name| map(vec![("Name", Value::String(name.into()))]));
        let states = map(vec![("palette", Value::List(names.to_vec())), ("data", Value::LongArray(LongArray::new(data)))]);
        let section = map(vec![("Y", Value::Byte(4)), ("block_states", states)]);
        let raw = fastnbt::to_bytes(&map(vec![("InhabitedTime", Value::Long(lived)), ("sections", Value::List(vec![section]))])).unwrap();
        squeeze(&raw)
    }

    fn region(chunks: &[(usize, Vec<u8>, u32)]) -> Vec<u8> {
        let mut out = vec![0u8; SECTOR * 2];
        for (index, data, saved) in chunks {
            let offset = out.len() / SECTOR;
            let mut packed = (data.len() as u32 + 1).to_be_bytes().to_vec();
            packed.push(2);
            packed.extend_from_slice(data);
            let count = packed.len().div_ceil(SECTOR);
            packed.resize(count * SECTOR, 0);
            out[index * 4..index * 4 + 4].copy_from_slice(&[0, (offset >> 8) as u8, offset as u8, count as u8]);
            out[SECTOR + index * 4..SECTOR + index * 4 + 4].copy_from_slice(&saved.to_be_bytes());
            out.extend_from_slice(&packed);
        }
        out
    }

    fn block(bytes: &[u8], cx: i32) -> String {
        let chunk = chunk_at(bytes, cx, 0).unwrap();
        chunk.sections[0].names()[chunk.sections[0].pick(0)].clone()
    }

    #[test]
    fn rebuilds_the_terrain_of_any_recorded_time() {
        let root = std::env::temp_dir().join(format!("monolab-terrain-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let folder = root.join("world/region");
        fs::create_dir_all(&folder).unwrap();
        fs::write(root.join("world/level.dat"), b"x").unwrap();
        let db = root.join(FILE);
        let file = folder.join("r.0.0.mca");
        let base = now() + 1000;
        fs::write(&file, region(&[(0, chunk("minecraft:stone", 900), 10), (1, chunk("minecraft:dirt", 0), 10)])).unwrap();
        assert_eq!(scan(&db, &root, base, || true).unwrap(), 1);
        assert_eq!(scan(&db, &root, base + 10, || true).unwrap(), 0);
        let today = region(&[
            (0, chunk("minecraft:gold_block", 900), 20),
            (1, chunk("minecraft:sand", 0), 20),
            (2, chunk("minecraft:clay", 900), 20),
        ]);
        fs::write(&file, &today).unwrap();
        fs::File::options().append(true).open(&file).unwrap().set_modified(SystemTime::now() + Duration::from_secs(5)).unwrap();
        assert_eq!(scan(&db, &root, base + 20, || true).unwrap(), 2);
        let folders = ["world/region".to_string()];
        assert_eq!(times(&db, &folders), [base, base + 20]);
        let old = region_at(&db, "world/region", (0, 0), base + 5, Some(&today)).unwrap().unwrap();
        assert_eq!([block(&old, 0), block(&old, 1), block(&old, 2)], ["minecraft:stone", "minecraft:sand", "minecraft:clay"]);
        let new = region_at(&db, "world/region", (0, 0), base + 20, None).unwrap().unwrap();
        assert_eq!(block(&new, 0), "minecraft:gold_block");
        assert!(chunk_at(&new, 1, 0).is_none());
        thin(&db, base + 200 * DAY, MOST_BYTES).unwrap();
        assert_eq!(times(&db, &folders).len(), 1);
        let left = region_at(&db, "world/region", (0, 0), base + 20, None).unwrap().unwrap();
        assert_eq!(block(&left, 0), "minecraft:gold_block");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn drops_the_oldest_records_when_too_big() {
        let root = std::env::temp_dir().join(format!("monolab-terrain-big-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let db = root.join(FILE);
        let mut conn = connect(&db).unwrap();
        let world = world_id(&conn, "world/region").unwrap();
        for step in 0..12i64 {
            let bytes = region(&[(0, chunk(&format!("minecraft:block_{step}"), 900), 10 + step as u32)]);
            record_region(&mut conn, world, (0, 0), &bytes, 1000 + step).unwrap();
            conn.execute("INSERT INTO scans (world, at, changed) VALUES (?1, ?2, 1)", [world, 1000 + step]).unwrap();
        }
        drop(conn);
        thin(&db, 2000, 0).unwrap();
        let left = times(&db, &["world/region".to_string()]);
        assert_eq!(left, [1011]);
        assert_eq!(block(&region_at(&db, "world/region", (0, 0), 1011, None).unwrap().unwrap(), 0), "minecraft:block_11");
        let _ = fs::remove_dir_all(&root);
    }
}
