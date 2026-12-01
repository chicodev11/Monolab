//! Editing one text file together, live (F2 live). Every window with the file open joins a session on the host.
//! The host keeps the document and puts every change in one order, the way @codemirror/collab expects of its
//! authority: a change built on an older version is turned away, and that window pulls what it missed, rebases its
//! own unconfirmed edits on top (the editor does that) and sends them again. Changes go out as `file-live`,
//! cursors as `file-live-cursor`, and a save made at the current version as `file-live-saved`, to the host's
//! window and (through the event queue, filtered by server) to teammates. Memory only: a session ends when its last
//! window leaves or goes quiet for 90 seconds; saving is still the editor's normal Save.

use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Updates kept so a window that missed some can catch up without reloading the whole file.
const KEEP: usize = 1000;
/// A window that hasn't pulled, pushed or moved its cursor this long has left.
const MEMBER_FOR: Duration = Duration::from_secs(90);
/// The largest document (UTF-16 units) and the most updates in one push.
const MAX_DOC: usize = 8 * 1024 * 1024;
const MAX_UPDATES: usize = 200;

struct Session {
    /// The document in the editor's own form: UTF-16 units, lines split by "\n".
    doc: Vec<u16>,
    version: u64,
    /// The last updates, `(clientID, changes)`, numbered `version - log.len()` up to `version`.
    log: VecDeque<(String, Value)>,
    /// clientID → (who, last word).
    members: HashMap<String, (String, Instant)>,
}

type Table = HashMap<(String, String), Session>;
/// A step's answer and the events it sends (name, payload).
type Stepped = (Value, Vec<(&'static str, Value)>);
static SESSIONS: Mutex<Option<Table>> = Mutex::new(None);

fn clean(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches('/').to_string()
}

/// Applies one change set in the JSON form of CodeMirror's `ChangeSet.toJSON()`: a number keeps that many units,
/// `[n, ...lines]` drops `n` units and puts the lines (joined by "\n") in their place.
pub fn apply(doc: &[u16], changes: &Value) -> Result<Vec<u16>, String> {
    let parts = changes.as_array().ok_or("That change can't be read.")?;
    let mut out = Vec::with_capacity(doc.len());
    let mut at = 0usize;
    let span = |at: usize, len: Option<u64>| -> Result<usize, String> {
        let len = usize::try_from(len.ok_or("That change can't be read.")?).map_err(|_| "That change can't be read.")?;
        at.checked_add(len).filter(|end| *end <= doc.len()).ok_or_else(|| "That change doesn't fit the file.".to_string())
    };
    for part in parts {
        match part {
            Value::Number(len) => {
                let end = span(at, len.as_u64())?;
                out.extend_from_slice(&doc[at..end]);
                at = end;
            }
            Value::Array(items) => {
                at = span(at, items.first().and_then(Value::as_u64))?;
                for (index, line) in items.iter().skip(1).enumerate() {
                    if index > 0 {
                        out.push(u16::from(b'\n'));
                    }
                    out.extend(line.as_str().ok_or("That change can't be read.")?.encode_utf16());
                }
            }
            _ => return Err("That change can't be read.".into()),
        }
        if out.len() > MAX_DOC {
            return Err("The file is too big to edit together.".into());
        }
    }
    if at != doc.len() {
        return Err("That change doesn't fit the file.".into());
    }
    Ok(out)
}

fn text(doc: &[u16]) -> String {
    String::from_utf16_lossy(doc)
}

fn prune(table: &mut Table, now: Instant) {
    table.retain(|_, session| {
        session.members.retain(|_, (_, at)| now.duration_since(*at) < MEMBER_FOR);
        !session.members.is_empty()
    });
}

fn client_of(body: &Value) -> Result<String, String> {
    body.get("clientID")
        .and_then(Value::as_str)
        .filter(|one| !one.is_empty() && one.len() <= 64)
        .map(str::to_string)
        .ok_or_else(|| "A live editor needs its client ID.".into())
}

/// One step for one window. Gives the answer and the events to send (name, payload).
#[allow(clippy::too_many_arguments)]
fn step(
    table: &mut Table,
    now: Instant,
    server: &str,
    path: &str,
    who: &str,
    can_edit: bool,
    op: &str,
    body: &Value,
) -> Result<Stepped, String> {
    prune(table, now);
    let path = clean(path);
    if server.is_empty() || path.is_empty() {
        return Err("Pick a file first.".into());
    }
    let key = (server.to_string(), path.clone());
    let client = client_of(body)?;
    let mut events = Vec::new();
    match op {
        "join" => {
            let given = body.get("text").and_then(Value::as_str).unwrap_or_default();
            let session = table.entry(key).or_insert_with(|| Session {
                doc: given.encode_utf16().collect(),
                version: 0,
                log: VecDeque::new(),
                members: HashMap::new(),
            });
            if session.doc.len() > MAX_DOC {
                return Err("The file is too big to edit together.".into());
            }
            session.members.insert(client, (who.to_string(), now));
            Ok((json!({ "version": session.version, "doc": text(&session.doc), "canEdit": can_edit }), events))
        }
        "push" => {
            if !can_edit {
                return Err("Your role can't change this file live.".into());
            }
            let Some(session) = table.get_mut(&key).filter(|one| one.members.contains_key(&client)) else {
                return Ok((json!({ "ok": false, "gone": true }), events));
            };
            session.members.insert(client.clone(), (who.to_string(), now));
            let version = body.get("version").and_then(Value::as_u64).ok_or("A live change needs its version.")?;
            if version != session.version {
                return Ok((json!({ "ok": false }), events));
            }
            let updates = body.get("updates").and_then(Value::as_array).ok_or("A live change needs its updates.")?;
            if updates.is_empty() || updates.len() > MAX_UPDATES {
                return Err("Too many changes at once.".into());
            }
            let mut doc = session.doc.clone();
            let mut sent = Vec::with_capacity(updates.len());
            for update in updates {
                let changes = update.get("changes").cloned().ok_or("A live change needs its changes.")?;
                doc = apply(&doc, &changes)?;
                sent.push((client.clone(), changes));
            }
            let start = session.version;
            session.doc = doc;
            session.version += sent.len() as u64;
            let payload: Vec<Value> = sent.iter().map(|(id, changes)| json!({ "clientID": id, "changes": changes })).collect();
            session.log.extend(sent);
            while session.log.len() > KEEP {
                session.log.pop_front();
            }
            events.push(("file-live", json!({ "serverId": server, "path": path, "version": start, "updates": payload })));
            Ok((json!({ "ok": true }), events))
        }
        "pull" => {
            let Some(session) = table.get_mut(&key).filter(|one| one.members.contains_key(&client)) else {
                return Ok((json!({ "gone": true }), events));
            };
            session.members.insert(client, (who.to_string(), now));
            let version = body.get("version").and_then(Value::as_u64).unwrap_or(0);
            let first = session.version - session.log.len() as u64;
            if version < first || version > session.version {
                return Ok((json!({ "reset": true, "doc": text(&session.doc), "version": session.version }), events));
            }
            let updates: Vec<Value> = session
                .log
                .iter()
                .skip((version - first) as usize)
                .map(|(id, changes)| json!({ "clientID": id, "changes": changes }))
                .collect();
            Ok((json!({ "version": version, "updates": updates }), events))
        }
        "cursor" => {
            let Some(session) = table.get_mut(&key).filter(|one| one.members.contains_key(&client)) else {
                return Ok((json!({ "gone": true }), events));
            };
            session.members.insert(client.clone(), (who.to_string(), now));
            let number = |name: &str| body.get(name).and_then(Value::as_i64).unwrap_or(-1);
            events.push((
                "file-live-cursor",
                json!({ "serverId": server, "path": path, "who": who, "clientID": client, "version": body.get("version").and_then(Value::as_u64).unwrap_or(0), "anchor": number("anchor"), "head": number("head") }),
            ));
            Ok((json!({ "ok": true }), events))
        }
        "leave" => {
            if let Some(session) = table.get_mut(&key) {
                session.members.remove(&client);
                if session.members.is_empty() {
                    table.remove(&key);
                }
            }
            events.push((
                "file-live-cursor",
                json!({ "serverId": server, "path": path, "who": who, "clientID": client, "version": 0, "anchor": -1, "head": -1 }),
            ));
            Ok((json!({ "ok": true }), events))
        }
        // Someone saved at `version`: everyone at that version can count the file as saved.
        "saved" => {
            let version = body.get("version").and_then(Value::as_u64);
            if let Some(session) = table.get(&key).filter(|one| Some(one.version) == version) {
                events.push(("file-live-saved", json!({ "serverId": server, "path": path, "version": session.version, "by": who })));
            }
            Ok((json!({ "ok": true }), events))
        }
        _ => Err("Unknown live editing step.".into()),
    }
}

/// One step from a window: `who` is `host` for the host's window, `@handle` for a teammate.
pub fn run(app: &AppHandle, server: &str, path: &str, who: &str, can_edit: bool, op: &str, body: &Value) -> Result<Value, String> {
    let (answer, events) = {
        let mut held = SESSIONS.lock().unwrap_or_else(|poison| poison.into_inner());
        step(held.get_or_insert_with(HashMap::new), Instant::now(), server, path, who, can_edit, op, body)?
    };
    for (name, payload) in events {
        let _ = app.emit(name, &payload);
        crate::remember_for_web(app, name, &payload);
    }
    Ok(answer)
}

/// Whether several windows are editing `path` together now (a save then isn't news to them).
pub fn active(server: &str, path: &str) -> bool {
    let held = SESSIONS.lock().unwrap_or_else(|poison| poison.into_inner());
    held.as_ref().and_then(|table| table.get(&(server.to_string(), clean(path)))).is_some_and(|session| session.members.len() > 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn applies_codemirror_change_sets() {
        // "hello world" → keep 6, replace "world" by "there\nfriend".
        let doc = units("hello world");
        assert_eq!(text(&apply(&doc, &json!([6, [5, "there", "friend"]])).unwrap()), "hello there\nfriend");
        // Delete the first 6, keep the rest.
        assert_eq!(text(&apply(&doc, &json!([[6], 5])).unwrap()), "world");
        // Insert at the start: [0, "a"] then keep all.
        assert_eq!(text(&apply(&doc, &json!([[0, "> "], 11])).unwrap()), "> hello world");
        // UTF-16: an emoji is two units.
        assert_eq!(text(&apply(&units("a😀b"), &json!([3, [1, "c"]])).unwrap()), "a😀c");
    }

    #[test]
    fn refuses_changes_that_dont_fit() {
        let doc = units("abc");
        assert!(apply(&doc, &json!([2])).is_err());
        assert!(apply(&doc, &json!([4])).is_err());
        assert!(apply(&doc, &json!(["x"])).is_err());
    }

    #[test]
    fn orders_pushes_and_lets_late_windows_catch_up() {
        let mut table = Table::new();
        let now = Instant::now();
        let a = json!({ "clientID": "a", "text": "one" });
        let joined = step(&mut table, now, "s", "/f.yml", "host", true, "join", &a).unwrap().0;
        assert_eq!(joined["version"], 0);
        let b = json!({ "clientID": "b", "text": "ignored" });
        assert_eq!(step(&mut table, now, "s", "f.yml", "@amy", true, "join", &b).unwrap().0["doc"], "one");
        // A pushes at 0: accepted, sent to everyone.
        let push = json!({ "clientID": "a", "version": 0, "updates": [{ "clientID": "a", "changes": [3, [0, " two"]] }] });
        let (answer, events) = step(&mut table, now, "s", "f.yml", "host", true, "push", &push).unwrap();
        assert_eq!(answer["ok"], true);
        assert_eq!(events[0].1["version"], 0);
        // B also pushes at 0: turned away, pulls the one it missed.
        let late = json!({ "clientID": "b", "version": 0, "updates": [{ "clientID": "b", "changes": [[3, "1"]] }] });
        assert_eq!(step(&mut table, now, "s", "f.yml", "@amy", true, "push", &late).unwrap().0["ok"], false);
        let pulled = step(&mut table, now, "s", "f.yml", "@amy", true, "pull", &json!({ "clientID": "b", "version": 0 })).unwrap().0;
        assert_eq!(pulled["updates"].as_array().unwrap().len(), 1);
        // A viewer can't push.
        assert!(step(&mut table, now, "s", "f.yml", "@bob", false, "push", &push).is_err());
        // Both leave: the session ends.
        step(&mut table, now, "s", "f.yml", "host", true, "leave", &json!({ "clientID": "a" })).unwrap();
        step(&mut table, now, "s", "f.yml", "@amy", true, "leave", &json!({ "clientID": "b" })).unwrap();
        assert!(table.is_empty());
    }

    #[test]
    fn quiet_windows_leave() {
        let mut table = Table::new();
        let now = Instant::now();
        step(&mut table, now, "s", "f", "host", true, "join", &json!({ "clientID": "a", "text": "x" })).unwrap();
        step(&mut table, now + Duration::from_secs(100), "s", "g", "host", true, "join", &json!({ "clientID": "b", "text": "y" })).unwrap();
        assert_eq!(table.len(), 1);
    }
}
