use crate::app::data_root::MonolabDirs;
use crate::app::locks::LockExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

use crate::agent::claude_agent;
use crate::agent::claude_chat::{ChatLine, ChatSession, ChatState};

const HISTORY_LINES: usize = 600;
const TOKEN_VAR: &str = "MONOLAB_MCP_TOKEN";

struct Session {
    server: String,
    mode: String,
    model: String,
    turn: Option<Child>,
    account: String,
    session: String,
    effort: String,
    pipe: Option<std::process::ChildStdin>,
    pending: HashMap<String, (Value, String)>,
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static ALL: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    ALL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn is_codex(id: &str) -> bool {
    id.starts_with("codex")
}

pub fn find_codex(app: &AppHandle) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["codex.exe", "codex.cmd"] } else { &["codex"] };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for name in names {
                let one = dir.join(name);
                if one.is_file() {
                    return Some(one);
                }
            }
        }
    }
    if cfg!(windows) {
        if let Ok(roaming) = app.path().data_dir() {
            let npm = roaming.join("npm").join("codex.cmd");
            if npm.is_file() {
                return Some(npm);
            }
        }
        if let Ok(local) = app.path().local_data_dir() {
            let bundled = std::fs::read_dir(local.join("OpenAI").join("Codex").join("bin"))
                .ok()?
                .flatten()
                .map(|entry| entry.path().join("codex.exe"))
                .filter(|one| one.is_file())
                .max_by_key(|one| one.metadata().and_then(|meta| meta.modified()).ok());
            if bundled.is_some() {
                return bundled;
            }
        }
    }
    None
}

use super::claude_accounts::{ClaudeAccount, ClaudeAccounts};
#[derive(Default, serde::Deserialize, serde::Serialize)]
struct Profiles {
    names: std::collections::BTreeMap<String, String>,
    servers: HashMap<String, String>,
}

fn profiles(app: &AppHandle) -> Profiles {
    store_file(app, "codex-accounts.json").map(|file| crate::app::store::read_or_default(&file)).unwrap_or_default()
}

fn current(app: &AppHandle, server: &str) -> String {
    profiles(app).servers.remove(server).unwrap_or_else(|| "default".into())
}

fn home(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let root = app.path().monolab_data_dir().map_err(|e| e.to_string())?;
    let dir = if id == "default" {
        root.join("codex")
    } else if id.starts_with("acct") && id[4..].bytes().all(|b| b.is_ascii_digit()) {
        root.join("codex-accounts").join(id)
    } else {
        return Err("That account wasn't found.".into());
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn accounts(app: &AppHandle, server: &str, action: &str, id: &str, name: &str) -> Result<ClaudeAccounts, String> {
    static GUARD: Mutex<()> = Mutex::new(());
    let _guard = GUARD.locked();
    let mut data = profiles(app);
    if !matches!(action, "list" | "add") && id != "default" && !data.names.contains_key(id) {
        return Err("That account wasn't found.".into());
    }
    match action {
        "list" => {}
        "add" | "rename" => {
            let name = name.trim();
            if name.is_empty() || name.chars().count() > 40 {
                return Err("Account names must be 1–40 characters.".into());
            }
            let key = if action == "add" {
                format!("acct{}", stamp())
            } else if id != "default" {
                id.to_owned()
            } else {
                return Err("That account wasn't found.".into());
            };
            data.names.insert(key, name.into());
        }
        "use" => {
            data.servers.insert(server.into(), id.into());
        }
        "logout" | "remove" => {
            if action == "remove" && id == "default" {
                return Err("The default account can't be deleted.".into());
            }
            if sessions().locked().values().any(|one| one.account == id && one.turn.is_some()) {
                return Err("Codex is still answering. Send it when it finishes.".into());
            }
            let auth = home(app, id)?.join("auth.json");
            if auth.is_file() {
                std::fs::remove_file(auth).map_err(|e| format!("Could not sign out: {e}"))?;
            }
            if action == "remove" {
                data.names.remove(id);
                data.servers.retain(|_, v| v != id);
            }
        }
        _ => return Err("That account wasn't found.".into()),
    }
    if action != "list" {
        crate::app::store::write(&store_file(app, "codex-accounts.json")?, &serde_json::to_string(&data).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    let current = data.servers.remove(server).unwrap_or_else(|| "default".into());
    let mut accounts = Vec::new();
    for (id, name) in std::iter::once(("default".to_string(), "Default account".to_string())).chain(data.names) {
        let auth = home(app, &id)?.join("auth.json");
        let (email, plan) = std::fs::read_to_string(&auth).map(|text| account_of(&text)).unwrap_or_default();
        accounts.push(ClaudeAccount { id, name, logged_in: auth.is_file(), email, plan, display_name: String::new() });
    }
    Ok(ClaudeAccounts { accounts, current })
}

fn stamp() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()
}

#[derive(Clone, Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CodexModel {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub efforts: Vec<String>,
}

pub fn models(app: &AppHandle, server: &str) -> Vec<CodexModel> {
    let Some(text) = home(app, &current(app, server)).ok().and_then(|dir| std::fs::read_to_string(dir.join("models_cache.json")).ok())
    else {
        return Vec::new();
    };
    let Ok(doc) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let mut list: Vec<(i64, CodexModel)> = doc
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|one| one.get("visibility").and_then(Value::as_str).unwrap_or("list") == "list")
        .filter_map(|one| {
            let slug = one.get("slug").and_then(Value::as_str)?.to_string();
            Some((
                one.get("priority").and_then(Value::as_i64).unwrap_or(1000),
                CodexModel {
                    name: one.get("display_name").and_then(Value::as_str).unwrap_or(&slug).to_string(),
                    description: one.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                    efforts: one["supported_reasoning_levels"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v["effort"].as_str())
                        .filter(|v| matches!(*v, "low" | "medium" | "high" | "xhigh"))
                        .map(str::to_owned)
                        .collect(),
                    slug,
                },
            ))
        })
        .collect();
    list.sort_by_key(|one| one.0);
    list.into_iter().map(|one| one.1).collect()
}

fn configured_model(app: &AppHandle, server: &str) -> Option<String> {
    let text = std::fs::read_to_string(home(app, &current(app, server)).ok()?.join("config.toml")).ok()?;
    text.lines().map(str::trim).take_while(|line| !line.starts_with('[')).find_map(|line| {
        let (key, value) = line.split_once('=')?;
        (key.trim() == "model").then(|| value.trim().trim_matches(['"', '\'']).to_string())
    })
}

fn usable_model(app: &AppHandle, server: &str, chosen: &str) -> String {
    if !chosen.is_empty() {
        return chosen.to_string();
    }
    let list = models(app, server);
    match (configured_model(app, server), list.first()) {
        (Some(set), _) if list.iter().any(|one| one.slug == set) => String::new(),
        (_, Some(best)) => best.slug.clone(),
        _ => String::new(),
    }
}

pub fn logged_in(app: &AppHandle, server: &str) -> bool {
    home(app, &current(app, server)).ok().is_some_and(|dir| dir.join("auth.json").is_file())
}

pub fn account_of(text: &str) -> (String, String) {
    use base64::Engine;
    let Ok(doc) = serde_json::from_str::<Value>(text) else { return Default::default() };
    let Some(token) = doc["tokens"]["id_token"].as_str() else { return Default::default() };
    let Some(body) = token.split('.').nth(1) else { return Default::default() };
    let Ok(raw) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body.trim_end_matches('=')) else { return Default::default() };
    let Ok(claims) = serde_json::from_slice::<Value>(&raw) else { return Default::default() };
    let email = claims["email"].as_str().unwrap_or("").to_string();
    let plan = claims["https://api.openai.com/auth"]["chatgpt_plan_type"].as_str().unwrap_or("").to_string();
    let plan = plan.chars().next().map(|first| first.to_uppercase().collect::<String>() + &plan[first.len_utf8()..]).unwrap_or_default();
    (email, plan)
}

pub fn account(app: &AppHandle, server: &str) -> (String, String) {
    home(app, &current(app, server))
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join("auth.json")).ok())
        .map(|text| account_of(&text))
        .unwrap_or_default()
}

fn command_for(program: &Path) -> std::process::Command {
    if program.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd")) {
        let mut one = crate::hidden_command("cmd");
        one.arg("/c").arg(program);
        one
    } else {
        crate::hidden_command(program)
    }
}

pub fn login(app: &AppHandle, id: &str) -> Result<(), String> {
    let codex = find_codex(app).ok_or("Codex is not installed on this computer. Install it as shown, then try again.")?;
    let mut command = command_for(&codex);
    let dir = home(app, id)?;
    command.env("CODEX_HOME", &dir).arg("login");
    let modified = || dir.join("auth.json").metadata().ok()?.modified().ok();
    let before = modified();
    crate::agent::claude_accounts::drive_login(app, command, &|| {
        let now = modified();
        now.is_some() && now != before
    })
}

fn emit(app: &AppHandle, id: &str, line: String, exited: bool) {
    let _ = app.emit("claude-chat", ChatLine { id: id.to_string(), line, exited });
}

fn store_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join(name))
}

fn threads(app: &AppHandle) -> HashMap<String, String> {
    store_file(app, "codex-threads-app.json").map(|file| crate::app::store::read_or_default(&file)).unwrap_or_default()
}

fn set_thread(app: &AppHandle, server: &str, thread: Option<&str>) {
    static GUARD: Mutex<()> = Mutex::new(());
    let _guard = GUARD.locked();
    let mut all = threads(app);
    match thread {
        Some(one) => all.insert(server.to_string(), one.to_string()),
        None => all.remove(server),
    };
    if let (Ok(file), Ok(text)) = (store_file(app, "codex-threads-app.json"), serde_json::to_string_pretty(&all)) {
        let _ = crate::app::store::write(&file, &text);
    }
}

fn valid(session: &str) -> bool {
    session == "codex"
        || session.strip_prefix("codex:").is_some_and(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}
fn thread_key(server: &str, session: &str) -> String {
    if session == "codex" {
        server.to_owned()
    } else {
        format!("{server}/{session}")
    }
}
fn transcript(app: &AppHandle, server: &str, session: &str) -> Result<PathBuf, String> {
    if !valid(session) {
        return Err("The conversation has ended. Please open it again.".into());
    }
    let dir = crate::instance_data_dir(app, server)?;
    Ok(if session == "codex" { dir.join("codex-chat.jsonl") } else { dir.join(format!("codex-chat-{}.jsonl", &session[6..])) })
}

fn remember(app: &AppHandle, server: &str, session: &str, line: &str) {
    let Ok(file) = transcript(app, server, session) else { return };
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut out) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(out, "{line}");
    }
}

fn sandbox(mode: &str) -> Result<&'static str, String> {
    match mode {
        "" | "default" => Ok("read-only"),
        "acceptEdits" => Ok("workspace-write"),
        "bypassPermissions" => Ok("danger-full-access"),
        _ => Err("Unknown permission mode.".into()),
    }
}

fn model_name(model: &str) -> Result<String, String> {
    let model = model.trim();
    if model.is_empty() || model == "default" {
        return Ok(String::new());
    }
    if model.len() < 64 && model.chars().all(|one| one.is_ascii_alphanumeric() || matches!(one, '-' | '.' | '_')) {
        Ok(model.to_string())
    } else {
        Err("Unknown model.".into())
    }
}

pub fn state(server: &str, session: &str) -> ChatState {
    let all = sessions().locked();
    let Some((id, one)) = all.iter().find(|(_, one)| one.server == server && one.session == session) else { return ChatState::default() };
    let mut pending = Vec::new();
    if one.turn.is_some() {
        pending.push(json!({"type":"system","subtype":"init","session_id":session}).to_string());
    }
    pending.extend(one.pending.values().map(|(_, line)| line.clone()));
    ChatState { id: id.clone(), session: session.into(), pending, ..Default::default() }
}

pub fn open(app: &AppHandle, server: &str, session: &str, mode: &str, model: &str, effort: &str) -> Result<String, String> {
    sandbox(mode)?;
    transcript(app, server, session)?;
    let model = model_name(model)?;
    claude_agent::workspace(app, server)?;
    let account = current(app, server);
    let mut all = sessions().locked();
    if let Some((id, _)) = all.iter().find(|(_, one)| one.server == server && one.session == session) {
        return Ok(id.clone());
    }
    let id = format!("codex{}", stamp());
    all.insert(
        id.clone(),
        Session {
            server: server.into(),
            session: session.into(),
            account,
            mode: mode.into(),
            model,
            effort: effort.into(),
            turn: None,
            pipe: None,
            pending: HashMap::new(),
        },
    );
    Ok(id)
}

pub fn set_effort(id: &str, effort: &str) -> Result<(), String> {
    sessions().locked().get_mut(id).ok_or("The conversation has ended. Please open it again.")?.effort = effort.into();
    Ok(())
}

pub fn set_model(id: &str, model: &str) -> Result<(), String> {
    let model = model_name(model)?;
    let mut all = sessions().locked();
    all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?.model = model;
    Ok(())
}

pub fn set_mode(id: &str, mode: &str) -> Result<(), String> {
    sandbox(mode)?;
    let mut all = sessions().locked();
    all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?.mode = mode.to_string();
    Ok(())
}

fn toml_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

fn prompt_parts(app: &AppHandle, server: &str, content: &Value) -> Result<(String, Vec<PathBuf>), String> {
    use base64::Engine;
    if let Some(text) = content.as_str() {
        return Ok((text.to_string(), Vec::new()));
    }
    let mut words = Vec::new();
    let mut images = Vec::new();
    let workspace = claude_agent::workspace(app, server)?;
    for block in content.as_array().ok_or("The content to send is invalid.")? {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => words.push(block.get("text").and_then(Value::as_str).unwrap_or("").to_string()),
            Some("image") => {
                let source = block.get("source").cloned().unwrap_or_default();
                let data = source.get("data").and_then(Value::as_str).unwrap_or("");
                let kind = source.get("media_type").and_then(Value::as_str).unwrap_or("image/png");
                let ext = kind.rsplit('/').next().unwrap_or("png");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data.as_bytes())
                    .map_err(|_| "Could not read the attached picture.".to_string())?;
                let saved = claude_agent::attach(app, server, &format!("image.{ext}"), &bytes)?;
                images.push(workspace.join(saved));
            }
            _ => {}
        }
    }
    Ok((words.join("\n"), images))
}

fn rpc(pipe: &mut impl Write, msg: Value) -> Result<(), String> {
    writeln!(pipe, "{msg}").and_then(|_| pipe.flush()).map_err(|e| e.to_string())
}
fn initialize(pipe: &mut impl Write) -> Result<(), String> {
    rpc(
        pipe,
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"monolab","title":"Monolab","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}}}),
    )
}
fn ready(pipe: &mut impl Write) -> Result<(), String> {
    rpc(pipe, json!({"method":"initialized"}))
}
fn launch(app: &AppHandle, account: &str) -> Result<std::process::Command, String> {
    let codex = find_codex(app).ok_or("Codex is not installed on this computer. Install it as shown, then try again.")?;
    let mut cmd = command_for(&codex);
    cmd.env("CODEX_HOME", home(app, account)?).arg("app-server").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    Ok(cmd)
}
#[derive(Default, serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    primary: Option<Window>,
    secondary: Option<Window>,
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    used_percent: f64,
    window_duration_mins: Option<i64>,
    resets_at: Option<i64>,
}

pub fn limits(app: &AppHandle, server: &str) -> Result<Limits, String> {
    let account = current(app, server);
    if !home(app, &account)?.join("auth.json").is_file() {
        return Ok(Limits::default());
    }
    let mut child = launch(app, &account)?.current_dir(home(app, &account)?).spawn().map_err(|e| e.to_string())?;
    let mut pipe = child.stdin.take().ok_or("Could not read Codex output.")?;
    let out = child.stdout.take().ok_or("Could not read Codex output.")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        if initialize(&mut pipe).is_err() {
            return;
        }
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            if msg["id"] == 1 {
                if ready(&mut pipe).and_then(|_| rpc(&mut pipe, json!({"id":2,"method":"account/rateLimits/read","params":{}}))).is_err() {
                    break;
                }
            } else if msg["id"] == 2 {
                let _ = tx.send(msg["result"]["rateLimits"].clone());
                break;
            }
        }
    });
    let result = rx.recv_timeout(std::time::Duration::from_secs(12)).unwrap_or_default();
    crate::kill_process_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
    Ok(serde_json::from_value(result).unwrap_or_default())
}

fn approval(msg: &Value, changes: &HashMap<String, Value>, key: &str) -> Option<Value> {
    let p = &msg["params"];
    let (tool, input) = match msg["method"].as_str()? {
        "item/commandExecution/requestApproval" => {
            ("Bash", json!({"command":p["command"],"cwd":p["cwd"],"network":p["networkApprovalContext"]}))
        }
        "item/fileChange/requestApproval" => ("Edit", json!({"changes":changes.get(p["itemId"].as_str()?), "grantRoot":p["grantRoot"]})),
        "item/permissions/requestApproval" => ("Permissions", p["permissions"].clone()),
        "mcpServer/elicitation/request" => ("MCP", p.clone()),
        "item/tool/requestUserInput" => (
            "AskUserQuestion",
            json!({"questions":p["questions"].as_array()?.iter().map(|q|json!({"question":q["question"],"options":q["options"].as_array().cloned().unwrap_or_default()})).collect::<Vec<_>>() }),
        ),
        _ => return None,
    };
    Some(
        json!({"type":"control_request","request_id":key,"request":{"subtype":"can_use_tool","tool_name":tool,"description":p["reason"],"input":input}}),
    )
}

fn decision(msg: &Value, allow: bool, input: &Value) -> Value {
    let result = match msg["method"].as_str().unwrap_or_default() {
        "item/permissions/requestApproval" => {
            json!({"permissions":if allow{msg["params"]["permissions"].clone()}else{json!({})},"scope":"turn"})
        }
        "mcpServer/elicitation/request" => {
            json!({"action":if allow{"accept"}else{"decline"},"content":if allow{json!({})}else{Value::Null}})
        }
        "item/tool/requestUserInput" => {
            let mut answers = json!({});
            if allow {
                for q in msg["params"]["questions"].as_array().into_iter().flatten() {
                    if let (Some(id), Some(question)) = (q["id"].as_str(), q["question"].as_str()) {
                        answers[id] = json!({"answers":[input["answers"][question]]});
                    }
                }
            }
            json!({"answers":answers})
        }
        _ => json!({"decision":if allow{"accept"}else{"decline"}}),
    };
    json!({"id":msg["id"],"result":result})
}

pub fn answer(id: &str, key: &str, allow: bool, input: Option<String>) -> Result<(), String> {
    let mut all = sessions().locked();
    let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
    let (msg, _) = one.pending.get(key).ok_or("The conversation has ended. Please open it again.")?;
    let result = decision(msg, allow, &input.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default());
    rpc(one.pipe.as_mut().ok_or("Codex stopped.")?, result)?;
    one.pending.remove(key);
    Ok(())
}

fn updates(method: &str, p: &Value) -> Vec<Value> {
    match method {
        "item/agentMessage/delta" => {
            vec![json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":p["delta"]}}})]
        }
        "thread/tokenUsage/updated" => {
            let u = &p["tokenUsage"];
            vec![
                json!({"type":"monolab_context","total":u["last"]["totalTokens"],"max":u["modelContextWindow"],"categories":[{"name":"Input","tokens":u["last"]["inputTokens"]},{"name":"Output","tokens":u["last"]["outputTokens"]}]}),
            ]
        }
        "account/rateLimits/updated" => vec![json!({"type":"codex_limits","limits":p["rateLimits"]})],
        "item/started" | "item/completed" => {
            let mut item = p["item"].clone();
            let kind = match item["type"].as_str() {
                Some("agentMessage") => "agent_message",
                Some("commandExecution") => "command_execution",
                Some("mcpToolCall") => "mcp_tool_call",
                Some("fileChange") => "file_change",
                Some("webSearch") => "web_search",
                _ => return vec![],
            };
            item["type"] = json!(kind);
            item["aggregated_output"] = item["aggregatedOutput"].clone();
            item["exit_code"] = item["exitCode"].clone();
            if let Some(changes) = item["changes"].as_array_mut() {
                for change in changes {
                    change["kind"] = change["kind"]["type"].clone();
                }
            }
            translate(&json!({"type":method.replace('/',"."),"item":item}))
        }
        _ => vec![],
    }
}

pub fn send(app: &AppHandle, id: &str, content: &str) -> Result<(), String> {
    let content: Value = serde_json::from_str(content).map_err(|e| format!("The content to send is invalid: {e}"))?;
    let (server, session, mode, model, effort) = {
        let all = sessions().locked();
        let one = all.get(id).ok_or("The conversation has ended. Please open it again.")?;
        (one.server.clone(), one.session.clone(), one.mode.clone(), one.model.clone(), one.effort.clone())
    };
    let account = current(app, &server);
    let instance = crate::agent::team_agent::instance_for(app, &server)?;
    let dir = claude_agent::workspace(app, &server)?;
    let (url, token) = crate::agent::mcp::ensure_running(app)?;
    let (prompt, images) = prompt_parts(app, &server, &content)?;
    let key = thread_key(&server, &session);
    let saved = threads(app);
    let thread = saved.get(&key);
    if thread.is_none() {
        crate::agent::team_agent::new_chat(&server);
    }
    let mut command = launch(app, &account)?;
    command.current_dir(&dir).env(TOKEN_VAR, token);
    command.arg("-c").arg(format!("mcp_servers.monolab.url={}", toml_string(&format!("{url}?server={server}"))));
    command.arg("-c").arg(format!("mcp_servers.monolab.bearer_token_env_var={}", toml_string(TOKEN_VAR)));
    let policy = match mode.as_str() {
        "bypassPermissions" => "never",
        "default" => "untrusted",
        _ => "on-request",
    };
    let mut params = json!({
        "sandbox":sandbox(&mode)?,
        "approvalPolicy":policy,
        "cwd":dir,
        "developerInstructions":claude_agent::briefing_for(app,&instance,&dir)+&crate::agent::skills::summary(app,&server)
    });
    let model = usable_model(app, &server, &model);
    if !model.is_empty() {
        params["model"] = json!(model);
    }
    let method = if let Some(thread) = thread {
        params["threadId"] = json!(thread);
        if let Some(path) = saved.get(&format!("path/{key}")) {
            params["path"] = json!(path);
        }
        "thread/resume"
    } else {
        "thread/start"
    };
    let mut input = vec![json!({"type":"text","text":prompt})];
    input.extend(images.into_iter().map(|path| json!({"type":"localImage","path":path})));
    let mut turn = json!({"input":input});
    if matches!(effort.as_str(), "low" | "medium" | "high" | "xhigh")
        && models(app, &server).iter().find(|one| one.slug == model).is_none_or(|one| one.efforts.contains(&effort))
    {
        turn["effort"] = json!(effort);
    }
    let out = {
        let mut all = sessions().locked();
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        if one.turn.is_some() {
            return Err("Codex is still answering. Send it when it finishes.".into());
        }
        let mut child = command.spawn().map_err(|e| format!("Could not start Codex: {e}"))?;
        let mut pipe = child.stdin.take().ok_or("Could not read Codex output.")?;
        let out = child.stdout.take().ok_or("Could not read Codex output.")?;
        if let Err(e) = initialize(&mut pipe) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        one.account = account;
        one.turn = Some(child);
        one.pipe = Some(pipe);
        out
    };
    let user = json!({"type":"user","message":{"role":"user","content":content}}).to_string();
    remember(app, &server, &session, &user);
    emit(app, id, user, false);
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        let mut changes = HashMap::new();
        let nonce = stamp();
        let run = || -> Result<(), String> {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                let event = msg["method"].as_str().unwrap_or("");
                let p = &msg["params"];
                if !msg["id"].is_null() {
                    let mut all = sessions().locked();
                    let one = all.get_mut(&id).ok_or("Codex stopped.")?;
                    let pipe = one.pipe.as_mut().ok_or("Codex stopped.")?;
                    if !event.is_empty() {
                        let request = format!("codex-{nonce}-{}", msg["id"]);
                        if let Some(card) = approval(&msg, &changes, &request) {
                            let line = card.to_string();
                            one.pending.insert(request, (msg, line.clone()));
                            emit(&app, &id, line, false);
                        } else {
                            rpc(pipe, json!({"id":msg["id"],"error":{"code":-32601,"message":"Unsupported request"}}))?;
                        }
                        continue;
                    }
                    if let Some(error) = msg["error"]["message"].as_str() {
                        return Err(error.into());
                    }
                    match msg["id"].as_i64() {
                        Some(1) => {
                            ready(pipe)?;
                            rpc(pipe, json!({"id":2,"method":method,"params":params}))?;
                        }
                        Some(2) => {
                            let result = &msg["result"];
                            let tid = result["thread"]["id"].as_str().ok_or("Codex stopped.")?;
                            set_thread(&app, &key, Some(tid));
                            if let Some(path) = result["thread"]["path"].as_str() {
                                set_thread(&app, &format!("path/{key}"), Some(path));
                            }
                            turn["threadId"] = json!(tid);
                            let init = json!({"type":"system","subtype":"init","session_id":session,"model":result["model"]}).to_string();
                            remember(&app, &server, &session, &init);
                            emit(&app, &id, init, false);
                            rpc(pipe, json!({"id":3,"method":"turn/start","params":turn}))?;
                        }
                        _ => {}
                    }
                    continue;
                }
                if event == "turn/completed" {
                    return if p["turn"]["status"] == "failed" {
                        Err(p["turn"]["error"]["message"].as_str().unwrap_or("Codex stopped.").into())
                    } else {
                        Ok(())
                    };
                }
                if event == "item/started" && p["item"]["type"] == "fileChange" {
                    if let Some(key) = p["item"]["id"].as_str() {
                        changes.insert(key.to_owned(), p["item"]["changes"].clone());
                    }
                }
                for update in updates(event, p) {
                    let line = update.to_string();
                    if !matches!(update["type"].as_str(), Some("stream_event" | "codex_limits")) {
                        remember(&app, &server, &session, &line);
                    }
                    emit(&app, &id, line, false);
                }
            }
            Err("Codex stopped.".into())
        };
        let result = run();
        let mut all = sessions().locked();
        let Some(one) = all.get_mut(&id) else { return };
        let interrupted = one.pipe.take().is_none();
        one.pending.clear();
        if let Some(mut child) = one.turn.take() {
            if child.try_wait().ok().flatten().is_none() {
                crate::kill_process_tree(child.id());
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        let line = match result {
            Err(e) if !interrupted => json!({"type":"result","is_error":true,"result":e}),
            _ => json!({"type":"result","subtype":"success"}),
        }
        .to_string();
        remember(&app, &server, &session, &line);
        emit(&app, &id, line, false);
    });
    Ok(())
}

fn tool_use(id: &str, name: &str, input: Value) -> Value {
    json!({ "type": "assistant", "message": { "role": "assistant", "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] } })
}

fn tool_result(id: &str, content: &str, failed: bool) -> Value {
    json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": id, "content": content, "is_error": failed }] } })
}

fn mcp_text(result: &Value) -> String {
    result
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| blocks.iter().filter_map(|one| one.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

fn translate(event: &Value) -> Vec<Value> {
    let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
    let item = event.get("item").cloned().unwrap_or_default();
    let item_id = item.get("id").and_then(Value::as_str).unwrap_or("item");
    let item_kind = item.get("type").and_then(Value::as_str).unwrap_or("");
    let s = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    match (kind, item_kind) {
        ("thread.started", _) => vec![json!({ "type": "system", "subtype": "init", "model": "Codex" })],
        ("item.completed", "agent_message") => {
            vec![json!({ "type": "assistant", "message": { "role": "assistant", "content": [{ "type": "text", "text": s("text") }] } })]
        }
        ("item.started", "command_execution") => vec![tool_use(item_id, "Bash", json!({ "command": s("command") }))],
        ("item.completed", "command_execution") => {
            let failed = item.get("exit_code").and_then(Value::as_i64).is_some_and(|code| code != 0);
            vec![tool_use(item_id, "Bash", json!({ "command": s("command") })), tool_result(item_id, &s("aggregated_output"), failed)]
        }
        ("item.started", "mcp_tool_call") => {
            let name = format!("mcp__{}__{}", s("server"), s("tool"));
            vec![tool_use(item_id, &name, item.get("arguments").cloned().unwrap_or_else(|| json!({})))]
        }
        ("item.completed", "mcp_tool_call") => {
            let name = format!("mcp__{}__{}", s("server"), s("tool"));
            let error = item.get("error").and_then(|one| one.get("message").and_then(Value::as_str).or(one.as_str())).unwrap_or("");
            let output = item.get("result").map(mcp_text).unwrap_or_default();
            let flagged = item.get("result").is_some_and(|result| {
                [result.get("isError"), result.get("is_error")].into_iter().flatten().any(|one| one.as_bool() == Some(true))
            });
            vec![
                tool_use(item_id, &name, item.get("arguments").cloned().unwrap_or_else(|| json!({}))),
                tool_result(
                    item_id,
                    if error.is_empty() { &output } else { error },
                    flagged || !error.is_empty() || s("status") == "failed",
                ),
            ]
        }
        ("item.completed", "file_change") => {
            let files: Vec<String> = item
                .get("changes")
                .and_then(Value::as_array)
                .map(|all| {
                    all.iter()
                        .map(|one| {
                            format!(
                                "{} {}",
                                one.get("kind").and_then(Value::as_str).unwrap_or("update"),
                                one.get("path").and_then(Value::as_str).unwrap_or("")
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            let failed = s("status") == "failed";
            vec![
                tool_use(item_id, "Edit", json!({ "file_path": files.first().cloned().unwrap_or_default() })),
                tool_result(item_id, &files.join("\n"), failed),
            ]
        }
        ("item.completed", "web_search") => {
            vec![tool_use(item_id, "WebSearch", json!({ "query": s("query") })), tool_result(item_id, "", false)]
        }
        ("item.completed", "error") if s("message").contains("is not advertised as supported") => Vec::new(),
        ("item.completed", "error") => vec![json!({ "type": "monolab_stderr", "text": s("message") })],
        ("turn.completed", _) => vec![json!({ "type": "result", "subtype": "success" })],
        ("turn.failed", _) => {
            let said = event.get("error").and_then(|one| one.get("message")).and_then(Value::as_str).unwrap_or("Codex stopped.");
            vec![json!({ "type": "result", "subtype": "error", "is_error": true, "result": said })]
        }
        ("error", _) => {
            let said = event.get("message").and_then(Value::as_str).unwrap_or("");
            if said.is_empty() {
                Vec::new()
            } else {
                vec![json!({ "type": "monolab_stderr", "text": said })]
            }
        }
        _ => Vec::new(),
    }
}

pub fn interrupt(_app: &AppHandle, id: &str) -> Result<(), String> {
    let mut all = sessions().locked();
    let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
    if let Some(child) = one.turn.as_mut() {
        crate::kill_process_tree(child.id());
        let _ = child.kill();
    }
    one.pipe = None;
    Ok(())
}

pub fn history(app: &AppHandle, server: &str, session: &str) -> Result<Vec<String>, String> {
    let Ok(text) = std::fs::read_to_string(transcript(app, server, session)?) else { return Ok(Vec::new()) };
    let lines: Vec<String> = text.lines().filter(|line| !line.trim().is_empty()).map(str::to_string).collect();
    let start = lines.len().saturating_sub(HISTORY_LINES);
    Ok(lines[start..].to_vec())
}

fn first_words(text: &str) -> String {
    text.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|value| value.get("type").and_then(Value::as_str) == Some("user"))
        .find_map(|value| {
            let content = value.get("message")?.get("content")?;
            let said = match content.as_str() {
                Some(said) => said,
                None => content
                    .as_array()?
                    .iter()
                    .filter(|one| one.get("type").and_then(Value::as_str) == Some("text"))
                    .find_map(|one| one.get("text").and_then(Value::as_str))?,
            };
            let line = said.split("<monolab-screen>").next()?.trim().lines().next()?.trim();
            (!line.is_empty()).then(|| line.chars().take(80).collect())
        })
        .unwrap_or_default()
}

pub fn list(app: &AppHandle, server: &str) -> Result<Vec<ChatSession>, String> {
    let dir = crate::instance_data_dir(app, server)?;
    if !dir.exists() {
        return Ok(vec![]);
    }
    let saved = threads(app);
    let mut list = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let session = if name == "codex-chat.jsonl" {
            "codex".into()
        } else if let Some(suffix) = name.strip_prefix("codex-chat-").and_then(|x| x.strip_suffix(".jsonl")) {
            format!("codex:{suffix}")
        } else {
            continue;
        };
        if !valid(&session) {
            continue;
        }
        let file = entry.path();
        let Ok(reader) = std::fs::File::open(&file) else { continue };
        let Some(Ok(text)) = BufReader::new(reader).lines().next() else { continue };
        let millis = |at: std::io::Result<std::time::SystemTime>| {
            at.ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map(|at| at.as_millis() as f64)
        };
        let meta = std::fs::metadata(&file).ok();
        let updated = meta.as_ref().and_then(|meta| millis(meta.modified())).unwrap_or(0.0);
        let created = meta.as_ref().and_then(|meta| millis(meta.created())).unwrap_or(updated);
        let all = sessions().locked();
        let live = all.iter().find(|(_, one)| one.server == server && one.session == session);
        list.push(ChatSession {
            id: session.clone(),
            title: saved.get(&format!("title/{}", thread_key(server, &session))).cloned().unwrap_or_else(|| first_words(&text)),
            updated,
            created,
            chat: live.map(|(id, _)| id.clone()).unwrap_or_default(),
            busy: live.is_some_and(|(_, one)| one.turn.is_some()),
        });
    }
    list.sort_by(|a, b| b.updated.total_cmp(&a.updated));
    Ok(list)
}

pub fn edit(app: &AppHandle, server: &str, session: &str, title: Option<String>) -> Result<(), String> {
    let file = transcript(app, server, session)?;
    let key = thread_key(server, session);
    if let Some(title) = title {
        set_thread(app, &format!("title/{key}"), Some(title.trim()));
        return Ok(());
    }
    let state = state(server, session);
    if !state.pending.is_empty() {
        return Err("Codex is still answering. Send it when it finishes.".into());
    }
    close(&state.id);
    for field in [key.clone(), format!("path/{key}"), format!("title/{key}")] {
        set_thread(app, &field, None);
    }
    if file.exists() {
        std::fs::remove_file(&file).map_err(|error| format!("Could not delete the conversation: {error}"))?;
    }
    Ok(())
}

pub fn has_history(app: &AppHandle, server: &str) -> bool {
    threads(app).keys().any(|k| k == server || k.starts_with(&format!("{server}/codex:")))
}

pub fn close(id: &str) {
    if let Some(mut one) = sessions().locked().remove(id) {
        if let Some(child) = one.turn.as_mut() {
            crate::kill_process_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub fn close_all() {
    let ids: Vec<String> = sessions().locked().keys().cloned().collect();
    for id in ids {
        close(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_chats_separate() {
        assert!(valid("codex:01234567-89ab-cdef-0123-456789abcdef"));
        assert!(!valid("codex:../other"));
        assert_eq!(thread_key("abc", "codex"), "abc");
        assert_ne!(thread_key("abc", "codex"), thread_key("abc", "codex:other"));
    }

    #[test]
    fn handles_rpc() {
        let msg = json!({"id":42,"method":"item/commandExecution/requestApproval","params":{"command":"echo ok"}});
        assert_eq!(approval(&msg, &HashMap::new(), "key").unwrap()["request"]["input"]["command"], "echo ok");
        assert_eq!(decision(&msg, false, &Value::Null), json!({"id":42,"result":{"decision":"decline"}}));
        assert_eq!(decision(&msg, true, &Value::Null)["result"]["decision"], "accept");
        assert_eq!(updates("item/agentMessage/delta", &json!({"delta":"hi"}))[0]["event"]["delta"]["text"], "hi");
        assert_eq!(
            updates("thread/tokenUsage/updated", &json!({"tokenUsage":{"last":{"totalTokens":35},"modelContextWindow":100}}))[0]["total"],
            35
        );
    }

    #[test]
    fn reads_the_codex_account() {
        let text = r#"{"tokens":{"id_token":"x.eyJlbWFpbCI6ImFAYi5jIiwiaHR0cHM6Ly9hcGkub3BlbmFpLmNvbS9hdXRoIjp7ImNoYXRncHRfcGxhbl90eXBlIjoicGx1cyJ9fQ.sig"}}"#;
        assert_eq!(account_of(text), ("a@b.c".to_string(), "Plus".to_string()));
        assert_eq!(account_of("{}"), (String::new(), String::new()));
    }

    #[test]
    fn turns_codex_events_into_chat_lines() {
        let message = translate(&json!({ "type": "item.completed", "item": { "id": "item_0", "type": "agent_message", "text": "hi" } }));
        assert_eq!(message[0]["message"]["content"][0]["text"], "hi");

        let run = translate(&json!({ "type": "item.completed", "item": {
            "id": "item_1", "type": "command_execution", "command": "echo hello", "aggregated_output": "hello", "exit_code": 1 } }));
        assert_eq!(run[0]["message"]["content"][0]["name"], "Bash");
        assert_eq!(run[1]["message"]["content"][0]["tool_use_id"], "item_1");
        assert_eq!(run[1]["message"]["content"][0]["is_error"], true);

        let tool = translate(&json!({ "type": "item.completed", "item": {
            "id": "item_2", "type": "mcp_tool_call", "server": "monolab", "tool": "read_file", "arguments": { "path": "a" },
            "result": { "content": [{ "type": "text", "text": "body" }] } } }));
        assert_eq!(tool[0]["message"]["content"][0]["name"], "mcp__monolab__read_file");
        assert_eq!(tool[1]["message"]["content"][0]["content"], "body");

        assert_eq!(translate(&json!({ "type": "turn.completed", "usage": {} }))[0]["type"], "result");
        assert_eq!(translate(&json!({ "type": "turn.failed", "error": { "message": "nope" } }))[0]["result"], "nope");
        assert!(translate(&json!({ "type": "item.completed", "item": { "type": "reasoning", "text": "x" } })).is_empty());
    }

    #[test]
    fn names_the_chat_after_the_first_message() {
        let tool = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"x"}]}}"#;
        let said = r#"{"type":"user","message":{"content":[{"type":"text","text":"fix the lag\nplease"}]}}"#;
        assert_eq!(first_words(&format!("{tool}\n{said}")), "fix the lag");
        assert_eq!(first_words(r#"{"type":"user","message":{"content":"hi"}}"#), "hi");
        assert_eq!(first_words("broken"), "");
    }

    #[test]
    fn maps_modes_to_sandboxes() {
        assert_eq!(sandbox("default").unwrap(), "read-only");
        assert_eq!(sandbox("acceptEdits").unwrap(), "workspace-write");
        assert_eq!(sandbox("bypassPermissions").unwrap(), "danger-full-access");
        assert!(sandbox("rm -rf").is_err());
        assert!(model_name("gpt-5.5").is_ok());
        assert!(model_name("a b").is_err());
    }
}
