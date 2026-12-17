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

#[cfg(test)]
mod tests {
    use super::*;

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
