use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use serde::Serialize;

use crate::config::ServerConfig;

const TAIL_BYTES: u64 = 256 * 1024;

#[derive(Clone, Debug)]
pub struct Tmux {
    pub program: String,
    pub socket: String,
}

impl Tmux {
    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        if !self.socket.is_empty() {
            command.arg("-S").arg(&self.socket);
        }
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
        command
    }

    pub fn running(&self, session: &str) -> bool {
        self.command().args(["has-session", "-t", &format!("={session}")]).status().is_ok_and(|status| status.success())
    }

    pub fn send(&self, session: &str, line: &str) -> Result<(), String> {
        let line = console_line(line)?;
        if line.is_empty() {
            return Err("Type a command first.".into());
        }
        if !self.running(session) {
            return Err("The server is not running.".into());
        }
        let target = format!("={session}:");
        self.run(&["send-keys", "-t", &target, "-l", "--", &line], "Could not send the command")?;
        self.run(&["send-keys", "-t", &target, "Enter"], "Could not send the command")
    }

    fn run(&self, args: &[&str], failed: &str) -> Result<(), String> {
        let out = self.command().args(args).output().map_err(|error| format!("Could not run tmux: {error}"))?;
        if out.status.success() { Ok(()) } else { Err(format!("{failed}: {}", String::from_utf8_lossy(&out.stderr).trim())) }
    }

    pub fn start(&self, session: &str, folder: &Path, command: &str) -> Result<(), String> {
        if command.trim().is_empty() {
            return Err("This server has no start command. Add `start = \"…\"` to it in the node's config.toml.".into());
        }
        if self.running(session) {
            return Err("The server is already running.".into());
        }
        if !self.command().arg("list-sessions").status().is_ok_and(|status| status.success()) {
            return Err("The node's tmux isn't running. On the machine: sudo systemctl start monolab-node-tmux".into());
        }
        let folder = folder.to_string_lossy();
        self.run(&["new-session", "-d", "-s", session, "-c", &folder, command], "Could not start the server")
    }

    pub fn kill(&self, session: &str) -> Result<(), String> {
        if !self.running(session) {
            return Err("The server is not running.".into());
        }
        self.run(&["kill-session", "-t", &format!("={session}")], "Could not end the server")
    }
}

pub fn console_line(text: &str) -> Result<String, String> {
    let line = text.trim();
    if line.contains(['\n', '\r', '\0']) {
        return Err("Console commands cannot contain line breaks.".into());
    }
    Ok(line.to_string())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerLogEvent {
    pub server_id: String,
    pub line: String,
    pub stream: String,
    pub noise: bool,
    pub ansi: String,
}

fn ansi_codes() -> &'static regex::Regex {
    static CODES: OnceLock<regex::Regex> = OnceLock::new();
    CODES.get_or_init(|| regex::Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07").expect("ansi regex"))
}

pub fn tail(server: &ServerConfig, limit: usize) -> Result<Vec<ServerLogEvent>, String> {
    let path = match crate::files::resolve_in_server(&server.path, &server.log) {
        Ok(path) => path,
        Err(crate::files::PathError::Missing) => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let text = read_end(&path, TAIL_BYTES).map_err(|error| format!("Could not read the console log: {error}"))?;
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(limit);
    Ok(lines[start..].iter().map(|line| log_event(&server.id, line)).collect())
}

pub fn log_event(server: &str, line: &str) -> ServerLogEvent {
    ServerLogEvent {
        server_id: server.to_string(),
        line: ansi_codes().replace_all(line, "").into_owned(),
        stream: "stdout".into(),
        noise: false,
        ansi: String::new(),
    }
}

fn read_end(path: &Path, bytes: u64) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    let start = size.saturating_sub(bytes);
    file.seek(SeekFrom::Start(start))?;
    let mut buffer = Vec::new();
    file.read_to_end(&mut buffer)?;
    let mut text = String::from_utf8_lossy(&buffer).into_owned();
    if start > 0 {
        text = text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or_default();
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tail_is_the_last_lines_without_colours() {
        let root = crate::files::tests::sandbox("tail");
        std::fs::create_dir_all(root.join("logs")).unwrap();
        let mut text = String::new();
        for n in 0..20 {
            text.push_str(&format!("\x1b[32mline {n}\x1b[0m\n"));
        }
        std::fs::write(root.join("logs/latest.log"), text).unwrap();
        let server = ServerConfig {
            id: "s".into(),
            name: "S".into(),
            path: root.clone(),
            tmux: String::new(),
            log: "logs/latest.log".into(),
            start: String::new(),
            stop: "stop".into(),
        };
        let lines = tail(&server, 3).unwrap();
        assert_eq!(lines.iter().map(|one| one.line.as_str()).collect::<Vec<_>>(), ["line 17", "line 18", "line 19"]);
        assert_eq!(lines[0].server_id, "s");
        std::fs::remove_file(root.join("logs/latest.log")).unwrap();
        assert!(tail(&server, 3).unwrap().is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn console_lines_are_one_line() {
        assert!(console_line("say hi\nop me").is_err());
        assert_eq!(console_line("  list ").unwrap(), "list");
    }
}
