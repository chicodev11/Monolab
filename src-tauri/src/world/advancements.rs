use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;
use zip::ZipArchive;

use crate::app::locks::LockExt;

const MOST_PACK_FILES: usize = 5_000;
const LARGEST_FILE: u64 = 1024 * 1024;

#[derive(Clone, Debug, Default, Serialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameAdvancement {
    pub id: String,
    pub parent: String,
    pub title: String,
    pub description: String,
    pub icon: String,
    pub frame: String,
    pub needs: Vec<Vec<String>>,
}

type Words = HashMap<String, String>;

struct Raw {
    id: String,
    parent: String,
    shown: bool,
    value: Value,
}

struct Game {
    version: String,
    raws: Vec<(String, Value)>,
    words: Words,
}

static GAME: Mutex<Option<Game>> = Mutex::new(None);

fn id_of(path: &str) -> Option<String> {
    let rest = path.strip_prefix("data/")?;
    let (space, rest) = rest.split_once('/')?;
    let name = rest.strip_prefix("advancement/").or_else(|| rest.strip_prefix("advancements/"))?.strip_suffix(".json")?;
    (!name.starts_with("recipes/")).then(|| format!("{space}:{name}"))
}

fn full_id(id: &str) -> String {
    if id.is_empty() || id.contains(':') {
        id.to_string()
    } else {
        format!("minecraft:{id}")
    }
}

fn words_of(value: &Value, words: &Words) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(all) => all.iter().map(|one| words_of(one, words)).collect(),
        Value::Object(one) => {
            let mut text = match (one.get("translate").and_then(Value::as_str), one.get("text").and_then(Value::as_str)) {
                (Some(key), _) => words
                    .get(key)
                    .cloned()
                    .or_else(|| one.get("fallback").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_else(|| key.to_string()),
                (None, Some(text)) => text.to_string(),
                _ => String::new(),
            };
            for with in one.get("with").and_then(Value::as_array).into_iter().flatten() {
                text = text.replacen("%s", &words_of(with, words), 1);
            }
            if let Some(extra) = one.get("extra") {
                text.push_str(&words_of(extra, words));
            }
            text
        }
        _ => String::new(),
    }
}

fn needs_of(value: &Value) -> Vec<Vec<String>> {
    let listed: Vec<Vec<String>> = value
        .get("requirements")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|group| group.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>())
        .filter(|group| !group.is_empty())
        .collect();
    if !listed.is_empty() {
        return listed;
    }
    value.get("criteria").and_then(Value::as_object).into_iter().flatten().map(|(name, _)| vec![name.clone()]).collect()
}

fn build(files: Vec<(String, Value)>, words: &Words) -> Vec<GameAdvancement> {
    let mut by_id: HashMap<String, Raw> = HashMap::new();
    for (id, value) in files {
        let parent = full_id(value.get("parent").and_then(Value::as_str).unwrap_or_default());
        let shown = value.get("display").is_some_and(Value::is_object);
        by_id.insert(id.clone(), Raw { id, parent, shown, value });
    }
    let shown_parent = |raw: &Raw| -> String {
        let mut seen = HashSet::new();
        let mut at = raw.parent.as_str();
        while let Some(next) = by_id.get(at) {
            if next.id == raw.id || !seen.insert(at) {
                return String::new();
            }
            if next.shown {
                return next.id.clone();
            }
            at = next.parent.as_str();
        }
        String::new()
    };
    let mut out: Vec<GameAdvancement> = by_id
        .values()
        .filter(|raw| raw.shown)
        .map(|raw| {
            let display = &raw.value["display"];
            let icon = &display["icon"];
            let icon =
                icon.as_str().or_else(|| icon.get("id").and_then(Value::as_str)).or_else(|| icon.get("item").and_then(Value::as_str));
            GameAdvancement {
                id: raw.id.clone(),
                parent: shown_parent(raw),
                title: words_of(&display["title"], words),
                description: words_of(&display["description"], words),
                icon: full_id(icon.unwrap_or_default()),
                frame: display.get("frame").and_then(Value::as_str).unwrap_or("task").to_string(),
                needs: needs_of(&raw.value),
            }
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn from_zip(path: &Path, words: Option<&mut Words>) -> Result<Vec<(String, Value)>, String> {
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut zip = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let names: Vec<String> = zip.file_names().filter_map(|name| name.ok().map(|one| one.into_owned())).collect();
    let mut out = Vec::new();
    for name in names.iter().filter(|name| id_of(name).is_some()).take(MOST_PACK_FILES) {
        let Ok(entry) = zip.by_name(name) else { continue };
        let mut text = String::new();
        if entry.take(LARGEST_FILE).read_to_string(&mut text).is_err() {
            continue;
        }
        if let (Some(id), Ok(value)) = (id_of(name), serde_json::from_str(&text)) {
            out.push((id, value));
        }
    }
    if let Some(words) = words {
        let mut text = String::new();
        if let Ok(mut entry) = zip.by_name("assets/minecraft/lang/en_us.json") {
            entry.read_to_string(&mut text).map_err(|error| error.to_string())?;
        }
        let table: HashMap<String, Value> = serde_json::from_str(&text).unwrap_or_default();
        words.extend(
            table
                .into_iter()
                .filter(|(key, _)| key.starts_with("advancements."))
                .filter_map(|(key, value)| Some((key, value.as_str()?.to_string()))),
        );
    }
    Ok(out)
}

fn from_folder(pack: &Path) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    let mut waiting = vec![pack.join("data")];
    let mut seen = 0;
    while let Some(dir) = waiting.pop() {
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            seen += 1;
            if seen > MOST_PACK_FILES * 4 || out.len() >= MOST_PACK_FILES {
                return out;
            }
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                waiting.push(path);
                continue;
            }
            let name = path.strip_prefix(pack).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let Some(id) = id_of(&name) else { continue };
            if entry.metadata().map_or(true, |meta| meta.len() > LARGEST_FILE) {
                continue;
            }
            if let Some(value) = fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str(&text).ok()) {
                out.push((id, value));
            }
        }
    }
    out
}

fn from_packs(world: &Path) -> Vec<(String, Value)> {
    let mut packs: Vec<_> = fs::read_dir(world.join("datapacks")).into_iter().flatten().flatten().map(|one| one.path()).collect();
    packs.sort();
    packs.iter().flat_map(|pack| if pack.is_dir() { from_folder(pack) } else { from_zip(pack, None).unwrap_or_default() }).collect()
}

pub fn list(app: &AppHandle, version: &str, world: Option<&Path>) -> Result<Vec<GameAdvancement>, String> {
    let mut held = GAME.locked();
    if held.as_ref().map(|one| one.version.as_str()) != Some(version) {
        let jar = super::textures::client_jar(app, version)?;
        let mut words = Words::new();
        let raws = from_zip(&jar, Some(&mut words))?;
        *held = Some(Game { version: version.to_string(), raws, words });
    }
    let game = held.as_ref().expect("Just added");
    let mut files = game.raws.clone();
    files.extend(world.map(from_packs).unwrap_or_default());
    Ok(build(files, &game.words))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_ids_from_both_folder_names() {
        assert_eq!(id_of("data/minecraft/advancement/story/root.json").as_deref(), Some("minecraft:story/root"));
        assert_eq!(id_of("data/pack/advancements/a.json").as_deref(), Some("pack:a"));
        assert_eq!(id_of("data/minecraft/advancement/recipes/misc/x.json"), None);
        assert_eq!(id_of("data/minecraft/recipe/x.json"), None);
    }

    #[test]
    fn builds_titles_icons_and_needs() {
        let words = Words::from([("advancements.story.root.title".to_string(), "Minecraft".to_string())]);
        let files = vec![
            (
                "minecraft:story/root".to_string(),
                json!({"criteria": {"table": {}}, "display": {"icon": {"id": "minecraft:grass_block"}, "title": {"translate": "advancements.story.root.title"}, "description": "Hi"}}),
            ),
            ("minecraft:story/quiet".to_string(), json!({"parent": "story/root", "criteria": {"x": {}}})),
            (
                "minecraft:story/child".to_string(),
                json!({"parent": "minecraft:story/quiet", "criteria": {"a": {}, "b": {}}, "requirements": [["a", "b"]],
                    "display": {"icon": {"item": "stone"}, "frame": "goal", "title": {"text": "A", "extra": ["B"]}, "description": ""}}),
            ),
        ];
        let built = build(files, &words);
        assert_eq!(built.len(), 2);
        assert_eq!(built[0].parent, "minecraft:story/root");
        assert_eq!((built[0].title.as_str(), built[0].icon.as_str(), built[0].frame.as_str()), ("AB", "minecraft:stone", "goal"));
        assert_eq!(built[0].needs, vec![vec!["a".to_string(), "b".to_string()]]);
        assert_eq!((built[1].title.as_str(), built[1].parent.as_str()), ("Minecraft", ""));
        assert_eq!(built[1].needs, vec![vec!["table".to_string()]]);
    }

    #[test]
    fn a_later_pack_wins_and_loops_do_not_hang() {
        let files = vec![
            ("a:x".to_string(), json!({"parent": "a:y", "display": {"title": "old"}})),
            ("a:x".to_string(), json!({"parent": "a:y", "display": {"title": "new"}})),
            ("a:y".to_string(), json!({"parent": "a:x"})),
        ];
        let built = build(files, &Words::new());
        assert_eq!((built.len(), built[0].title.as_str(), built[0].parent.as_str()), (1, "new", ""));
    }
}
