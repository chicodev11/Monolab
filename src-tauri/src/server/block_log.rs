use serde::Serialize;
use serde_json::Value;

pub const MOST: usize = 5_000;

#[derive(Clone, Debug, Serialize, specta::Type)]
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

fn line_of(line: &str) -> Option<BlockChange> {
    let value: Value = serde_json::from_str(line).ok()?;
    let text = |key: &str| value.get(key).and_then(|one| one.as_str()).unwrap_or_default().to_string();
    let number = |key: &str| value.get(key).and_then(|one| one.as_i64()).and_then(|one| i32::try_from(one).ok());
    let action = text("a");
    if action != "break" && action != "place" {
        return None;
    }
    Some(BlockChange {
        at: value.get("at")?.as_u64()?,
        player: text("p"),
        uuid: text("u"),
        world: text("w"),
        x: number("x")?,
        y: number("y")?,
        z: number("z")?,
        action,
        from: text("from"),
        to: text("to"),
    })
}

pub fn page(days: Vec<String>, day: String, text: &str, player: &str, world: &str) -> BlockLogPage {
    let mut players: Vec<String> = Vec::new();
    let mut changes: Vec<BlockChange> = Vec::new();
    for change in text.lines().filter_map(line_of) {
        if !change.player.is_empty() && !players.contains(&change.player) {
            players.push(change.player.clone());
        }
        if (player.is_empty() || change.player == player) && (world.is_empty() || change.world == world) {
            changes.push(change);
        }
    }
    players.sort_by_key(|one| one.to_lowercase());
    changes.reverse();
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
    fn takes(&self, one: &BlockChange) -> bool {
        let block = if one.action == "break" { &one.from } else { &one.to };
        (self.player.is_empty() || one.player.eq_ignore_ascii_case(&self.player))
            && (self.world.is_empty() || one.world == self.world)
            && (self.action.is_empty() || one.action == self.action)
            && (self.block.is_empty() || block.contains(&self.block))
            && self.near.is_none_or(|(x, z, radius)| x.abs_diff(one.x).max(z.abs_diff(one.z)) <= radius.unsigned_abs())
    }
}

pub fn search(text: &str, wanted: &Search) -> Vec<BlockChange> {
    let mut found: Vec<BlockChange> = text.lines().filter_map(line_of).filter(|one| wanted.takes(one)).collect();
    found.reverse();
    found
}

pub const MOST_MOVES: usize = 200_000;

#[derive(Clone, Debug, Serialize, specta::Type)]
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
    fn reads_newest_first_and_filters() {
        let text = concat!(
            "{\"at\":1,\"p\":\"Alex\",\"u\":\"a\",\"w\":\"minecraft:overworld\",\"x\":1,\"y\":64,\"z\":2,\"a\":\"break\",\"from\":\"minecraft:stone\",\"to\":\"minecraft:air\"}\n",
            "broken line\n",
            "{\"at\":2,\"p\":\"Steve\",\"u\":\"s\",\"w\":\"minecraft:overworld\",\"x\":3,\"y\":65,\"z\":4,\"a\":\"place\",\"from\":\"minecraft:air\",\"to\":\"minecraft:dirt\"}\n",
        );
        let all = page(vec!["2026-12-17".into()], "2026-12-17".into(), text, "", "");
        assert_eq!(all.changes.len(), 2);
        assert_eq!(all.changes[0].player, "Steve");
        assert_eq!(all.players, vec!["Alex", "Steve"]);
        let alex = page(Vec::new(), String::new(), text, "Alex", "");
        assert_eq!(alex.changes.len(), 1);
        assert_eq!(alex.changes[0].from, "minecraft:stone");
    }

    #[test]
    fn knows_day_files() {
        assert_eq!(is_day("2026-12-17.jsonl").as_deref(), Some("2026-12-17"));
        assert!(is_day("../x.jsonl").is_none());
        assert!(is_day("2026-12-17.json").is_none());
    }
}
