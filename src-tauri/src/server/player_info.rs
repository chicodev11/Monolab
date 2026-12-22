use serde::Serialize;

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStat {
    pub key: String,
    pub value: f64,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStatGroup {
    pub id: String,
    pub entries: Vec<PlayerStat>,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerAdvancement {
    pub id: String,
    pub done: bool,
    pub at: String,
    pub got: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerRank {
    pub uuid: String,
    pub play_seconds: f64,
    pub deaths: f64,
    pub mob_kills: f64,
    pub player_kills: f64,
    pub mined: f64,
    pub distance: f64,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSession {
    pub joined: String,
    pub left: String,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerDataFile {
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub modified_at: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    pub uuid: String,
    pub play_seconds: Option<f64>,
    pub stats: Vec<PlayerStatGroup>,
    pub advancements: Option<Vec<PlayerAdvancement>>,
    pub sessions: Vec<PlayerSession>,
    pub chats: u32,
    pub commands: u32,
    pub files: Vec<PlayerDataFile>,
    pub last_saved_at: u64,
    pub history: Option<PlayerHistory>,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerHistory {
    pub first_seen: u64,
    pub last_seen: u64,
    pub play_seconds: u64,
    pub sessions: Vec<HistorySession>,
    pub events: Vec<HistoryEvent>,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistorySession {
    pub start: u64,
    pub end: u64,
    pub world: String,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEvent {
    pub at: u64,
    pub kind: String,
    pub text: String,
}

pub fn read_history(text: &str) -> Option<PlayerHistory> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let number = |one: &serde_json::Value, key: &str| one.get(key).and_then(serde_json::Value::as_u64).unwrap_or(0);
    let word = |one: &serde_json::Value, key: &str| one.get(key).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
    let list = |key: &str| value.get(key).and_then(serde_json::Value::as_array).cloned().unwrap_or_default();
    Some(PlayerHistory {
        first_seen: number(&value, "firstSeen"),
        last_seen: number(&value, "lastSeen"),
        play_seconds: number(&value, "playSeconds"),
        sessions: list("sessions")
            .iter()
            .map(|one| HistorySession { start: number(one, "start"), end: number(one, "end"), world: word(one, "world") })
            .filter(|one| one.start > 0)
            .collect(),
        events: list("events")
            .iter()
            .map(|one| HistoryEvent { at: number(one, "at"), kind: word(one, "kind"), text: word(one, "text") })
            .filter(|one| one.at > 0 && !one.kind.is_empty())
            .collect(),
    })
}

pub fn read_stats(text: &str) -> (Option<f64>, Vec<PlayerStatGroup>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return (None, Vec::new()) };
    let mut groups: Vec<PlayerStatGroup> = value
        .get("stats")
        .and_then(serde_json::Value::as_object)
        .into_iter()
        .flatten()
        .map(|(id, all)| {
            let mut entries: Vec<PlayerStat> = all
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(key, value)| Some(PlayerStat { key: key.clone(), value: value.as_f64()? }))
                .filter(|one| one.value > 0.0)
                .collect();
            entries.sort_by(|a, b| b.value.total_cmp(&a.value).then_with(|| a.key.cmp(&b.key)));
            PlayerStatGroup { id: id.trim_start_matches("minecraft:").into(), entries }
        })
        .filter(|group| !group.entries.is_empty())
        .collect();
    groups.sort_by(|a, b| a.id.cmp(&b.id));
    let ticks = custom_stat(&groups, "play_time").or_else(|| custom_stat(&groups, "play_one_minute"));
    (ticks.map(|ticks| ticks / 20.0), groups)
}

fn custom_stat(groups: &[PlayerStatGroup], key: &str) -> Option<f64> {
    let custom = groups.iter().find(|group| group.id == "custom")?;
    custom.entries.iter().find(|one| one.key.strip_prefix("minecraft:") == Some(key)).map(|one| one.value)
}

pub fn rank_of(uuid: &str, text: &str) -> Option<PlayerRank> {
    let (play, groups) = read_stats(text);
    if groups.is_empty() {
        return None;
    }
    let custom = |key: &str| custom_stat(&groups, key).unwrap_or(0.0);
    let sum = |id: &str, keep: &dyn Fn(&str) -> bool| -> f64 {
        groups
            .iter()
            .filter(|group| group.id == id)
            .flat_map(|group| &group.entries)
            .filter(|one| keep(&one.key))
            .map(|one| one.value)
            .sum()
    };
    Some(PlayerRank {
        uuid: uuid.to_string(),
        play_seconds: play.unwrap_or(0.0),
        deaths: custom("deaths"),
        mob_kills: custom("mob_kills"),
        player_kills: custom("player_kills"),
        mined: sum("mined", &|_| true),
        distance: sum("custom", &|key| key.ends_with("_one_cm") && key != "minecraft:fall_one_cm"),
    })
}

pub fn uuid_of_file(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".json")?.to_ascii_lowercase();
    (stem.len() == 36 && stem.chars().all(|one| one.is_ascii_hexdigit() || one == '-')).then_some(stem)
}

pub fn read_advancements(text: &str) -> Option<Vec<PlayerAdvancement>> {
    let value = serde_json::from_str::<serde_json::Value>(text).ok()?;
    Some(
        value
            .as_object()?
            .iter()
            .filter(|(id, one)| !id.contains(":recipes/") && one.is_object())
            .map(|(id, one)| {
                let criteria = one.get("criteria").and_then(serde_json::Value::as_object);
                PlayerAdvancement {
                    id: id.clone(),
                    done: one.get("done").and_then(serde_json::Value::as_bool) == Some(true),
                    at: criteria.into_iter().flatten().filter_map(|(_, at)| at.as_str()).max().unwrap_or_default().to_string(),
                    got: criteria.into_iter().flatten().map(|(name, _)| name.clone()).collect(),
                }
            })
            .collect(),
    )
}

pub fn change_advancements(raw: &[u8], picks: &[(String, Vec<String>)], grant: bool, now: &str) -> Result<Vec<u8>, String> {
    use serde_json::{json, Value};
    const BROKEN: &str = "The player's advancement file is malformed.";
    let mut value: Value = serde_json::from_slice(raw).map_err(|_| BROKEN)?;
    let all = value.as_object_mut().ok_or(BROKEN)?;
    for (id, needs) in picks {
        if !grant {
            all.remove(id);
            continue;
        }
        let one = all.entry(id.clone()).or_insert_with(|| json!({ "criteria": {} })).as_object_mut().ok_or(BROKEN)?;
        let criteria = one.entry("criteria").or_insert_with(|| json!({})).as_object_mut().ok_or(BROKEN)?;
        for need in needs {
            criteria.entry(need.clone()).or_insert_with(|| json!(now));
        }
        one.insert("done".into(), json!(true));
    }
    serde_json::to_vec(&value).map_err(|error| error.to_string())
}

fn time_of(line: &str) -> String {
    line.strip_prefix('[').and_then(|rest| rest.get(..8)).filter(|time| time.as_bytes().get(2) == Some(&b':')).unwrap_or("").to_string()
}

pub fn read_log(text: &str, name: &str) -> (Vec<PlayerSession>, u32, u32) {
    let mut sessions: Vec<PlayerSession> = Vec::new();
    let (mut chats, mut commands) = (0, 0);
    let joined = format!("]: {name} joined the game");
    let left = format!("]: {name} left the game");
    let chat = format!("]: <{name}> ");
    let issued = format!("]: {name} issued server command: ");
    for line in text.lines() {
        if line.ends_with(&joined) {
            sessions.push(PlayerSession { joined: time_of(line), left: String::new() });
        } else if line.ends_with(&left) {
            match sessions.last_mut() {
                Some(open) if open.left.is_empty() => open.left = time_of(line),
                _ => sessions.push(PlayerSession { joined: String::new(), left: time_of(line) }),
            }
        } else if line.contains(&chat) {
            chats += 1;
        } else if line.contains(&issued) {
            commands += 1;
        }
    }
    (sessions, chats, commands)
}

pub fn names_player(file_name: &str, uuid: &str, name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    let stem = lower.rsplit_once('.').map_or(lower.as_str(), |(stem, _)| stem);
    let uuid = uuid.to_ascii_lowercase();
    stem == uuid || stem == uuid.replace('-', "") || (!name.is_empty() && stem == name.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_and_takes_away_advancements() {
        let raw = br#"{"minecraft:a":{"criteria":{"x":"2026-01-01 00:00:00 +0900"},"done":false},"minecraft:b":{"criteria":{"y":"t"},"done":true},"DataVersion":5}"#;
        let picks =
            [("minecraft:a".to_string(), vec!["x".to_string(), "z".to_string()]), ("minecraft:c".to_string(), vec!["w".to_string()])];
        let given = super::change_advancements(raw, &picks, true, "2026-12-22 10:00:00 +0900").unwrap();
        let value: serde_json::Value = serde_json::from_slice(&given).unwrap();
        assert_eq!(value["minecraft:a"]["criteria"]["x"], "2026-01-01 00:00:00 +0900");
        assert_eq!(value["minecraft:a"]["criteria"]["z"], "2026-12-22 10:00:00 +0900");
        assert_eq!(
            (&value["minecraft:a"]["done"], &value["minecraft:c"]["done"], &value["DataVersion"]),
            (&true.into(), &true.into(), &5.into())
        );
        let taken = super::change_advancements(&given, &picks, false, "").unwrap();
        let left: serde_json::Value = serde_json::from_slice(&taken).unwrap();
        assert_eq!(left.as_object().unwrap().len(), 2);
        assert_eq!(left["minecraft:b"]["done"], true);
        assert!(super::change_advancements(b"[]", &picks, true, "").is_err());
    }

    #[test]
    fn reads_the_addons_history() {
        let text = r#"{"schema":1,"uuid":"u","name":"Amy","firstSeen":100,"lastSeen":300,"playSeconds":150,
            "sessions":[{"start":100,"end":250,"world":"world"},{"start":290,"world":"world_nether"},{"bad":1}],
            "events":[{"at":120,"kind":"death","text":"Amy fell"},{"at":0,"kind":"x"}]}"#;
        let history = read_history(text).unwrap();
        assert_eq!((history.first_seen, history.last_seen, history.play_seconds), (100, 300, 150));
        assert_eq!(history.sessions.len(), 2);
        assert_eq!(history.sessions[1].end, 0);
        assert_eq!(history.events, vec![HistoryEvent { at: 120, kind: "death".into(), text: "Amy fell".into() }]);
        assert!(read_history("nope").is_none());
    }

    #[test]
    fn reads_play_time_and_groups() {
        let text = r#"{"stats":{"minecraft:custom":{"minecraft:play_time":72000,"minecraft:deaths":3,"minecraft:jump":0},
            "minecraft:mined":{"minecraft:dirt":2,"minecraft:stone":5}},"DataVersion":4000}"#;
        let (play, groups) = read_stats(text);
        assert_eq!(play, Some(3600.0));
        assert_eq!(groups.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["custom", "mined"]);
        assert_eq!(groups[0].entries.len(), 2);
        assert_eq!(groups[1].entries[0], PlayerStat { key: "minecraft:stone".into(), value: 5.0 });
        let old = r#"{"stats":{"minecraft:custom":{"minecraft:play_one_minute":40}}}"#;
        assert_eq!(read_stats(old).0, Some(2.0));
        assert_eq!(read_stats("not json").0, None);
    }

    #[test]
    fn sums_a_rank_without_falls() {
        let text = r#"{"stats":{"minecraft:custom":{"minecraft:walk_one_cm":100,"minecraft:fly_one_cm":50,"minecraft:fall_one_cm":900,"minecraft:deaths":2},
            "minecraft:mined":{"minecraft:stone":5,"minecraft:dirt":2}}}"#;
        let rank = rank_of("u", text).unwrap();
        assert_eq!((rank.distance, rank.mined, rank.deaths, rank.mob_kills), (150.0, 7.0, 2.0, 0.0));
        assert!(rank_of("u", "{}").is_none());
    }

    #[test]
    fn takes_uuids_only_from_stats_files() {
        assert_eq!(uuid_of_file("069A79F4-44e9-4726-a5be-fca90e38aaf5.json").as_deref(), Some("069a79f4-44e9-4726-a5be-fca90e38aaf5"));
        assert_eq!(uuid_of_file("notes.json"), None);
        assert_eq!(uuid_of_file("069a79f4-44e9-4726-a5be-fca90e38aaf5.dat"), None);
    }

    #[test]
    fn reads_advancements_without_recipes() {
        let text = r#"{"minecraft:story/root":{"criteria":{"a":"2026-12-18 10:00:00 +0900","b":"2026-12-19 10:00:00 +0900"},"done":true},
            "minecraft:recipes/misc/x":{"done":true},"minecraft:story/mine_stone":{"done":false},"DataVersion":4000}"#;
        let mut all = read_advancements(text).unwrap();
        all.sort_by(|a, b| b.id.cmp(&a.id));
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].done, all[0].at.as_str(), all[0].got.len()), (true, "2026-12-19 10:00:00 +0900", 2));
        assert_eq!((all[1].done, all[1].at.as_str()), (false, ""));
    }

    #[test]
    fn reads_sessions_chat_and_commands() {
        let log = "[12:05:10] [Server thread/INFO]: mina_k joined the game\n\
                   [12:06:30] [Async Chat Thread - #0/INFO]: <mina_k> hi\n\
                   [12:06:40] [Server thread/INFO]: mina_k issued server command: /home\n\
                   [12:07:00] [Server thread/INFO]: mina_k left the game\n\
                   [12:09:00] [Server thread/INFO]: mina_k joined the game\n\
                   [12:09:01] [Server thread/INFO]: other joined the game";
        let (sessions, chats, commands) = read_log(log, "mina_k");
        assert_eq!(
            sessions,
            vec![
                PlayerSession { joined: "12:05:10".into(), left: "12:07:00".into() },
                PlayerSession { joined: "12:09:00".into(), left: String::new() },
            ]
        );
        assert_eq!((chats, commands), (1, 1));
    }

    #[test]
    fn reads_pumpkins_paper_style_log() {
        let log = "[00:42:56] [tokio-rt-worker/INFO]: 5657 joined the game\n\
                   [00:43:00] [main/INFO]: <5657> hi\n\
                   [00:44:00] [tokio-rt-worker/INFO]: 5657 left the game";
        let (sessions, chats, _) = read_log(log, "5657");
        assert_eq!(sessions, vec![PlayerSession { joined: "00:42:56".into(), left: "00:44:00".into() }]);
        assert_eq!(chats, 1);
    }

    #[test]
    fn matches_plugin_files_by_uuid_or_name() {
        let uuid = "069a79f4-44e9-4726-a5be-fca90e38aaf5";
        assert!(names_player("069a79f4-44e9-4726-a5be-fca90e38aaf5.yml", uuid, "Notch"));
        assert!(names_player("069A79F444E94726A5BEFCA90E38AAF5.json", uuid, "Notch"));
        assert!(names_player("notch.yml", uuid, "Notch"));
        assert!(!names_player("config.yml", uuid, "Notch"));
    }
}
