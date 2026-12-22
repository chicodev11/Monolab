use std::collections::HashMap;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::AppHandle;

use crate::server::commands::far_level_name;
use crate::server::player_info::{read_stats, uuid_of_file};
use crate::{far_list, far_read, instance_by_id, is_far, level_name_of, off_runtime, remote, ServerInstance};

const MOST: usize = 2_000;
const STATS: [&str; 2] = ["players/stats", "stats"];
const DATA: [&str; 2] = ["players/data", "playerdata"];
const STAT_KEYS: &str = "\"minecraft:play_(time|one_minute)\": *[0-9]+";

#[derive(Clone, Debug, Default, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTimes {
    pub uuid: String,
    pub last_seen: u64,
    pub play_seconds: Option<f64>,
}

#[derive(Default)]
struct Found(HashMap<String, PlayerTimes>);

impl Found {
    fn of(&mut self, uuid: &str) -> &mut PlayerTimes {
        self.0.entry(uuid.to_string()).or_insert_with(|| PlayerTimes { uuid: uuid.to_string(), ..PlayerTimes::default() })
    }

    fn seen(&mut self, uuid: &str, at: u64) {
        let one = self.of(uuid);
        one.last_seen = one.last_seen.max(at);
    }

    fn played(&mut self, uuid: &str, seconds: Option<f64>) {
        let one = self.of(uuid);
        if one.play_seconds.is_none() {
            one.play_seconds = seconds;
        }
    }

    fn cached(&mut self, usercache: &str) {
        for (uuid, at) in cache_times(usercache) {
            if self.of(&uuid).last_seen == 0 {
                self.seen(&uuid, at);
            }
        }
    }

    fn done(self) -> Vec<PlayerTimes> {
        let mut out: Vec<PlayerTimes> = self.0.into_values().filter(|one| one.last_seen > 0 || one.play_seconds.is_some()).collect();
        out.sort_by(|a, b| a.uuid.cmp(&b.uuid));
        out
    }
}

fn uuid_of_data(name: &str) -> Option<String> {
    uuid_of_file(&format!("{}.json", name.strip_suffix(".dat")?))
}

fn cache_times(text: &str) -> Vec<(String, u64)> {
    let Ok(serde_json::Value::Array(list)) = serde_json::from_str(text) else { return Vec::new() };
    list.iter()
        .filter_map(|one| {
            let uuid = one.get("uuid")?.as_str()?.to_ascii_lowercase();
            let ends = chrono::DateTime::parse_from_str(one.get("expiresOn")?.as_str()?, "%Y-%m-%d %H:%M:%S %z").ok()?;
            let at = ends.checked_sub_months(chrono::Months::new(1))?.timestamp();
            Some((uuid, u64::try_from(at).ok()?))
        })
        .collect()
}

fn here(root: &Path, level: &str) -> Vec<PlayerTimes> {
    let mut found = Found::default();
    let world = root.join(level);
    let files = |folder: &str| std::fs::read_dir(world.join(folder)).into_iter().flatten().flatten().take(MOST);
    for entry in DATA.iter().flat_map(|folder| files(folder)) {
        let Some(uuid) = uuid_of_data(&entry.file_name().to_string_lossy()) else { continue };
        let at = entry.metadata().ok().and_then(|meta| meta.modified().ok()).and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        found.seen(&uuid, at.map_or(0, |one| one.as_secs()));
    }
    for entry in STATS.iter().flat_map(|folder| files(folder)) {
        let Some(uuid) = uuid_of_file(&entry.file_name().to_string_lossy()) else { continue };
        found.played(&uuid, read_stats(&std::fs::read_to_string(entry.path()).unwrap_or_default()).0);
    }
    found.cached(&std::fs::read_to_string(root.join("usercache.json")).unwrap_or_default());
    found.done()
}

fn far_command(folder: &str, level: &str) -> String {
    let at = remote::quote(&format!("{}/{level}", folder.trim_end_matches('/')));
    format!(
        "cd {at} 2>/dev/null || exit 0\n\
         for d in {data}; do [ -d \"$d\" ] && find \"$d\" -maxdepth 1 -name '*.dat' -exec stat -c '%Y %n' {{}} + ; done 2>/dev/null | head -n {MOST}\n\
         for d in {stats}; do [ -d \"$d\" ] && find \"$d\" -maxdepth 1 -name '*.json' -exec grep -HoE '{STAT_KEYS}' {{}} + ; done 2>/dev/null | head -n {MOST}\n\
         true",
        data = DATA.join(" "),
        stats = STATS.join(" "),
    )
}

fn far_answer(text: &str, found: &mut Found) {
    for line in text.lines() {
        if let Some((path, rest)) = line.split_once(".json:") {
            let name = path.rsplit('/').next().unwrap_or_default();
            let ticks = rest.rsplit(':').next().and_then(|one| one.trim().parse::<f64>().ok());
            if let Some(uuid) = uuid_of_file(&format!("{name}.json")) {
                found.played(&uuid, ticks.map(|one| one / 20.0));
            }
        } else if let Some((at, path)) = line.split_once(' ') {
            let uuid = uuid_of_data(path.rsplit('/').next().unwrap_or_default());
            if let (Ok(at), Some(uuid)) = (at.parse(), uuid) {
                found.seen(&uuid, at);
            }
        }
    }
}

async fn far(app: &AppHandle, instance: &ServerInstance) -> Vec<PlayerTimes> {
    let level = far_level_name(app, instance).await;
    let mut found = Found::default();
    if instance.panel_host.is_empty() {
        if let Ok(conn) = remote::connect(app, &instance.remote_host).await {
            if let Ok(answer) = conn.run(&far_command(&instance.path, &level)).await {
                far_answer(&answer.stdout, &mut found);
            }
        }
    } else {
        for folder in DATA {
            for one in far_list(app, instance, &format!("{level}/{folder}")).await.unwrap_or_default().iter().take(MOST) {
                if let Some(uuid) = uuid_of_data(&one.name) {
                    found.seen(&uuid, one.modified_at);
                }
            }
        }
    }
    found.cached(&far_read(app, instance, "usercache.json").await.unwrap_or_default());
    found.done()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_times(app: AppHandle, id: String) -> Result<Vec<PlayerTimes>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(far(&app, &instance).await);
    }
    Ok(off_runtime(move || here(Path::new(&instance.path), &level_name_of(&instance))))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "00000000-0000-0000-0000-000000000001";
    const TWO: &str = "00000000-0000-0000-0000-000000000002";

    #[test]
    fn reads_the_answer_of_a_remote_server() {
        let mut found = Found::default();
        let text = format!(
            "1700000000 players/data/{ONE}.dat\n1700000500 playerdata/{ONE}.dat\nnonsense\nplayers/stats/{ONE}.json:\"minecraft:play_time\": 72000\nstats/{TWO}.json:\"minecraft:play_one_minute\":40\nstats/other.json:\"minecraft:play_time\":1\n"
        );
        far_answer(&text, &mut found);
        let done = found.done();
        assert_eq!(done.len(), 2);
        assert_eq!((done[0].last_seen, done[0].play_seconds), (1_700_000_500, Some(3600.0)));
        assert_eq!((done[1].last_seen, done[1].play_seconds), (0, Some(2.0)));
    }

    #[test]
    fn falls_back_to_the_name_cache() {
        let cache = format!(
            r#"[{{"name":"A","uuid":"{ONE}","expiresOn":"2026-03-15 10:00:00 +0000"}},{{"name":"B","uuid":"{TWO}","expiresOn":"soon"}}]"#
        );
        let mut found = Found::default();
        found.cached(&cache);
        let done = found.done();
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].last_seen, 1_771_149_600);
        assert_eq!(done[0].play_seconds, None);
        let mut known = Found::default();
        known.seen(ONE, 5);
        known.cached(&cache);
        assert_eq!(known.done()[0].last_seen, 5);
    }

    #[test]
    fn reads_the_files_of_a_local_server() {
        let root = std::env::temp_dir().join(format!("monolab-times-{}", std::process::id()));
        for folder in ["world/playerdata", "world/players/stats"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::fs::write(root.join(format!("world/playerdata/{ONE}.dat")), b"x").unwrap();
        std::fs::write(
            root.join(format!("world/players/stats/{ONE}.json")),
            r#"{"stats":{"minecraft:custom":{"minecraft:play_time":200}}}"#,
        )
        .unwrap();
        let done = here(&root, "world");
        assert_eq!(done.len(), 1);
        assert!(done[0].last_seen > 1_700_000_000);
        assert_eq!(done[0].play_seconds, Some(10.0));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn asks_a_shell_that_answers() {
        let root = std::env::temp_dir().join(format!("monolab times-{}", std::process::id()));
        std::fs::create_dir_all(root.join("my world/players/data")).unwrap();
        std::fs::create_dir_all(root.join("my world/stats")).unwrap();
        std::fs::write(root.join(format!("my world/players/data/{ONE}.dat")), b"x").unwrap();
        std::fs::write(root.join(format!("my world/stats/{ONE}.json")), r#"{"stats":{"minecraft:custom":{"minecraft:play_time":400}}}"#)
            .unwrap();
        let done = std::process::Command::new("sh").args(["-c", &far_command(&root.to_string_lossy(), "my world")]).output().unwrap();
        let mut found = Found::default();
        far_answer(&String::from_utf8_lossy(&done.stdout), &mut found);
        let done = found.done();
        assert_eq!(done[0].play_seconds, Some(20.0));
        assert!(done[0].last_seen > 1_700_000_000);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
