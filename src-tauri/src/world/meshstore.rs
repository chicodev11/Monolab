use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use super::mesher::{Book, Shape};
use crate::app::locks::LockExt;

pub const FILE: &str = "mesh.db";
const VERSION: i64 = 4;
static MOST_MIB: AtomicI64 = AtomicI64::new(512);
const MOST_SHELVES: usize = 4;
const CHECK_EVERY: usize = 400;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS book (id INTEGER PRIMARY KEY, look TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS leaf (book INTEGER NOT NULL, kind INTEGER NOT NULL, start INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY (book, kind, start));
CREATE TABLE IF NOT EXISTS piece (id INTEGER PRIMARY KEY, server TEXT NOT NULL, world TEXT NOT NULL, x INTEGER NOT NULL, z INTEGER NOT NULL, book INTEGER NOT NULL, sign BLOB NOT NULL, day INTEGER NOT NULL, body BLOB NOT NULL, UNIQUE (server, world, x, z, book));
CREATE INDEX IF NOT EXISTS piece_day ON piece (day);
CREATE TABLE IF NOT EXISTS digest (server TEXT NOT NULL, world TEXT NOT NULL, x INTEGER NOT NULL, z INTEGER NOT NULL, sign BLOB NOT NULL, body TEXT NOT NULL, PRIMARY KEY (server, world, x, z)) WITHOUT ROWID;
";

pub struct Shelf {
    pub book: Mutex<Book>,
    pub row: i64,
    saved: Mutex<(usize, usize)>,
}

impl Shelf {
    pub fn spare(book: Book) -> Shelf {
        Shelf { book: Mutex::new(book), row: 0, saved: Mutex::default() }
    }
}

pub struct Fresh {
    pub spot: (i32, i32),
    pub sign: Vec<u8>,
    pub body: Arc<Small>,
}

pub struct Told {
    pub spot: (i32, i32),
    pub sign: Vec<u8>,
    pub body: String,
}

pub struct Store {
    conn: Mutex<Connection>,
    read: Mutex<Connection>,
    shelves: Mutex<Vec<Arc<Shelf>>>,
    since: Mutex<usize>,
}

static STORE: OnceLock<Option<Store>> = OnceLock::new();

pub fn keep_at_most(mib: u32) {
    MOST_MIB.store(i64::from(mib), Ordering::Relaxed);
}

pub fn store() -> Option<&'static Store> {
    STORE
        .get_or_init(|| {
            let root = crate::app::db::root()?;
            Store::open(root).map_err(|error| eprintln!("[map] Could not open {FILE}: {error}")).ok()
        })
        .as_ref()
}

fn today() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |one| one.as_secs() as i64 / 86_400)
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL;")?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    conn.execute_batch("PRAGMA synchronous = OFF;")?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != 0 && version != VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(&format!("PRAGMA user_version = {VERSION};"))?;
    Ok(conn)
}

#[derive(Debug, Default, PartialEq)]
pub struct Small {
    pub long: usize,
    pub bytes: Vec<u8>,
}

const ROOM: usize = 1024;
pub const LAST: [u8; 2] = [3, 0];

impl Small {
    pub fn of(body: &[u8]) -> Small {
        let mut squeeze = flate2::Compress::new(flate2::Compression::fast(), false);
        let mut bytes = Vec::with_capacity(body.len() / 4 + ROOM);
        loop {
            let read = squeeze.total_in() as usize;
            if squeeze.compress_vec(&body[read..], &mut bytes, flate2::FlushCompress::Sync).is_err() {
                break;
            }
            if squeeze.total_in() as usize == body.len() && bytes.len() < bytes.capacity() {
                break;
            }
            bytes.reserve(bytes.capacity().max(ROOM));
        }
        Small { long: body.len(), bytes }
    }

    fn kept(mut row: Vec<u8>) -> Option<Small> {
        let long = u32::from_le_bytes(*row.last_chunk::<4>()?) as usize;
        row.truncate(row.len() - 4);
        Some(Small { long, bytes: row })
    }

    fn row(&self) -> Vec<u8> {
        [&self.bytes[..], &(self.long as u32).to_le_bytes()].concat()
    }
}

impl Store {
    pub fn open(root: &Path) -> Result<Store, String> {
        fs::create_dir_all(root).map_err(|error| error.to_string())?;
        let path = root.join(FILE);
        let conn = connect(&path)
            .or_else(|_| {
                for name in [FILE.to_string(), format!("{FILE}-wal"), format!("{FILE}-shm")] {
                    let _ = fs::remove_file(root.join(name));
                }
                connect(&path)
            })
            .map_err(|error| error.to_string())?;
        let read = connect(&path).map_err(|error| error.to_string())?;
        Ok(Store { conn: Mutex::new(conn), read: Mutex::new(read), shelves: Mutex::default(), since: Mutex::new(0) })
    }

    pub fn shelf(&self, look: &str) -> Result<Arc<Shelf>, String> {
        let mut shelves = self.shelves.locked();
        if let Some(at) = shelves.iter().position(|one| one.book.locked().look == look) {
            let found = shelves.remove(at);
            if !found.book.locked().full() {
                shelves.push(found.clone());
                return Ok(found);
            }
            self.drop_book(found.row).map_err(|error| error.to_string())?;
        }
        let made = self.load(look).map_err(|error| error.to_string())?;
        if shelves.len() >= MOST_SHELVES {
            shelves.remove(0);
        }
        shelves.push(made.clone());
        Ok(made)
    }

    fn drop_book(&self, row: i64) -> rusqlite::Result<()> {
        let conn = self.conn.locked();
        for table in ["piece", "leaf"] {
            conn.execute(&format!("DELETE FROM {table} WHERE book = ?1"), [row])?;
        }
        conn.execute("DELETE FROM book WHERE id = ?1", [row]).map(|_| ())
    }

    fn load(&self, look: &str) -> rusqlite::Result<Arc<Shelf>> {
        let conn = self.conn.locked();
        conn.execute("INSERT OR IGNORE INTO book (look) VALUES (?1)", [look])?;
        let row: i64 = conn.query_row("SELECT id FROM book WHERE look = ?1", [look], |row| row.get(0))?;
        let mut leaves = conn.prepare("SELECT kind, start, body FROM leaf WHERE book = ?1 ORDER BY kind, start")?;
        let mut shapes: Vec<Shape> = Vec::new();
        let mut sheets: Vec<String> = Vec::new();
        let mut rows = leaves.query([row])?;
        while let Some(leaf) = rows.next()? {
            let (kind, start, body): (i64, i64, Vec<u8>) = (leaf.get(0)?, leaf.get(1)?, leaf.get(2)?);
            if kind == 0 && start as usize == shapes.len() {
                shapes.extend(body.as_chunks::<96>().0.iter().map(|one| {
                    let mut shape = [0.0; 24];
                    for (slot, four) in shape.iter_mut().zip(one.as_chunks::<4>().0) {
                        *slot = f32::from_le_bytes(*four);
                    }
                    shape
                }));
            } else if kind == 1 && start as usize == sheets.len() {
                sheets.extend(serde_json::from_slice::<Vec<String>>(&body).unwrap_or_default());
            }
        }
        let saved = Mutex::new((shapes.len(), sheets.len()));
        Ok(Arc::new(Shelf { book: Mutex::new(Book::kept(look, shapes, sheets)), row, saved }))
    }

    pub fn pieces(&self, server: &str, world: &str, shelf: &Shelf, wanted: &[((i32, i32), Vec<u8>)]) -> HashMap<(i32, i32), Small> {
        let packed: Vec<((i32, i32), i64, Vec<u8>)> = {
            let conn = self.read.locked();
            let Ok(mut find) = conn
                .prepare_cached("SELECT sign, day, body FROM piece WHERE server = ?1 AND world = ?2 AND x = ?3 AND z = ?4 AND book = ?5")
            else {
                return HashMap::new();
            };
            let mut out = Vec::new();
            for (spot, sign) in wanted {
                let row = find.query_row(params![server, world, spot.0, spot.1, shelf.row], |row| {
                    if !row.get_ref(0)?.as_blob()?.starts_with(sign) {
                        return Ok(None);
                    }
                    Ok(Some((*spot, row.get(1)?, row.get(2)?)))
                });
                out.extend(row.optional().ok().flatten().flatten());
            }
            out
        };
        let day = today();
        let old: Vec<(i32, i32)> = packed.iter().filter(|one| one.1 != day).map(|one| one.0).collect();
        if !old.is_empty() {
            let conn = self.conn.locked();
            let _ = conn.execute_batch("BEGIN");
            for (x, z) in old {
                let _ = conn.execute(
                    "UPDATE piece SET day = ?1 WHERE server = ?2 AND world = ?3 AND x = ?4 AND z = ?5 AND book = ?6",
                    params![day, server, world, x, z, shelf.row],
                );
            }
            let _ = conn.execute_batch("COMMIT");
        }
        packed.into_iter().filter_map(|(spot, _, body)| Some((spot, Small::kept(body)?))).collect()
    }

    pub fn keep(&self, server: &str, world: &str, shelf: &Shelf, fresh: &[Fresh]) -> Result<(), String> {
        let mut saved = shelf.saved.locked();
        let (shapes, sheets, now) = {
            let book = shelf.book.locked();
            let shapes: Vec<u8> = book.shapes()[saved.0..].iter().flatten().flat_map(|one| one.to_le_bytes()).collect();
            let sheets = book.sheets()[saved.1..].to_vec();
            (shapes, sheets, (book.shapes().len(), book.sheets().len()))
        };
        let mut conn = self.conn.locked();
        let done = (|| {
            let turn = conn.transaction()?;
            if !shapes.is_empty() {
                turn.execute(
                    "INSERT OR REPLACE INTO leaf (book, kind, start, body) VALUES (?1, 0, ?2, ?3)",
                    params![shelf.row, saved.0 as i64, shapes],
                )?;
            }
            if !sheets.is_empty() {
                let text = serde_json::to_vec(&sheets).unwrap_or_default();
                turn.execute(
                    "INSERT OR REPLACE INTO leaf (book, kind, start, body) VALUES (?1, 1, ?2, ?3)",
                    params![shelf.row, saved.1 as i64, text],
                )?;
            }
            for one in fresh {
                turn.execute(
                    "INSERT OR REPLACE INTO piece (server, world, x, z, book, sign, day, body) SELECT ?1, ?2, ?3, ?4, id, ?6, ?7, ?8 FROM book WHERE id = ?5",
                    params![server, world, one.spot.0, one.spot.1, shelf.row, one.sign, today(), one.body.row()],
                )?;
            }
            turn.commit()
        })();
        done.map_err(|error| error.to_string())?;
        *saved = now;
        drop(saved);
        let mut since = self.since.locked();
        *since += fresh.len();
        if *since >= CHECK_EVERY {
            *since = 0;
            trim(&conn, MOST_MIB.load(Ordering::Relaxed) * 1024 * 1024).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub fn digests(&self, server: &str, world: &str, wanted: &[((i32, i32), Vec<u8>)]) -> HashMap<(i32, i32), String> {
        let conn = self.read.locked();
        let Ok(mut find) = conn.prepare_cached("SELECT sign, body FROM digest WHERE server = ?1 AND world = ?2 AND x = ?3 AND z = ?4")
        else {
            return HashMap::new();
        };
        let mut out = HashMap::new();
        for (spot, sign) in wanted {
            let row =
                find.query_row(params![server, world, spot.0, spot.1], |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, String>(1)?)));
            if let Some((_, body)) = row.ok().filter(|one| one.0 == *sign) {
                out.insert(*spot, body);
            }
        }
        out
    }

    pub fn tell(&self, server: &str, world: &str, told: &[Told]) -> Result<(), String> {
        let mut conn = self.conn.locked();
        let done = (|| {
            let turn = conn.transaction()?;
            for one in told {
                turn.execute(
                    "INSERT OR REPLACE INTO digest (server, world, x, z, sign, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![server, world, one.spot.0, one.spot.1, one.sign, one.body],
                )?;
            }
            turn.commit()
        })();
        done.map_err(|error: rusqlite::Error| error.to_string())
    }

    pub fn forget(&self, server: &str) {
        let conn = self.conn.locked();
        for table in ["piece", "digest"] {
            let _ = conn.execute(&format!("DELETE FROM {table} WHERE server = ?1"), [server]);
        }
        let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    }
}

fn used(conn: &Connection) -> rusqlite::Result<i64> {
    let ask = |name: &str| conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0));
    Ok((ask("page_count")? - ask("freelist_count")?) * ask("page_size")?)
}

fn trim(conn: &Connection, most: i64) -> rusqlite::Result<()> {
    if used(conn)? <= most {
        return Ok(());
    }
    while used(conn)? > most / 10 * 8 {
        if conn.execute("DELETE FROM piece WHERE id IN (SELECT id FROM piece ORDER BY day, id LIMIT 500)", [])? == 0 {
            break;
        }
    }
    conn.execute("DELETE FROM leaf WHERE book NOT IN (SELECT DISTINCT book FROM piece)", [])?;
    conn.execute_batch("PRAGMA incremental_vacuum;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("monolab-mesh-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    #[test]
    fn keeps_pieces_until_the_chunk_changes() {
        let root = folder("keep");
        let store = Store::open(&root).unwrap();
        let shelf = store.shelf("one").unwrap();
        let raw = b"piece".repeat(100);
        let body = Arc::new(Small::of(&raw));
        let mut twice = Vec::new();
        let whole = [&body.bytes[..], &body.bytes[..], &LAST].concat();
        std::io::Read::read_to_end(&mut flate2::read::DeflateDecoder::new(&whole[..]), &mut twice).unwrap();
        assert_eq!(twice, raw.repeat(2));
        store.keep("a", "w", &shelf, &[Fresh { spot: (1, -2), sign: vec![1], body: body.clone() }]).unwrap();
        assert_eq!(store.pieces("a", "w", &shelf, &[((1, -2), vec![1])])[&(1, -2)], *body);
        assert!(store.pieces("a", "w", &shelf, &[((1, -2), vec![2])]).is_empty());
        assert!(store.pieces("b", "w", &shelf, &[((1, -2), vec![1])]).is_empty());
        let other = store.shelf("two").unwrap();
        assert!(store.pieces("a", "w", &other, &[((1, -2), vec![1])]).is_empty());
        let shapes = shelf.book.locked().shapes().to_vec();
        drop((shelf, other, store));
        let store = Store::open(&root).unwrap();
        let shelf = store.shelf("one").unwrap();
        assert_eq!(shelf.book.locked().shapes(), shapes);
        assert_eq!(store.pieces("a", "w", &shelf, &[((1, -2), vec![1])]).len(), 1);
        store.forget("a");
        assert!(store.pieces("a", "w", &shelf, &[((1, -2), vec![1])]).is_empty());
        drop((shelf, store));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn joins_packed_pieces_of_any_size() {
        for size in [0usize, 5, 900, 40_000, 90_001, 700_000] {
            let mut seed = size as u32 | 1;
            let raw: Vec<u8> = (0..size)
                .map(|at| {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    if at % 7 < 3 {
                        (seed >> 24) as u8
                    } else {
                        (at / 300) as u8
                    }
                })
                .collect();
            let one = Small::of(&raw);
            assert!(one.bytes.ends_with(&[0, 0, 255, 255]), "{size}");
            let whole = [&one.bytes[..], &one.bytes[..], &LAST].concat();
            let mut out = Vec::new();
            std::io::Read::read_to_end(&mut flate2::read::DeflateDecoder::new(&whole[..]), &mut out).unwrap();
            assert!(out == raw.repeat(2), "{size}");
        }
    }

    #[test]
    fn drops_the_oldest_pieces_first() {
        let root = folder("trim");
        let store = Store::open(&root).unwrap();
        let shelf = store.shelf("one").unwrap();
        let noise: Vec<u8> = (0..200_000u32).map(|one| (one.wrapping_mul(2_654_435_761) >> 13) as u8).collect();
        let noise = Arc::new(Small::of(&noise));
        let fresh: Vec<Fresh> = (0..8).map(|x| Fresh { spot: (x, 0), sign: vec![1], body: noise.clone() }).collect();
        store.keep("a", "w", &shelf, &fresh).unwrap();
        trim(&store.conn.locked(), 1000).unwrap();
        assert!(store.pieces("a", "w", &shelf, &[((0, 0), vec![1])]).is_empty());
        let told = Told { spot: (0, 0), sign: vec![3], body: "{}".into() };
        store.tell("a", "w", &[told]).unwrap();
        assert_eq!(store.digests("a", "w", &[((0, 0), vec![3])]).len(), 1);
        assert!(store.digests("a", "w", &[((0, 0), vec![4])]).is_empty());
        drop((shelf, store));
        let _ = fs::remove_dir_all(&root);
    }
}
