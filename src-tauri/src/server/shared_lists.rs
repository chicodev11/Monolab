use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::app::data_root::MonolabDirs;

#[derive(Clone, Debug, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SharedLists {
    #[serde(default)]
    pub ban: Vec<String>,
    #[serde(default)]
    pub whitelist: Vec<String>,
}

impl SharedLists {
    pub fn group(&self, kind: &str) -> &[String] {
        match kind {
            "ban" => &self.ban,
            "whitelist" => &self.whitelist,
            _ => &[],
        }
    }
}

pub fn file_of(kind: &str) -> Option<&'static str> {
    match kind {
        "ban" => Some("banned-players.json"),
        "whitelist" => Some("whitelist.json"),
        _ => None,
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().monolab_data_dir().ok().map(|dir| dir.join("shared-lists.json"))
}

pub fn load(app: &AppHandle) -> SharedLists {
    path(app).and_then(|file| fs::read_to_string(file).ok()).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

pub fn set(app: &AppHandle, kind: &str, ids: Vec<String>) -> Result<SharedLists, String> {
    let mut lists = load(app);
    let mut seen = HashSet::new();
    let ids: Vec<String> = ids.into_iter().filter(|one| !one.trim().is_empty() && seen.insert(one.clone())).collect();
    let ids = if ids.len() < 2 { Vec::new() } else { ids };
    match kind {
        "ban" => lists.ban = ids,
        "whitelist" => lists.whitelist = ids,
        _ => return Err("Unknown list.".into()),
    }
    let file = path(app).ok_or("App folder not found.")?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let text = serde_json::to_string_pretty(&lists).map_err(|error| error.to_string())?;
    crate::app::store::write(&file, &text).map_err(|error| format!("Could not save the shared lists: {error}"))?;
    Ok(lists)
}

fn key_of(entry: &serde_json::Value) -> Option<String> {
    let uuid = entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|one| one.as_str()).filter(|one| !one.trim().is_empty());
    let name = entry.get("name").and_then(|one| one.as_str()).filter(|one| !one.trim().is_empty());
    uuid.map(|one| one.to_lowercase()).or_else(|| name.map(|one| format!("name:{}", one.to_lowercase())))
}

pub fn has_player(text: &str, name: &str, uuid: &str) -> bool {
    let entries = serde_json::from_str::<serde_json::Value>(text).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    entries.iter().any(|entry| {
        let found = entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|one| one.as_str());
        (!uuid.trim().is_empty() && found.is_some_and(|one| one.eq_ignore_ascii_case(uuid)))
            || (!name.is_empty() && entry.get("name").and_then(|one| one.as_str()).is_some_and(|one| one.eq_ignore_ascii_case(name)))
    })
}

pub fn merged(own: &str, others: &[String]) -> Option<String> {
    let parse =
        |text: &str| serde_json::from_str::<serde_json::Value>(text).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let mut entries = parse(own);
    let mut keys: HashSet<String> = entries.iter().filter_map(key_of).collect();
    let mut names: HashSet<String> =
        entries.iter().filter_map(|entry| entry.get("name").and_then(|one| one.as_str()).map(str::to_lowercase)).collect();
    let before = entries.len();
    for text in others {
        for entry in parse(text) {
            let Some(key) = key_of(&entry) else { continue };
            let name = entry.get("name").and_then(|one| one.as_str()).map(str::to_lowercase);
            if keys.contains(&key) || name.as_ref().is_some_and(|one| names.contains(one)) {
                continue;
            }
            keys.insert(key);
            if let Some(name) = name {
                names.insert(name);
            }
            entries.push(entry);
        }
    }
    if entries.len() == before {
        return None;
    }
    serde_json::to_string_pretty(&entries).ok().map(|text| format!("{text}\n"))
}

pub fn merge_before_start(
    app: &AppHandle,
    instance: &crate::ServerInstance,
    all: &[crate::ServerInstance],
    lists_dir: impl Fn(&crate::ServerInstance) -> PathBuf,
) {
    let lists = load(app);
    for kind in ["ban", "whitelist"] {
        let group = lists.group(kind);
        if !group.contains(&instance.id) {
            continue;
        }
        let Some(file) = file_of(kind) else { continue };
        let own_path = lists_dir(instance).join(file);
        let own = fs::read_to_string(&own_path).unwrap_or_default();
        let others: Vec<String> = all
            .iter()
            .filter(|one| one.id != instance.id && group.contains(&one.id) && !crate::is_far(one))
            .filter_map(|one| fs::read_to_string(lists_dir(one).join(file)).ok())
            .collect();
        if let Some(next) = merged(&own, &others) {
            if let Err(error) = write_list(&own_path, &next) {
                eprintln!("[shared lists] {file}: {error}");
            }
        }
    }
}

fn write_list(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(path, text).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_lists_without_repeats() {
        let own = r#"[{"uuid":"AAA","name":"Steve"}]"#;
        let other = r#"[{"uuid":"aaa","name":"Steve"},{"uuid":"bbb","name":"Alex"},{"uuid":"ccc","name":"steve"}]"#.to_string();
        let next = merged(own, &[other]).unwrap();
        let value: serde_json::Value = serde_json::from_str(&next).unwrap();
        let names: Vec<&str> = value.as_array().unwrap().iter().map(|one| one["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["Steve", "Alex"]);
        assert!(merged(&next, &[own.to_string()]).is_none());
    }

    #[test]
    fn finds_players_by_uuid_or_name() {
        let text = r#"[{"uuid":"AbC","name":"Steve"}]"#;
        assert!(has_player(text, "", "abc"));
        assert!(has_player(text, "steve", ""));
        assert!(!has_player(text, "Alex", "def"));
    }
}
