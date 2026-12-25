use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Listener, Manager};

use crate::app::locks::LockExt;
use crate::AppState;

use super::account::api;

const GATHER: Duration = Duration::from_millis(1500);
const PER_SEND: usize = 40;
const MOST_WAITING: usize = 200;

#[derive(Default)]
struct Held {
    linked: HashSet<String>,
    waiting: HashMap<String, Vec<Value>>,
    sending: HashSet<String>,
}

fn held() -> &'static Mutex<Held> {
    static HELD: OnceLock<Mutex<Held>> = OnceLock::new();
    HELD.get_or_init(Default::default)
}

static ASKED: AtomicU64 = AtomicU64::new(0);

pub fn refresh(app: &AppHandle) {
    let turn = ASKED.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let linked = match api(&app, "GET", "/v2/me/discord", None).await {
            Ok(answer) => linked_here(&answer),
            Err(error) if error.contains("signed_out") || error.contains("not_found") => HashSet::new(),
            Err(_) => return,
        };
        if ASKED.load(Ordering::Relaxed) != turn {
            return;
        }
        let mut held = held().locked();
        held.waiting.retain(|id, _| linked.contains(id));
        held.linked = linked;
    });
}

fn linked_here(answer: &Value) -> HashSet<String> {
    let links = answer["links"].as_array().into_iter().flatten();
    links.filter(|one| one["here"] == true).filter_map(|one| one["serverId"].as_str().map(str::to_string)).collect()
}

pub fn forget() {
    ASKED.fetch_add(1, Ordering::Relaxed);
    let mut held = held().locked();
    held.linked.clear();
    held.waiting.clear();
}

pub fn watch(app: &AppHandle) {
    let handle = app.clone();
    app.listen_any("server-status", move |event| {
        let Ok(value) = serde_json::from_str::<Value>(event.payload()) else { return };
        let Some(id) = value["serverId"].as_str() else { return };
        match value["status"].as_str() {
            Some("stopped") => tell(&handle, id, json!({ "kind": "off" })),
            Some("crashed") => tell(&handle, id, json!({ "kind": "crash" })),
            _ => {}
        }
    });
}

pub fn heard(app: &AppHandle, id: &str, line: &str) {
    if !held().locked().linked.contains(id) {
        return;
    }
    if let Some(said) = said(line) {
        tell(app, id, said);
    }
}

fn said(line: &str) -> Option<Value> {
    if crate::is_ready_line(line) && !line.contains('<') {
        return Some(json!({ "kind": "on" }));
    }
    let seen = crate::server::logs::classify(line)?;
    match seen.kind.as_str() {
        "Chat" => Some(json!({ "kind": "chat", "who": seen.player, "text": seen.text.chars().take(400).collect::<String>() })),
        "Join" => Some(json!({ "kind": "join", "who": seen.player })),
        "Leave" => Some(json!({ "kind": "leave", "who": seen.player })),
        _ => None,
    }
}

fn tell(app: &AppHandle, id: &str, line: Value) {
    let mut held = held().locked();
    if !held.linked.contains(id) {
        return;
    }
    let waiting = held.waiting.entry(id.to_string()).or_default();
    if waiting.len() >= MOST_WAITING {
        waiting.remove(0);
    }
    waiting.push(line);
    if !held.sending.insert(id.to_string()) {
        return;
    }
    drop(held);
    let (app, id) = (app.clone(), id.to_string());
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(GATHER).await;
            let Some(lines) = take(&id) else { return };
            let sent = api(&app, "POST", "/v2/me/discord/say", Some(json!({ "serverId": id, "lines": lines }))).await;
            match sent {
                Err(error) if error.contains("not_found") => refresh(&app),
                Err(error) if error.contains("slow_down") => tokio::time::sleep(Duration::from_secs(20)).await,
                _ => {}
            }
        }
    });
}

fn take(id: &str) -> Option<Vec<Value>> {
    let mut held = held().locked();
    let lines: Vec<Value> = held.waiting.get_mut(id).map(|all| all.drain(..all.len().min(PER_SEND)).collect()).unwrap_or_default();
    if lines.is_empty() {
        held.waiting.remove(id);
        held.sending.remove(id);
        return None;
    }
    Some(lines)
}

pub fn chat_line(who: &str, text: &str) -> String {
    let clean = |text: &str, most: usize| -> String {
        text.chars().filter(|one| !one.is_control() && *one != '§').take(most).collect::<String>().trim().to_string()
    };
    let said = json!({
        "text": "[Discord] ", "color": "blue",
        "extra": [{ "text": clean(who, 32), "color": "aqua" }, { "text": format!(" {}", clean(text, 256)), "color": "white" }],
    });
    format!("tellraw @a {said}")
}

pub fn on_message(app: &AppHandle, value: &Value) {
    let server = value["server"].as_str().unwrap_or_default().to_string();
    match value["type"].as_str() {
        Some("discord_links") => refresh(app),
        Some("discord_chat") if held().locked().linked.contains(&server) => {
            let line = chat_line(value["who"].as_str().unwrap_or_default(), value["text"].as_str().unwrap_or_default());
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<AppState>();
                if crate::server::schedule::server_on(&app, &state, &server).unwrap_or(false) {
                    crate::server::schedule::say_to(&app, &state, &server, &line);
                }
            });
        }
        Some("discord_ask") if held().locked().linked.contains(&server) => {
            let (app, id) = (app.clone(), value["id"].as_str().unwrap_or_default().to_string());
            let start = value["what"] == "start";
            tauri::async_runtime::spawn(async move {
                let answer = if start { start_server(&app, &server).await } else { status_of(&app, &server).await };
                let _ = api(&app, "POST", "/v2/me/discord/answer", Some(json!({ "id": id, "answer": answer }))).await;
            });
        }
        _ => {}
    }
}

fn state_of(app: &AppHandle, id: &str) -> &'static str {
    let Ok(instance) = crate::instance_by_id(app, id) else { return "missing" };
    let view = crate::instance_view(instance, &app.state::<AppState>());
    match (view.status.as_str(), view.ready) {
        ("running", true) => "running",
        ("running", false) => "starting",
        ("stopping", _) => "stopping",
        ("crashed", _) => "crashed",
        _ => "stopped",
    }
}

async fn status_of(app: &AppHandle, id: &str) -> Value {
    let (app, id) = (app.clone(), id.to_string());
    let read = tauri::async_runtime::spawn_blocking(move || {
        let state = state_of(&app, &id);
        let mut answer = json!({ "state": state });
        if state != "running" {
            return answer;
        }
        if let Ok(ping) = crate::web_invoke(&app, "get_server_ping", &json!({ "id": id })) {
            for key in ["online", "max", "names"] {
                answer[key] = ping[key].clone();
            }
        }
        if let Ok(tps) = crate::web_invoke(&app, "get_tps_snapshot", &json!({ "id": id })) {
            answer["tps"] = tps["tps"].clone();
        }
        answer
    });
    read.await.unwrap_or_else(|_| json!({ "state": "stopped" }))
}

async fn start_server(app: &AppHandle, id: &str) -> Value {
    let state = state_of(app, id);
    if matches!(state, "running" | "starting") {
        return json!({ "state": state });
    }
    if state == "missing" {
        return json!({ "state": "failed" });
    }
    let started = crate::start_instance_as(app.clone(), app.state::<AppState>().inner(), id.to_string(), false).await;
    crate::record_audit(
        app,
        id,
        "Server",
        "Start from Discord",
        started.as_ref().err().map(String::as_str).unwrap_or("Someone in the linked channel used /start."),
    );
    json!({ "state": if started.is_ok() { "starting" } else { "failed" } })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_what_to_tell() {
        let line = |text: &str| said(&format!("[12:00:00] [Server thread/INFO]: {text}"));
        assert_eq!(line("<Steve> hi there"), Some(json!({ "kind": "chat", "who": "Steve", "text": "hi there" })));
        assert_eq!(line("Steve joined the game"), Some(json!({ "kind": "join", "who": "Steve" })));
        assert_eq!(line("Steve left the game"), Some(json!({ "kind": "leave", "who": "Steve" })));
        assert_eq!(line("Done (3.1s)! For help, type \"help\""), Some(json!({ "kind": "on" })));
        assert_eq!(line("<Steve> Done (3.1s)! haha").unwrap()["kind"], "chat");
        assert_eq!(line("Steve issued server command: /login secret"), None);
        assert_eq!(line("Loaded 7 recipes"), None);
    }

    #[test]
    fn a_message_cannot_become_a_command() {
        let line = chat_line("a\"},{\"x", "hi\nstop\r§c\0op me");
        assert!(!line.contains(['\n', '\r', '\0', '§']), "{line}");
        let said: Value = serde_json::from_str(line.strip_prefix("tellraw @a ").unwrap()).unwrap();
        assert_eq!(said["extra"][0]["text"], "a\"},{\"x");
        assert_eq!(said["extra"][1]["text"], " histopcop me");
        assert!(crate::server::launch::console_line(&line).is_ok());
    }

    #[test]
    fn only_servers_on_this_pc() {
        let answer = json!({ "links": [{ "serverId": "a", "here": true }, { "serverId": "b", "here": false }] });
        assert_eq!(linked_here(&answer), HashSet::from(["a".to_string()]));
    }
}
