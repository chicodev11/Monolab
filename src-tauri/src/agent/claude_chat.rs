use crate::app::data_root::MonolabDirs;
use crate::app::locks::LockExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use crate::agent::claude_agent;

const HISTORY_LINES: usize = 600;
const LIVE_CHATS: usize = 4;
const REST_AFTER: Duration = Duration::from_secs(10 * 60);
const CODE_MODE_SINCE: [u32; 3] = [2, 1, 345];

#[derive(Clone)]
struct Launch {
    mode: &'static str,
    model: String,
    code_mode: bool,
    effort: &'static str,
    compact: u32,
    boost: ChatBoost,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, serde::Deserialize, specta::Type)]
pub struct ChatBoost {
    pub fast: bool,
    pub ultra: bool,
    pub skills: bool,
}

struct Pipe {
    stdin: std::process::ChildStdin,
    child: std::process::Child,
}

impl Pipe {
    fn end(self) {
        let Pipe { stdin, mut child } = self;
        drop(stdin);
        std::thread::spawn(move || {
            for _ in 0..30 {
                if child.try_wait().ok().flatten().is_some() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            crate::kill_process_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

struct Chat {
    server: String,
    session: String,
    pipe: Option<Pipe>,
    alive: bool,
    busy: bool,
    tasks: usize,
    launch: Launch,
    pending: Vec<(String, String)>,
    run: u64,
    used: Instant,
}

impl Chat {
    fn asleep(&self) -> bool {
        self.alive && self.pipe.is_none()
    }

    fn idle(&self, now: Instant) -> bool {
        self.alive && !self.busy && self.tasks == 0 && self.pending.is_empty() && now.duration_since(self.used) >= REST_AFTER
    }
}

fn next_run() -> u64 {
    static RUNS: AtomicU64 = AtomicU64::new(1);
    RUNS.fetch_add(1, Ordering::Relaxed)
}

fn opening() -> &'static Mutex<()> {
    static OPENING: Mutex<()> = Mutex::new(());
    &OPENING
}

fn rest_idle(now: Instant) {
    for one in chats().locked().values_mut().filter(|one| one.idle(now)) {
        if let Some(pipe) = one.pipe.take() {
            one.run = next_run();
            pipe.end();
        }
    }
}

fn watch_idle() {
    static WATCH: std::sync::Once = std::sync::Once::new();
    WATCH.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(60));
            rest_idle(Instant::now());
        });
    });
}

fn wake(app: &AppHandle, id: &str) -> Result<(), String> {
    let _one = opening().locked();
    let (server, session, launch) = match chats().locked().get(id) {
        Some(one) if one.asleep() => (one.server.clone(), one.session.clone(), one.launch.clone()),
        _ => return Ok(()),
    };
    let resume = has_history(app, &server, &session)?;
    start(app, id, &server, &session, &launch, resume)
}

fn has_history(app: &AppHandle, server: &str, session: &str) -> Result<bool, String> {
    let dir = claude_agent::workspace(app, server)?;
    Ok(claude_agent::history_dir(app, &dir).ok_or("Could not find the chat history.")?.join(format!("{session}.jsonl")).exists())
}

fn chats() -> &'static Mutex<HashMap<String, Chat>> {
    static ALL: OnceLock<Mutex<HashMap<String, Chat>>> = OnceLock::new();
    ALL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn app_handle() -> &'static OnceLock<AppHandle> {
    static APP: OnceLock<AppHandle> = OnceLock::new();
    &APP
}

#[derive(Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatLine {
    pub id: String,
    pub line: String,
    pub exited: bool,
}

#[derive(Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatState {
    pub id: String,
    pub pending: Vec<String>,
    pub session: String,
    pub fast: bool,
    pub ultra: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    pub updated: f64,
    pub created: f64,
    pub chat: String,
    pub busy: bool,
}

fn emit(app: &AppHandle, id: &str, line: String, exited: bool) {
    let _ = app.emit("claude-chat", ChatLine { id: id.to_string(), line, exited });
}

pub fn state(server: &str, session: &str) -> ChatState {
    let all = chats().locked();
    all.iter()
        .filter(|(_, one)| one.server == server && one.alive && (session.is_empty() || one.session == session))
        .max_by(|a, b| a.0.cmp(b.0))
        .map(|(id, one)| ChatState {
            id: id.clone(),
            pending: one.pending.iter().map(|(_, line)| line.clone()).collect(),
            session: one.session.clone(),
            fast: one.launch.boost.fast,
            ultra: one.launch.boost.ultra,
        })
        .unwrap_or_default()
}

fn is_session(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|one| one.is_ascii_hexdigit() || one == '-')
}

pub fn new_session() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

fn newest_session(app: &AppHandle, dir: &std::path::Path) -> Option<String> {
    claude_agent::history_files(app, dir)
        .into_iter()
        .filter_map(|entry| {
            let id = entry.path().file_stem()?.to_string_lossy().into_owned();
            let at = entry.metadata().and_then(|meta| meta.modified()).ok()?;
            is_session(&id).then_some((at, id))
        })
        .max()
        .map(|(_, id)| id)
}

#[allow(clippy::too_many_arguments)]
pub fn open(
    app: &AppHandle,
    server: &str,
    session: &str,
    mode: &str,
    model: &str,
    effort: &str,
    code_mode: bool,
    compact: u32,
    boost: ChatBoost,
) -> Result<String, String> {
    let _ = app_handle().set(app.clone());
    let mode = permission_mode(mode)?;
    let model = model_name(model)?.to_string();
    let effort = effort_name(effort)?;
    let session = session.trim();
    let named = is_session(session);
    if !session.is_empty() && session != "last" && !named {
        return Err("Unknown conversation.".into());
    }
    watch_idle();
    let _one = opening().locked();
    claude_agent::find_claude(app).ok_or("Claude Code isn't installed on this computer. Install it as shown, then try again.")?;
    let dir = claude_agent::workspace(app, server)?;
    let session = if named {
        session.to_string()
    } else if session == "last" {
        newest_session(app, &dir).map_or_else(new_session, Ok)?
    } else {
        crate::agent::team_agent::new_chat(server);
        new_session()?
    };
    let open = {
        let all = chats().locked();
        all.iter()
            .find(|(_, one)| one.server == server && one.alive && one.session == session)
            .map(|(id, one)| (id.clone(), one.busy || one.tasks > 0 || (one.launch.compact == compact && one.launch.boost == boost)))
    };
    match open {
        Some((id, true)) => return Ok(id),
        Some((id, false)) => close(&id),
        None => {}
    }
    let resume = has_history(app, server, &session)?;

    make_room(server);

    let id = format!("chat{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0));
    start(app, &id, server, &session, &Launch { mode, model, code_mode, effort, compact, boost }, resume)?;
    Ok(id)
}

const SMALLEST_WINDOW: u32 = 100_000;
const KEPT_FOR_REPLY: u32 = 20_000;

fn compact_window(at: u32) -> Option<(u32, u32)> {
    if at == 0 {
        return None;
    }
    let window = SMALLEST_WINDOW.max(at.saturating_mul(2));
    Some((window, at.saturating_mul(100).div_ceil(window - KEPT_FOR_REPLY).clamp(1, 100)))
}

fn chat_settings(code_mode: &str, boost: ChatBoost) -> Value {
    let mut settings =
        json!({ "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": code_mode }, "fastMode": boost.fast, "ultracode": boost.ultra });
    if boost.ultra {
        settings["enableWorkflows"] = json!(true);
    }
    if !boost.skills {
        settings["disableBundledSkills"] = json!(true);
        settings["syncClaudeAiSkills"] = json!(false);
    }
    settings
}

pub(crate) fn settings_file(app: &AppHandle, name: &str, code_mode: &str, boost: ChatBoost) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let folder = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("claude-chat");
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let file = folder.join(format!("{name}.json"));
    std::fs::write(&file, chat_settings(code_mode, boost).to_string()).map_err(|error| error.to_string())?;
    Ok(file)
}

fn fast_line(value: &Value) -> Option<Value> {
    let response = value.get("response")?;
    if !response.get("request_id")?.as_str()?.starts_with("fast") {
        return None;
    }
    let body = response.get("response")?;
    let word = |key: &str| body.get(key).and_then(|one| one.as_str()).unwrap_or("").to_string();
    Some(json!({ "type": "monolab_fast", "state": word("fast_mode_state"), "reason": word("fast_mode_disabled_reason") }))
}

fn ask_fast(id: &str) -> Result<(), String> {
    write_pipe(id, &json!({ "type": "control_request", "request_id": request_id("fast"), "request": { "subtype": "initialize" } }))
}

fn pipe_command(
    app: &AppHandle,
    id: &str,
    server: &str,
    session: &str,
    launch: &Launch,
    resume: bool,
) -> Result<std::process::Command, String> {
    let claude =
        claude_agent::find_claude(app).ok_or("Claude Code isn't installed on this computer. Install it as shown, then try again.")?;
    let instance = crate::agent::team_agent::instance_for(app, server)?;
    let dir = claude_agent::workspace(app, server)?;
    let config = claude_agent::mcp_config(app, server)?;
    let is_cmd = claude.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"));
    let mut command = if is_cmd {
        let mut one = crate::hidden_command("cmd");
        one.arg("/c").arg(&claude);
        one
    } else {
        crate::hidden_command(&claude)
    };
    command.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-prompt-tool",
        "stdio",
    ]);
    command.args(["--permission-mode", launch.mode]);
    command.arg("--allow-dangerously-skip-permissions");
    if !launch.model.is_empty() {
        command.args(["--model", launch.model.as_str()]);
    }
    if resume {
        command.args(["--resume", session]);
    } else {
        command.args(["--session-id", session]);
    }
    command.args(claude_agent::DENIED_TOOLS.iter().filter(|one| !(launch.boost.ultra && **one == "Workflow")));
    command.arg("--mcp-config").arg(&config).arg("--strict-mcp-config");
    let briefing = claude_agent::briefing_for(app, &instance, &dir);
    command.arg("--append-system-prompt").arg(if is_cmd { briefing.replace('\n', " ") } else { briefing });
    let flag = if resume || launch.code_mode { "1" } else { "0" };
    command.arg("--settings").arg(settings_file(app, id, flag, launch.boost)?);
    command.current_dir(&dir);
    if let Some(account) = crate::agent::claude_accounts::config_for_server(app, server) {
        command.env("CLAUDE_CONFIG_DIR", account);
    }
    if std::env::var_os("CLAUDE_CODE_AUTO_COMPACT_WINDOW").is_none() {
        if let Some((window, percent)) = compact_window(launch.compact) {
            command.env("CLAUDE_CODE_AUTO_COMPACT_WINDOW", window.to_string());
            command.env("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", percent.to_string());
        }
    }
    command.env("DISABLE_NON_ESSENTIAL_MODEL_CALLS", "1");
    if !launch.boost.fast {
        command.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    }
    command.env_remove("CLAUDECODE");
    command.env_remove("CLAUDE_CODE_ENTRYPOINT");
    command.env_remove("CLAUDE_CODE_CHILD_SESSION");
    Ok(command)
}

fn start(app: &AppHandle, id: &str, server: &str, session: &str, launch: &Launch, resume: bool) -> Result<(), String> {
    let mut command = pipe_command(app, id, server, session, launch, resume)?;
    command.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("Could not start Claude Code: {error}"))?;
    let stdin = child.stdin.take().ok_or("Could not open Claude Code's input.")?;
    let stdout = child.stdout.take().ok_or("Could not open Claude Code's output.")?;
    let stderr = child.stderr.take();
    let run = next_run();
    chats().locked().insert(
        id.to_string(),
        Chat {
            server: server.to_string(),
            session: session.to_string(),
            pipe: Some(Pipe { stdin, child }),
            alive: true,
            busy: false,
            tasks: 0,
            launch: launch.clone(),
            pending: Vec::new(),
            run,
            used: Instant::now(),
        },
    );
    let current = move |key: &str| chats().locked().get(key).is_some_and(|one| one.run == run);

    if let Some(stderr) = stderr {
        let app = app.clone();
        let key = id.to_string();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let text = line.trim().to_string();
                if text.is_empty() || text.starts_with("[claude-code:") || !current(&key) {
                    continue;
                }
                emit(&app, &key, json!({ "type": "monolab_stderr", "text": text }).to_string(), false);
            }
        });
    }

    let mut wants_code_mode = launch.code_mode && !resume;
    let reader_app = app.clone();
    let key = id.to_string();
    std::thread::spawn(move || {
        let app = reader_app;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            if !current(&key) {
                return;
            }
            let value = serde_json::from_str::<Value>(&line).unwrap_or(Value::Null);
            let kind = value.get("type").and_then(|one| one.as_str()).unwrap_or("");
            if kind == "system" && value.get("subtype").and_then(|one| one.as_str()) == Some("init") {
                if let Some(session) = value.get("session_id").and_then(|one| one.as_str()).filter(|one| is_session(one)) {
                    if let Some(one) = chats().locked().get_mut(&key) {
                        one.session = session.to_string();
                        one.busy = true;
                    }
                }
            }
            if kind == "system" && value.get("subtype").and_then(|one| one.as_str()) == Some("background_tasks_changed") {
                if let Some(one) = chats().locked().get_mut(&key) {
                    one.tasks = value.get("tasks").and_then(|one| one.as_array()).map_or(0, Vec::len);
                    one.used = Instant::now();
                }
            }
            if kind == "control_request"
                && value.get("request").and_then(|one| one.get("subtype")).and_then(|one| one.as_str()) == Some("can_use_tool")
            {
                if let Some(request) = value.get("request_id").and_then(|one| one.as_str()) {
                    if let Some(one) = chats().locked().get_mut(&key) {
                        one.pending.push((request.to_string(), line.clone()));
                    }
                }
            }
            if kind == "control_response" {
                if let Some(fast) = fast_line(&value) {
                    if fast["reason"] == "pending" {
                        let key = key.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(500));
                            let _ = ask_fast(&key);
                        });
                    } else {
                        emit(&app, &key, fast.to_string(), false);
                    }
                }
                if let Some(context) = context_line(&value) {
                    emit(&app, &key, context, false);
                }
                continue;
            }
            emit(&app, &key, line, false);
            if wants_code_mode {
                if let Some(note) = code_mode_note(&value) {
                    wants_code_mode = false;
                    emit(&app, &key, note.to_string(), false);
                }
            }
            if kind == "result" {
                if let Some(one) = chats().locked().get_mut(&key) {
                    one.busy = false;
                    one.used = Instant::now();
                }
            }
        }
        if !current(&key) {
            return;
        }
        if let Some(one) = chats().locked().get_mut(&key) {
            one.alive = false;
            one.busy = false;
            one.tasks = 0;
            one.pending.clear();
            if let Some(pipe) = one.pipe.take() {
                pipe.end();
            }
        }
        emit(&app, &key, String::new(), true);
    });

    let _ = write_pipe(id, &show_thoughts());
    if !launch.effort.is_empty() {
        let _ = write_pipe(id, &effort_request(launch.effort));
    }
    if launch.boost.fast {
        let _ = ask_fast(id);
    }
    Ok(())
}

fn is_older(version: &str, than: [u32; 3]) -> bool {
    let mut parts = version.split(['.', '-', ' ']).map(|one| one.parse::<u32>().ok());
    match (parts.next().flatten(), parts.next().flatten(), parts.next().flatten()) {
        (Some(major), Some(minor), Some(patch)) => [major, minor, patch] < than,
        _ => false,
    }
}

fn code_mode_note(value: &Value) -> Option<Value> {
    if value.get("type").and_then(|one| one.as_str()) != Some("system") {
        return None;
    }
    let text = |key: &str| value.get(key).and_then(|one| one.as_str()).unwrap_or("");
    if !text("code_mode_refusal").is_empty() {
        return Some(json!({ "type": "monolab_code_mode", "reason": text("text") }));
    }
    if text("subtype") == "init" && is_older(text("claude_code_version"), CODE_MODE_SINCE) {
        let needs = CODE_MODE_SINCE.map(|one| one.to_string()).join(".");
        return Some(json!({ "type": "monolab_code_mode", "needs": needs }));
    }
    None
}

fn write_pipe(id: &str, value: &Value) -> Result<(), String> {
    let mut all = chats().locked();
    let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
    let pipe = one.pipe.as_mut().filter(|_| one.alive).ok_or("The conversation has ended. Please open it again.")?;
    let mut text = value.to_string();
    text.push('\n');
    pipe.stdin.write_all(text.as_bytes()).map_err(|error| format!("Could not send to Claude Code: {error}"))?;
    pipe.stdin.flush().map_err(|error| error.to_string())
}

pub fn send(app: &AppHandle, id: &str, content: &str) -> Result<(), String> {
    let content: Value = serde_json::from_str(content).map_err(|error| format!("The content to send is invalid: {error}"))?;
    if !(content.is_string() || content.is_array()) {
        return Err("The content to send is invalid.".to_string());
    }
    let message = json!({ "type": "user", "message": { "role": "user", "content": content } });
    wake(app, id)?;
    write_pipe(id, &message)?;
    if let Some(one) = chats().locked().get_mut(id) {
        one.busy = true;
        one.used = Instant::now();
    }
    emit(app, id, message.to_string(), false);
    Ok(())
}

pub fn answer(
    id: &str,
    request_id: &str,
    allow: bool,
    input: Option<String>,
    permissions: Option<String>,
    message: Option<String>,
) -> Result<(), String> {
    let response = if allow {
        let input: Value = match input {
            Some(text) => serde_json::from_str(&text).map_err(|error| error.to_string())?,
            None => json!({}),
        };
        let mut body = json!({ "behavior": "allow", "updatedInput": input });
        if let Some(text) = permissions {
            let rules: Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
            if rules.as_array().is_some_and(|list| !list.is_empty()) {
                body["updatedPermissions"] = rules;
            }
        }
        body
    } else {
        json!({ "behavior": "deny", "message": message.unwrap_or_else(|| "The user said no.".to_string()) })
    };
    let line = json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": response },
    });
    write_pipe(id, &line)?;
    if let Some(one) = chats().locked().get_mut(id) {
        one.pending.retain(|(request, _)| request != request_id);
    }
    Ok(())
}

fn permission_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "" | "default" => Ok("default"),
        "acceptEdits" => Ok("acceptEdits"),
        "auto" => Ok("auto"),
        "bypassPermissions" => Ok("bypassPermissions"),
        _ => Err("Unknown permission mode.".into()),
    }
}

fn model_name(model: &str) -> Result<&str, String> {
    let model = model.trim();
    let fine = model.is_empty()
        || matches!(model, "default" | "opus" | "sonnet" | "haiku" | "fable" | "opusplan")
        || (model.starts_with("claude-")
            && model.len() < 64
            && model.chars().all(|one| one.is_ascii_alphanumeric() || matches!(one, '-' | '.' | '[' | ']')));
    if !fine {
        return Err("Unknown model.".into());
    }
    Ok(if model == "default" { "" } else { model })
}

fn effort_name(effort: &str) -> Result<&'static str, String> {
    match effort.trim() {
        "" | "default" => Ok(""),
        "low" => Ok("low"),
        "medium" => Ok("medium"),
        "high" => Ok("high"),
        "xhigh" => Ok("xhigh"),
        "max" => Ok("max"),
        _ => Err("Unknown effort level.".into()),
    }
}

fn effort_request(effort: &str) -> Value {
    let level = if effort.is_empty() { Value::Null } else { json!(effort) };
    json!({
        "type": "control_request",
        "request_id": request_id("effort"),
        "request": { "subtype": "apply_flag_settings", "settings": { "effortLevel": level } },
    })
}

fn show_thoughts() -> Value {
    json!({
        "type": "control_request",
        "request_id": request_id("thoughts"),
        "request": { "subtype": "set_max_thinking_tokens", "max_thinking_tokens": null, "thinking_display": "summarized" },
    })
}

fn tune(id: &str, request: &Value, change: impl FnOnce(&mut Launch)) -> Result<(), String> {
    if let Some(one) = chats().locked().get_mut(id) {
        change(&mut one.launch);
        one.used = Instant::now();
        if one.asleep() {
            return Ok(());
        }
    }
    write_pipe(id, request)
}

pub fn set_effort(id: &str, effort: &str) -> Result<(), String> {
    let effort = effort_name(effort)?;
    tune(id, &effort_request(effort), |launch| launch.effort = effort)
}

pub fn set_model(id: &str, model: &str) -> Result<(), String> {
    let model = model_name(model)?;
    let value = if model.is_empty() { Value::Null } else { json!(model) };
    tune(
        id,
        &json!({ "type": "control_request", "request_id": request_id("model"), "request": { "subtype": "set_model", "model": value } }),
        |launch| launch.model = model.to_string(),
    )
}

pub fn set_mode(id: &str, mode: &str) -> Result<(), String> {
    let mode = permission_mode(mode)?;
    tune(
        id,
        &json!({ "type": "control_request", "request_id": request_id("mode"), "request": { "subtype": "set_permission_mode", "mode": mode } }),
        |launch| launch.mode = mode,
    )
}

fn request_id(prefix: &str) -> String {
    format!("{prefix}{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_nanos()).unwrap_or(0))
}

pub fn ask_context(id: &str) -> Result<(), String> {
    if chats().locked().get(id).is_some_and(Chat::asleep) {
        return Ok(());
    }
    write_pipe(
        id,
        &json!({ "type": "control_request", "request_id": request_id("context"), "request": { "subtype": "get_context_usage" } }),
    )
}

fn context_line(value: &Value) -> Option<String> {
    let response = value.get("response")?;
    if !response.get("request_id").and_then(|one| one.as_str()).is_some_and(|one| one.starts_with("context")) {
        return None;
    }
    let body = response.get("response")?;
    let categories: Vec<Value> = body
        .get("categories")?
        .as_array()?
        .iter()
        .map(|one| {
            json!({
                "name": one.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                "tokens": one.get("tokens").and_then(|v| v.as_u64()).unwrap_or(0),
                "deferred": one.get("isDeferred").and_then(|v| v.as_bool()).unwrap_or(false),
                "kind": one.get("kind").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect();
    Some(
        json!({
            "type": "monolab_context",
            "categories": categories,
            "total": body.get("totalTokens").and_then(|v| v.as_u64()).unwrap_or(0),
            "max": body.get("maxTokens").and_then(|v| v.as_u64()).unwrap_or(0),
        })
        .to_string(),
    )
}

pub fn stop_task(id: &str, task: &str) -> Result<(), String> {
    write_pipe(
        id,
        &json!({ "type": "control_request", "request_id": request_id("task"), "request": { "subtype": "stop_task", "task_id": task } }),
    )
}

pub fn interrupt(id: &str) -> Result<(), String> {
    write_pipe(id, &json!({ "type": "control_request", "request_id": request_id("stop"), "request": { "subtype": "interrupt" } }))?;
    if let Some(one) = chats().locked().get_mut(id) {
        one.pending.clear();
        one.busy = false;
    }
    Ok(())
}

fn make_room(server: &str) {
    let mut live: Vec<(String, bool)> = chats()
        .locked()
        .iter()
        .filter(|(_, one)| one.server == server)
        .map(|(id, one)| (id.clone(), (one.busy || one.tasks > 0) && one.alive))
        .collect();
    live.sort();
    while live.len() >= LIVE_CHATS {
        let at = live.iter().position(|(_, busy)| !busy).unwrap_or(0);
        close(&live.remove(at).0);
    }
}

fn titles_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("claude-chat-titles.json"))
}

fn titles(app: &AppHandle) -> HashMap<String, String> {
    titles_file(app).ok().and_then(|file| crate::app::store::read(&file).ok().flatten()).unwrap_or_default()
}

fn first_words(path: &std::path::Path) -> String {
    static SEEN: OnceLock<Mutex<HashMap<std::path::PathBuf, String>>> = OnceLock::new();
    let seen = SEEN.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(one) = seen.locked().get(path) {
        return one.clone();
    }
    let Ok(file) = std::fs::File::open(path) else { return String::new() };
    let mut found = String::new();
    for line in BufReader::new(file).lines().map_while(Result::ok).take(400) {
        if !line.contains("\"type\":\"user\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        let flag = |key: &str| value.get(key).and_then(|one| one.as_bool()).unwrap_or(false);
        if value.get("type").and_then(|one| one.as_str()) != Some("user")
            || flag("isMeta")
            || flag("isSidechain")
            || flag("isCompactSummary")
        {
            continue;
        }
        let content = value.get("message").and_then(|one| one.get("content"));
        let text = match content {
            Some(serde_json::Value::String(text)) => text.clone(),
            Some(serde_json::Value::Array(blocks)) => blocks
                .iter()
                .filter(|block| block.get("type").and_then(|one| one.as_str()) == Some("text"))
                .filter_map(|block| block.get("text").and_then(|one| one.as_str()))
                .collect::<Vec<_>>()
                .join(" "),
            _ => String::new(),
        };
        let text = text.split("Attached files (relative").next().unwrap_or("");
        let text = text.split("<monolab-screen>").next().unwrap_or("").trim().to_string();
        if text.is_empty() || text.starts_with('<') || text.starts_with("This session is being continued") {
            continue;
        }
        let line = text.lines().next().unwrap_or("").trim();
        found = line.chars().take(80).collect();
        break;
    }
    if !found.is_empty() {
        seen.locked().insert(path.to_path_buf(), found.clone());
    }
    found
}

pub fn sessions(app: &AppHandle, server: &str) -> Result<Vec<ChatSession>, String> {
    let dir = claude_agent::workspace(app, server)?;
    let names = titles(app);
    let live: HashMap<String, (String, bool)> = chats()
        .locked()
        .iter()
        .filter(|(_, one)| one.server == server && one.alive && !one.session.is_empty())
        .map(|(id, one)| (one.session.clone(), (id.clone(), one.busy)))
        .collect();
    let mut list: Vec<ChatSession> = claude_agent::history_files(app, &dir)
        .into_iter()
        .filter_map(|entry| {
            let path = entry.path();
            let id = path.file_stem()?.to_string_lossy().into_owned();
            if !is_session(&id) {
                return None;
            }
            let meta = entry.metadata().ok();
            let millis = |at: std::io::Result<std::time::SystemTime>| {
                at.ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map(|at| at.as_millis() as f64)
            };
            let updated = meta.as_ref().and_then(|meta| millis(meta.modified())).unwrap_or(0.0);
            let created = meta.as_ref().and_then(|meta| millis(meta.created())).unwrap_or(updated);
            let title = names.get(&id).cloned().unwrap_or_else(|| first_words(&path));
            let (chat, busy) = live.get(&id).cloned().unwrap_or_default();
            if title.is_empty() && chat.is_empty() {
                return None;
            }
            Some(ChatSession { id, title, updated, created, chat, busy })
        })
        .collect();
    list.sort_by(|a, b| b.created.total_cmp(&a.created));
    Ok(list)
}

pub fn rename(app: &AppHandle, session: &str, title: &str) -> Result<(), String> {
    if !is_session(session) {
        return Err("Unknown conversation.".into());
    }
    let file = titles_file(app)?;
    let mut names = titles(app);
    let title: String = title.trim().chars().take(100).collect();
    if title.is_empty() {
        names.remove(session);
    } else {
        names.insert(session.to_string(), title);
    }
    let text = serde_json::to_string_pretty(&names).map_err(|error| error.to_string())?;
    crate::app::store::write(&file, &text).map_err(|error| format!("Could not save the chat name: {error}"))
}

pub fn delete(app: &AppHandle, server: &str, session: &str) -> Result<(), String> {
    if !is_session(session) {
        return Err("Unknown conversation.".into());
    }
    let ids: Vec<String> =
        chats().locked().iter().filter(|(_, one)| one.server == server && one.session == session).map(|(id, _)| id.clone()).collect();
    for id in ids {
        close(&id);
    }
    let dir = claude_agent::workspace(app, server)?;
    let place = claude_agent::history_dir(app, &dir).ok_or("Could not find the chat history.")?;
    let file = place.join(format!("{session}.jsonl"));
    if file.exists() {
        std::fs::remove_file(&file).map_err(|error| format!("Could not delete the conversation: {error}"))?;
    }
    let extra = place.join(session);
    if extra.is_dir() {
        let _ = std::fs::remove_dir_all(extra);
    }
    if titles(app).contains_key(session) {
        rename(app, session, "")?;
    }
    Ok(())
}

pub fn history(app: &AppHandle, server: &str, session: &str) -> Result<Vec<String>, String> {
    let dir = claude_agent::workspace(app, server)?;
    let Some(place) = claude_agent::history_dir(app, &dir) else { return Ok(Vec::new()) };
    if is_session(session) {
        let text = std::fs::read_to_string(place.join(format!("{session}.jsonl"))).unwrap_or_default();
        return Ok(conversation_lines(&text));
    }
    let newest =
        claude_agent::history_files(app, &dir).into_iter().max_by_key(|entry| entry.metadata().and_then(|meta| meta.modified()).ok());
    let Some(file) = newest else { return Ok(Vec::new()) };
    let text = std::fs::read_to_string(file.path()).map_err(|error| error.to_string())?;
    Ok(conversation_lines(&text))
}

fn conversation_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = text
        .lines()
        .rev()
        .filter(|line| {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else { return false };
            let kind = value.get("type").and_then(|one| one.as_str()).unwrap_or("");
            let meta = value.get("isMeta").and_then(|one| one.as_bool()).unwrap_or(false);
            let side = value.get("isSidechain").and_then(|one| one.as_bool()).unwrap_or(false);
            (kind == "user" || kind == "assistant") && !meta && !side
        })
        .take(HISTORY_LINES)
        .map(str::to_string)
        .collect();
    lines.reverse();
    lines
}

fn shut(one: Chat) {
    if let Some(pipe) = one.pipe {
        pipe.end();
    }
}

pub fn close(id: &str) {
    let one = chats().locked().remove(id);
    if let Some(one) = one {
        shut(one);
    }
    if let Some(app) = app_handle().get() {
        use tauri::Manager;
        if let Ok(dir) = app.path().monolab_data_dir() {
            let _ = std::fs::remove_file(dir.join("claude-chat").join(format!("{id}.json")));
        }
    }
}

pub fn close_server(server: &str) {
    let ids: Vec<String> = chats().locked().iter().filter(|(_, one)| one.server == server).map(|(id, _)| id.clone()).collect();
    for id in ids {
        close(&id);
    }
}

pub fn close_all() {
    let all: Vec<Chat> = chats().locked().drain().map(|(_, one)| one).collect();
    for one in all {
        shut(one);
    }
    if let Some(app) = app_handle().get() {
        use tauri::Manager;
        if let Ok(dir) = app.path().monolab_data_dir() {
            let _ = std::fs::remove_dir_all(dir.join("claude-chat"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sleeping(id: &str) -> Chat {
        let launch =
            Launch { mode: "default", model: String::new(), code_mode: false, effort: "", compact: 0, boost: ChatBoost::default() };
        let (server, session) = (format!("server-{id}"), id.to_string());
        Chat { server, session, pipe: None, alive: true, busy: false, tasks: 0, launch, pending: Vec::new(), run: 0, used: Instant::now() }
    }

    #[test]
    fn rests_only_chats_nobody_is_using() {
        let mut one = sleeping("a1");
        let later = one.used + REST_AFTER;
        assert!(one.idle(later));
        assert!(!one.idle(one.used));
        one.tasks = 1;
        assert!(!one.idle(later));
        one.tasks = 0;
        one.busy = true;
        assert!(!one.idle(later));
        one.busy = false;
        one.pending.push(("r".into(), String::new()));
        assert!(!one.idle(later));
    }

    #[test]
    fn keeps_choices_made_while_a_chat_rests() {
        chats().locked().insert("rest-test".into(), sleeping("b2"));
        assert_eq!(set_model("rest-test", "haiku"), Ok(()));
        assert_eq!(set_effort("rest-test", "low"), Ok(()));
        assert_eq!(set_mode("rest-test", "acceptEdits"), Ok(()));
        let one = chats().locked().remove("rest-test").unwrap();
        assert_eq!((one.launch.model.as_str(), one.launch.effort, one.launch.mode), ("haiku", "low", "acceptEdits"));
    }

    #[test]
    fn sets_the_effort_claude_takes() {
        assert_eq!(effort_name("default"), Ok(""));
        assert_eq!(effort_name(" xhigh "), Ok("xhigh"));
        assert!(effort_name("ultra").is_err());
        assert_eq!(effort_request("low")["request"]["settings"]["effortLevel"], "low");
        assert!(effort_request("")["request"]["settings"]["effortLevel"].is_null());
    }

    #[test]
    fn turns_on_fast_and_ultracode_only_when_asked() {
        let plain = chat_settings("1", ChatBoost::default());
        assert_eq!(plain["fastMode"], false);
        assert_eq!(plain["ultracode"], false);
        assert!(plain.get("enableWorkflows").is_none());
        let both = chat_settings("0", ChatBoost { fast: true, ultra: true, skills: false });
        assert_eq!(both["fastMode"], true);
        assert_eq!(both["ultracode"], true);
        assert_eq!(both["enableWorkflows"], true);
    }

    #[test]
    fn leaves_out_claudes_own_skills_unless_asked() {
        let lean = chat_settings("1", ChatBoost::default());
        assert_eq!(lean["disableBundledSkills"], true);
        assert_eq!(lean["syncClaudeAiSkills"], false);
        let full = chat_settings("1", ChatBoost { skills: true, ..ChatBoost::default() });
        assert!(full.get("disableBundledSkills").is_none() && full.get("syncClaudeAiSkills").is_none());
    }

    #[test]
    fn reads_why_fast_is_off() {
        let answer = |id: &str| json!({ "response": { "request_id": id, "response": { "fast_mode_state": "off", "fast_mode_disabled_reason": "extra_usage_disabled" } } });
        assert_eq!(fast_line(&answer("fast1")).unwrap()["reason"], "extra_usage_disabled");
        assert!(fast_line(&answer("context1")).is_none());
    }

    #[test]
    fn checks_session_ids() {
        assert!(is_session("0b5d2f1c-6a0e-4c7e-9a49-3f1b2c0d9e88"));
        assert!(!is_session(""));
        assert!(!is_session("last"));
        assert!(!is_session("../x"));
    }

    #[test]
    fn makes_session_ids_claude_takes() {
        let one = new_session().unwrap();
        assert!(is_session(&one));
        assert_eq!(one.len(), 36);
        assert_eq!(&one[14..15], "4");
        assert_ne!(one, new_session().unwrap());
    }

    #[test]
    fn says_when_code_mode_did_not_start() {
        let init = |version: &str| json!({ "type": "system", "subtype": "init", "claude_code_version": version });
        assert_eq!(code_mode_note(&init("2.1.332")).unwrap()["needs"], "2.1.345");
        assert!(code_mode_note(&init("2.1.345")).is_none());
        assert!(code_mode_note(&init("2.2.0")).is_none());
        assert!(code_mode_note(&init("")).is_none());
        let refused = json!({ "type": "system", "subtype": "notification", "code_mode_refusal": "entrypoint", "text": "no" });
        assert_eq!(code_mode_note(&refused).unwrap()["reason"], "no");
    }

    #[test]
    fn asks_for_a_window_claude_accepts() {
        assert_eq!(compact_window(40_000), Some((100_000, 50)));
        assert_eq!(compact_window(60_000), Some((120_000, 60)));
        assert_eq!(compact_window(100_000), Some((200_000, 56)));
        assert_eq!(compact_window(0), None);
    }

    #[test]
    fn keeps_only_the_conversation_from_a_transcript() {
        let text = [
            r#"{"type":"summary","summary":"x"}"#,
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"meta"}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"content":[]}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}"#,
            "broken",
        ]
        .join("\n");
        let kept = conversation_lines(&text);
        assert_eq!(kept.len(), 2);
        assert!(kept[0].contains("\"hi\""));
        assert!(kept[1].contains("hello"));
    }
}
