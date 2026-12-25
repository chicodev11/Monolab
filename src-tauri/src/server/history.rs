use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, OpenFlags, Params, ToSql};
use serde::{Deserialize, Serialize};

use super::block_log::{BlockChange, ItemMove};

pub const FILE: &str = "history.db";
const SEQ_BITS: i64 = 12;
const DAY_MS: i64 = 86_400_000;
const MOST_DAYS: usize = 32;
const MOST_CHUNKS: i64 = 1024;
const ACTIONS: [&str; 6] = ["break", "place", "explode", "burn", "change", "rollback"];

#[derive(Clone, Debug, Serialize)]
pub struct Want {
    pub items: bool,
    pub day: i64,
    pub offset: i64,
    pub player: String,
    pub world: String,
    pub area: Option<[i32; 6]>,
    pub limit: usize,
}

impl Want {
    pub fn new(items: bool, day: &str) -> Self {
        let offset = i64::from(chrono::Local::now().offset().local_minus_utc()) * 1000;
        Self { items, day: day_number(day).unwrap_or(-1), offset, player: String::new(), world: String::new(), area: None, limit: 0 }
    }

    fn table(&self) -> &'static str {
        if self.items {
            "items"
        } else {
            "blocks"
        }
    }

    fn during(&self, day: i64) -> String {
        let from = (day * DAY_MS - self.offset) << SEQ_BITS;
        format!(" WHERE b.id BETWEEN {from} AND {}", from + (DAY_MS << SEQ_BITS) - 1)
    }

    fn inside(&self) -> String {
        let mut out = String::new();
        if !self.player.is_empty() {
            out.push_str(" AND b.who IN (SELECT id FROM people WHERE name = :player)");
        }
        if let Some([x0, y0, z0, x1, y1, z1]) = self.area {
            let (cx0, cx1, cz0, cz1) = (x0 >> 4, x1 >> 4, z0 >> 4, z1 >> 4);
            if (i64::from(cx1) - i64::from(cx0) + 1) * (i64::from(cz1) - i64::from(cz0) + 1) <= MOST_CHUNKS {
                let all: Vec<String> = (cx0..=cx1).flat_map(|x| (cz0..=cz1).map(move |z| chunk(x, z).to_string())).collect();
                let plus = if self.player.is_empty() { "" } else { "+" };
                out.push_str(&format!(" AND {plus}b.chunk IN ({})", all.join(",")));
            }
            out.push_str(&format!(" AND b.x BETWEEN {x0} AND {x1} AND b.y BETWEEN {y0} AND {y1} AND b.z BETWEEN {z0} AND {z1}"));
        }
        if !self.world.is_empty() {
            out.push_str(" AND b.world = (SELECT id FROM worlds WHERE name = :world)");
        }
        out
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Found {
    pub days: Vec<i64>,
    pub day: i64,
    pub people: Vec<String>,
    pub words: Vec<Option<String>>,
    pub rows: Vec<[i64; 11]>,
}

fn chunk(x: i32, z: i32) -> i64 {
    (i64::from(x) & 0x3F_FFFF) << 22 | i64::from(z) & 0x3F_FFFF
}

fn day_number(day: &str) -> Option<i64> {
    let date = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    Some(date.signed_duration_since(chrono::NaiveDate::default()).num_days())
}

fn day_text(day: i64) -> String {
    chrono::Duration::try_days(day)
        .and_then(|days| chrono::NaiveDate::default().checked_add_signed(days))
        .map(|date| date.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

pub fn read(path: &Path, want: &Want) -> Result<Found, String> {
    if !path.is_file() {
        return Ok(Found::default());
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .and_then(|conn| conn.busy_timeout(std::time::Duration::from_secs(5)).map(|()| conn))
        .map_err(|error| format!("Could not open the block log: {error}"))?;
    find(&conn, want).map_err(|error| format!("Could not read the block log: {error}"))
}

pub type Cells = HashMap<(i32, i32), HashMap<[i32; 3], String>>;

pub fn wind_back(out: &mut Cells, (at, spot): (u64, [i32; 3]), (from, to): (String, String), (since, until): (u64, u64)) {
    let region = out.entry((spot[0] >> 9, spot[2] >> 9)).or_default();
    if at > until {
        region.insert(spot, from);
    } else if at > since {
        region.entry(spot).or_insert(to);
    }
}

pub fn cells_at(path: &Path, world: &str, span: (u64, u64)) -> Result<Cells, String> {
    let mut out = Cells::new();
    if !path.is_file() {
        return Ok(out);
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .and_then(|conn| conn.busy_timeout(std::time::Duration::from_secs(5)).map(|()| conn))
        .map_err(|error| format!("Could not open the block log: {error}"))?;
    take_back(&conn, world, span, &mut out).map_err(|error| format!("Could not read the block log: {error}"))?;
    Ok(out)
}

fn take_back(conn: &Connection, world: &str, span: (u64, u64), out: &mut Cells) -> rusqlite::Result<()> {
    let words: HashMap<i64, String> = conn
        .prepare("SELECT id, text FROM texts")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut statement = conn.prepare(
        "SELECT id, x, y, z, was, now FROM blocks WHERE id > ?1 AND world = (SELECT id FROM worlds WHERE name = ?2) ORDER BY id DESC",
    )?;
    let mut rows = statement.query(rusqlite::params![((span.0.min(span.1) as i64 + 1) << SEQ_BITS) - 1, world])?;
    while let Some(row) = rows.next()? {
        let word = |at: usize| -> rusqlite::Result<String> { Ok(words.get(&row.get(at)?).cloned().unwrap_or_default()) };
        let at = (row.get::<_, i64>(0)? >> SEQ_BITS).max(0) as u64;
        wind_back(out, (at, [row.get(1)?, row.get(2)?, row.get(3)?]), (word(4)?, word(5)?), span);
    }
    Ok(())
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dug {
    pub player: String,
    pub natural: u32,
    pub ores: u32,
    pub others: u32,
    pub owner: String,
}

const MOST_DUG: usize = 6000;
const CROPS: [&str; 12] =
    ["wheat", "carrots", "potatoes", "beetroots", "nether_wart", "sugar_cane", "bamboo", "kelp", "cactus", "pumpkin", "melon", "cocoa"];

pub fn dug_since(path: &Path, since: u64) -> Result<Vec<Dug>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .and_then(|conn| conn.busy_timeout(std::time::Duration::from_secs(5)).map(|()| conn))
        .map_err(|error| format!("Could not open the block log: {error}"))?;
    dug(&conn, since).map_err(|error| format!("Could not read the block log: {error}"))
}

fn dug(conn: &Connection, since: u64) -> rusqlite::Result<Vec<Dug>> {
    let mut statement = conn.prepare(&format!(
        "SELECT p.name, p.uuid, t.text, o.act, q.name FROM blocks b JOIN people p ON p.id = b.who JOIN texts t ON t.id = b.was \
         LEFT JOIN blocks o ON o.id = (SELECT max(e.id) FROM blocks e WHERE e.chunk = b.chunk AND e.world = b.world AND e.x = b.x AND e.y = b.y AND e.z = b.z AND e.id < b.id) \
         LEFT JOIN people q ON q.id = o.who WHERE b.id > ?1 AND b.act = 0 ORDER BY b.id DESC LIMIT {MOST_DUG}"
    ))?;
    let mut rows = statement.query([(since as i64) << SEQ_BITS])?;
    let mut all: HashMap<String, (Dug, HashMap<String, u32>)> = HashMap::new();
    while let Some(row) = rows.next()? {
        let (player, uuid, block): (String, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        if uuid.is_empty() {
            continue;
        }
        let block = block.split('[').next().unwrap_or_default().trim_start_matches("minecraft:");
        let placed = row.get::<_, Option<i64>>(3)? == Some(1);
        let owner: Option<String> = row.get(4)?;
        let (one, owners) = all.entry(player.clone()).or_insert_with(|| (Dug { player: player.clone(), ..Dug::default() }, HashMap::new()));
        if !placed {
            one.natural += 1;
            one.ores += u32::from(matches!(block, "diamond_ore" | "deepslate_diamond_ore" | "ancient_debris"));
        } else if let Some(owner) = owner.filter(|owner| *owner != player && !CROPS.contains(&block)) {
            one.others += 1;
            *owners.entry(owner).or_default() += 1;
        }
    }
    Ok(all
        .into_values()
        .map(|(mut one, owners)| {
            one.owner = owners.into_iter().max_by_key(|(_, count)| *count).map(|(name, _)| name).unwrap_or_default();
            one
        })
        .collect())
}

fn names<P: Params>(conn: &Connection, sql: &str, params: P) -> rusqlite::Result<Vec<String>> {
    conn.prepare(sql)?.query_map(params, |row| row.get(0))?.collect()
}

fn find(conn: &Connection, want: &Want) -> rusqlite::Result<Found> {
    let table = want.table();
    let (first, last): (Option<i64>, Option<i64>) =
        conn.query_row(&format!("SELECT (SELECT min(id) FROM {table}), (SELECT max(id) FROM {table})"), [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
    let (Some(first), Some(last)) = (first, last) else { return Ok(Found::default()) };
    let day_of = |id: i64| ((id >> SEQ_BITS) + want.offset).div_euclid(DAY_MS);
    let mut found = Found::default();
    for day in (day_of(first)..=day_of(last)).rev() {
        if found.days.len() >= MOST_DAYS {
            break;
        }
        if conn.prepare(&format!("SELECT 1 FROM {table} b{} LIMIT 1", want.during(day)))?.exists([])? {
            found.days.push(day);
        }
    }
    found.day = found.days.iter().copied().find(|day| *day == want.day).or(found.days.first().copied()).unwrap_or_default();
    let during = want.during(found.day);
    found.people =
        names(conn, &format!("SELECT DISTINCT p.name FROM people p WHERE EXISTS (SELECT 1 FROM {table} b{during} AND b.who = p.id)"), [])?;
    let sql = format!(
        "SELECT b.id, p.name, p.uuid, w.name, b.x, b.y, b.z, b.act, a.text, c.text, {} FROM {table} b LEFT JOIN people p ON p.id = b.who LEFT JOIN worlds w ON w.id = b.world LEFT JOIN texts a ON a.id = b.was LEFT JOIN texts c ON c.id = b.now{during}{} ORDER BY b.id DESC LIMIT {}",
        if want.items { "b.amount" } else { "0" },
        want.inside(),
        want.limit.saturating_add(1)
    );
    let mut params: Vec<(&str, &dyn ToSql)> = Vec::new();
    if !want.player.is_empty() {
        params.push((":player", &want.player));
    }
    if !want.world.is_empty() {
        params.push((":world", &want.world));
    }
    let mut known: HashMap<Option<String>, i64> = HashMap::new();
    let mut statement = conn.prepare(&sql)?;
    let mut rows = statement.query(params.as_slice())?;
    while let Some(row) = rows.next()? {
        let mut one = [0_i64; 11];
        for (at, spot) in one.iter_mut().enumerate() {
            *spot = match at {
                0 => row.get::<_, i64>(0)? >> SEQ_BITS,
                1 | 2 | 3 | 8 | 9 => {
                    let word: Option<String> = row.get(at)?;
                    match known.get(&word) {
                        Some(index) => *index,
                        None => {
                            let index = found.words.len() as i64;
                            found.words.push(word.clone());
                            known.insert(word, index);
                            index
                        }
                    }
                }
                _ => row.get(at)?,
            };
        }
        found.rows.push(one);
    }
    Ok(found)
}

impl Found {
    fn word(&self, at: i64) -> String {
        usize::try_from(at).ok().and_then(|at| self.words.get(at)).cloned().flatten().unwrap_or_default()
    }

    pub fn day_names(&self) -> (Vec<String>, String, Vec<String>) {
        let mut people = self.people.clone();
        people.sort_by_key(|one| one.to_lowercase());
        people.dedup();
        let day = if self.days.is_empty() { String::new() } else { day_text(self.day) };
        (self.days.iter().copied().map(day_text).collect(), day, people)
    }

    pub fn blocks(&self) -> Vec<BlockChange> {
        self.rows
            .iter()
            .map(|row| BlockChange {
                at: row[0].max(0) as u64,
                player: self.word(row[1]),
                uuid: self.word(row[2]),
                world: self.word(row[3]),
                x: row[4] as i32,
                y: row[5] as i32,
                z: row[6] as i32,
                action: usize::try_from(row[7]).ok().and_then(|at| ACTIONS.get(at)).copied().unwrap_or("change").to_string(),
                from: self.word(row[8]),
                to: self.word(row[9]),
            })
            .collect()
    }

    pub fn items(&self) -> Vec<ItemMove> {
        self.rows
            .iter()
            .map(|row| ItemMove {
                at: row[0].max(0) as u64,
                player: self.word(row[1]),
                world: self.word(row[3]),
                x: row[4] as i32,
                y: row[5] as i32,
                z: row[6] as i32,
                taken: row[7] == 1,
                item: self.word(row[8]),
                container: self.word(row[9]),
                count: u32::try_from(row[10]).unwrap_or_default(),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AT: i64 = 1_700_000_000_000;

    fn filled() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../addon/paper/resources/history.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO worlds VALUES (1, 'minecraft:overworld'), (2, 'minecraft:the_nether');
             INSERT INTO people VALUES (1, 'Alex', 'a'), (2, 'Steve', 's');
             INSERT INTO texts VALUES (1, 'minecraft:air'), (2, 'minecraft:stone'), (3, 'minecraft:chest');
             INSERT INTO stacks VALUES (1, x'00');",
        )
        .unwrap();
        let add = |table: &str, id: i64, world: i64, who: i64, x: i32, rest: &str| {
            conn.execute(&format!("INSERT INTO {table} VALUES ({id}, {world}, {}, {who}, {x}, 64, -3, {rest})", chunk(x >> 4, -1)), [])
                .unwrap();
        };
        add("blocks", AT << SEQ_BITS, 1, 1, -20, "0, 2, 1, NULL");
        add("blocks", (AT << SEQ_BITS) + 1, 1, 2, 5, "1, 1, 2, NULL");
        add("blocks", (AT + 3 * DAY_MS) << SEQ_BITS, 2, 2, 5, "2, 2, 1, NULL");
        add("items", AT << SEQ_BITS, 1, 1, 5, "1, 5, 2, 3, 1");
        conn
    }

    fn want() -> Want {
        Want { items: false, day: -1, offset: 0, player: String::new(), world: String::new(), area: None, limit: 100 }
    }

    #[test]
    fn winds_blocks_back_to_a_moment() {
        let conn = filled();
        conn.execute_batch(&format!("INSERT INTO blocks VALUES ({}, 1, 0, 1, 5, 64, -3, 0, 2, 3, NULL);", (AT + 1000) << SEQ_BITS))
            .unwrap();
        let at = AT as u64;
        let state = |span: (u64, u64), x: i32| {
            let mut out = Cells::new();
            take_back(&conn, "minecraft:overworld", span, &mut out).unwrap();
            out.get(&(x >> 9, -1)).and_then(|all| all.get(&[x, 64, -3])).cloned()
        };
        assert_eq!(state((at - 1, at - 1), 5).as_deref(), Some("minecraft:air"));
        assert_eq!(state((at - 1, at + 10), 5).as_deref(), Some("minecraft:stone"));
        assert_eq!(state((at - 1, at + 1000), 5).as_deref(), Some("minecraft:chest"));
        assert_eq!(state((at + 2000, at + 2000), 5), None);
        assert_eq!(state((at - 1, at - 1), -20).as_deref(), Some("minecraft:stone"));
    }

    #[test]
    fn counts_ores_and_blocks_someone_else_placed() {
        let conn = filled();
        conn.execute_batch("INSERT INTO texts VALUES (4, 'minecraft:deepslate_diamond_ore[lit=false]');").unwrap();
        let mut add = |at: i64, who: i64, x: i32, act: i64, was: i64, now: i64| {
            conn.execute(
                &format!(
                    "INSERT INTO blocks VALUES ({}, 1, {}, {who}, {x}, 64, -3, {act}, {was}, {now}, NULL)",
                    (AT + at) << SEQ_BITS,
                    chunk(x >> 4, -1)
                ),
                [],
            )
            .unwrap();
        };
        add(1000, 2, 100, 1, 1, 2);
        add(1001, 1, 101, 1, 1, 4);
        add(2000, 1, 100, 0, 2, 1);
        add(2001, 1, 101, 0, 4, 1);
        add(2002, 1, 102, 0, 4, 1);
        let found = dug(&conn, AT as u64 + 1500).unwrap();
        assert_eq!(found, [Dug { player: "Alex".into(), natural: 1, ores: 1, others: 1, owner: "Steve".into() }]);
    }

    #[test]
    fn opens_the_newest_day_and_lists_only_days_with_changes() {
        let conn = filled();
        let found = find(&conn, &want()).unwrap();
        let (days, day, people) = found.day_names();
        assert_eq!(days, ["2023-11-17", "2023-11-14"]);
        assert_eq!((day.as_str(), people.len(), found.blocks()[0].action.as_str()), ("2023-11-17", 1, "explode"));
        let older = find(&conn, &Want { day: day_number("2023-11-14").unwrap(), ..want() }).unwrap();
        assert_eq!(older.blocks().iter().map(|one| one.player.as_str()).collect::<Vec<_>>(), ["Steve", "Alex"]);
        assert_eq!(older.day_names().2, ["Alex", "Steve"]);
    }

    #[test]
    fn filters_by_person_world_and_area() {
        let conn = filled();
        let day = day_number("2023-11-14").unwrap();
        let near = find(&conn, &Want { day, area: Some([-24, 0, -8, -17, 100, 0]), ..want() }).unwrap();
        assert_eq!((near.rows.len(), near.blocks()[0].x), (1, -20));
        let both = Want { day, player: "alex".into(), area: Some([-24, 0, -8, 8, 100, 0]), ..want() };
        assert_eq!(find(&conn, &both).unwrap().blocks()[0].from, "minecraft:stone");
        assert!(find(&conn, &Want { day, world: "minecraft:the_nether".into(), ..want() }).unwrap().rows.is_empty());
    }

    #[test]
    fn reads_items() {
        let found = find(&filled(), &Want { items: true, ..want() }).unwrap();
        let one = &found.items()[0];
        assert!(one.taken && one.count == 5 && one.item == "minecraft:stone" && one.container == "minecraft:chest");
    }

    #[test]
    fn searches_through_an_index() {
        let conn = filled();
        let plan = |want: &Want, values: &[(&str, &dyn ToSql)]| -> String {
            let sql = format!("EXPLAIN QUERY PLAN SELECT b.id FROM blocks b{}{} ORDER BY b.id DESC", want.during(1), want.inside());
            conn.prepare(&sql)
                .unwrap()
                .query_map(values, |row| row.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
                .join("|")
        };
        assert!(plan(&Want { area: Some([0, 0, 0, 8, 9, 8]), ..want() }, &[]).contains("blocks_chunk (chunk=? AND rowid>? AND rowid<?)"));
        assert!(
            plan(&Want { player: "Alex".into(), ..want() }, &[(":player", &"Alex")]).contains("blocks_who (who=? AND rowid>? AND rowid<?)")
        );
        assert!(plan(&want(), &[]).contains("PRIMARY KEY (rowid>? AND rowid<?)"));
    }

    #[test]
    fn an_answer_from_the_add_on_reads_the_same() {
        let text = r#"{"nonce":1,"days":[19675],"day":19675,"people":["Alex"],"words":["Alex","a","minecraft:overworld","minecraft:stone","minecraft:air"],"rows":[[1700000000000,0,1,2,5,64,-3,0,3,4,0]]}"#;
        let found: Found = serde_json::from_str(text).unwrap();
        assert_eq!(found.blocks()[0].to, "minecraft:air");
        assert_eq!(found.day_names().1, "2023-11-14");
    }
}
