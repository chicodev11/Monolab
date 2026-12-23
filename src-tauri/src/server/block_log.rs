use serde::Serialize;
use serde_json::Value;

use super::history::Found;

pub const MOST: usize = 5_000;

#[derive(Clone, Debug, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockChange {
    pub at: u64,
    pub player: String,
    pub uuid: String,
    pub world: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub action: String,
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockLogPage {
    pub days: Vec<String>,
    pub day: String,
    pub players: Vec<String>,
    pub changes: Vec<BlockChange>,
    pub more: bool,
}

pub fn is_day(name: &str) -> Option<String> {
    let day = name.strip_suffix(".jsonl")?;
    let ok = day.len() == 10 && day.chars().enumerate().all(|(at, one)| if at == 4 || at == 7 { one == '-' } else { one.is_ascii_digit() });
    ok.then(|| day.to_string())
}

pub fn page(found: &Found) -> BlockLogPage {
    let (days, day, players) = found.day_names();
    let mut changes = found.blocks();
    let more = changes.len() > MOST;
    changes.truncate(MOST);
    BlockLogPage { days, day, players, changes, more }
}

#[derive(Clone, Debug, Default)]
pub struct Search {
    pub player: String,
    pub world: String,
    pub action: String,
    pub block: String,
    pub near: Option<(i32, i32, i32)>,
}

impl Search {
    pub fn takes(&self, one: &BlockChange) -> bool {
        let block = if one.to == "minecraft:air" { &one.from } else { &one.to };
        (self.player.is_empty() || one.player.eq_ignore_ascii_case(&self.player))
            && (self.world.is_empty() || one.world == self.world)
            && (self.action.is_empty() || one.action == self.action)
            && (self.block.is_empty() || block.contains(&self.block))
            && self.near.is_none_or(|(x, z, radius)| x.abs_diff(one.x).max(z.abs_diff(one.z)) <= radius.unsigned_abs())
    }
}

pub const MOST_MOVES: usize = 200_000;

#[derive(Clone, Debug, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerMove {
    pub at: u64,
    pub player: String,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub yaw: f32,
}

#[derive(Clone, Copy, Debug, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MoveWindow {
    pub x0: i32,
    pub z0: i32,
    pub x1: i32,
    pub z1: i32,
    pub from: f64,
    pub to: f64,
}

pub fn moves_in(text: &str, world: &str, window: MoveWindow, out: &mut Vec<PlayerMove>) {
    let (x0, x1) = (f64::from(window.x0.min(window.x1)), f64::from(window.x0.max(window.x1)) + 1.0);
    let (z0, z1) = (f64::from(window.z0.min(window.z1)), f64::from(window.z0.max(window.z1)) + 1.0);
    for line in text.lines() {
        if out.len() >= MOST_MOVES {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        let number = |key: &str| value.get(key).and_then(|one| one.as_f64());
        let (Some(at), Some(x), Some(y), Some(z)) = (number("at"), number("x"), number("y"), number("z")) else { continue };
        if at < window.from || at > window.to || x < x0 || x >= x1 || z < z0 || z >= z1 {
            continue;
        }
        if !world.is_empty() && value.get("w").and_then(|one| one.as_str()) != Some(world) {
            continue;
        }
        out.push(PlayerMove {
            at: at as u64,
            player: value.get("p").and_then(|one| one.as_str()).unwrap_or_default().to_string(),
            x: x as f32,
            y: y as f32,
            z: z as f32,
            yaw: number("yaw").unwrap_or(0.0) as f32,
        });
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ItemMove {
    pub at: u64,
    pub player: String,
    pub world: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub taken: bool,
    pub item: String,
    pub count: u32,
    pub container: String,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ItemLogPage {
    pub days: Vec<String>,
    pub day: String,
    pub players: Vec<String>,
    pub moves: Vec<ItemMove>,
}

pub fn item_page(found: &Found) -> ItemLogPage {
    let (days, day, players) = found.day_names();
    let mut moves = found.items();
    moves.truncate(MOST);
    ItemLogPage { days, day, players, moves }
}

#[derive(Clone, Debug, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RollbackAsk {
    pub world: String,
    pub player: String,
    pub from: f64,
    pub to: f64,
    pub area: Option<[i32; 6]>,
    pub items: bool,
}

impl RollbackAsk {
    pub fn checked(&self) -> Result<(), String> {
        if self.world.trim().is_empty() {
            return Err("Pick a world first.".into());
        }
        if !(self.from.is_finite() && self.to.is_finite() && self.from >= 0.0 && self.from < self.to) {
            return Err("The start has to be before the end.".into());
        }
        if self.area.is_some_and(|[x0, y0, z0, x1, y1, z1]| x0 > x1 || y0 > y1 || z0 > z1) {
            return Err("The area is not valid.".into());
        }
        Ok(())
    }

    pub fn request(&self, nonce: u64, action: &str, by: &str) -> Value {
        serde_json::json!({
            "nonce": nonce,
            "action": action,
            "world": self.world,
            "player": self.player,
            "from": self.from as u64,
            "to": self.to as u64,
            "area": self.area,
            "items": self.items,
            "by": by,
        })
    }
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct RollbackSkip {
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub now: String,
    pub target: String,
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct RollbackResult {
    pub id: String,
    pub ready: u32,
    pub already: u32,
    pub changed: u32,
    pub missing: u32,
    pub items: u32,
    pub items_left: u32,
    pub full: bool,
    pub skipped: Vec<RollbackSkip>,
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct RollbackState {
    pub nonce: u64,
    pub step: String,
    pub done: u32,
    pub total: u32,
    pub error: String,
    pub result: Option<RollbackResult>,
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct RollbackJob {
    pub id: String,
    pub at: u64,
    pub by: String,
    pub world: String,
    pub player: String,
    pub from: u64,
    pub to: u64,
    pub blocks: u32,
    pub items: u32,
    pub partial: bool,
    pub undone: bool,
}

pub fn rollback_state(text: &str, nonce: u64) -> Option<RollbackState> {
    serde_json::from_str::<RollbackState>(text).ok().filter(|one| one.nonce == nonce)
}

pub fn rollback_jobs(text: &str) -> Vec<RollbackJob> {
    serde_json::from_str(text).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_moves_inside_the_window() {
        let text = concat!(
            "{\"at\":10,\"p\":\"Alex\",\"w\":\"minecraft:overworld\",\"x\":5.5,\"y\":64,\"z\":5.5,\"yaw\":90}\n",
            "{\"at\":20,\"p\":\"Alex\",\"w\":\"minecraft:overworld\",\"x\":50.5,\"y\":64,\"z\":5.5}\n",
            "{\"at\":30,\"p\":\"Steve\",\"w\":\"minecraft:the_nether\",\"x\":6,\"y\":64,\"z\":6}\n",
            "{\"at\":99,\"p\":\"Steve\",\"w\":\"minecraft:overworld\",\"x\":6,\"y\":64,\"z\":6}\n",
            "bad\n",
        );
        let mut out = Vec::new();
        moves_in(text, "minecraft:overworld", MoveWindow { x0: 0, z0: 0, x1: 15, z1: 15, from: 0.0, to: 50.0 }, &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].player, "Alex");
        assert_eq!(out[0].yaw, 90.0);
    }

    #[test]
    fn knows_day_files() {
        assert_eq!(is_day("2026-12-17.jsonl").as_deref(), Some("2026-12-17"));
        assert!(is_day("../x.jsonl").is_none());
        assert!(is_day("2026-12-17.json").is_none());
    }

    #[test]
    fn reads_only_the_answer_to_its_own_rollback() {
        let text = r#"{"nonce":7,"step":"done","done":3,"total":3,"result":{"ready":2,"changed":1,"itemsLeft":4,"skipped":[{"x":1,"y":2,"z":3,"now":"a","target":"b"}]}}"#;
        assert!(rollback_state(text, 8).is_none());
        let state = rollback_state(text, 7).unwrap();
        let result = state.result.unwrap();
        assert_eq!((result.ready, result.changed, result.items_left, result.skipped.len()), (2, 1, 4, 1));
        assert!(rollback_state("{", 7).is_none());
    }

    #[test]
    fn refuses_a_backwards_rollback() {
        let ask = RollbackAsk { world: "minecraft:overworld".into(), player: String::new(), from: 5.0, to: 5.0, area: None, items: true };
        assert!(ask.checked().is_err());
        assert!(RollbackAsk { to: 6.0, ..ask.clone() }.checked().is_ok());
        assert!(RollbackAsk { to: 6.0, area: Some([1, 0, 0, 0, 0, 0]), ..ask }.checked().is_err());
    }
}
