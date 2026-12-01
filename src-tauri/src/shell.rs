//! Shell tab: a real terminal in the server's folder. A local server gets this PC's shell (PowerShell on
//! Windows, `$SHELL` elsewhere) through a pseudo terminal; an SSH server gets a login shell on that machine with a
//! PTY, started in its folder. Output goes to the window as `shell-output` events (base64, so escape codes and
//! split UTF-8 survive), `shell-exit` when the shell ends. App only: the web panel never gets these commands,
//! since a shell runs anything on the host.

use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

/// The most shells open at once (each is a process or an SSH channel).
const MOST: usize = 8;
/// The most programs (Claude Code screens behind the agent chats) open at once, apart from the shells.
const MOST_PROGRAMS: usize = 16;
/// How much of a program's screen output is kept, so a terminal opened later can show it.
const BACKLOG: usize = 1024 * 1024;

enum Input {
    Data(Vec<u8>),
    Resize(u16, u16),
    Close,
}

fn sessions() -> &'static Mutex<HashMap<String, UnboundedSender<Input>>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, UnboundedSender<Input>>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Output<'a> {
    session: &'a str,
    data: String,
    /// Where this piece starts in everything the session has printed, to line it up with `backlog`.
    at: f64,
}

/// What a session has printed: the running total, and for programs the last `BACKLOG` bytes.
struct Printed {
    end: u64,
    keep: bool,
    bytes: VecDeque<u8>,
}

fn printed() -> &'static Mutex<HashMap<String, Printed>> {
    static PRINTED: OnceLock<Mutex<HashMap<String, Printed>>> = OnceLock::new();
    PRINTED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn programs() -> &'static Mutex<HashSet<String>> {
    static PROGRAMS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    PROGRAMS.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Backlog {
    /// Base64, like `shell-output`.
    pub data: String,
    /// Output pieces that start before this are already in `data`.
    pub end: f64,
}

/// How many bytes a session has printed so far, to tell when it has gone quiet.
pub fn printed_so_far(session: &str) -> Option<u64> {
    printed().lock().expect("shell poisoned").get(session).map(|one| one.end)
}

/// A program's recent output as text with the escape codes left out, to look for words on its screen.
pub fn backlog_text(session: &str) -> Option<String> {
    let bytes: Vec<u8> = printed().lock().expect("shell poisoned").get(session)?.bytes.iter().copied().collect();
    let raw = String::from_utf8_lossy(&bytes);
    let mut text = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(one) = chars.next() {
        if one != '\u{1b}' {
            text.push(if one.is_control() { ' ' } else { one });
            continue;
        }
        // CSI (`ESC [ … final`) and OSC (`ESC ] … BEL`) sequences; other escapes are one character long.
        match chars.next() {
            Some('[') => {
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            Some(']') => {
                for next in chars.by_ref() {
                    if next == '\u{7}' {
                        break;
                    }
                }
            }
            _ => {}
        }
        // Cursor moves often stand where spaces were.
        text.push(' ');
    }
    Some(text)
}

/// A program's recent output, for a terminal that opens on it after it started.
pub fn backlog(session: &str) -> Result<Backlog, String> {
    let all = printed().lock().expect("shell poisoned");
    let Some(one) = all.get(session) else { return Err("This shell has ended.".into()) };
    let (front, back) = one.bytes.as_slices();
    let mut bytes = Vec::with_capacity(one.bytes.len());
    bytes.extend_from_slice(front);
    bytes.extend_from_slice(back);
    Ok(Backlog { data: base64::engine::general_purpose::STANDARD.encode(bytes), end: one.end as f64 })
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exit<'a> {
    session: &'a str,
    message: String,
}

fn send_output(app: &AppHandle, session: &str, bytes: &[u8]) {
    let at = {
        let mut all = printed().lock().expect("shell poisoned");
        let one = all.entry(session.to_string()).or_insert_with(|| Printed { end: 0, keep: false, bytes: VecDeque::new() });
        let at = one.end;
        one.end += bytes.len() as u64;
        if one.keep {
            one.bytes.extend(bytes);
            let extra = one.bytes.len().saturating_sub(BACKLOG);
            one.bytes.drain(..extra);
        }
        at
    };
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    let _ = app.emit("shell-output", Output { session, data, at: at as f64 });
}

fn finish(app: &AppHandle, session: &str, message: String) {
    sessions().lock().expect("shell poisoned").remove(session);
    printed().lock().expect("shell poisoned").remove(session);
    programs().lock().expect("shell poisoned").remove(session);
    let _ = app.emit("shell-exit", Exit { session, message });
}

fn size(cols: u16, rows: u16) -> (u16, u16) {
    (cols.clamp(10, 1000), rows.clamp(4, 500))
}

/// Opens a shell for a server. `remote` is the SSH host id (empty for this PC), `folder` where it starts.
pub async fn open(app: AppHandle, remote: String, folder: String, cols: u16, rows: u16) -> Result<String, String> {
    let shells = {
        let open = sessions().lock().expect("shell poisoned").len();
        open.saturating_sub(programs().lock().expect("shell poisoned").len())
    };
    if shells >= MOST {
        return Err(format!("{MOST} shells are open already. Close one first."));
    }
    let session = new_session();
    let (tx, rx) = unbounded_channel();
    let (cols, rows) = size(cols, rows);
    if remote.is_empty() {
        let mut command = local_shell();
        if std::path::Path::new(&folder).is_dir() {
            command.cwd(&folder);
        }
        open_local(app, session.clone(), command, cols, rows, rx, None, None)?;
    } else {
        let conn = crate::remote::connect(&app, &remote).await?;
        let channel = conn.open_shell(cols, rows).await?;
        let start = format!("cd -- {} 2>/dev/null; clear\n", crate::remote::quote(&folder));
        channel.data(start.as_bytes()).await.map_err(|error| format!("Could not start the shell: {error}"))?;
        tauri::async_runtime::spawn(run_remote(app, session.clone(), channel, rx));
    }
    sessions().lock().expect("shell poisoned").insert(session.clone(), tx);
    Ok(session)
}

fn new_session() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0);
    format!("sh-{stamp}-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// The Windows console asks where the cursor is when a program starts (and programs may ask too), and handles
/// input oddly until it hears back (Enter only adds a line in Claude Code's input box). A program nobody shows
/// has no terminal to answer, so the app does; a terminal showing it leaves these answers out.
const CURSOR_ASK: &[u8] = b"\x1b[6n";
const CURSOR_REPLY: &[u8] = b"\x1b[1;1R";

fn asks_cursor(bytes: &[u8]) -> usize {
    bytes.windows(CURSOR_ASK.len()).filter(|one| *one == CURSOR_ASK).count()
}

/// What runs once a program has ended, with the message it ended with.
pub type OnExit = Box<dyn FnOnce(String) + Send>;

/// Runs one program (not a shell) in a terminal on this PC, e.g. Claude Code's own interactive screen behind an
/// agent chat. Input, resize and close go through the same calls as a shell; its recent output stays readable
/// through `backlog`, so a terminal can open on it later.
pub fn open_program(app: AppHandle, command: CommandBuilder, cols: u16, rows: u16, on_exit: Option<OnExit>) -> Result<String, String> {
    if programs().lock().expect("shell poisoned").len() >= MOST_PROGRAMS {
        return Err(format!("{MOST_PROGRAMS} agent screens are open already. Close a chat first."));
    }
    let session = new_session();
    let (tx, rx) = unbounded_channel();
    let (cols, rows) = size(cols, rows);
    printed().lock().expect("shell poisoned").insert(session.clone(), Printed { end: 0, keep: true, bytes: VecDeque::new() });
    programs().lock().expect("shell poisoned").insert(session.clone());
    if let Err(error) = open_local(app, session.clone(), command, cols, rows, rx, on_exit, Some(tx.clone())) {
        printed().lock().expect("shell poisoned").remove(&session);
        programs().lock().expect("shell poisoned").remove(&session);
        return Err(error);
    }
    sessions().lock().expect("shell poisoned").insert(session.clone(), tx);
    Ok(session)
}

fn local_shell() -> CommandBuilder {
    if cfg!(windows) {
        let mut command = CommandBuilder::new("powershell.exe");
        command.arg("-NoLogo");
        command
    } else {
        let shell = std::env::var("SHELL").ok().filter(|one| !one.is_empty()).unwrap_or_else(|| "/bin/sh".into());
        let mut command = CommandBuilder::new(shell);
        command.arg("-l");
        command
    }
}

#[allow(clippy::too_many_arguments)]
fn open_local(
    app: AppHandle,
    session: String,
    mut command: CommandBuilder,
    cols: u16,
    rows: u16,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Input>,
    on_exit: Option<OnExit>,
    answer: Option<UnboundedSender<Input>>,
) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    command.env("TERM", "xterm-256color");
    let mut child = pair.slave.spawn_command(command).map_err(|error| format!("Could not start the shell: {error}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|error| format!("Could not read the terminal: {error}"))?;
    let mut writer = pair.master.take_writer().map_err(|error| format!("Could not write to the terminal: {error}"))?;
    let master = pair.master;
    let mut killer = child.clone_killer();

    let out_app = app.clone();
    let out_session = session.clone();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        let mut tail: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    if let Some(answer) = &answer {
                        tail.extend_from_slice(&buffer[..read]);
                        for _ in 0..asks_cursor(&tail) {
                            let _ = answer.send(Input::Data(CURSOR_REPLY.to_vec()));
                        }
                        let keep = tail.len().saturating_sub(CURSOR_ASK.len() - 1);
                        tail.drain(..keep);
                    }
                    send_output(&out_app, &out_session, &buffer[..read]);
                }
            }
        }
        let message = match child.wait() {
            Ok(status) if status.success() => String::new(),
            Ok(status) => format!("The shell ended with code {}.", status.exit_code()),
            Err(error) => error.to_string(),
        };
        finish(&out_app, &out_session, message.clone());
        if let Some(on_exit) = on_exit {
            on_exit(message);
        }
    });
    std::thread::spawn(move || {
        while let Some(input) = rx.blocking_recv() {
            match input {
                Input::Data(bytes) => {
                    if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                        break;
                    }
                }
                Input::Resize(cols, rows) => {
                    let _ = master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
                }
                Input::Close => break,
            }
        }
        let _ = killer.kill();
    });
    Ok(())
}

async fn run_remote(
    app: AppHandle,
    session: String,
    mut channel: russh::Channel<russh::client::Msg>,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Input>,
) {
    let mut message = String::new();
    loop {
        tokio::select! {
            input = rx.recv() => match input {
                Some(Input::Data(bytes)) => {
                    if channel.data(&bytes[..]).await.is_err() {
                        break;
                    }
                }
                Some(Input::Resize(cols, rows)) => {
                    let _ = channel.window_change(u32::from(cols), u32::from(rows), 0, 0).await;
                }
                Some(Input::Close) | None => {
                    let _ = channel.close().await;
                    break;
                }
            },
            event = channel.wait() => match event {
                Some(russh::ChannelMsg::Data { data }) => send_output(&app, &session, &data),
                Some(russh::ChannelMsg::ExtendedData { data, .. }) => send_output(&app, &session, &data),
                Some(russh::ChannelMsg::ExitStatus { exit_status }) if exit_status != 0 => {
                    message = format!("The shell ended with code {exit_status}.");
                }
                Some(russh::ChannelMsg::Close) | None => break,
                _ => {}
            },
        }
    }
    finish(&app, &session, message);
}

fn send(session: &str, input: Input) -> Result<(), String> {
    let held = sessions().lock().expect("shell poisoned");
    let Some(tx) = held.get(session) else { return Err("This shell has ended.".into()) };
    tx.send(input).map_err(|_| "This shell has ended.".to_string())
}

pub fn input(session: &str, data: &str) -> Result<(), String> {
    send(session, Input::Data(data.as_bytes().to_vec()))
}

pub fn resize(session: &str, cols: u16, rows: u16) -> Result<(), String> {
    let (cols, rows) = size(cols, rows);
    send(session, Input::Resize(cols, rows))
}

pub fn close(session: &str) {
    let _ = send(session, Input::Close);
    sessions().lock().expect("shell poisoned").remove(session);
    programs().lock().expect("shell poisoned").remove(session);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_sizes_sane() {
        assert_eq!(size(0, 0), (10, 4));
        assert_eq!(size(120, 40), (120, 40));
        assert_eq!(size(u16::MAX, u16::MAX), (1000, 500));
    }
}
