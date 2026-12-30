use crate::app::locks::LockExt;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

pub const FILE: &str = "app.db";
const COPY: &str = "app.db.bak";
const AUDIT: &str = "audit-log.json";
const AUTOMATION: &str = "automation-history.json";
const AUDIT_KEPT: i64 = 1_000;
const AUTOMATION_KEPT: i64 = 500;

const DOCS: [&str; 30] = [
    "agent-folders.json",
    "agent-servers.json",
    "bookmarks.json",
    "claude-accounts.json",
    "claude-chat-titles.json",
    "client_account.json",
    "clients.json",
    "cloud-backup.json",
    "codex-accounts.json",
    "codex-threads-app.json",
    "curseforge.json",
    "database-pins.json",
    "database-secrets.json",
    "databases.json",
    "dev-repos.json",
    "discord-webhook.json",
    "hidden-deaths.json",
    "instance-trash.json",
    "instances.json",
    "last-version.txt",
    "panel-hosts.json",
    "panel-secrets.json",
    "servers-root.txt",
    "settings.json",
    "shared-lists.json",
    "ssh-hosts.json",
    "ssh-secrets.json",
    "tasks.json",
    "upgrade-history.json",
    "vps-tunnels.json",
];

const SECRETS: [&str; 6] =
    ["cloud-backup.json", "curseforge.json", "database-secrets.json", "discord-webhook.json", "panel-secrets.json", "ssh-secrets.json"];

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, body TEXT NOT NULL, saved_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL,
    server_id TEXT NOT NULL,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_server ON audit_log (server_id, created_at);
CREATE TABLE IF NOT EXISTS automation_log (
    id INTEGER PRIMARY KEY,
    server_id TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_log_server ON automation_log (server_id, created_at);
PRAGMA user_version = 1;
";

pub struct Db {
    conn: Connection,
}

struct Open {
    root: PathBuf,
    db: Result<Mutex<Db>, String>,
}

static OPEN: OnceLock<Open> = OnceLock::new();

pub fn open(root: &Path) {
    OPEN.get_or_init(|| {
        let db = Db::open(root);
        if let Err(error) = &db {
            eprintln!("Monolab: could not open {FILE}: {error}");
        }
        Open { root: root.to_path_buf(), db: db.map(Mutex::new) }
    });
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        if let Err(error) = keep_copy(&root) {
            eprintln!("Monolab: could not copy {FILE}: {error}");
        }
    });
}

pub fn close() {
    let _ = with(|db| db.conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())));
}

pub fn root() -> Option<&'static Path> {
    OPEN.get().map(|open| open.root.as_path())
}

pub fn doc_name(path: &Path) -> Option<&'static str> {
    if path.parent()? != root()? {
        return None;
    }
    let name = path.file_name()?.to_str()?;
    DOCS.iter().copied().find(|one| *one == name)
}

pub fn with<T>(work: impl FnOnce(&Db) -> rusqlite::Result<T>) -> Result<T, String> {
    let open = OPEN.get().ok_or("The app data isn't open yet.")?;
    let db = open.db.as_ref().map_err(|error| format!("Could not open {FILE}: {error}"))?;
    let result = work(&db.locked());
    result.map_err(|error| format!("Could not use {FILE}: {error}"))
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs() as i64).unwrap_or_default()
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    conn.execute_batch("PRAGMA synchronous = FULL;")?;
    let sound: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
    if sound != "ok" {
        return Err(rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT), Some(sound)));
    }
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
}

fn is_damage(error: &rusqlite::Error) -> bool {
    matches!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt))
}

fn keep_copy(root: &Path) -> Result<(), String> {
    let folder = root.join("backups");
    let copy = folder.join(COPY);
    let fresh = fs::metadata(&copy)
        .and_then(|meta| meta.modified())
        .is_ok_and(|at| at.elapsed().is_ok_and(|age| age < Duration::from_secs(20 * 60 * 60)));
    if fresh || !root.join(FILE).is_file() {
        return Ok(());
    }
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let temp = folder.join(format!("{COPY}.tmp"));
    let _ = fs::remove_file(&temp);
    let conn = Connection::open(root.join(FILE)).map_err(|error| error.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|error| error.to_string())?;
    conn.execute("VACUUM INTO ?1", [temp.to_string_lossy()]).map_err(|error| error.to_string())?;
    fs::rename(&temp, &copy).map_err(|error| error.to_string())
}

fn usable(name: &str, text: &str) -> bool {
    name.ends_with(".txt") || text.trim_start().starts_with(crate::app::store::SEALED) || crate::app::store::is_json(text)
}

impl Db {
    pub fn open(root: &Path) -> Result<Self, String> {
        fs::create_dir_all(root).map_err(|error| error.to_string())?;
        let path = root.join(FILE);
        let mut fresh = !path.exists();
        let conn = match connect(&path) {
            Ok(conn) => conn,
            Err(error) if is_damage(&error) => {
                let stamp = now();
                for tail in ["", "-wal", "-shm"] {
                    let from = root.join(format!("{FILE}{tail}"));
                    if from.exists() {
                        fs::rename(&from, root.join(format!("{FILE}.broken-{stamp}{tail}"))).map_err(|error| error.to_string())?;
                    }
                }
                let copy = root.join("backups").join(COPY);
                fresh = fs::copy(&copy, &path).is_err();
                match connect(&path) {
                    Ok(conn) => conn,
                    Err(_) => {
                        let _ = fs::remove_file(&path);
                        fresh = true;
                        connect(&path).map_err(|error| error.to_string())?
                    }
                }
            }
            Err(error) => return Err(error.to_string()),
        };
        let mut db = Self { conn };
        db.import(root, fresh).map_err(|error| error.to_string())?;
        Ok(db)
    }

    fn import(&mut self, root: &Path, fresh: bool) -> rusqlite::Result<()> {
        let backups = root.join("backups");
        let kept = |name: &str| backups.join(format!("{name}.bak"));
        let mut moved: Vec<(&str, Option<String>)> = Vec::new();
        let tx = self.conn.transaction()?;
        for name in DOCS {
            let known = tx.query_row("SELECT 1 FROM docs WHERE name = ?1", [name], |_| Ok(())).optional()?.is_some();
            if known {
                continue;
            }
            let file = root.join(name);
            let own = fs::read_to_string(&file).ok().filter(|text| usable(name, text));
            let from_file = own.is_some();
            let spare = || {
                [kept(name), root.join(format!("{name}.bak"))]
                    .iter()
                    .find_map(|path| fs::read_to_string(path).ok().filter(|text| usable(name, text)))
            };
            let Some(text) = own.or_else(|| if fresh || file.exists() { spare() } else { None }) else { continue };
            let sealed = SECRETS.contains(&name) && !text.trim_start().starts_with(crate::app::store::SEALED);
            let text = if sealed {
                let Some(text) = crate::app::store::seal(&text) else { continue };
                text
            } else {
                text
            };
            tx.execute("INSERT INTO docs (name, body, saved_at) VALUES (?1, ?2, ?3)", params![name, text, now()])?;
            if from_file {
                moved.push((name, sealed.then_some(text)));
            } else if file.exists() {
                crate::app::store::set_aside_file(&file);
            }
        }
        for name in [AUDIT, AUTOMATION] {
            let Some(rows) = fs::read_to_string(root.join(name)).ok().and_then(|text| serde_json::from_str::<Vec<Value>>(&text).ok())
            else {
                continue;
            };
            let table = if name == AUDIT { "audit_log" } else { "automation_log" };
            if tx.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get::<_, i64>(0))? > 0 {
                continue;
            }
            for row in &rows {
                let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default();
                let at = row.get("createdAt").and_then(Value::as_i64).unwrap_or_default();
                if name == AUDIT {
                    tx.execute(
                        "INSERT INTO audit_log (key, server_id, category, action, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![text("id"), text("serverId"), text("category"), text("action"), text("detail"), at],
                    )?;
                } else {
                    tx.execute(
                        "INSERT INTO automation_log (server_id, action, detail, created_at) VALUES (?1, ?2, ?3, ?4)",
                        params![text("serverId"), text("action"), text("detail"), at],
                    )?;
                }
            }
            moved.push((name, None));
        }
        tx.commit()?;
        if !moved.is_empty() {
            let _ = fs::create_dir_all(&backups);
        }
        for (name, sealed) in moved {
            let file = root.join(name);
            match sealed {
                Some(text) => {
                    if fs::write(kept(name), text).is_ok() {
                        let _ = fs::remove_file(&file);
                    }
                }
                None => {
                    let _ = fs::rename(&file, kept(name));
                }
            }
        }
        Ok(())
    }

    pub fn doc(&self, name: &str) -> rusqlite::Result<Option<String>> {
        self.conn.prepare_cached("SELECT body FROM docs WHERE name = ?1")?.query_row([name], |row| row.get(0)).optional()
    }

    pub fn set_doc(&self, name: &str, body: &str) -> rusqlite::Result<()> {
        self.conn
            .prepare_cached(
                "INSERT INTO docs (name, body, saved_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (name) DO UPDATE SET body = excluded.body, saved_at = excluded.saved_at",
            )?
            .execute(params![name, body, now()])
            .map(|_| ())
    }

    pub fn remove_doc(&self, name: &str) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM docs WHERE name = ?1", [name]).map(|_| ())
    }

    pub fn set_doc_aside(&self, name: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE docs SET name = ?2 WHERE name = ?1", params![name, format!("{name}.broken-{}", now())]).map(|_| ())
    }

    pub fn add_audit(&self, entry: &crate::AuditEntry) -> rusqlite::Result<()> {
        self.conn
            .prepare_cached("INSERT INTO audit_log (key, server_id, category, action, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?
            .execute(params![entry.id, entry.server_id, entry.category, entry.action, entry.detail, entry.created_at as i64])?;
        self.conn.prepare_cached("DELETE FROM audit_log WHERE id <= ?1")?.execute([self.conn.last_insert_rowid() - AUDIT_KEPT])?;
        Ok(())
    }

    pub fn audit(&self, server: &str) -> rusqlite::Result<Vec<crate::AuditEntry>> {
        self.conn
            .prepare_cached(
                "SELECT key, server_id, category, action, detail, created_at FROM audit_log
                 WHERE server_id = ?1 ORDER BY created_at DESC, id LIMIT 100",
            )?
            .query_map([server], |row| {
                Ok(crate::AuditEntry {
                    id: row.get(0)?,
                    server_id: row.get(1)?,
                    category: row.get(2)?,
                    action: row.get(3)?,
                    detail: row.get(4)?,
                    created_at: row.get::<_, i64>(5)? as u64,
                })
            })?
            .collect()
    }

    pub fn add_automation(&self, entry: &crate::AutomationHistoryEntry) -> rusqlite::Result<()> {
        self.conn
            .prepare_cached("INSERT INTO automation_log (server_id, action, detail, created_at) VALUES (?1, ?2, ?3, ?4)")?
            .execute(params![entry.server_id, entry.action, entry.detail, entry.created_at as i64])?;
        self.conn
            .prepare_cached("DELETE FROM automation_log WHERE id <= ?1")?
            .execute([self.conn.last_insert_rowid() - AUTOMATION_KEPT])?;
        Ok(())
    }

    pub fn automation(&self, server: &str) -> rusqlite::Result<Vec<crate::AutomationHistoryEntry>> {
        self.conn
            .prepare_cached(
                "SELECT server_id, action, detail, created_at FROM automation_log WHERE server_id = ?1 ORDER BY created_at DESC, id",
            )?
            .query_map([server], |row| {
                Ok(crate::AutomationHistoryEntry {
                    server_id: row.get(0)?,
                    action: row.get(1)?,
                    detail: row.get(2)?,
                    created_at: row.get::<_, i64>(3)? as u64,
                })
            })?
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("monolab-db-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("backups")).unwrap();
        dir
    }

    fn entry(server: &str, at: u64) -> crate::AuditEntry {
        crate::AuditEntry {
            id: format!("audit-{at}"),
            server_id: server.into(),
            category: "Server".into(),
            action: "Start".into(),
            detail: String::new(),
            created_at: at,
        }
    }

    #[test]
    fn takes_the_old_files_in_once() {
        let dir = folder("import");
        fs::write(dir.join("instances.json"), r#"[{"id":"a"}]"#).unwrap();
        fs::write(dir.join("servers-root.txt"), "D:/servers").unwrap();
        fs::write(dir.join("ssh-secrets.json"), r#"{"host":"hunter2"}"#).unwrap();
        fs::write(
            dir.join("audit-log.json"),
            r#"[{"id":"audit-1","serverId":"a","category":"Server","action":"Start","detail":"x","createdAt":5}]"#,
        )
        .unwrap();
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.doc("instances.json").unwrap().unwrap(), r#"[{"id":"a"}]"#);
        assert_eq!(db.doc("servers-root.txt").unwrap().unwrap(), "D:/servers");
        let secret = db.doc("ssh-secrets.json").unwrap().unwrap();
        assert!(secret.starts_with(crate::app::store::SEALED) && !secret.contains("hunter2"));
        assert!(!fs::read_to_string(dir.join("backups/ssh-secrets.json.bak")).unwrap().contains("hunter2"));
        assert_eq!(db.audit("a").unwrap()[0].detail, "x");
        for name in ["instances.json", "ssh-secrets.json", "audit-log.json", "servers-root.txt"] {
            assert!(!dir.join(name).exists(), "{name} moved");
            assert!(dir.join("backups").join(format!("{name}.bak")).is_file(), "{name} kept");
        }
        db.set_doc("instances.json", "[]").unwrap();
        drop(db);
        fs::write(dir.join("instances.json"), r#"[{"id":"old"}]"#).unwrap();
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.doc("instances.json").unwrap().unwrap(), "[]", "an old file never replaces what was saved later");
        assert_eq!(db.audit("a").unwrap().len(), 1);
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_file_uses_its_backup_and_is_never_empty() {
        let dir = folder("damaged");
        fs::write(dir.join("instances.json"), "[1,").unwrap();
        fs::write(dir.join("backups/instances.json.bak"), "[1]").unwrap();
        fs::write(dir.join("settings.json"), "{\"a\":").unwrap();
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.doc("instances.json").unwrap().unwrap(), "[1]");
        assert_eq!(db.doc("settings.json").unwrap(), None);
        assert!(dir.join("settings.json").is_file(), "left as it is");
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_removed_entry_does_not_come_back() {
        let dir = folder("removed");
        fs::write(dir.join("tasks.json"), "[7]").unwrap();
        let db = Db::open(&dir).unwrap();
        db.remove_doc("tasks.json").unwrap();
        drop(db);
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.doc("tasks.json").unwrap(), None);
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_database_falls_back_to_the_daily_copy() {
        let dir = folder("copy");
        let db = Db::open(&dir).unwrap();
        db.set_doc("tasks.json", "[1]").unwrap();
        drop(db);
        keep_copy(&dir).unwrap();
        fs::write(dir.join(FILE), vec![7_u8; 8192]).unwrap();
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.doc("tasks.json").unwrap().unwrap(), "[1]");
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|one| one.file_name().to_string_lossy().contains(".broken-")));
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn logs_keep_the_newest_rows() {
        let dir = folder("logs");
        let db = Db::open(&dir).unwrap();
        db.conn.execute_batch("PRAGMA synchronous = OFF;").unwrap();
        for at in 0..1_005 {
            db.add_audit(&entry(if at % 2 == 0 { "a" } else { "b" }, at)).unwrap();
        }
        let total: i64 = db.conn.query_row("SELECT count(*) FROM audit_log", [], |row| row.get(0)).unwrap();
        assert_eq!(total, AUDIT_KEPT);
        let list = db.audit("a").unwrap();
        assert_eq!((list.len(), list[0].created_at), (100, 1_004));
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn takes_a_real_folder_in() {
        let dir = PathBuf::from(std::env::var("SE_DATA_COPY").unwrap());
        let before: Vec<(&str, String)> =
            DOCS.iter().filter_map(|name| fs::read_to_string(dir.join(name)).ok().map(|text| (*name, text))).collect();
        let rows = fs::read_to_string(dir.join(AUDIT)).ok().map(|text| serde_json::from_str::<Vec<Value>>(&text).unwrap().len());
        let db = Db::open(&dir).unwrap();
        for (name, text) in &before {
            let saved = db.doc(name).unwrap().unwrap();
            assert!(saved == *text || SECRETS.contains(name), "{name}");
            assert!(!dir.join(name).exists(), "{name}");
        }
        let total: i64 = db.conn.query_row("SELECT count(*) FROM audit_log", [], |row| row.get(0)).unwrap();
        assert_eq!(total as usize, rows.unwrap_or_default());
        println!("{} files, {total} log rows", before.len());
    }
}
