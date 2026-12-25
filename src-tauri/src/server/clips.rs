use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::block_log::{BlockChange, MoveWindow, PlayerMove};
use super::deaths::Death;
use crate::world::blockview::{BlockArea, BlockBox};
use crate::{
    block_log_supported, instance_by_id, instance_data_dir, is_far, load_instances, off_runtime, remote_addon_data_dir, ServerInstance,
};

const BEFORE_MS: u64 = 3 * 60_000;
const AFTER_MS: u64 = 60_000;
const LOOK_BACK_MS: u64 = 24 * 3_600_000;
const EVERY: Duration = Duration::from_secs(60);
const MOST_CLIPS: usize = 200;
const MOST_ROWS: usize = 100_000;
const MOST_CHANGES: usize = 20_000;
const MOST_MOBS: usize = 60_000;
const FLAG: &str = "clips.on";
const BLAST_BLOCKS: usize = 10;
const BLAST_GAP_MS: u64 = 10_000;
const BLAST_NEAR: i32 = 32;
const WRECK_BLOCKS: usize = 80;
const WRECK_GAP_MS: u64 = 20_000;
const WRECK_NEAR: i32 = 48;
const SIDE: i32 = 40;
const TALL: i32 = 32;
const NATURAL: &[&str] = &[
    "stone",
    "deepslate",
    "dirt",
    "grass_block",
    "sand",
    "gravel",
    "_ore",
    "_log",
    "_leaves",
    "netherrack",
    "granite",
    "diorite",
    "andesite",
    "tuff",
    "basalt",
    "blackstone",
    "snow",
    "snow_block",
    "ice",
    "grass",
    "fern",
    "clay",
    "kelp",
    "kelp_plant",
    "seagrass",
    "end_stone",
    "podzol",
    "mycelium",
    "mud",
    "calcite",
    "wheat",
    "carrots",
    "potatoes",
    "beetroots",
    "nether_wart",
    "sugar_cane",
    "bamboo",
    "cactus",
    "pumpkin",
    "melon",
    "terracotta",
    "soul_sand",
    "soul_soil",
    "magma_block",
    "vine",
    "cobweb",
    "obsidian",
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Incident {
    pub id: String,
    pub kind: String,
    pub at: u64,
    pub until: u64,
    pub player: String,
    pub uuid: String,
    pub world: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ClipList {
    pub on: bool,
    pub clips: Vec<Incident>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub removed: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub from: u64,
    pub to: u64,
    pub area: BlockArea,
    pub terrain: BlockBox,
    pub changes: Vec<BlockChange>,
    pub moves: Vec<PlayerMove>,
    #[serde(default)]
    pub mobs: Vec<ClipMob>,
    #[serde(default)]
    pub health: Vec<ClipHealth>,
    #[serde(default)]
    pub chats: Vec<ClipChat>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipMob {
    pub at: u64,
    pub id: u32,
    pub kind: String,
    pub name: String,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub yaw: f32,
    pub height: f32,
    pub gone: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipHealth {
    pub at: u64,
    pub player: String,
    pub health: f32,
    pub most: f32,
    pub food: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipChat {
    pub at: u64,
    pub player: String,
    pub text: String,
}

fn scene_in(text: &str, area: &BlockArea, (from, to): (u64, u64), clip: &mut Clip) {
    for line in text.lines() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let number = |key: &str| value.get(key).and_then(serde_json::Value::as_f64).unwrap_or_default();
        let word = |key: &str| value.get(key).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
        let at = number("at") as u64;
        if !(from..=to).contains(&at) {
            continue;
        }
        match word("k").as_str() {
            "m" if clip.mobs.len() < MOST_MOBS && word("w") == area.world => {
                let (x, z) = (number("x"), number("z"));
                let inside = (f64::from(area.x0)..=f64::from(area.x1) + 1.0).contains(&x)
                    && (f64::from(area.z0)..=f64::from(area.z1) + 1.0).contains(&z);
                clip.mobs.push(ClipMob {
                    at,
                    id: number("i") as u32,
                    kind: word("t"),
                    name: word("nm"),
                    x: x as f32,
                    y: number("y") as f32,
                    z: z as f32,
                    yaw: number("yaw") as f32,
                    height: number("ht") as f32,
                    gone: !inside || value.get("gone").is_some(),
                });
            }
            "h" => clip.health.push(ClipHealth {
                at,
                player: word("p"),
                health: number("hp") as f32,
                most: number("max") as f32,
                food: number("food") as u32,
            }),
            "c" => clip.chats.push(ClipChat { at, player: word("p"), text: word("m") }),
            _ => {}
        }
    }
}

fn tidy_scene(clip: &mut Clip) {
    let near: std::collections::HashSet<u32> = clip.mobs.iter().filter(|one| !one.gone).map(|one| one.id).collect();
    clip.mobs.retain(|one| near.contains(&one.id));
    clip.mobs.sort_by_key(|one| one.at);
    clip.health.sort_by_key(|one| one.at);
    clip.chats.sort_by_key(|one| one.at);
}

fn flag_scene(instance: &ServerInstance, on: bool) {
    let folder = Path::new(&instance.path).join(remote_addon_data_dir(instance));
    let flag = folder.join(FLAG);
    if !on {
        let _ = std::fs::remove_file(flag);
    } else if folder.is_dir() && !flag.exists() {
        let _ = std::fs::write(flag, b"");
    }
}

fn built(state: &str) -> bool {
    let name = state.split('[').next().unwrap_or_default();
    let name = name.rsplit(':').next().unwrap_or_default();
    !name.is_empty() && !NATURAL.iter().any(|one| if one.starts_with('_') { name.ends_with(one) } else { name == *one })
}

struct Group<'a> {
    rows: Vec<&'a BlockChange>,
}

impl Group<'_> {
    fn takes(&self, one: &BlockChange, gap: u64, near: i32) -> bool {
        self.rows.last().is_some_and(|last| {
            last.world == one.world
                && one.at.saturating_sub(last.at) <= gap
                && (one.x - last.x).abs().max((one.y - last.y).abs()).max((one.z - last.z).abs()) <= near
        })
    }

    fn incident(&self, kind: &str) -> Incident {
        let count = self.rows.len() as i64;
        let middle = |pick: fn(&BlockChange) -> i32| (self.rows.iter().map(|one| i64::from(pick(one))).sum::<i64>() / count) as i32;
        let first = self.rows[0];
        Incident {
            id: format!("{}-{kind}", first.at),
            kind: kind.into(),
            at: first.at,
            until: self.rows[self.rows.len() - 1].at,
            player: first.player.clone(),
            uuid: first.uuid.clone(),
            world: first.world.clone(),
            x: middle(|one| one.x),
            y: middle(|one| one.y),
            z: middle(|one| one.z),
            text: String::new(),
        }
    }
}

fn grouped<'a>(rows: impl Iterator<Item = &'a BlockChange>, gap: u64, near: i32, same_player: bool) -> Vec<Group<'a>> {
    let mut out: Vec<Group<'a>> = Vec::new();
    for one in rows {
        let open =
            out.iter_mut().rev().take(32).find(|group| group.takes(one, gap, near) && (!same_player || group.rows[0].player == one.player));
        match open {
            Some(group) => group.rows.push(one),
            None => out.push(Group { rows: vec![one] }),
        }
    }
    out
}

pub fn find(changes: &[BlockChange], deaths: &[Death]) -> Vec<Incident> {
    let mut out: Vec<Incident> = deaths
        .iter()
        .map(|one| Incident {
            id: format!("{}-death-{}", one.at * 1000, one.uuid.chars().take(8).filter(char::is_ascii_alphanumeric).collect::<String>()),
            kind: "death".into(),
            at: one.at * 1000,
            until: one.at * 1000,
            player: one.player.clone(),
            uuid: one.uuid.clone(),
            world: one.dimension.clone(),
            x: one.x.floor() as i32,
            y: one.y.floor() as i32,
            z: one.z.floor() as i32,
            text: one.text.clone(),
        })
        .collect();
    let blasts = grouped(changes.iter().filter(|one| one.action == "explode"), BLAST_GAP_MS, BLAST_NEAR, false);
    out.extend(blasts.iter().filter(|one| one.rows.len() >= BLAST_BLOCKS).map(|one| one.incident("explosion")));
    let wrecks = grouped(
        changes.iter().filter(|one| one.action == "break" && !one.player.is_empty() && built(&one.from)),
        WRECK_GAP_MS,
        WRECK_NEAR,
        true,
    );
    out.extend(wrecks.iter().filter(|one| one.rows.len() >= WRECK_BLOCKS).map(|one| one.incident("wreck")));
    out.sort_by_key(|one| one.at);
    out
}

fn area_of(one: &Incident) -> BlockArea {
    BlockArea {
        world: one.world.clone(),
        x0: one.x - SIDE,
        y0: one.y - TALL,
        z0: one.z - SIDE,
        x1: one.x + SIDE - 1,
        y1: one.y + TALL - 1,
        z1: one.z + SIDE - 1,
        deep: false,
        packed: false,
        past: String::new(),
    }
}

fn folder(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("clips"))
}

fn list(folder: &Path) -> ClipList {
    crate::app::store::read_or_default(&folder.join("list.json"))
}

fn save(folder: &Path, list: &ClipList) -> Result<(), String> {
    std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let text = serde_json::to_string(list).map_err(|error| error.to_string())?;
    crate::app::store::write(&folder.join("list.json"), &text).map_err(|error| format!("Could not save the recordings: {error}"))
}

fn clip_file(folder: &Path, clip: &str) -> Result<PathBuf, String> {
    if clip.is_empty() || !clip.chars().all(|one| one.is_ascii_alphanumeric() || one == '-') || clip == "list" {
        return Err("Could not find that recording.".into());
    }
    Ok(folder.join(format!("{clip}.json")))
}

fn day_of(at: u64) -> String {
    chrono::DateTime::from_timestamp_millis(at as i64)
        .map(|one| one.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn changes_since(path: &Path, since: u64, now: u64) -> Vec<BlockChange> {
    let mut days = vec![day_of(since), day_of(now)];
    days.dedup();
    let mut out = Vec::new();
    for day in days {
        let mut want = super::history::Want::new(false, &day);
        want.limit = MOST_ROWS;
        let Ok(found) = super::history::read(path, &want) else { continue };
        if found.day_names().1 == day {
            out.extend(found.blocks().into_iter().filter(|one| one.at >= since));
        }
    }
    out.sort_by_key(|one| one.at);
    out
}

async fn record(app: &AppHandle, instance: &ServerInstance, one: &Incident, changes: &[BlockChange], into: &Path) -> Result<(), String> {
    let area = area_of(one);
    let (from, to) = (one.at.saturating_sub(BEFORE_MS), one.until + AFTER_MS);
    let inside = |change: &&BlockChange| {
        change.world == area.world
            && (from..=to).contains(&change.at)
            && (area.x0..=area.x1).contains(&change.x)
            && (area.y0..=area.y1).contains(&change.y)
            && (area.z0..=area.z1).contains(&change.z)
    };
    let mut kept: Vec<BlockChange> = changes.iter().filter(inside).take(MOST_CHANGES).cloned().collect();
    kept.sort_by_key(|one| std::cmp::Reverse(one.at));
    let mut extra: Vec<String> =
        kept.iter().flat_map(|one| [one.from.clone(), one.to.clone()]).map(|one| crate::world::blockview::normal_state(&one)).collect();
    extra.sort();
    extra.dedup();
    let window = MoveWindow { x0: area.x0, z0: area.z0, x1: area.x1, z1: area.z1, from: from as f64, to: to as f64 };
    let mut moves: Vec<PlayerMove> = Vec::new();
    let mut days = vec![day_of(from), day_of(to)];
    days.dedup();
    let data = Path::new(&instance.path).join(remote_addon_data_dir(instance));
    for day in &days {
        let path = data.join("moves").join(format!("{day}.jsonl"));
        if let Ok(text) = std::fs::read_to_string(path) {
            super::block_log::moves_in(&text, &area.world, window, &mut moves);
        }
    }
    moves.sort_by_key(|one| one.at);
    let terrain = super::commands::read_area(app, instance, area.clone(), extra).await?;
    let mut clip =
        Clip { from, to, area: area.clone(), terrain, changes: kept, moves, mobs: Vec::new(), health: Vec::new(), chats: Vec::new() };
    for day in &days {
        if let Ok(text) = std::fs::read_to_string(data.join("scene").join(format!("{day}.jsonl"))) {
            scene_in(&text, &area, (from, to), &mut clip);
        }
    }
    tidy_scene(&mut clip);
    let text = serde_json::to_string(&clip).map_err(|error| error.to_string())?;
    std::fs::create_dir_all(into).map_err(|error| error.to_string())?;
    crate::app::store::write(&clip_file(into, &one.id)?, &text).map_err(|error| format!("Could not save the recordings: {error}"))
}

async fn scan(app: &AppHandle, instance: &ServerInstance) -> Result<u32, String> {
    let into = folder(app, &instance.id)?;
    let known = list(&into);
    flag_scene(instance, known.on);
    if !known.on {
        return Ok(0);
    }
    let data = Path::new(&instance.path).join(remote_addon_data_dir(instance));
    let now = crate::unix_now() * 1000;
    let since = now.saturating_sub(LOOK_BACK_MS);
    let changes = off_runtime(|| changes_since(&data.join(super::history::FILE), since, now));
    let deaths: Vec<Death> = std::fs::read_to_string(data.join(super::deaths::FILE))
        .map(|text| super::deaths::read(&text))
        .unwrap_or_default()
        .into_iter()
        .filter(|one| one.at * 1000 >= since)
        .collect();
    let mut made = Vec::new();
    for one in find(&changes, &deaths) {
        let seen = known.removed.contains(&one.id) || known.clips.iter().any(|clip| clip.id == one.id);
        if seen || one.until + AFTER_MS > now {
            continue;
        }
        if record(app, instance, &one, &changes, &into).await.is_ok() {
            made.push(one);
        }
    }
    if made.is_empty() {
        return Ok(0);
    }
    let mut fresh = list(&into);
    made.retain(|one| !fresh.clips.iter().any(|clip| clip.id == one.id));
    let count = made.len() as u32;
    fresh.clips.extend(made);
    fresh.clips.sort_by_key(|one| std::cmp::Reverse(one.at));
    for old in fresh.clips.split_off(fresh.clips.len().min(MOST_CLIPS)) {
        let _ = std::fs::remove_file(clip_file(&into, &old.id)?);
        fresh.removed.push(old.id);
    }
    trim_removed(&mut fresh, since);
    save(&into, &fresh)?;
    Ok(count)
}

fn trim_removed(list: &mut ClipList, since: u64) {
    list.removed.retain(|one| one.split('-').next().and_then(|at| at.parse::<u64>().ok()).is_some_and(|at| at >= since));
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(EVERY).await;
            for instance in load_instances(&app).unwrap_or_default().iter().filter(|one| !is_far(one) && block_log_supported(one)) {
                if scan(&app, instance).await.unwrap_or(0) > 0 {
                    let _ = app.emit("clips-changed", &instance.id);
                }
            }
        }
    });
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn clips(app: AppHandle, id: String) -> Result<ClipList, String> {
    let instance = instance_by_id(&app, &id)?;
    let mut found = list(&folder(&app, &instance.id)?);
    found.removed.clear();
    Ok(found)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn clip(app: AppHandle, id: String, clip: String) -> Result<Clip, String> {
    let instance = instance_by_id(&app, &id)?;
    crate::app::store::read(&clip_file(&folder(&app, &instance.id)?, &clip)?)?.ok_or_else(|| "Could not find that recording.".into())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_clips_on(app: AppHandle, id: String, on: bool) -> Result<ClipList, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) || !block_log_supported(&instance) {
        return Err("Recordings only work on this computer's servers that can run the Monolab add-on.".into());
    }
    let into = folder(&app, &instance.id)?;
    let mut all = list(&into);
    all.on = on;
    save(&into, &all)?;
    if on {
        scan(&app, &instance).await?;
    }
    clips(app, id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn remove_clip(app: AppHandle, id: String, clip: String) -> Result<ClipList, String> {
    let instance = instance_by_id(&app, &id)?;
    let into = folder(&app, &instance.id)?;
    let path = clip_file(&into, &clip)?;
    let mut all = list(&into);
    all.clips.retain(|one| one.id != clip);
    all.removed.push(clip);
    save(&into, &all)?;
    let _ = std::fs::remove_file(path);
    clips(app, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(at: u64, player: &str, x: i32, action: &str, from: &str) -> BlockChange {
        BlockChange {
            at,
            player: player.into(),
            uuid: String::new(),
            world: "minecraft:overworld".into(),
            x,
            y: 64,
            z: 0,
            action: action.into(),
            from: from.into(),
            to: "minecraft:air".into(),
        }
    }

    #[test]
    fn finds_a_blast_but_not_a_few_blocks() {
        let mut rows: Vec<BlockChange> =
            (0..12).map(|at| change(1_000_000 + at, "", at as i32, "explode", "minecraft:oak_planks")).collect();
        rows.extend((0..4).map(|at| change(9_000_000 + at, "", at as i32, "explode", "minecraft:oak_planks")));
        let found = find(&rows, &[]);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].kind.as_str(), found[0].at, found[0].x), ("explosion", 1_000_000, 5));
    }

    #[test]
    fn leaves_ordinary_mining_alone() {
        let mined: Vec<BlockChange> =
            (0..200).map(|at| change(1_000 * at, "A", at as i32, "break", "minecraft:deepslate_iron_ore")).collect();
        assert!(find(&mined, &[]).is_empty());
        let house: Vec<BlockChange> =
            (0..200).map(|at| change(1_000 * at, "A", (at % 10) as i32, "break", "minecraft:oak_stairs[facing=east]")).collect();
        let found = find(&house, &[]);
        assert_eq!((found.len(), found[0].kind.as_str(), found[0].player.as_str(), found[0].until), (1, "wreck", "A", 199_000));
    }

    #[test]
    fn two_players_far_apart_in_time_are_not_one_wreck() {
        let rows: Vec<BlockChange> =
            (0..120).map(|at| change(1_000 * at, if at % 2 == 0 { "A" } else { "B" }, 0, "break", "minecraft:glass")).collect();
        assert!(find(&rows, &[]).is_empty());
    }

    #[test]
    fn keeps_each_death() {
        let death = Death {
            player: "A".into(),
            uuid: "0a1b2c3d-0000".into(),
            dimension: "minecraft:the_nether".into(),
            x: -0.5,
            y: 70.0,
            z: 3.2,
            at: 50,
            text: "fell".into(),
        };
        let found = find(&[], &[death]);
        assert_eq!((found[0].id.as_str(), found[0].x, found[0].world.as_str()), ("50000-death-0a1b2c3d", -1, "minecraft:the_nether"));
    }

    #[test]
    fn reads_mobs_health_and_chat_around_an_incident() {
        let text = r#"{"k":"m","at":100,"i":7,"t":"minecraft:creeper","w":"minecraft:overworld","x":1.5,"y":64,"z":2,"yaw":90,"ht":1.7}
{"k":"m","at":150,"i":7,"w":"minecraft:overworld","x":1.5,"y":64,"z":2,"gone":true}
{"k":"m","at":120,"i":8,"t":"minecraft:cow","w":"minecraft:overworld","x":900,"y":64,"z":2}
{"k":"m","at":120,"i":9,"t":"minecraft:cow","w":"minecraft:the_nether","x":1,"y":64,"z":2}
{"k":"h","at":130,"p":"A","hp":7.5,"max":20,"food":18}
{"k":"c","at":140,"p":"A","m":"help"}
{"k":"c","at":990,"p":"A","m":"late"}"#;
        let incident = Incident {
            id: "1-death".into(),
            kind: "death".into(),
            at: 100,
            until: 100,
            player: "A".into(),
            uuid: String::new(),
            world: "minecraft:overworld".into(),
            x: 0,
            y: 64,
            z: 0,
            text: String::new(),
        };
        let area = area_of(&incident);
        let mut clip = Clip {
            from: 50,
            to: 200,
            area: area.clone(),
            terrain: BlockBox::default(),
            changes: Vec::new(),
            moves: Vec::new(),
            mobs: Vec::new(),
            health: Vec::new(),
            chats: Vec::new(),
        };
        scene_in(text, &area, (50, 200), &mut clip);
        tidy_scene(&mut clip);
        assert_eq!(clip.mobs.iter().map(|one| (one.id, one.gone)).collect::<Vec<_>>(), [(7, false), (7, true)]);
        assert_eq!((clip.health[0].health, clip.health[0].food), (7.5, 18));
        assert_eq!(clip.chats.iter().map(|one| one.text.as_str()).collect::<Vec<_>>(), ["help"]);
    }

    #[test]
    fn a_recording_name_stays_in_its_folder() {
        assert!(clip_file(Path::new("x"), "../list").is_err());
        assert!(clip_file(Path::new("x"), "list").is_err());
        assert!(clip_file(Path::new("x"), "50000-death-0a1b2c3d").is_ok());
    }

    #[test]
    fn forgets_removed_names_after_a_day() {
        let mut all = ClipList { removed: vec!["10-death".into(), "5000-wreck".into()], ..Default::default() };
        trim_removed(&mut all, 100);
        assert_eq!(all.removed, vec!["5000-wreck".to_string()]);
    }
}
