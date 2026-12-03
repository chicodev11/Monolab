//! The Claude agent chat. It runs one of two ways, and a conversation can switch between them (both keep the same
//! transcript, so switching resumes it):
//! - the chat (default): Claude Code in print mode, talking stream-json over its input and output. Its lines go to
//!   the chat as they come, permission questions come as control requests, and the server tools (MCP) work.
//! - the screen: Claude Code with its own interactive screen in a hidden terminal (so features only that screen
//!   has, such as the experimental code mode, work), shown when the user picks Terminal. The chat is then drawn
//!   from what it writes:
//! - the conversation from its transcript file (`projects/<folder>/<session>.jsonl`), read as it grows;
//! - permission questions, the start and end of each reply and the usage limits from hooks and the status line,
//!   which call back to the app's local server (`/hook`, see `mcp.rs`);
//! - what the user sends goes to the screen as a paste and Enter.
//!
//! The same screen can be shown in a terminal at any time (`screen`), e.g. for Claude Code's first-run questions.

use crate::data_root::MonolabDirs;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::claude_agent;

const HISTORY_LINES: usize = 600;
/// Chats that keep running in the background per server; the oldest idle one is closed past this.
const LIVE_CHATS: usize = 4;
/// The hidden screen's size until a terminal shows it.
const SCREEN: (u16, u16) = (120, 40);
/// How long a permission question waits for an answer before it counts as declined.
const ASK_WAIT: Duration = Duration::from_secs(55 * 60);
/// Not ready by then without a question seen on its screen: show the screen anyway.
const START_WAIT: Duration = Duration::from_secs(45);

#[derive(Clone)]
struct Launch {
    mode: &'static str,
    model: String,
    code_mode: bool,
    /// Runs on Claude Code's own screen (Terminal) instead of print mode (Chat).
    screen: bool,
}

/// Claude Code in print mode: what the chat writes to it.
struct Pipe {
    stdin: std::process::ChildStdin,
    child: std::process::Child,
}

impl Pipe {
    /// Ends it: closing its input lets it stop by itself; whatever is left (it runs through cmd) goes after that.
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
    /// The terminal session the screen runs in; a new one after each restart. Empty in print mode.
    screen: String,
    /// Claude Code in print mode (the chat way), when it runs that way.
    pipe: Option<Pipe>,
    /// Counts restarts, so the old screen ending doesn't end the chat.
    round: u64,
    alive: bool,
    busy: bool,
    /// Claude Code has started (its SessionStart hook came in) and takes input.
    ready: bool,
    /// Messages sent before it was ready.
    queued: Vec<String>,
    pending: Vec<(String, String)>,
    asking: HashMap<String, Sender<Value>>,
    launch: Launch,
    /// The mode or model changed during a reply: restart once it ends.
    restart: bool,
    /// Prompts Claude Code took (its UserPromptSubmit hook), to tell whether a typed Enter went through.
    prompts: u64,
    transcript: PathBuf,
    read: u64,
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

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatState {
    pub id: String,
    pub pending: Vec<String>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    pub updated: f64,
    pub chat: String,
    pub busy: bool,
}

fn emit(app: &AppHandle, id: &str, line: String, exited: bool) {
    let _ = app.emit("claude-chat", ChatLine { id: id.to_string(), line, exited });
}

pub fn state(server: &str, session: &str) -> ChatState {
    let all = chats().lock().expect("chat poisoned");
    all.iter()
        .filter(|(_, one)| one.server == server && one.alive && (session.is_empty() || one.session == session))
        .max_by(|a, b| a.0.cmp(b.0))
        .map(|(id, one)| ChatState { id: id.clone(), pending: one.pending.iter().map(|(_, line)| line.clone()).collect() })
        .unwrap_or(ChatState { id: String::new(), pending: Vec::new() })
}

fn is_session(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|one| one.is_ascii_hexdigit() || one == '-')
}

fn new_session() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

/// The newest conversation in this workspace, for "continue the last chat".
fn newest_session(app: &AppHandle, dir: &std::path::Path) -> Option<String> {
    let place = claude_agent::history_dir(app, dir)?;
    std::fs::read_dir(place)
        .ok()?
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
        .filter_map(|entry| {
            let id = entry.path().file_stem()?.to_string_lossy().into_owned();
            let at = entry.metadata().and_then(|meta| meta.modified()).ok()?;
            is_session(&id).then_some((at, id))
        })
        .max()
        .map(|(_, id)| id)
}

/// `session`: empty starts a new chat, "last" continues the newest one, otherwise resumes that session.
pub fn open(
    app: &AppHandle,
    server: &str,
    session: &str,
    mode: &str,
    model: &str,
    code_mode: bool,
    screen: bool,
) -> Result<String, String> {
    let _ = app_handle().set(app.clone());
    let mode = permission_mode(mode)?;
    let model = model_name(model)?.to_string();
    let session = session.trim();
    let named = is_session(session);
    if !session.is_empty() && session != "last" && !named {
        return Err("Unknown conversation.".into());
    }
    // Two screens (the Agent page and the agent beside a server) can ask for the same conversation at once; one
    // Claude Code per conversation.
    static OPENING: Mutex<()> = Mutex::new(());
    let _one = OPENING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    claude_agent::find_claude(app).ok_or("Claude Code isn't installed on this computer. Install it as shown, then try again.")?;
    let dir = claude_agent::workspace(app, server)?;
    let session = if named {
        session.to_string()
    } else if session == "last" {
        newest_session(app, &dir).map_or_else(new_session, Ok)?
    } else {
        crate::team_agent::new_chat(server);
        new_session()?
    };
    {
        let all = chats().lock().expect("chat poisoned");
        if let Some((id, _)) = all.iter().find(|(_, one)| one.server == server && one.alive && one.session == session) {
            return Ok(id.clone());
        }
    }
    let transcript = claude_agent::history_dir(app, &dir).ok_or("Could not find the chat history.")?.join(format!("{session}.jsonl"));

    make_room(server);

    let id = format!("chat{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0));
    chats().lock().expect("chat poisoned").insert(
        id.clone(),
        Chat {
            server: server.to_string(),
            session,
            screen: String::new(),
            pipe: None,
            round: 0,
            alive: true,
            busy: false,
            ready: false,
            queued: Vec::new(),
            pending: Vec::new(),
            asking: HashMap::new(),
            launch: Launch { mode, model, code_mode, screen },
            restart: false,
            prompts: 0,
            transcript,
            read: 0,
        },
    );
    if let Err(error) = start(app, &id) {
        chats().lock().expect("chat poisoned").remove(&id);
        return Err(error);
    }

    // Reads the transcript as it grows, until the chat closes.
    let app = app.clone();
    let key = id.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        if !chats().lock().expect("chat poisoned").contains_key(&key) {
            break;
        }
        read_transcript(&app, &key);
    });
    Ok(id)
}

/// Starts (or restarts) the chat's Claude Code with its current settings, resuming its conversation.
fn start(app: &AppHandle, id: &str) -> Result<(), String> {
    let (server, session, launch, transcript, old, old_pipe, round) = {
        let mut all = chats().lock().expect("chat poisoned");
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        one.round += 1;
        one.ready = false;
        one.busy = false;
        one.restart = false;
        one.alive = true;
        (
            one.server.clone(),
            one.session.clone(),
            one.launch.clone(),
            one.transcript.clone(),
            std::mem::take(&mut one.screen),
            one.pipe.take(),
            one.round,
        )
    };
    if !old.is_empty() {
        read_transcript(app, id);
        crate::shell::close(&old);
    }
    if let Some(pipe) = old_pipe {
        pipe.end();
    }
    deny_all(id, false);
    if !launch.screen {
        start_pipe(app, id, &server, &session, &launch, transcript.exists(), &transcript, round)?;
        if round > 1 {
            emit(app, id, json!({ "type": "monolab_restart" }).to_string(), false);
        }
        return Ok(());
    }
    let command = screen_command(app, id, &server, &session, &launch, transcript.exists())?;
    // What is already in the transcript is shown from the history; only what comes after is read.
    let read = std::fs::metadata(&transcript).map(|meta| meta.len()).unwrap_or(0);
    let ended_app = app.clone();
    let ended_id = id.to_string();
    let on_exit: crate::shell::OnExit = Box::new(move |message| {
        let mut all = chats().lock().expect("chat poisoned");
        let Some(one) = all.get_mut(&ended_id) else { return };
        if one.round != round {
            return;
        }
        one.alive = false;
        one.pending.clear();
        one.asking.clear();
        drop(all);
        if !message.is_empty() {
            let note = json!({ "type": "monolab_stderr", "text": message }).to_string();
            emit(&ended_app, &ended_id, note, false);
        }
        emit(&ended_app, &ended_id, String::new(), true);
    });
    let screen = crate::shell::open_program(app.clone(), command, SCREEN.0, SCREEN.1, Some(on_exit))?;
    if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
        one.screen = screen;
        one.read = read;
    }
    if round > 1 {
        // A terminal showing the old screen opens on the new one.
        emit(app, id, json!({ "type": "monolab_restart" }).to_string(), false);
    }
    let app = app.clone();
    let id = id.to_string();
    // Until it is ready. The interactive screen holds SessionStart back when resuming, so a screen that has drawn
    // and gone quiet counts as waiting for input. A question on it (first run, folder trust) shows the screen
    // instead; so does taking far too long, which is most likely one too.
    std::thread::spawn(move || {
        let began = std::time::Instant::now();
        let (mut last, mut quiet) = (0u64, 0u32);
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let screen = match chats().lock().expect("chat poisoned").get(&id) {
                Some(one) if one.alive && one.round == round && !one.ready => one.screen.clone(),
                _ => return,
            };
            let asks = crate::shell::backlog_text(&screen).is_some_and(|text| asks_on_screen(&text));
            if asks || began.elapsed() >= START_WAIT {
                emit(&app, &id, json!({ "type": "monolab_screen" }).to_string(), false);
                return;
            }
            let printed = crate::shell::printed_so_far(&screen).unwrap_or(0);
            quiet = if printed > 0 && printed == last { quiet + 1 } else { 0 };
            last = printed;
            if quiet >= 3 {
                started(&app, &id, &Value::Null);
                return;
            }
        }
    });
    Ok(())
}

/// Claude Code in print mode for the chat, set up like the screen (account, server tools, briefing, denied tools).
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
    let instance = crate::team_agent::instance_for(app, server)?;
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
    command.args(claude_agent::DENIED_TOOLS);
    command.arg("--mcp-config").arg(&config).arg("--strict-mcp-config");
    command.arg("--append-system-prompt").arg(claude_agent::briefing_for(app, &instance, &dir));
    let settings = {
        use tauri::Manager;
        let folder = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("claude-chat");
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let file = folder.join(format!("{id}.json"));
        let flag = if launch.code_mode { "1" } else { "0" };
        std::fs::write(&file, json!({ "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": flag } }).to_string())
            .map_err(|error| error.to_string())?;
        file
    };
    command.arg("--settings").arg(&settings);
    command.current_dir(&dir);
    if let Some(account) = crate::claude_accounts::config_for_server(app, server) {
        command.env("CLAUDE_CONFIG_DIR", account);
    }
    if std::env::var_os("CLAUDE_CODE_AUTO_COMPACT_WINDOW").is_none() {
        // Long chats re-read their whole history every turn; compacting early keeps every step cheaper.
        command.env("CLAUDE_CODE_AUTO_COMPACT_WINDOW", "80000");
    }
    // No side calls (titles, tips, update checks) that spend the plan without the user asking.
    command.env("DISABLE_NON_ESSENTIAL_MODEL_CALLS", "1");
    command.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    command.env_remove("CLAUDECODE");
    command.env_remove("CLAUDE_CODE_ENTRYPOINT");
    command.env_remove("CLAUDE_CODE_CHILD_SESSION");
    Ok(command)
}

/// Starts Claude Code in print mode for the chat and passes what it writes on to the chat.
#[allow(clippy::too_many_arguments)]
fn start_pipe(
    app: &AppHandle,
    id: &str,
    server: &str,
    session: &str,
    launch: &Launch,
    resume: bool,
    transcript: &std::path::Path,
    round: u64,
) -> Result<(), String> {
    let mut command = pipe_command(app, id, server, session, launch, resume)?;
    command.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("Could not start Claude Code: {error}"))?;
    let stdin = child.stdin.take().ok_or("Could not open Claude Code's input.")?;
    let stdout = child.stdout.take().ok_or("Could not open Claude Code's output.")?;
    let stderr = child.stderr.take();
    // What is already in the transcript is shown from the history; a later switch to the screen reads from the end.
    let read = std::fs::metadata(transcript).map(|meta| meta.len()).unwrap_or(0);
    let queued = {
        let mut all = chats().lock().expect("chat poisoned");
        let Some(one) = all.get_mut(id) else {
            Pipe { stdin, child }.end();
            return Err("The conversation has ended. Please open it again.".into());
        };
        one.pipe = Some(Pipe { stdin, child });
        one.read = read;
        one.ready = true;
        std::mem::take(&mut one.queued)
    };
    let current = move |key: &str| chats().lock().expect("chat poisoned").get(key).is_some_and(|one| one.round == round);

    if let Some(stderr) = stderr {
        let app = app.clone();
        let key = id.to_string();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let text = line.trim().to_string();
                if text.is_empty() || !current(&key) {
                    continue;
                }
                emit(&app, &key, json!({ "type": "monolab_stderr", "text": text }).to_string(), false);
            }
        });
    }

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
                // Follows the session (it changes after /clear), and its transcript with it.
                if let Some(session) = value.get("session_id").and_then(|one| one.as_str()).filter(|one| is_session(one)) {
                    if let Some(one) = chats().lock().expect("chat poisoned").get_mut(&key) {
                        if one.session != session {
                            one.session = session.to_string();
                            one.transcript.set_file_name(format!("{session}.jsonl"));
                        }
                    }
                }
            }
            if kind == "control_request"
                && value.get("request").and_then(|one| one.get("subtype")).and_then(|one| one.as_str()) == Some("can_use_tool")
            {
                if let Some(request) = value.get("request_id").and_then(|one| one.as_str()) {
                    if let Some(one) = chats().lock().expect("chat poisoned").get_mut(&key) {
                        one.pending.push((request.to_string(), line.clone()));
                    }
                }
            }
            emit(&app, &key, line, false);
            if kind == "result" {
                reply_done(&app, &key);
            }
        }
        // Ended by itself (not by a restart): the conversation is over until it opens again.
        if !current(&key) {
            return;
        }
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(&key) {
            one.alive = false;
            one.busy = false;
            one.pending.clear();
            if let Some(pipe) = one.pipe.take() {
                pipe.end();
            }
        }
        emit(&app, &key, String::new(), true);
    });

    for text in queued {
        let content = json!(text).to_string();
        send(app, id, &content)?;
    }
    Ok(())
}

/// Writes one stream-json line to the chat's Claude Code in print mode.
fn write_pipe(id: &str, value: &Value) -> Result<(), String> {
    let mut all = chats().lock().expect("chat poisoned");
    let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
    let pipe = one.pipe.as_mut().filter(|_| one.alive).ok_or("The conversation has ended. Please open it again.")?;
    let mut text = value.to_string();
    text.push('\n');
    pipe.stdin.write_all(text.as_bytes()).map_err(|error| format!("Could not send to Claude Code: {error}"))?;
    pipe.stdin.flush().map_err(|error| error.to_string())
}

fn is_pipe(id: &str) -> bool {
    chats().lock().expect("chat poisoned").get(id).is_some_and(|one| one.pipe.is_some())
}

/// Claude Code's own questions before it takes input (first-run setup, folder trust, the bypass warning).
fn asks_on_screen(text: &str) -> bool {
    let plain: String = text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    ["enter to confirm", "trust this folder", "press enter to continue", "choose the text style", "select login method"]
        .iter()
        .any(|one| plain.contains(one))
}

/// Claude Code's interactive screen for this server, set up for the chat: the account, server tools, briefing and
/// denied tools, plus hooks and a status line that report back to the app.
fn screen_command(
    app: &AppHandle,
    id: &str,
    server: &str,
    session: &str,
    launch: &Launch,
    resume: bool,
) -> Result<portable_pty::CommandBuilder, String> {
    let claude =
        claude_agent::find_claude(app).ok_or("Claude Code isn't installed on this computer. Install it as shown, then try again.")?;
    let instance = crate::team_agent::instance_for(app, server)?;
    let dir = claude_agent::workspace(app, server)?;
    let config = claude_agent::mcp_config(app, server)?;
    let (hook, token) = crate::mcp::hook_url(app)?;

    let is_cmd = claude.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"));
    let mut command = if is_cmd {
        let mut one = portable_pty::CommandBuilder::new("cmd");
        one.arg("/c");
        one.arg(&claude);
        one
    } else {
        portable_pty::CommandBuilder::new(&claude)
    };
    command.args(["--permission-mode", launch.mode]);
    // The interactive screen warns at start whenever bypassing is allowed, so only when "Allow all" is picked.
    if launch.mode == "bypassPermissions" {
        command.arg("--allow-dangerously-skip-permissions");
    }
    if !launch.model.is_empty() {
        command.args(["--model", launch.model.as_str()]);
    }
    if resume {
        command.args(["--resume", session]);
    } else {
        command.args(["--session-id", session]);
    }
    command.args(claude_agent::DENIED_TOOLS);
    command.arg("--mcp-config");
    command.arg(&config);
    command.arg("--strict-mcp-config");
    command.arg("--append-system-prompt");
    command.arg(claude_agent::briefing_for(app, &instance, &dir));
    // Above the account's own settings, so the code mode switch wins either way. A file, since the quotes inside
    // the hook commands don't survive a Windows command line.
    let settings = {
        use tauri::Manager;
        let folder = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("claude-chat");
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let file = folder.join(format!("{id}.json"));
        std::fs::write(&file, screen_settings(&hook, &token, id, launch.code_mode).to_string()).map_err(|error| error.to_string())?;
        file
    };
    command.arg("--settings");
    command.arg(&settings);
    let flag = if launch.code_mode { "1" } else { "0" };
    command.env("CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", flag);
    command.cwd(&dir);
    if let Some(account) = crate::claude_accounts::config_for_server(app, server) {
        command.env("CLAUDE_CONFIG_DIR", account);
    }
    if std::env::var_os("CLAUDE_CODE_AUTO_COMPACT_WINDOW").is_none() {
        // Long chats re-read their whole history every turn; compacting early keeps every step cheaper.
        command.env("CLAUDE_CODE_AUTO_COMPACT_WINDOW", "80000");
    }
    // No side calls (titles, tips, update checks) that spend the plan without the user asking.
    command.env("DISABLE_NON_ESSENTIAL_MODEL_CALLS", "1");
    command.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    command.env_remove("CLAUDECODE");
    command.env_remove("CLAUDE_CODE_ENTRYPOINT");
    command.env_remove("CLAUDE_CODE_CHILD_SESSION");
    Ok(command)
}

fn screen_settings(hook: &str, token: &str, id: &str, code_mode: bool) -> Value {
    let auth = format!("Bearer {token}");
    let call = |event: &str, timeout: u64| {
        json!({
            "type": "http",
            "url": format!("{hook}?chat={id}&event={event}"),
            "headers": { "Authorization": auth },
            "timeout": timeout,
        })
    };
    // SessionStart and the status line only run commands (Claude Code 2.1.332), so they post with curl.
    let curl = |event: &str| {
        format!(
            "curl -s -m 5 -X POST -H \"Authorization: {auth}\" -H \"Content-Type: application/json\" --data-binary @- \"{hook}?chat={id}&event={event}\""
        )
    };
    json!({
        "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": if code_mode { "1" } else { "0" } },
        "hooks": {
            "SessionStart": [{ "hooks": [{ "type": "command", "command": curl("start"), "timeout": 10 }] }],
            "UserPromptSubmit": [{ "hooks": [call("prompt", 10)] }],
            "Stop": [{ "hooks": [call("stop", 10)] }],
            "PermissionRequest": [{ "matcher": "*", "hooks": [call("permission", ASK_WAIT.as_secs() + 60)] }],
        },
        "statusLine": { "type": "command", "command": curl("status"), "padding": 0 },
    })
}

/// Lines of the conversation itself (not meta lines, side agents or bookkeeping).
fn in_conversation(value: &Value) -> bool {
    let kind = value.get("type").and_then(|one| one.as_str()).unwrap_or("");
    let flag = |key: &str| value.get(key).and_then(|one| one.as_bool()).unwrap_or(false);
    (kind == "user" || kind == "assistant") && !flag("isMeta") && !flag("isSidechain")
}

/// Sends what was added to the transcript since the last read.
fn read_transcript(app: &AppHandle, id: &str) {
    static READING: Mutex<()> = Mutex::new(());
    let _one = READING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // In print mode the chat gets the lines straight from Claude Code.
    let Some((path, from)) =
        chats().lock().expect("chat poisoned").get(id).filter(|one| one.pipe.is_none()).map(|one| (one.transcript.clone(), one.read))
    else {
        return;
    };
    let Ok(mut file) = std::fs::File::open(&path) else { return };
    let size = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    // Rewritten shorter (it shouldn't be): start over rather than read from the middle of a line.
    let from = if size < from { 0 } else { from };
    if size == from || file.seek(SeekFrom::Start(from)).is_err() {
        return;
    }
    let mut bytes = Vec::new();
    if file.take(size - from).read_to_end(&mut bytes).is_err() {
        return;
    }
    // Only whole lines; the rest is read next time.
    let Some(end) = bytes.iter().rposition(|byte| *byte == b'\n').map(|at| at + 1) else { return };
    if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
        one.read = from + end as u64;
    }
    for line in String::from_utf8_lossy(&bytes[..end]).lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if !in_conversation(&value) {
            continue;
        }
        emit(app, id, line.to_string(), false);
        // A failed request ends the reply without the Stop hook.
        if value.get("isApiErrorMessage").and_then(|one| one.as_bool()).unwrap_or(false) {
            finish_reply(app, id);
        }
    }
}

fn finish_reply(app: &AppHandle, id: &str) {
    if !chats().lock().expect("chat poisoned").contains_key(id) {
        return;
    }
    emit(app, id, json!({ "type": "result", "subtype": "success" }).to_string(), false);
    reply_done(app, id);
}

/// A reply ended: restart now if the settings changed during it.
fn reply_done(app: &AppHandle, id: &str) {
    let restart = match chats().lock().expect("chat poisoned").get_mut(id) {
        Some(one) => {
            one.busy = false;
            one.restart
        }
        None => return,
    };
    if restart {
        let app = app.clone();
        let id = id.to_string();
        std::thread::spawn(move || {
            if let Err(error) = start(&app, &id) {
                emit(&app, &id, json!({ "type": "monolab_stderr", "text": error }).to_string(), false);
            }
        });
    }
}

fn query_value<'a>(query: &'a str, key: &str) -> &'a str {
    query.split('&').find_map(|pair| pair.strip_prefix(key).and_then(|rest| rest.strip_prefix('='))).unwrap_or("")
}

/// A call from one chat's hooks or status line. Returns the content type and body to answer with.
pub fn hook(app: &AppHandle, query: &str, body: &[u8]) -> (&'static str, String) {
    const NOTHING: (&str, &str) = ("application/json", "{}");
    let id = query_value(query, "chat");
    let event = query_value(query, "event");
    let input: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    if !chats().lock().expect("chat poisoned").contains_key(id) {
        return (NOTHING.0, NOTHING.1.to_string());
    }
    match event {
        "start" => started(app, id, &input),
        "prompt" => {
            if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
                one.busy = true;
                one.prompts += 1;
            }
        }
        "stop" => {
            read_transcript(app, id);
            finish_reply(app, id);
        }
        "permission" => return ("application/json", ask(app, id, &input).to_string()),
        "status" => {
            // The status line draws with the input box, so it is the sign that the screen takes input. (The
            // interactive screen may hold SessionStart back until the first message.)
            started(app, id, &input);
            if let Some(line) = usage_line(&input) {
                emit(app, id, line, false);
            }
            return ("text/plain", String::new());
        }
        _ => {}
    }
    (NOTHING.0, NOTHING.1.to_string())
}

/// SessionStart or the status line: the screen is up. Follows the session (it changes after /clear) and sends
/// what was typed before it was ready.
fn started(app: &AppHandle, id: &str, input: &Value) {
    let source = input.get("source").and_then(|one| one.as_str()).unwrap_or("");
    let session = input.get("session_id").and_then(|one| one.as_str()).filter(|one| is_session(one)).map(str::to_string);
    let path = input.get("transcript_path").and_then(|one| one.as_str()).filter(|one| !one.is_empty()).map(PathBuf::from);
    let (queued, screen, session, model, news) = {
        let mut all = chats().lock().expect("chat poisoned");
        let Some(one) = all.get_mut(id) else { return };
        let mut news = !one.ready;
        if let Some(session) = session.filter(|session| *session != one.session) {
            one.session = session;
            news = true;
        }
        if let Some(path) = path.filter(|path| !same_file(path, &one.transcript)) {
            // After /clear the conversation starts over in a new file; otherwise only what comes next.
            one.read = if source == "clear" { 0 } else { std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0) };
            one.transcript = path;
        }
        one.ready = true;
        (std::mem::take(&mut one.queued), one.screen.clone(), one.session.clone(), one.launch.model.clone(), news)
    };
    if news {
        emit(app, id, json!({ "type": "system", "subtype": "init", "session_id": session, "model": model }).to_string(), false);
    }
    if !queued.is_empty() {
        let id = id.to_string();
        std::thread::spawn(move || {
            // The input box comes up a moment after the call.
            std::thread::sleep(Duration::from_millis(600));
            for text in queued {
                type_in(&id, &screen, &text);
            }
        });
    }
}

/// Claude Code may spell the transcript path differently (slashes, letter case) from the app.
fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    let plain = |path: &std::path::Path| path.to_string_lossy().replace('\\', "/").to_lowercase();
    plain(a) == plain(b)
}

/// The status line's usage limits, as the chat's usage event.
fn usage_line(input: &Value) -> Option<String> {
    let limits = input.get("rate_limits")?;
    let window = |key: &str| {
        let one = limits.get(key)?;
        let used = one.get("used_percentage").and_then(|value| value.as_f64())?;
        let resets = one.get("resets_at").and_then(|value| value.as_f64()).unwrap_or(0.0);
        Some(json!({ "utilization": used / 100.0, "resetsAt": resets }))
    };
    let mut windows = serde_json::Map::new();
    if let Some(one) = window("five_hour") {
        windows.insert("five_hour".into(), one);
    }
    if let Some(one) = window("seven_day") {
        windows.insert("seven_day".into(), one);
    }
    if windows.is_empty() {
        return None;
    }
    Some(json!({ "type": "rate_limit_event", "rate_limit_info": { "unifiedWindows": windows } }).to_string())
}

/// A permission question: shown in the chat, and the hook waits for the answer.
fn ask(app: &AppHandle, id: &str, input: &Value) -> Value {
    let request = request_id("ask");
    let line = json!({
        "type": "control_request",
        "request_id": request,
        "request": {
            "subtype": "can_use_tool",
            "tool_name": input.get("tool_name").cloned().unwrap_or(Value::Null),
            "input": input.get("tool_input").cloned().unwrap_or_else(|| json!({})),
            "permission_suggestions": input.get("permission_suggestions").cloned().unwrap_or_else(|| json!([])),
        },
    })
    .to_string();
    let (tx, rx) = channel();
    {
        let mut all = chats().lock().expect("chat poisoned");
        let Some(one) = all.get_mut(id) else { return decision(json!({ "behavior": "deny", "message": "The chat was closed." })) };
        one.pending.push((request.clone(), line.clone()));
        one.asking.insert(request.clone(), tx);
    }
    emit(app, id, line, false);
    let answer =
        rx.recv_timeout(ASK_WAIT).unwrap_or_else(|_| json!({ "behavior": "deny", "message": "No answer came from the Monolab app." }));
    if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
        one.pending.retain(|(one, _)| *one != request);
        one.asking.remove(&request);
    }
    decision(answer)
}

fn decision(answer: Value) -> Value {
    json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": answer } })
}

/// Declines every open question, e.g. when the reply is stopped. Returns whether there was one.
fn deny_all(id: &str, interrupt: bool) -> bool {
    let asking: Vec<Sender<Value>> = match chats().lock().expect("chat poisoned").get_mut(id) {
        Some(one) => {
            one.pending.clear();
            one.asking.drain().map(|(_, tx)| tx).collect()
        }
        None => return false,
    };
    for tx in &asking {
        let _ = tx.send(json!({ "behavior": "deny", "message": "The user stopped this from the Monolab app.", "interrupt": interrupt }));
    }
    !asking.is_empty()
}

/// Types a message into the screen, then Enter. Line breaks go as Ctrl+J, which Claude Code's input box takes as a
/// new line (a bracketed paste's end mark doesn't always get through the Windows console, and then Enter only adds
/// a line). An Enter can still be lost right after a reply ends, so it is pressed again until Claude Code takes the
/// prompt (an Enter in an empty box does nothing).
fn type_in(id: &str, screen: &str, text: &str) {
    let prompts = || chats().lock().expect("chat poisoned").get(id).map(|one| one.prompts);
    let before = prompts();
    let clean: String = text
        .replace("\r\n", "\n")
        .chars()
        .map(|one| if one == '\t' { ' ' } else { one })
        .filter(|one| *one == '\n' || !one.is_control())
        .collect();
    // Claude Code asks the terminal to report focus, and takes Enter only from a focused one: say it is.
    let _ = crate::shell::input(screen, "\u{1b}[I");
    let _ = crate::shell::input(screen, &clean);
    for _ in 0..15 {
        std::thread::sleep(Duration::from_millis(300));
        let _ = crate::shell::input(screen, "\r");
        std::thread::sleep(Duration::from_millis(1200));
        if prompts() != before {
            return;
        }
    }
}

pub fn send(app: &AppHandle, id: &str, content: &str) -> Result<(), String> {
    let content: Value = serde_json::from_str(content).map_err(|error| format!("The content to send is invalid: {error}"))?;
    if is_pipe(id) {
        if !(content.is_string() || content.is_array()) {
            return Err("The content to send is invalid.".to_string());
        }
        let message = json!({ "type": "user", "message": { "role": "user", "content": content } });
        write_pipe(id, &message)?;
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.busy = true;
        }
        // Print mode doesn't repeat what it was sent.
        emit(app, id, message.to_string(), false);
        return Ok(());
    }
    let (server, screen, ready, alive) = {
        let all = chats().lock().expect("chat poisoned");
        let one = all.get(id).ok_or("The conversation has ended. Please open it again.")?;
        (one.server.clone(), one.screen.clone(), one.ready, one.alive)
    };
    if !alive {
        return Err("The conversation has ended. Please open it again.".to_string());
    }
    let text = match &content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => {
            // Pictures go to the workspace as files for Claude to read, since the screen only takes text.
            let mut words = Vec::new();
            let mut pictures = Vec::new();
            for block in blocks {
                match block.get("type").and_then(|one| one.as_str()) {
                    Some("text") => words.push(block.get("text").and_then(|one| one.as_str()).unwrap_or("").to_string()),
                    Some("image") => {
                        let source = block.get("source").cloned().unwrap_or(Value::Null);
                        let data = source.get("data").and_then(|one| one.as_str()).unwrap_or("");
                        let kind = source.get("media_type").and_then(|one| one.as_str()).unwrap_or("image/png");
                        let ext =
                            kind.rsplit('/').next().filter(|one| one.chars().all(|letter| letter.is_ascii_alphanumeric())).unwrap_or("png");
                        use base64::Engine;
                        let bytes = base64::engine::general_purpose::STANDARD
                            .decode(data)
                            .map_err(|error| format!("The picture is invalid: {error}"))?;
                        let name = format!("picture-{}.{ext}", request_id(""));
                        pictures.push(claude_agent::attach(app, &server, &name, &bytes)?);
                    }
                    _ => {}
                }
            }
            let mut text = words.join("\n");
            if !pictures.is_empty() {
                text.push_str(if text.is_empty() { "" } else { "\n\n" });
                text.push_str("Attached pictures (relative to the workspace; read them):\n");
                text.push_str(&pictures.iter().map(|one| format!("- {one}")).collect::<Vec<_>>().join("\n"));
            }
            text
        }
        _ => return Err("The content to send is invalid.".to_string()),
    };
    if text.trim().is_empty() {
        return Ok(());
    }
    if !ready {
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.queued.push(text);
        }
        return Ok(());
    }
    let id = id.to_string();
    std::thread::spawn(move || type_in(&id, &screen, &text));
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
    if is_pipe(id) {
        let line = json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": request_id, "response": response },
        });
        write_pipe(id, &line)?;
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.pending.retain(|(request, _)| request != request_id);
        }
        return Ok(());
    }
    let tx = {
        let mut all = chats().lock().expect("chat poisoned");
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        one.pending.retain(|(request, _)| request != request_id);
        one.asking.remove(request_id)
    };
    let tx = tx.ok_or("This question isn't open any more.")?;
    tx.send(response).map_err(|_| "This question isn't open any more.".to_string())
}

fn permission_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "" | "default" => Ok("default"),
        "acceptEdits" => Ok("acceptEdits"),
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

/// Changes the settings the screen runs with. It restarts now, or after the reply when one is running.
fn relaunch(id: &str, change: impl FnOnce(&mut Launch)) -> Result<(), String> {
    let busy = {
        let mut all = chats().lock().expect("chat poisoned");
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        change(&mut one.launch);
        if one.busy {
            one.restart = true;
        }
        one.busy
    };
    if busy {
        return Ok(());
    }
    let app = app_handle().get().ok_or("The conversation has ended. Please open it again.")?;
    start(app, id)
}

pub fn set_model(id: &str, model: &str) -> Result<(), String> {
    let model = model_name(model)?.to_string();
    if is_pipe(id) {
        // Print mode changes it on the spot.
        let value = if model.is_empty() { Value::Null } else { json!(model) };
        write_pipe(
            id,
            &json!({ "type": "control_request", "request_id": request_id("model"), "request": { "subtype": "set_model", "model": value } }),
        )?;
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.launch.model = model;
        }
        return Ok(());
    }
    relaunch(id, |launch| launch.model = model)
}

pub fn set_mode(id: &str, mode: &str) -> Result<(), String> {
    let mode = permission_mode(mode)?;
    // Print mode changes it on the spot (it always starts allowed to bypass).
    if is_pipe(id) {
        write_pipe(
            id,
            &json!({ "type": "control_request", "request_id": request_id("mode"), "request": { "subtype": "set_permission_mode", "mode": mode } }),
        )?;
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.launch.mode = mode;
        }
        return Ok(());
    }
    relaunch(id, |launch| launch.mode = mode)
}

/// Runs the conversation on Claude Code's own screen (Terminal) or in print mode (Chat). Switching restarts it on
/// the same conversation, right away or once the running reply ends.
pub fn set_view(id: &str, screen: bool) -> Result<(), String> {
    let same =
        chats().lock().expect("chat poisoned").get(id).ok_or("The conversation has ended. Please open it again.")?.launch.screen == screen;
    if same {
        return Ok(());
    }
    relaunch(id, |launch| launch.screen = screen)
}

/// Turns code mode on or off; with the same value it just restarts Claude Code.
pub fn set_code_mode(id: &str, on: bool) -> Result<(), String> {
    let app = app_handle().get().ok_or("The conversation has ended. Please open it again.")?;
    let alive = {
        let mut all = chats().lock().expect("chat poisoned");
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        one.launch.code_mode = on;
        one.alive
    };
    if !alive {
        return Err("The conversation has ended. Please open it again.".to_string());
    }
    start(app, id)
}

/// The terminal session the chat's Claude Code screen runs in, to show it.
pub fn screen(id: &str) -> Result<String, String> {
    chats()
        .lock()
        .expect("chat poisoned")
        .get(id)
        .filter(|one| one.alive && !one.screen.is_empty())
        .map(|one| one.screen.clone())
        .ok_or_else(|| "Claude Code's screen isn't up yet. It opens once the reply ends.".to_string())
}

fn request_id(prefix: &str) -> String {
    format!("{prefix}{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_nanos()).unwrap_or(0))
}

pub fn interrupt(id: &str) -> Result<(), String> {
    if is_pipe(id) {
        write_pipe(id, &json!({ "type": "control_request", "request_id": request_id("stop"), "request": { "subtype": "interrupt" } }))?;
        if let Some(one) = chats().lock().expect("chat poisoned").get_mut(id) {
            one.pending.clear();
            one.busy = false;
            one.queued.clear();
        }
        return Ok(());
    }
    let screen = {
        let mut all = chats().lock().expect("chat poisoned");
        let one = all.get_mut(id).ok_or("The conversation has ended. Please open it again.")?;
        one.busy = false;
        one.queued.clear();
        one.screen.clone()
    };
    // A declined question with `interrupt` stops the reply; otherwise Esc does, as in the screen itself.
    if !deny_all(id, true) {
        crate::shell::input(&screen, "\u{1b}")?;
    }
    Ok(())
}

fn make_room(server: &str) {
    let mut live: Vec<(String, bool)> = chats()
        .lock()
        .expect("chat poisoned")
        .iter()
        .filter(|(_, one)| one.server == server)
        .map(|(id, one)| (id.clone(), one.busy && one.alive))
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
    titles_file(app).ok().and_then(|file| crate::store::read(&file).ok().flatten()).unwrap_or_default()
}

/// The first thing the user typed, as the chat's name.
fn first_words(path: &std::path::Path) -> String {
    static SEEN: OnceLock<Mutex<HashMap<std::path::PathBuf, String>>> = OnceLock::new();
    let seen = SEEN.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(one) = seen.lock().expect("titles poisoned").get(path) {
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
        let text = text.split("Attached files (relative").next().unwrap_or("").trim().to_string();
        if text.is_empty() || text.starts_with('<') || text.starts_with("This session is being continued") {
            continue;
        }
        let line = text.lines().next().unwrap_or("").trim();
        found = line.chars().take(80).collect();
        break;
    }
    if !found.is_empty() {
        seen.lock().expect("titles poisoned").insert(path.to_path_buf(), found.clone());
    }
    found
}

pub fn sessions(app: &AppHandle, server: &str) -> Result<Vec<ChatSession>, String> {
    let dir = claude_agent::workspace(app, server)?;
    let Some(place) = claude_agent::history_dir(app, &dir) else { return Ok(Vec::new()) };
    let names = titles(app);
    let live: HashMap<String, (String, bool)> = chats()
        .lock()
        .expect("chat poisoned")
        .iter()
        .filter(|(_, one)| one.server == server && one.alive && !one.session.is_empty())
        .map(|(id, one)| (one.session.clone(), (id.clone(), one.busy)))
        .collect();
    let mut list: Vec<ChatSession> = std::fs::read_dir(place)
        .map(|entries| entries.flatten().collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "jsonl") {
                return None;
            }
            let id = path.file_stem()?.to_string_lossy().into_owned();
            if !is_session(&id) {
                return None;
            }
            let updated = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|at| at.as_millis() as f64)
                .unwrap_or(0.0);
            let title = names.get(&id).cloned().unwrap_or_else(|| first_words(&path));
            let (chat, busy) = live.get(&id).cloned().unwrap_or_default();
            if title.is_empty() && chat.is_empty() {
                return None;
            }
            Some(ChatSession { id, title, updated, chat, busy })
        })
        .collect();
    list.sort_by(|a, b| b.updated.total_cmp(&a.updated));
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
    crate::store::write(&file, &text).map_err(|error| format!("Could not save the chat name: {error}"))
}

pub fn delete(app: &AppHandle, server: &str, session: &str) -> Result<(), String> {
    if !is_session(session) {
        return Err("Unknown conversation.".into());
    }
    let ids: Vec<String> = chats()
        .lock()
        .expect("chat poisoned")
        .iter()
        .filter(|(_, one)| one.server == server && one.session == session)
        .map(|(id, _)| id.clone())
        .collect();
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
    let newest = std::fs::read_dir(place)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
                .max_by_key(|entry| entry.metadata().and_then(|meta| meta.modified()).ok())
        })
        .ok()
        .flatten();
    let Some(file) = newest else { return Ok(Vec::new()) };
    let text = std::fs::read_to_string(file.path()).map_err(|error| error.to_string())?;
    Ok(conversation_lines(&text))
}

fn conversation_lines(text: &str) -> Vec<String> {
    // From the end, so a long conversation only parses the part that is shown.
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
    for (_, tx) in one.asking {
        let _ = tx.send(json!({ "behavior": "deny", "message": "The chat was closed." }));
    }
    if !one.screen.is_empty() {
        crate::shell::close(&one.screen);
    }
    if let Some(pipe) = one.pipe {
        pipe.end();
    }
}

pub fn close(id: &str) {
    let one = chats().lock().expect("chat poisoned").remove(id);
    if let Some(one) = one {
        shut(one);
    }
    // The screen's settings file (it holds the hook token).
    if let Some(app) = app_handle().get() {
        use tauri::Manager;
        if let Ok(dir) = app.path().monolab_data_dir() {
            let _ = std::fs::remove_file(dir.join("claude-chat").join(format!("{id}.json")));
        }
    }
}

pub fn close_server(server: &str) {
    let ids: Vec<String> =
        chats().lock().expect("chat poisoned").iter().filter(|(_, one)| one.server == server).map(|(id, _)| id.clone()).collect();
    for id in ids {
        close(&id);
    }
}

pub fn close_all() {
    let all: Vec<Chat> = chats().lock().expect("chat poisoned").drain().map(|(_, one)| one).collect();
    for one in all {
        shut(one);
    }
    // The screens' settings files (they hold the hook token), also ones left from a run that didn't close.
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
    fn reads_hook_queries() {
        assert_eq!(query_value("chat=chat12&event=stop", "chat"), "chat12");
        assert_eq!(query_value("chat=chat12&event=stop", "event"), "stop");
        assert_eq!(query_value("chatty=x", "chat"), "");
    }

    #[test]
    fn turns_the_status_line_into_usage() {
        let input = json!({ "rate_limits": { "five_hour": { "used_percentage": 42.0, "resets_at": 1700000000 } } });
        let line = usage_line(&input).unwrap();
        assert!(line.contains("rate_limit_event"));
        assert!(line.contains("0.42"));
        assert!(usage_line(&json!({ "model": {} })).is_none());
    }

    #[test]
    fn spots_questions_on_the_screen() {
        assert!(asks_on_screen("Do you trust the files in this folder?  1. Yes, I trust this   folder  Enter to confirm"));
        assert!(!asks_on_screen("Claude Code v2.1.332  Opus 5.5  > "));
    }

    #[test]
    fn hooks_call_back_for_this_chat() {
        let settings = screen_settings("http://127.0.0.1:1/hook", "t", "chat9", true);
        let stop = &settings["hooks"]["Stop"][0]["hooks"][0];
        assert_eq!(stop["type"], "http");
        assert_eq!(stop["url"], "http://127.0.0.1:1/hook?chat=chat9&event=stop");
        assert_eq!(stop["headers"]["Authorization"], "Bearer t");
        assert_eq!(settings["env"]["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"], "1");
        assert!(settings["statusLine"]["command"].as_str().unwrap().contains("event=status"));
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
