use rusqlite::{OptionalExtension, params};

use crate::accounts::store::Store;

pub const LINKS_PER_USER: i64 = 20;

#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub channel: String,
    pub guild: String,
    pub user: String,
    pub device: String,
    pub server_id: String,
    pub name: String,
    pub lang: String,
    pub anyone_start: bool,
    pub created_at: u64,
}

const COLS: &str = "channel, guild, user, device, server_id, name, lang, anyone_start, created_at";

pub const TABLE: &str = "CREATE TABLE IF NOT EXISTS discord_links (
    channel TEXT PRIMARY KEY,
    guild TEXT NOT NULL,
    user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device TEXT NOT NULL,
    server_id TEXT NOT NULL,
    name TEXT NOT NULL,
    lang TEXT NOT NULL,
    anyone_start INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE (device, server_id)
);";

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Link> {
    Ok(Link {
        channel: row.get(0)?,
        guild: row.get(1)?,
        user: row.get(2)?,
        device: row.get(3)?,
        server_id: row.get(4)?,
        name: row.get(5)?,
        lang: row.get(6)?,
        anyone_start: row.get(7)?,
        created_at: row.get::<_, i64>(8)? as u64,
    })
}

impl Store {
    pub fn add_link(&self, link: &Link) -> rusqlite::Result<Result<(), &'static str>> {
        let mut db = self.db();
        let tx = db.transaction()?;
        let held: Option<(String, String)> = tx
            .query_row("SELECT device, server_id FROM discord_links WHERE channel = ?1", params![link.channel], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        if held.is_some_and(|(device, server)| device != link.device || server != link.server_id) {
            return Ok(Err("channel_taken"));
        }
        tx.execute("DELETE FROM discord_links WHERE device = ?1 AND server_id = ?2", params![link.device, link.server_id])?;
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM discord_links WHERE user = ?1", params![link.user], |row| row.get(0))?;
        if count >= LINKS_PER_USER {
            return Ok(Err("too_many"));
        }
        tx.execute(
            &format!("INSERT INTO discord_links ({COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"),
            params![
                link.channel,
                link.guild,
                link.user,
                link.device,
                link.server_id,
                link.name,
                link.lang,
                link.anyone_start,
                link.created_at as i64
            ],
        )?;
        tx.commit()?;
        Ok(Ok(()))
    }

    pub fn link_in(&self, channel: &str) -> rusqlite::Result<Option<Link>> {
        self.db().query_row(&format!("SELECT {COLS} FROM discord_links WHERE channel = ?1"), params![channel], row).optional()
    }

    pub fn link_of(&self, device: &str, server_id: &str) -> rusqlite::Result<Option<Link>> {
        self.db()
            .query_row(&format!("SELECT {COLS} FROM discord_links WHERE device = ?1 AND server_id = ?2"), params![device, server_id], row)
            .optional()
    }

    pub fn links_of(&self, user: &str) -> rusqlite::Result<Vec<Link>> {
        let db = self.db();
        let mut query = db.prepare(&format!("SELECT {COLS} FROM discord_links WHERE user = ?1 ORDER BY created_at"))?;
        query.query_map(params![user], row)?.collect()
    }

    pub fn links_in_guild(&self, guild: &str) -> rusqlite::Result<Vec<Link>> {
        let db = self.db();
        let mut query = db.prepare(&format!("SELECT {COLS} FROM discord_links WHERE guild = ?1"))?;
        query.query_map(params![guild], row)?.collect()
    }

    pub fn set_link_start(&self, user: &str, channel: &str, anyone: bool) -> rusqlite::Result<bool> {
        Ok(self
            .db()
            .execute("UPDATE discord_links SET anyone_start = ?3 WHERE channel = ?1 AND user = ?2", params![channel, user, anyone])?
            > 0)
    }

    pub fn drop_link(&self, channel: &str) -> rusqlite::Result<bool> {
        Ok(self.db().execute("DELETE FROM discord_links WHERE channel = ?1", params![channel])? > 0)
    }
}
