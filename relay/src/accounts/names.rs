use rusqlite::{OptionalExtension, params};

use super::store::Store;
use super::util::DAY;

pub const NAMES_PER_USER: i64 = 3;
pub const NAME_HOLD: u64 = 7 * DAY;
pub const ZONE: &str = "mnlab.cc";

const RESERVED: &[&str] = &[
    "www", "api", "admin", "relay", "mail", "join", "invite", "updates", "status", "proxy", "play", "mc", "auth", "app", "ns", "ftp",
    "smtp", "cdn", "static", "docs", "help", "support", "mnlab", "monolab", "monolink",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Direct,
    Relay,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Direct => "direct",
            Mode::Relay => "relay",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "direct" => Some(Mode::Direct),
            "relay" => Some(Mode::Relay),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct NameStats {
    pub relay: u64,
    pub direct: u64,
    pub held: u64,
    pub users: u64,
    pub days: Vec<u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Name {
    pub name: String,
    pub user: String,
    pub server_id: String,
    pub mode: Mode,
    pub target: String,
    pub created_at: u64,
    pub port: Option<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ports {
    pub low: u16,
    pub high: u16,
}

impl Ports {
    pub fn parse(text: &str) -> Option<Ports> {
        let (low, high) = text.trim().split_once('-')?;
        let (low, high): (u16, u16) = (low.trim().parse().ok()?, high.trim().parse().ok()?);
        (low >= 1024 && low <= high && high - low < 5000).then_some(Ports { low, high })
    }

    pub fn all(self) -> std::ops::RangeInclusive<u16> {
        self.low..=self.high
    }
}

pub fn name_ok(text: &str) -> Result<String, &'static str> {
    let lower = text.trim().trim_end_matches('.').to_ascii_lowercase();
    let name = lower.strip_suffix(".mnlab.cc").unwrap_or(&lower);
    let fits = (3..=20).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if !fits {
        return Err("bad_name");
    }
    if RESERVED.contains(&name) {
        return Err("reserved_name");
    }
    Ok(name.to_string())
}

pub fn host_name(host: &str) -> Option<String> {
    let host = host.split('\0').next().unwrap_or("").trim().trim_end_matches('.').to_ascii_lowercase();
    let name = host.strip_suffix(".mnlab.cc")?;
    name_ok(name).ok()
}

fn name_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Name> {
    Ok(Name {
        name: row.get(0)?,
        user: row.get(1)?,
        server_id: row.get(2)?,
        mode: Mode::parse(&row.get::<_, String>(3)?).ok_or(rusqlite::Error::InvalidQuery)?,
        target: row.get(4)?,
        created_at: row.get::<_, i64>(5)? as u64,
        port: row.get::<_, Option<i64>>(6)?.and_then(|one| u16::try_from(one).ok()),
    })
}

const NAME_COLS: &str = "name, user, server_id, mode, target, created_at, port";

impl Store {
    pub fn claim_name(
        &self,
        user: &str,
        name: &str,
        server_id: &str,
        mode: Mode,
        target: &str,
        now: u64,
    ) -> rusqlite::Result<Result<Name, &'static str>> {
        let mut db = self.db();
        let tx = db.transaction()?;
        let row: Option<(String, Option<i64>, i64)> = tx
            .query_row("SELECT user, released_at, created_at FROM names WHERE name = ?1", params![name], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .optional()?;
        let created_at = match &row {
            Some((owner, None, _)) if owner != user => return Ok(Err("taken")),
            Some((owner, Some(released), _)) if owner != user && now < *released as u64 + NAME_HOLD => return Ok(Err("held")),
            Some((owner, None, created)) if owner == user => *created as u64,
            _ => {
                let count: i64 =
                    tx.query_row("SELECT COUNT(*) FROM names WHERE user = ?1 AND released_at IS NULL", params![user], |row| row.get(0))?;
                if count >= NAMES_PER_USER {
                    return Ok(Err("limit"));
                }
                now
            }
        };
        tx.execute(
            "INSERT INTO names (name, user, server_id, mode, target, created_at, released_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
             ON CONFLICT(name) DO UPDATE SET user = ?2, server_id = ?3, mode = ?4, target = ?5, created_at = ?6, released_at = NULL",
            params![name, user, server_id, mode.as_str(), target, created_at as i64],
        )?;
        let port: Option<i64> = tx.query_row("SELECT port FROM names WHERE name = ?1", params![name], |row| row.get(0))?;
        tx.commit()?;
        Ok(Ok(Name {
            name: name.to_string(),
            user: user.to_string(),
            server_id: server_id.to_string(),
            mode,
            target: target.to_string(),
            created_at,
            port: port.and_then(|one| u16::try_from(one).ok()),
        }))
    }

    pub fn give_port(&self, name: &str, ports: Ports) -> rusqlite::Result<Option<u16>> {
        let db = self.db();
        let had: Option<Option<i64>> =
            db.query_row("SELECT port FROM names WHERE name = ?1 AND released_at IS NULL", params![name], |row| row.get(0)).optional()?;
        let Some(had) = had else { return Ok(None) };
        if let Some(port) = had.and_then(|one| u16::try_from(one).ok()).filter(|one| ports.all().contains(one)) {
            return Ok(Some(port));
        }
        let taken: std::collections::HashSet<i64> = {
            let mut query = db.prepare("SELECT port FROM names WHERE port IS NOT NULL")?;
            let rows = query.query_map([], |row| row.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let Some(free) = ports.all().find(|one| !taken.contains(&i64::from(*one))) else { return Ok(None) };
        db.execute("UPDATE names SET port = ?2 WHERE name = ?1", params![name, i64::from(free)])?;
        Ok(Some(free))
    }

    pub fn name_on_port(&self, port: u16) -> rusqlite::Result<Option<Name>> {
        self.db()
            .query_row(
                &format!("SELECT {NAME_COLS} FROM names WHERE port = ?1 AND released_at IS NULL"),
                params![i64::from(port)],
                name_row,
            )
            .optional()
    }

    pub fn put_back_name(&self, before: Option<&Name>, user: &str, name: &str) -> rusqlite::Result<()> {
        let db = self.db();
        match before {
            Some(old) => db.execute(
                "UPDATE names SET server_id = ?3, mode = ?4, target = ?5 WHERE name = ?1 AND user = ?2",
                params![old.name, old.user, old.server_id, old.mode.as_str(), old.target],
            )?,
            None => db.execute("DELETE FROM names WHERE name = ?1 AND user = ?2", params![name, user])?,
        };
        Ok(())
    }

    pub fn names_of(&self, user: &str) -> rusqlite::Result<Vec<Name>> {
        let db = self.db();
        let mut query =
            db.prepare(&format!("SELECT {NAME_COLS} FROM names WHERE user = ?1 AND released_at IS NULL ORDER BY created_at, name"))?;
        let rows = query.query_map(params![user], name_row)?;
        rows.collect()
    }

    pub fn name(&self, name: &str) -> rusqlite::Result<Option<Name>> {
        self.db()
            .query_row(&format!("SELECT {NAME_COLS} FROM names WHERE name = ?1 AND released_at IS NULL"), params![name], name_row)
            .optional()
    }

    pub fn name_status(&self, name: &str, now: u64) -> rusqlite::Result<Option<&'static str>> {
        let released: Option<Option<i64>> =
            self.db().query_row("SELECT released_at FROM names WHERE name = ?1", params![name], |row| row.get(0)).optional()?;
        Ok(match released {
            Some(None) => Some("taken"),
            Some(Some(at)) if now < at as u64 + NAME_HOLD => Some("held"),
            _ => None,
        })
    }

    pub fn release_name(&self, user: &str, name: &str, now: u64) -> rusqlite::Result<bool> {
        let changed = self.db().execute(
            "UPDATE names SET released_at = ?3, server_id = '', target = '', port = NULL WHERE name = ?1 AND user = ?2 AND released_at IS NULL",
            params![name, user, now as i64],
        )?;
        Ok(changed > 0)
    }

    pub fn add_proxy_bytes(&self, user: &str, day: u64, bytes: u64) -> rusqlite::Result<()> {
        self.db().execute(
            "INSERT INTO proxy_days (user, day, bytes) VALUES (?1, ?2, ?3) ON CONFLICT(user, day) DO UPDATE SET bytes = bytes + ?3",
            params![user, day as i64, bytes as i64],
        )?;
        Ok(())
    }

    pub fn proxy_bytes(&self, user: &str, day: u64) -> rusqlite::Result<u64> {
        let bytes: Option<i64> = self
            .db()
            .query_row("SELECT bytes FROM proxy_days WHERE user = ?1 AND day = ?2", params![user, day as i64], |row| row.get(0))
            .optional()?;
        Ok(bytes.unwrap_or(0) as u64)
    }

    pub fn name_stats(&self, now: u64) -> rusqlite::Result<NameStats> {
        let db = self.db();
        let today = (now / DAY) as i64;
        let (relay, direct, users, held) = db.query_row(
            "SELECT COUNT(*) FILTER (WHERE released_at IS NULL AND mode = 'relay'),
                    COUNT(*) FILTER (WHERE released_at IS NULL AND mode = 'direct'),
                    COUNT(DISTINCT user) FILTER (WHERE released_at IS NULL),
                    COUNT(*) FILTER (WHERE released_at IS NOT NULL AND released_at + ?1 > ?2)
             FROM names",
            params![NAME_HOLD as i64, now as i64],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?)),
        )?;
        let mut days = vec![0u64; 7];
        let mut query = db.prepare("SELECT day, SUM(bytes) FROM proxy_days WHERE day > ?1 AND day <= ?2 GROUP BY day")?;
        let rows = query.query_map(params![today - 7, today], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))?;
        for row in rows {
            let (day, bytes) = row?;
            days[(today - day) as usize] = bytes as u64;
        }
        Ok(NameStats { relay: relay as u64, direct: direct as u64, held: held as u64, users: users as u64, days })
    }

    pub fn proxy_totals(&self, day: u64) -> rusqlite::Result<(u64, u64)> {
        self.db().query_row(
            "SELECT (SELECT COUNT(*) FROM names WHERE released_at IS NULL), COALESCE((SELECT SUM(bytes) FROM proxy_days WHERE day = ?1), 0)",
            params![day as i64],
            |row| Ok((row.get::<_, i64>(0)? as u64, row.get::<_, i64>(1)? as u64)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(tag: &str) -> (Store, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("monolab-names-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (Store::open(&dir.join("a.db")).unwrap(), dir)
    }

    #[test]
    fn rules() {
        assert_eq!(name_ok("ab"), Err("bad_name"));
        assert_eq!(name_ok("-ab"), Err("bad_name"));
        assert_eq!(name_ok("ab-"), Err("bad_name"));
        assert_eq!(name_ok("a_b"), Err("bad_name"));
        assert_eq!(name_ok("Survival."), Ok("survival".into()));
        assert_eq!(name_ok("survival.mnlab.cc"), Ok("survival".into()));
        assert_eq!(name_ok("www"), Err("reserved_name"));
        assert_eq!(name_ok(&"a".repeat(20)), Ok("a".repeat(20)));
        assert_eq!(name_ok(&"a".repeat(21)), Err("bad_name"));
        assert_eq!(host_name("Survival.MNLAB.cc."), Some("survival".into()));
        assert_eq!(host_name("survival.mnlab.cc\0FML3\0"), Some("survival".into()));
        assert_eq!(host_name("survival.example.com"), None);
        assert_eq!(host_name("www.mnlab.cc"), None);
    }

    #[test]
    fn limit_is_three() {
        let (store, dir) = store("limit");
        for name in ["one", "two", "three"] {
            assert!(store.claim_name("u1", name, "s", Mode::Relay, "", 10).unwrap().is_ok());
        }
        assert_eq!(store.claim_name("u1", "four", "s", Mode::Relay, "", 10).unwrap(), Err("limit"));
        let again = store.claim_name("u1", "two", "s2", Mode::Direct, "1.2.3.4:25565", 20).unwrap().unwrap();
        assert_eq!(again.created_at, 10);
        assert_eq!(store.names_of("u1").unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn taken_and_held() {
        let (store, dir) = store("held");
        store.claim_name("u1", "demo", "s", Mode::Relay, "", 100).unwrap().unwrap();
        assert_eq!(store.claim_name("u2", "demo", "s", Mode::Relay, "", 100).unwrap(), Err("taken"));
        assert_eq!(store.name_status("demo", 100).unwrap(), Some("taken"));
        assert!(store.release_name("u1", "demo", 200).unwrap());
        assert!(store.name("demo").unwrap().is_none());
        assert_eq!(store.claim_name("u2", "demo", "s", Mode::Relay, "", 200 + NAME_HOLD - 1).unwrap(), Err("held"));
        assert_eq!(store.name_status("demo", 300).unwrap(), Some("held"));
        assert!(store.claim_name("u1", "demo", "s", Mode::Relay, "", 300).unwrap().is_ok());
        assert!(store.release_name("u1", "demo", 400).unwrap());
        assert!(store.claim_name("u2", "demo", "s", Mode::Relay, "", 400 + NAME_HOLD).unwrap().is_ok());
        assert_eq!(store.name("demo").unwrap().unwrap().user, "u2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn proxy_bytes_add_up() {
        let (store, dir) = store("bytes");
        store.add_proxy_bytes("u1", 5, 100).unwrap();
        store.add_proxy_bytes("u1", 5, 50).unwrap();
        assert_eq!(store.proxy_bytes("u1", 5).unwrap(), 150);
        assert_eq!(store.proxy_bytes("u1", 6).unwrap(), 0);
        store.add_proxy_bytes("u2", 3, 7).unwrap();
        store.add_proxy_bytes("u2", 12, 9).unwrap();
        store.claim_name("u1", "one", "s", Mode::Relay, "", 10).unwrap().unwrap();
        store.claim_name("u1", "two", "s", Mode::Direct, "1.2.3.4:25565", 10).unwrap().unwrap();
        store.claim_name("u2", "three", "s", Mode::Relay, "", 10).unwrap().unwrap();
        store.release_name("u2", "three", 5 * DAY).unwrap();
        let stats = store.name_stats(5 * DAY + 1).unwrap();
        assert_eq!((stats.relay, stats.direct, stats.held, stats.users), (1, 1, 1, 1));
        assert_eq!(stats.days, vec![150, 0, 7, 0, 0, 0, 0]);
        assert_eq!(store.name_stats(5 * DAY + NAME_HOLD).unwrap().held, 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn relay_names_get_their_own_port() {
        let (store, _dir) = store("ports");
        let ports = Ports { low: 30000, high: 30001 };
        store.claim_name("u1", "one", "s", Mode::Relay, "", 10).unwrap().unwrap();
        store.claim_name("u1", "two", "s", Mode::Relay, "", 10).unwrap().unwrap();
        store.claim_name("u2", "three", "s", Mode::Relay, "", 10).unwrap().unwrap();
        assert_eq!(store.give_port("one", ports).unwrap(), Some(30000));
        assert_eq!(store.give_port("one", ports).unwrap(), Some(30000));
        assert_eq!(store.give_port("two", ports).unwrap(), Some(30001));
        assert_eq!(store.give_port("three", ports).unwrap(), None);
        assert_eq!(store.name_on_port(30001).unwrap().map(|one| one.name), Some("two".to_string()));
        let kept = store.claim_name("u1", "one", "s", Mode::Direct, "1.2.3.4:25565", 20).unwrap().unwrap();
        assert_eq!(kept.port, Some(30000));
        assert!(store.release_name("u1", "two", 30).unwrap());
        assert_eq!(store.name_on_port(30001).unwrap(), None);
        assert_eq!(store.give_port("three", ports).unwrap(), Some(30001));
        assert_eq!(Ports::parse("30000-30999"), Some(Ports { low: 30000, high: 30999 }));
        assert_eq!(Ports::parse("80-90"), None);
    }

}
