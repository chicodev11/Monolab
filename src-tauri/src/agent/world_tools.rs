use std::collections::BTreeMap;

use chrono::{Local, NaiveTime, TimeZone};
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::server::block_log::{BlockChange, Search};

const MOST_SEEN: i32 = 128;
const FABRIC_WATER: f64 = 810.0;
const FORGE_WATER: f64 = 10.0;
const VIEWS: [&str; 7] = ["all", "top", "north", "east", "south", "west", "corner"];
const DEFAULT_RADIUS: i64 = 32;
const DEFAULT_ROWS: u64 = 40;
const MOST_ROWS: u64 = 200;

fn word<'a>(args: &'a Value, name: &str) -> &'a str {
    args.get(name).and_then(Value::as_str).map(str::trim).unwrap_or_default()
}

fn whole(args: &Value, name: &str) -> Option<i64> {
    let value = args.get(name)?;
    value.as_i64().or_else(|| value.as_f64().map(|one| one.floor() as i64)).or_else(|| value.as_str()?.trim().parse().ok())
}

fn rows(args: &Value) -> usize {
    args.get("limit").and_then(Value::as_u64).unwrap_or(DEFAULT_ROWS).clamp(1, MOST_ROWS) as usize
}

pub fn world_id(name: &str) -> String {
    match name.trim() {
        "" => String::new(),
        "overworld" | "world" => "minecraft:overworld".into(),
        "nether" | "the_nether" | "world_nether" => "minecraft:the_nether".into(),
        "end" | "the_end" | "world_the_end" => "minecraft:the_end".into(),
        other if other.contains(':') => other.into(),
        other => format!("minecraft:{other}"),
    }
}

fn clock(args: &Value, name: &str) -> Result<Option<NaiveTime>, String> {
    let text = word(args, name);
    if text.is_empty() {
        return Ok(None);
    }
    NaiveTime::parse_from_str(text, "%H:%M").map(Some).map_err(|_| format!("`{name}` must look like 21:30."))
}

fn time_of(millis: u64) -> Option<NaiveTime> {
    Local.timestamp_millis_opt(i64::try_from(millis).ok()?).single().map(|one| one.time())
}

fn date_text(seconds: u64) -> String {
    i64::try_from(seconds)
        .ok()
        .filter(|one| *one > 0)
        .and_then(|one| Local.timestamp_opt(one, 0).single())
        .map(|one| one.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "unknown".into())
}

const MOST_FOUND: usize = 50_000;

fn short(block: &str) -> &str {
    let name = block.split('[').next().unwrap_or(block);
    name.strip_prefix("minecraft:").unwrap_or(name)
}

fn touched(one: &BlockChange) -> &str {
    short(if one.to == "minecraft:air" { &one.from } else { &one.to })
}

fn verb(action: &str) -> &str {
    match action {
        "break" => "broke",
        "place" => "placed",
        "explode" => "blew up",
        "burn" => "burned",
        "rollback" => "rolled back",
        _ => "changed",
    }
}

fn totals(found: &[BlockChange]) -> Vec<String> {
    let mut people: BTreeMap<(&str, &str), BTreeMap<&str, usize>> = BTreeMap::new();
    for one in found {
        *people.entry((&one.player, &one.action)).or_default().entry(touched(one)).or_default() += 1;
    }
    let mut lines: Vec<(usize, String)> = people
        .into_iter()
        .map(|((player, action), blocks)| {
            let count: usize = blocks.values().sum();
            let mut blocks: Vec<(&str, usize)> = blocks.into_iter().collect();
            blocks.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let most: Vec<String> = blocks.iter().take(6).map(|(name, count)| format!("{name} x{count}")).collect();
            let rest = if blocks.len() > 6 { format!(", {} more kinds", blocks.len() - 6) } else { String::new() };
            let player = if player.is_empty() { "(no player)" } else { player };
            (count, format!("{player} {} {count}: {}{rest}", verb(action), most.join(", ")))
        })
        .collect();
    lines.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    lines.into_iter().take(30).map(|(_, line)| line).collect()
}

pub fn link_note(server: &str) -> String {
    format!("To let the user open a place on the map, write a Markdown link like [the spot](map:{server}/WORLD/X/Y/Z), with WORLD as printed here and whole numbers.")
}

fn block_text(days: &[String], day: &str, found: &[BlockChange], most: usize) -> String {
    let kept = days.iter().take(14).map(String::as_str).collect::<Vec<_>>().join(", ");
    if found.is_empty() {
        return format!("Nothing matches in the block log of {day}. Days kept: {kept}.");
    }
    let lines: Vec<String> = found
        .iter()
        .take(most)
        .map(|one| {
            let at = time_of(one.at).map(|time| time.format("%H:%M:%S").to_string()).unwrap_or_default();
            let did = verb(&one.action);
            format!("{at} {} {did} {} at {} {} {} in {}", one.player, touched(one), one.x, one.y, one.z, one.world)
        })
        .collect();
    let cut = if found.len() > most { format!(" (newest {most} of {})", found.len()) } else { String::new() };
    format!(
        "Block log of {day}, {} matching changes. Days kept: {kept}. Times are this computer's local time.\n\nTotals:\n{}\n\nChanges, newest first{cut}:\n{}",
        found.len(),
        totals(found).join("\n"),
        lines.join("\n")
    )
}

pub fn block_history(app: &AppHandle, id: &str, args: &Value) -> Result<String, String> {
    let instance = crate::instance_by_id(app, id)?;
    if !crate::block_log_supported(&instance) {
        return Err(format!(
            "The block log works on Paper, Purpur, Leaf, Folia, Fabric and NeoForge servers. This one is {}.",
            instance.core
        ));
    }
    let near = match (whole(args, "x"), whole(args, "z")) {
        (Some(x), Some(z)) => {
            let radius = whole(args, "radius").unwrap_or(DEFAULT_RADIUS).clamp(0, 10_000);
            let small = |one: i64| i32::try_from(one).map_err(|_| "x and z are outside the world.".to_string());
            Some((small(x)?, small(z)?, small(radius)?))
        }
        (None, None) => None,
        _ => return Err("Give both x and z, or neither.".into()),
    };
    let action = word(args, "action");
    if !matches!(action, "" | "break" | "place" | "explode" | "burn" | "change" | "rollback") {
        return Err("`action` must be break, place, explode, burn, change or rollback.".into());
    }
    let (from, to) = (clock(args, "from")?, clock(args, "to")?);
    let wanted = Search {
        player: word(args, "player").to_string(),
        world: world_id(word(args, "world")),
        action: action.to_string(),
        block: word(args, "block").trim_start_matches("minecraft:").to_string(),
        near,
    };
    let asked = word(args, "day");
    let mut want = crate::server::history::Want::new(false, asked);
    want.player = wanted.player.clone();
    want.world = wanted.world.clone();
    want.area = wanted.near.map(|(x, z, radius)| {
        [x.saturating_sub(radius), i32::MIN, z.saturating_sub(radius), x.saturating_add(radius), i32::MAX, z.saturating_add(radius)]
    });
    want.limit = MOST_FOUND;
    let read = tauri::async_runtime::block_on(crate::server::commands::read_history(app, &instance, &want))?;
    let (days, day, _) = read.day_names();
    if day.is_empty() {
        return Ok("The block log is empty. It is written by the Monolab add-on (monolab_addon) while the server runs, so changes from before it was installed can't be found.".into());
    }
    if !asked.is_empty() && asked != day {
        return Ok(format!("No block log was kept for {asked}. Days kept: {}.", days.join(", ")));
    }
    let mut found: Vec<BlockChange> = read.blocks().into_iter().filter(|one| wanted.takes(one)).collect();
    if from.is_some() || to.is_some() {
        found.retain(|one| time_of(one.at).is_some_and(|at| from.is_none_or(|from| at >= from) && to.is_none_or(|to| at <= to)));
    }
    let out = block_text(&days, &day, &found, rows(args));
    Ok(if found.is_empty() { out } else { format!("{out}\n\n{}", link_note(id)) })
}

fn corners(args: &Value, most: i32) -> Result<crate::world::blockview::Bounds, String> {
    let spot = |name: &str| -> Result<i32, String> {
        let value = whole(args, name).ok_or_else(|| format!("`{name}` is required."))?;
        i32::try_from(value).ok().filter(|one| one.abs() <= 30_000_000).ok_or_else(|| format!("`{name}` is outside the world."))
    };
    let bounds = crate::world::blockview::Bounds::fit(spot("x1")?, spot("y1")?, spot("z1")?, spot("x2")?, spot("y2")?, spot("z2")?);
    let (x, y, z) = (bounds.width(), bounds.height(), bounds.depth());
    if x > most || y > most || z > most {
        return Err(format!("That area is at least {x} x {y} x {z} blocks. Read at most {most} blocks per side; split it into parts."));
    }
    Ok(bounds)
}

fn world_of(args: &Value) -> String {
    let asked = world_id(word(args, "world"));
    if asked.is_empty() {
        "minecraft:overworld".to_string()
    } else {
        asked
    }
}

fn save_state(app: &AppHandle, id: &str) -> &'static str {
    if crate::is_running(&tauri::Manager::state::<crate::AppState>(app), id) {
        "The server is running and this is its last save, so changes of the last few minutes can be missing. The console command `save-all flush` saves now."
    } else {
        "The server is off, so this is the current world."
    }
}

pub fn view_structure(app: &AppHandle, id: &str, args: &Value) -> Result<Value, String> {
    use crate::agent::{block_proposals, structure_shots};
    let bounds = corners(args, MOST_SEEN)?;
    let world = world_of(args);
    let view = word(args, "view").to_ascii_lowercase();
    let view = if view.is_empty() { "all".to_string() } else { view };
    if !VIEWS.contains(&view.as_str()) {
        return Err(format!("`view` must be one of {}.", VIEWS.join(", ")));
    }
    let changes = word(args, "changes");
    let edits = if changes.is_empty() { Vec::new() } else { block_proposals::parse(changes)? };
    let planned = !edits.is_empty();
    crate::world::keep::forget(id);
    let area = [bounds.x0, bounds.y0, bounds.z0, bounds.x1, bounds.y1, bounds.z1];
    let shot = structure_shots::take(
        app,
        structure_shots::ShotAsk { id: String::new(), server: id.to_string(), world: world.clone(), area, view, edits },
    )?;
    let mut text = format!(
        "{} {} {} to {} {} {} in {world}. {} Numbers on the edges are block coordinates. Blocks outside the area are left out; entities and moving contraptions are not drawn.",
        area[0], area[1], area[2], area[3], area[4], area[5], save_state(app, id)
    );
    if planned {
        text.push_str(" Your changes are drawn in, but nothing is placed: use propose_blocks for that. Fences, walls and panes only join by themselves once placed.");
    }
    if shot.missing {
        text.push_str(" Part of the area was never generated.");
    }
    if shot.plain {
        text.push_str(" Some mod textures were still loading, so those blocks are plain colours. Ask again in a minute.");
    }
    Ok(serde_json::json!({ "image": shot.image, "text": text }))
}

pub fn check_create(app: &AppHandle, id: &str, args: &Value) -> Result<String, String> {
    let instance = crate::instance_by_id(app, id)?;
    let bounds = corners(args, MOST_SEEN)?;
    let world = world_of(args);
    crate::world::keep::forget(id);
    let regions = tauri::async_runtime::block_on(crate::server::commands::area_regions(app, &instance, bounds, &world, ""))?;
    let per_level = if instance.core.eq_ignore_ascii_case("Fabric") { FABRIC_WATER } else { FORGE_WATER };
    Ok(format!(
        "{} {} {} to {} {} {} in {world}. {}\n{}",
        bounds.x0,
        bounds.y0,
        bounds.z0,
        bounds.x1,
        bounds.y1,
        bounds.z1,
        save_state(app, id),
        crate::world::structure::Structure::read(bounds, &regions).check_create(per_level)
    ))
}

pub fn read_map(app: &AppHandle, id: &str, args: &Value) -> Result<String, String> {
    let instance = crate::instance_by_id(app, id)?;
    let world = world_of(args);
    let number = |key: &str| args.get(key).and_then(Value::as_i64).and_then(|one| i32::try_from(one).ok());
    let (x, z) = (number("x").unwrap_or(0).clamp(-30_000_000, 30_000_000), number("z").unwrap_or(0).clamp(-30_000_000, 30_000_000));
    let radius = number("radius").unwrap_or(128).clamp(16, 512);
    crate::world::keep::forget(id);
    let text = tauri::async_runtime::block_on(crate::world::pieces::overview(app, &instance, &world, x, z, radius))?;
    Ok(format!("{radius} blocks around x {x}, z {z} in {world}. {}\n{text}", save_state(app, id)))
}

pub fn read_structure(app: &AppHandle, id: &str, args: &Value) -> Result<String, String> {
    use crate::world::structure::{Structure, MOST_SIDE};
    let instance = crate::instance_by_id(app, id)?;
    let bounds = corners(args, MOST_SIDE)?;
    let world = world_of(args);
    let layers = args.get("layers").and_then(Value::as_bool).unwrap_or(true);
    let around = crate::world::things::ThingArea {
        world: world.clone(),
        x0: bounds.x0,
        z0: bounds.z0,
        x1: bounds.x1,
        z1: bounds.z1,
        past: String::new(),
    };
    let (regions, things) = tauri::async_runtime::block_on(async {
        crate::world::keep::forget(id);
        let regions = crate::server::commands::area_regions(app, &instance, bounds, &world, "").await;
        (regions, crate::world::things::saved_things(app.clone(), id.to_string(), around).await.unwrap_or_default())
    });
    let body = Structure::read(bounds, &regions?).text(&word(args, "match").to_ascii_lowercase(), layers);
    let mut kinds: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for one in things {
        let (x, y, z) = (one.x.floor() as i32, one.y.floor() as i32, one.z.floor() as i32);
        if x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1 && z >= bounds.z0 && z <= bounds.z1 {
            kinds.entry(one.kind).or_default().push(format!("{x} {y} {z}"));
        }
    }
    let mut entities = String::new();
    if !kinds.is_empty() {
        let rows: Vec<String> = kinds.iter().take(40).map(|(kind, at)| format!("{kind} x{} (first at {})", at.len(), at[0])).collect();
        entities = format!("\nEntities: {}\n", rows.join(", "));
        if kinds.keys().any(|one| one.contains("contraption")) {
            entities.push_str("Blocks that move as a contraption are part of that entity, so their places look empty.\n");
        }
    }
    let state = save_state(app, id);
    Ok(format!(
        "{} {} {} to {} {} {} in {world}. {state}\n{body}{entities}",
        bounds.x0, bounds.y0, bounds.z0, bounds.x1, bounds.y1, bounds.z1
    ))
}

fn text_of<'a>(one: &'a Value, key: &str) -> &'a str {
    one.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn place_of(one: &Value) -> String {
    let number = |key: &str| one.get(key).and_then(Value::as_f64).unwrap_or_default().floor() as i64;
    format!("{} {} {} in {}", number("x"), number("y"), number("z"), world_id(text_of(one, "dimension")))
}

fn seconds_of(one: &Value, key: &str) -> u64 {
    one.get(key).and_then(Value::as_u64).unwrap_or_default()
}

pub fn deaths_text(deaths: &Value, spots: &Value, player: &str, most: usize) -> String {
    let mine = |name: &str| player.is_empty() || name.eq_ignore_ascii_case(player);
    let recorded: Vec<&Value> = deaths.as_array().into_iter().flatten().filter(|one| mine(text_of(one, "player"))).collect();
    if !recorded.is_empty() {
        let lines: Vec<String> = recorded
            .iter()
            .take(most)
            .map(|one| {
                let why = if text_of(one, "text").is_empty() { text_of(one, "player") } else { text_of(one, "text") };
                format!("{} {why} at {}", date_text(seconds_of(one, "at")), place_of(one))
            })
            .collect();
        return format!("Deaths, newest first (at most 20 kept per player):\n{}", lines.join("\n"));
    }
    let last: Vec<String> = spots
        .as_array()
        .into_iter()
        .flatten()
        .filter(|one| mine(text_of(one, "name")))
        .filter_map(|one| {
            Some(format!("{} last died at {}", text_of(one, "name"), place_of(one.get("lastDeath").filter(|at| at.is_object())?)))
        })
        .take(most)
        .collect();
    if last.is_empty() {
        return "No deaths are recorded.".into();
    }
    format!("The add-on has no death log here, so these are the last deaths in the player files (no time or cause):\n{}", last.join("\n"))
}

pub fn spots_text(spots: &Value, player: &str) -> String {
    let lines: Vec<String> = spots
        .as_array()
        .into_iter()
        .flatten()
        .filter(|one| player.is_empty() || text_of(one, "name").eq_ignore_ascii_case(player))
        .take(100)
        .map(|one| format!("{} at {}, saved {}", text_of(one, "name"), place_of(one), date_text(seconds_of(one, "savedAt"))))
        .collect();
    if lines.is_empty() {
        return "No saved player positions.".into();
    }
    format!(
        "Positions from the player files. Someone online may have moved since the save; server_status shows who is online.\n{}",
        lines.join("\n")
    )
}

pub fn worlds_text(worlds: &Value, marks: &Value, spawn: Option<[i64; 3]>) -> String {
    let mut out: Vec<String> = worlds
        .as_array()
        .into_iter()
        .flatten()
        .map(|one| {
            let size = one.get("sizeMib").and_then(Value::as_f64).unwrap_or_default();
            let realm = text_of(one, "realm").replacen('.', ":", 1);
            format!("{} ({}), {size:.0} MiB, changed {}", text_of(one, "name"), world_id(&realm), date_text(seconds_of(one, "modifiedAt")))
        })
        .collect();
    if out.is_empty() {
        return "No worlds yet. Start the server once to create one.".into();
    }
    if let Some([x, y, z]) = spawn {
        out.push(format!("\nWorld spawn: {x} {y} {z} in minecraft:overworld"));
    }
    let marks: Vec<String> = marks
        .as_array()
        .into_iter()
        .flatten()
        .map(|one| {
            let note = text_of(one, "note");
            format!("{} at {}{}", text_of(one, "name"), place_of(one), if note.is_empty() { String::new() } else { format!(" ({note})") })
        })
        .collect();
    if !marks.is_empty() {
        out.push(format!("\nThe user's map bookmarks:\n{}", marks.join("\n")));
    }
    out.join("\n")
}

fn hours(seconds: f64) -> String {
    format!("{:.1} h", seconds / 3600.0)
}

pub fn player_stats(app: &AppHandle, id: &str, people: &Value, args: &Value) -> Result<String, String> {
    use tauri::async_runtime::block_on;
    let names: Vec<(String, String)> = people
        .as_array()
        .into_iter()
        .flatten()
        .map(|one| (text_of(one, "uuid").to_ascii_lowercase(), text_of(one, "name").to_string()))
        .filter(|(uuid, _)| !uuid.is_empty())
        .collect();
    let player = word(args, "player");
    if !player.is_empty() {
        let (uuid, name) = names
            .iter()
            .find(|(_, name)| name.eq_ignore_ascii_case(player))
            .ok_or_else(|| format!("No known player `{player}`. Call list_players."))?;
        let info = block_on(crate::server::commands::player_info(app.clone(), id.to_string(), uuid.clone(), name.clone()))?;
        let mut out = vec![format!("{name}: played {}", info.play_seconds.map_or_else(|| "unknown".into(), hours))];
        if let Some(history) = &info.history {
            out.push(format!("First seen {}, last seen {}", date_text(history.first_seen), date_text(history.last_seen)));
        }
        for group in &info.stats {
            let most: Vec<String> =
                group.entries.iter().take(12).map(|one| format!("{} {}", one.key.trim_start_matches("minecraft:"), one.value)).collect();
            out.push(format!("{}: {}", group.id, most.join(", ")));
        }
        if info.stats.is_empty() {
            out.push("No statistics file yet. The server writes it when the player leaves.".into());
        }
        out.push("Distances end in _one_cm and are in centimetres; times are in ticks (20 per second).".into());
        return Ok(out.join("\n"));
    }
    let name_of = |uuid: &str| names.iter().find(|(one, _)| one == uuid).map_or_else(|| uuid.to_string(), |(_, name)| name.clone());
    let times = block_on(crate::server::player_times::player_times(app.clone(), id.to_string()))?;
    let mut ranks = block_on(crate::server::commands::player_ranks(app.clone(), id.to_string()))?;
    ranks.sort_by(|a, b| b.play_seconds.total_cmp(&a.play_seconds));
    if ranks.is_empty() {
        return Ok("No player statistics yet. The server writes them when a player leaves.".into());
    }
    let most = rows(args);
    let lines: Vec<String> = ranks
        .iter()
        .take(most)
        .map(|one| {
            let seen = times.iter().find(|time| time.uuid == one.uuid).map_or(0, |time| time.last_seen);
            format!(
                "{}: played {}, last seen {}, deaths {}, mob kills {}, player kills {}, blocks mined {}, travelled {:.1} km",
                name_of(&one.uuid),
                hours(one.play_seconds),
                date_text(seen),
                one.deaths,
                one.mob_kills,
                one.player_kills,
                one.mined,
                one.distance / 100_000.0
            )
        })
        .collect();
    let cut = if ranks.len() > most { format!(" (first {most} of {})", ranks.len()) } else { String::new() };
    Ok(format!("Players by play time{cut}:\n{}", lines.join("\n")))
}

pub fn spawn_of(settings: &Value) -> Option<[i64; 3]> {
    let list = settings.get("spawn").and_then(Value::as_array)?;
    Some([list.first()?.as_i64()?, list.get(1)?.as_i64()?, list.get(2)?.as_i64()?])
}

pub fn home_world(worlds: &Value) -> Option<Value> {
    let all = worlds.as_array()?;
    let level = |one: &&Value| one.get("hasLevelData").and_then(Value::as_bool).unwrap_or(false);
    let home = all.iter().filter(level).find(|one| matches!(text_of(one, "realm"), "" | "overworld")).or_else(|| all.iter().find(level))?;
    Some(json!({ "world": text_of(home, "name") }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(at: u64, player: &str, world: &str, spot: [i32; 3], action: &str, from: &str, to: &str) -> BlockChange {
        let [x, y, z] = spot;
        BlockChange {
            at,
            player: player.into(),
            uuid: String::new(),
            world: world.into(),
            x,
            y,
            z,
            action: action.into(),
            from: from.into(),
            to: to.into(),
        }
    }

    fn search(wanted: &Search) -> Vec<BlockChange> {
        let air = "minecraft:air";
        [
            change(1_700_000_002_000, "Steve", "minecraft:the_nether", [3, 65, 4], "place", air, "minecraft:dirt"),
            change(1_700_000_001_000, "Alex", "minecraft:overworld", [90, 64, 2], "break", "minecraft:stone", air),
            change(1_700_000_000_000, "Alex", "minecraft:overworld", [1, 64, 2], "break", "minecraft:oak_log[axis=y]", air),
        ]
        .into_iter()
        .filter(|one| wanted.takes(one))
        .collect()
    }

    #[test]
    fn finds_changes_by_place_person_and_block() {
        let near = Search { near: Some((0, 0, 8)), ..Search::default() };
        assert_eq!(search(&near).len(), 2);
        let over = Search { world: world_id("overworld"), ..near };
        assert_eq!(search(&over).len(), 1);
        assert_eq!(search(&Search { player: "alex".into(), block: "stone".into(), ..Search::default() }).len(), 1);
        assert_eq!(search(&Search { action: "place".into(), ..Search::default() })[0].player, "Steve");
        let far = Search { near: Some((i32::MIN, i32::MAX, 5)), ..Search::default() };
        assert!(search(&far).is_empty());
    }

    #[test]
    fn sums_up_the_block_log() {
        let found = search(&Search::default());
        let out = block_text(&["2026-12-17".into()], "2026-12-17", &found, 2);
        assert!(out.contains("Alex broke 2: oak_log x1, stone x1"), "{out}");
        assert!(out.contains("Steve placed dirt at 3 65 4 in minecraft:the_nether"), "{out}");
        assert!(out.contains("newest 2 of 3"), "{out}");
        assert!(block_text(&["2026-12-17".into()], "2026-12-17", &[], 2).starts_with("Nothing matches"));
    }

    #[test]
    fn names_worlds_like_the_game() {
        assert_eq!(world_id("nether"), "minecraft:the_nether");
        assert_eq!(world_id("my:moon"), "my:moon");
        assert_eq!(world_id(""), "");
    }

    #[test]
    fn tells_deaths_and_falls_back_to_player_files() {
        let deaths = json!([{ "player": "Alex", "text": "Alex fell", "dimension": "minecraft:overworld", "x": 1.5, "y": 64.0, "z": -2.2, "at": 1_700_000_000 }]);
        let spots = json!([{ "name": "Steve", "dimension": "overworld", "x": 0.0, "y": 70.0, "z": 0.0, "savedAt": 0, "lastDeath": { "dimension": "minecraft:the_end", "x": 5, "y": 6, "z": 7 } }]);
        assert!(deaths_text(&deaths, &spots, "", 5).contains("Alex fell at 1 64 -3 in minecraft:overworld"));
        assert!(deaths_text(&json!([]), &spots, "steve", 5).contains("Steve last died at 5 6 7 in minecraft:the_end"));
        assert_eq!(deaths_text(&json!([]), &json!([]), "", 5), "No deaths are recorded.");
        assert!(spots_text(&spots, "").contains("Steve at 0 70 0 in minecraft:overworld, saved unknown"));
    }

    #[test]
    fn reads_times_of_day() {
        assert!(clock(&json!({ "from": "21:30" }), "from").unwrap().is_some());
        assert!(clock(&json!({}), "from").unwrap().is_none());
        assert!(clock(&json!({ "from": "late" }), "from").is_err());
    }
}
