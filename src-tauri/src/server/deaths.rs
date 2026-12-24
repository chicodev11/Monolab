use std::collections::HashMap;

use serde::Serialize;

pub const FILE: &str = "deaths.json";
const MOST: usize = 1_000;
const MOST_EACH: usize = 20;
const MOST_TEXT: usize = 300;
const MOST_KEY: usize = 200;
const MOST_HIDDEN: usize = 5_000;

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Death {
    pub player: String,
    pub uuid: String,
    pub dimension: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub at: u64,
    pub text: String,
}

pub fn read(text: &str) -> Vec<Death> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return Vec::new() };
    let mut found: Vec<Death> =
        value.get("deaths").and_then(serde_json::Value::as_array).into_iter().flatten().filter_map(death_of).collect();
    found.sort_by_key(|one| std::cmp::Reverse(one.at));
    let mut counts: HashMap<String, usize> = HashMap::new();
    found.retain(|one| {
        let count = counts.entry(one.uuid.clone()).or_default();
        *count += 1;
        *count <= MOST_EACH
    });
    found.truncate(MOST);
    found
}

pub fn hide(kept: &mut Vec<String>, keys: Vec<String>) {
    for key in keys {
        if key.len() <= MOST_KEY && !kept.contains(&key) {
            kept.push(key);
        }
    }
    let extra = kept.len().saturating_sub(MOST_HIDDEN);
    kept.drain(..extra);
}

fn death_of(one: &serde_json::Value) -> Option<Death> {
    let word = |key: &str| one.get(key).and_then(serde_json::Value::as_str);
    let number = |key: &str| one.get(key).and_then(serde_json::Value::as_f64).filter(|value| value.is_finite());
    Some(Death {
        player: word("player")?.to_string(),
        uuid: word("uuid")?.to_ascii_lowercase(),
        dimension: word("world").filter(|world| !world.is_empty())?.to_string(),
        x: number("x")?,
        y: number("y")?,
        z: number("z")?,
        at: one.get("at").and_then(serde_json::Value::as_u64)? / 1_000,
        text: word("text").unwrap_or_default().chars().take(MOST_TEXT).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_add_on_writes() {
        let found = read(include_str!("../../../addon/tests/deaths.json"));
        assert_eq!(found.len(), 2);
        assert_eq!((found[0].player.as_str(), found[0].at), ("Alex", 1_700_000_100));
        assert_eq!(found[1].dimension, "minecraft:the_nether");
        assert_eq!((found[1].x, found[1].y, found[1].z), (1.5, 64.0, -2.2));
        assert_eq!(found[1].text, "Steve tried to swim in lava");
    }

    #[test]
    fn hides_each_death_once() {
        let mut kept = vec!["a".to_string()];
        hide(&mut kept, vec!["a".into(), "b".into(), "x".repeat(MOST_KEY + 1)]);
        assert_eq!(kept, ["a", "b"]);
        hide(&mut kept, (0..MOST_HIDDEN).map(|at| at.to_string()).collect());
        assert_eq!((kept.len(), kept[0].as_str()), (MOST_HIDDEN, "0"));
    }

    #[test]
    fn skips_broken_rows_and_keeps_the_newest() {
        assert!(read("").is_empty());
        assert!(read(r#"{"deaths":3}"#).is_empty());
        let row =
            |uuid: &str, at: u64| format!(r#"{{"player":"A","uuid":"{uuid}","world":"minecraft:overworld","x":0,"y":1,"z":2,"at":{at}}}"#);
        let mut rows: Vec<String> = (0..50).map(|at| row("one", at * 1_000)).collect();
        rows.push(row("two", 5_000));
        rows.push(r#"{"player":"A","uuid":"three","x":0,"y":0,"z":0,"at":1}"#.into());
        let found = read(&format!(r#"{{"deaths":[{}]}}"#, rows.join(",")));
        assert_eq!(found.iter().filter(|one| one.uuid == "one").count(), MOST_EACH);
        assert_eq!(found[0].at, 49);
        assert_eq!(found.iter().filter(|one| one.uuid == "two").count(), 1);
        assert_eq!(found.len(), MOST_EACH + 1);
    }
}
