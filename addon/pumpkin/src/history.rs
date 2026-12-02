//! Player history the app's Players tab shows, like the Paper add-on's: first and last seen, total play time,
//! sessions and events (deaths, advancements, kicks, world and game mode changes, and the studio `history` action's
//! own entries). One `players/<uuid>.json` each in the add-on's folder, kept in memory while the player is on.
//! Commands and chat are not kept.

use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MOST_SESSIONS: usize = 200;
const MOST_EVENTS: usize = 500;

struct History {
    folder: PathBuf,
    open: HashMap<String, Map<String, Value>>,
    dirty: HashSet<String>,
}

static HISTORY: Mutex<Option<History>> = Mutex::new(None);

fn with<T>(work: impl FnOnce(&mut History) -> T) -> Option<T> {
    let mut held = HISTORY.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    held.as_mut().map(work)
}

fn now() -> i64 {
    (crate::now_ms() / 1000) as i64
}

pub fn start(folder: &Path) {
    let mut held = HISTORY.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    *held = Some(History { folder: folder.join("players"), open: HashMap::new(), dirty: HashSet::new() });
}

impl History {
    fn file_of(&self, uuid: &str) -> PathBuf {
        self.folder.join(format!("{uuid}.json"))
    }

    /// The player's history, read from disk the first time; `true` with it when there was none yet.
    fn of(&mut self, uuid: &str) -> (&mut Map<String, Value>, bool) {
        let mut fresh = false;
        if !self.open.contains_key(uuid) {
            let read = fs::read_to_string(self.file_of(uuid)).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
            let made = match read {
                Some(Value::Object(map)) => map,
                _ => {
                    fresh = true;
                    let mut map = Map::new();
                    map.insert("schema".into(), json!(1));
                    map.insert("uuid".into(), json!(uuid));
                    map.insert("sessions".into(), json!([]));
                    map.insert("events".into(), json!([]));
                    map
                }
            };
            self.open.insert(uuid.to_string(), made);
        }
        (self.open.get_mut(uuid).expect("just put in"), fresh)
    }

    fn save(&mut self, uuid: &str) {
        if !self.dirty.remove(uuid) {
            return;
        }
        let Some(history) = self.open.get(uuid) else { return };
        let text = serde_json::to_string(history).unwrap_or_default();
        let _ = fs::create_dir_all(&self.folder);
        let temp = self.folder.join(format!("{uuid}.json.tmp"));
        if fs::write(&temp, text).and_then(|()| fs::rename(&temp, self.file_of(uuid))).is_err() {
            self.dirty.insert(uuid.to_string());
            tracing::warn!("Could not save the player history of {uuid}");
        }
    }
}

fn list<'a>(history: &'a mut Map<String, Value>, key: &str) -> &'a mut Vec<Value> {
    if !history.get(key).is_some_and(Value::is_array) {
        history.insert(key.into(), json!([]));
    }
    history.get_mut(key).and_then(Value::as_array_mut).expect("an array")
}

fn trim(list: &mut Vec<Value>, most: usize) {
    if list.len() > most {
        list.drain(..list.len() - most);
    }
}

/// Ends the open session, adding its length to the play time.
fn close(history: &mut Map<String, Value>, at: i64) {
    let sessions = list(history, "sessions");
    let Some(Value::Object(last)) = sessions.last_mut() else { return };
    if last.contains_key("end") {
        return;
    }
    last.insert("end".into(), json!(at));
    let start = last.get("start").and_then(Value::as_i64).unwrap_or(at);
    let total = history.get("playSeconds").and_then(Value::as_i64).unwrap_or(0);
    history.insert("playSeconds".into(), json!(total + (at - start).max(0)));
    history.insert("lastSeen".into(), json!(at));
}

/// A player joined (or was already on when the add-on started): opens a session. True on their first time.
pub fn begin(uuid: &str, name: &str, world: &str, joined: bool) -> bool {
    with(|all| {
        let at = now();
        let (history, fresh) = all.of(uuid);
        history.insert("name".into(), json!(name));
        if !history.contains_key("firstSeen") {
            history.insert("firstSeen".into(), json!(at));
        }
        history.insert("lastSeen".into(), json!(at));
        let sessions = list(history, "sessions");
        if sessions.last().is_none_or(|last| last.get("end").is_some()) {
            sessions.push(json!({ "start": at, "world": world }));
            trim(sessions, MOST_SESSIONS);
        }
        if joined {
            all.dirty.insert(uuid.to_string());
        }
        fresh
    })
    .unwrap_or(false)
}

pub fn note(uuid: &str, kind: &str, text: &str) {
    with(|all| {
        let (history, _) = all.of(uuid);
        let text: String = text.chars().take(300).collect();
        let events = list(history, "events");
        events.push(json!({ "at": now(), "kind": kind, "text": text }));
        trim(events, MOST_EVENTS);
        all.dirty.insert(uuid.to_string());
    });
}

/// A player left: closes the session and writes the file.
pub fn end(uuid: &str) {
    with(|all| {
        let (history, _) = all.of(uuid);
        close(history, now());
        all.dirty.insert(uuid.to_string());
        all.save(uuid);
        all.open.remove(uuid);
    });
}

/// Every minute: writes the histories that changed.
pub fn flush() {
    with(|all| {
        for uuid in all.dirty.clone() {
            all.save(&uuid);
        }
    });
}

/// When the add-on stops: ends the open sessions and writes everything.
pub fn stop() {
    with(|all| {
        let at = now();
        let open: Vec<String> = all.open.keys().cloned().collect();
        for uuid in open {
            if let Some(history) = all.open.get_mut(&uuid) {
                close(history, at);
            }
            all.dirty.insert(uuid.clone());
            all.save(&uuid);
        }
        all.open.clear();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_is_written_with_its_play_time() {
        let folder = std::env::temp_dir().join(format!("monolab-history-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        start(&folder);
        assert!(begin("u-1", "Steve", "world", true));
        note("u-1", "death", "Steve fell");
        end("u-1");
        let text = fs::read_to_string(folder.join("players").join("u-1.json")).unwrap();
        let read: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(read["name"], "Steve");
        assert_eq!(read["sessions"].as_array().unwrap().len(), 1);
        assert!(read["sessions"][0]["end"].is_i64());
        assert_eq!(read["events"][0]["kind"], "death");
        assert!(!begin("u-1", "Steve", "world", true));
        let _ = fs::remove_dir_all(&folder);
    }
}
