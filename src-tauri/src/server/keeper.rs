use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::app::locks::LockExt;
use crate::app::store;

pub const FLAG: &str = "--keep-server";
pub const SINCE: &str = "1.2.2";
const NAME: &str = if cfg!(windows) { "monolab-keeper.exe" } else { "monolab-keeper" };
const MOST_LINES: usize = 20_000;
const MOST_BYTES: usize = 8 * 1024 * 1024;
const LONGEST_FIRST: u64 = 64 * 1024;
const HANDSHAKE: Duration = Duration::from_secs(20);
const LINGER: Duration = Duration::from_secs(120);
const RECONNECTS: u32 = 5;
const HOMELESS: Duration = Duration::from_secs(300);

#[derive(Serialize, Deserialize)]
struct Order {
    program: String,
    args: Vec<String>,
    folder: String,
    env: Vec<(String, Option<String>)>,
    note: PathBuf,
    id: String,
    key: String,
    home: PathBuf,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ended {
    pub code: Option<i32>,
    pub at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    key: String,
    port: u16,
    pub pid: u32,
    pub started: u64,
    #[serde(default)]
    pub stopping: bool,
    #[serde(default)]
    pub ended: Option<Ended>,
    #[serde(skip)]
    path: PathBuf,
}

impl Note {
    pub fn forget(&self) {
        let _ = std::fs::remove_file(&self.path);
    }

    fn save(&self, path: &Path) -> Result<(), String> {
        let text = serde_json::to_vec(self).map_err(|error| error.to_string())?;
        store::write_bytes(path, &text).map_err(|error| error.to_string())
    }
}

fn secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| format!("Could not make a key: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn millis(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH).map_or(0, |gap| gap.as_millis() as u64)
}

struct Line {
    seq: u64,
    err: bool,
    text: String,
}

#[derive(Default)]
struct Inner {
    lines: VecDeque<Line>,
    bytes: usize,
    next: u64,
    open: usize,
    ended: Option<Option<i32>>,
    ready: bool,
    stopping: bool,
    client: u64,
    connected: bool,
    dismissed: bool,
}

#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
}

impl Shared {
    fn hear(&self, err: bool, text: String) {
        let mut inner = self.inner.locked();
        inner.bytes += text.len();
        let seq = inner.next;
        inner.next += 1;
        inner.lines.push_back(Line { seq, err, text });
        while inner.lines.len() > MOST_LINES || (inner.bytes > MOST_BYTES && inner.lines.len() > 1) {
            if let Some(old) = inner.lines.pop_front() {
                inner.bytes -= old.text.len();
            }
        }
        drop(inner);
        self.changed.notify_all();
    }

    fn follow(self: &Arc<Self>, pipe: impl Read + Send + 'static, err: bool) {
        self.inner.locked().open += 1;
        let shared = self.clone();
        thread::spawn(move || {
            read_lines(pipe, |line| shared.hear(err, line));
            shared.inner.locked().open -= 1;
        });
    }
}

fn read_lines(pipe: impl Read, mut each: impl FnMut(String)) {
    let mut reader = BufReader::new(pipe);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match reader.read_until(b'\n', &mut raw) {
            Ok(0) | Err(_) => return,
            Ok(_) => {
                while raw.last().is_some_and(|one| matches!(one, b'\n' | b'\r')) {
                    raw.pop();
                }
                each(String::from_utf8_lossy(&raw).into_owned());
            }
        }
    }
}

fn say(stream: &mut TcpStream, value: &Value) -> std::io::Result<()> {
    stream.write_all(format!("{value}\n").as_bytes())
}

struct Kid {
    child: Mutex<Child>,
    input: Mutex<Option<std::process::ChildStdin>>,
}

fn talk(stream: TcpStream, shared: &Arc<Shared>, kid: &Kid, note: &Note) -> std::io::Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut out = stream.try_clone()?;
    let mut reader = BufReader::new(stream);
    let mut first = String::new();
    reader.by_ref().take(LONGEST_FIRST).read_line(&mut first)?;
    let asked: Value = serde_json::from_str(&first).unwrap_or_default();
    if asked["key"].as_str() != Some(note.key.as_str()) {
        return Ok(());
    }
    reader.get_ref().set_read_timeout(None)?;
    let (me, mut cursor, hello) = {
        let mut inner = shared.inner.locked();
        inner.client += 1;
        inner.connected = true;
        let first = inner.lines.front().map_or(inner.next, |one| one.seq);
        let hello = json!({ "id": note.id, "next": inner.next, "ready": inner.ready || first > 0, "stopping": inner.stopping });
        (inner.client, first, hello)
    };
    shared.changed.notify_all();
    say(&mut out, &hello)?;
    let writer = shared.clone();
    thread::spawn(move || loop {
        let (batch, ended) = {
            let mut inner = writer.inner.locked();
            while inner.client == me && cursor >= inner.next && inner.ended.is_none() {
                inner = writer.changed.wait(inner).unwrap_or_else(|broken| broken.into_inner());
            }
            if inner.client != me {
                let _ = out.shutdown(std::net::Shutdown::Both);
                return;
            }
            let front = inner.lines.front().map_or(inner.next, |one| one.seq);
            let skip = cursor.saturating_sub(front) as usize;
            let mut batch = String::new();
            for one in inner.lines.iter().skip(skip).take(500) {
                batch.push_str(&json!({ "n": one.seq, "e": one.err, "t": one.text }).to_string());
                batch.push('\n');
                cursor = one.seq + 1;
            }
            (batch, if cursor >= inner.next { inner.ended } else { None })
        };
        if out.write_all(batch.as_bytes()).is_err() {
            return;
        }
        if let Some(code) = ended {
            let _ = say(&mut out, &json!({ "ended": true, "code": code }));
            return;
        }
    });
    let mut line = String::new();
    while reader.read_line(&mut line).is_ok_and(|read| read > 0) {
        let told: Value = serde_json::from_str(&line).unwrap_or_default();
        line.clear();
        if told["ready"] == true {
            shared.inner.locked().ready = true;
        }
        if told["stopping"] == true {
            shared.inner.locked().stopping = true;
            let mut kept = note.clone();
            kept.stopping = true;
            if shared.inner.locked().ended.is_none() {
                let _ = kept.save(&note.path);
            }
        }
        if let Some(text) = told["in"].as_str() {
            if let Some(input) = kid.input.locked().as_mut() {
                let _ = input.write_all(text.as_bytes()).and_then(|()| input.flush());
            }
        }
        if told["kill"] == true {
            crate::kill_process_tree(note.pid);
            let _ = kid.child.locked().kill();
        }
        if told["bye"] == true {
            shared.inner.locked().dismissed = true;
        }
    }
    let mut inner = shared.inner.locked();
    if inner.client == me {
        inner.connected = false;
    }
    Ok(())
}

fn begin(order: &Order) -> Result<(TcpListener, Child, Note), String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|error| error.to_string())?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let mut command = crate::hidden_command(&order.program);
    command.args(&order.args).current_dir(&order.folder);
    for (key, value) in &order.env {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    let mut child =
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|error| error.to_string())?;
    crate::app::child_job::bind(&child);
    let note = Note {
        id: order.id.clone(),
        key: order.key.clone(),
        port,
        pid: child.id(),
        started: millis(SystemTime::now()),
        stopping: false,
        ended: None,
        path: order.note.clone(),
    };
    if let Err(error) = note.save(&order.note) {
        let _ = child.kill();
        return Err(error);
    }
    Ok((listener, child, note))
}

pub fn keep() -> i32 {
    let mut first = String::new();
    if std::io::stdin().lock().read_line(&mut first).is_err() {
        return 2;
    }
    let Ok(order) = serde_json::from_str::<Order>(&first) else { return 2 };
    let reply = |value: Value| {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{value}").and_then(|()| out.flush());
    };
    let (listener, mut child, note) = match begin(&order) {
        Ok(found) => found,
        Err(error) => {
            reply(json!({ "error": error }));
            return 1;
        }
    };
    let shared = Arc::new(Shared::default());
    if let Some(pipe) = child.stdout.take() {
        shared.follow(pipe, false);
    }
    if let Some(pipe) = child.stderr.take() {
        shared.follow(pipe, true);
    }
    let input = Mutex::new(child.stdin.take());
    let kid = Arc::new(Kid { child: Mutex::new(child), input });
    {
        let (shared, kid, note) = (shared.clone(), kid.clone(), note.clone());
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (shared, kid, note) = (shared.clone(), kid.clone(), note.clone());
                thread::spawn(move || talk(stream, &shared, &kid, &note));
            }
        });
    }
    reply(json!({ "pid": note.pid }));
    let code = wait_for_end(&kid, &shared, &order.home);
    let drained = Instant::now();
    while shared.inner.locked().open > 0 && drained.elapsed() < Duration::from_secs(2) {
        thread::sleep(Duration::from_millis(20));
    }
    let mut last = note.clone();
    {
        let mut inner = shared.inner.locked();
        inner.ended = Some(code);
        last.stopping = inner.stopping;
    }
    last.ended = Some(Ended { code, at: millis(SystemTime::now()) });
    let _ = last.save(&order.note);
    shared.changed.notify_all();
    let mut alone = Instant::now();
    loop {
        thread::sleep(Duration::from_millis(50));
        let inner = shared.inner.locked();
        if inner.dismissed {
            last.path = order.note;
            last.forget();
            return 0;
        }
        if inner.connected {
            alone = Instant::now();
        }
        if alone.elapsed() > LINGER {
            return 0;
        }
    }
}

fn wait_for_end(kid: &Kid, shared: &Shared, home: &Path) -> Option<i32> {
    let mut looked = Instant::now();
    let mut homeless: Option<Instant> = None;
    loop {
        match kid.child.locked().try_wait() {
            Ok(Some(status)) => return status.code(),
            Ok(None) => {}
            Err(_) => return None,
        }
        thread::sleep(Duration::from_millis(100));
        if looked.elapsed() < Duration::from_secs(10) {
            continue;
        }
        looked = Instant::now();
        if home.exists() || shared.inner.locked().connected {
            homeless = None;
            continue;
        }
        if homeless.get_or_insert_with(Instant::now).elapsed() > HOMELESS {
            homeless = None;
            shared.inner.locked().stopping = true;
            if let Some(input) = kid.input.locked().as_mut() {
                let _ = input.write_all(b"stop\n").and_then(|()| input.flush());
            }
        }
    }
}

type Exit = Arc<Mutex<Option<Option<i32>>>>;
type Out = Arc<Mutex<TcpStream>>;

pub struct Kept {
    pub pid: u32,
    pub started: SystemTime,
    pub ready: bool,
    pub stopping: bool,
    out: Out,
    ended: Exit,
}

pub struct Ear {
    reader: BufReader<TcpStream>,
    out: Out,
    ended: Exit,
    next: u64,
    note: Note,
}

pub struct Said {
    pub err: bool,
    pub text: String,
}

pub enum Failure {
    Server(String),
    Keeper(String),
}

pub enum Console {
    Own(Child),
    Kept(Kept),
}

impl Console {
    pub fn is_kept(&self) -> bool {
        matches!(self, Console::Kept(_))
    }

    pub fn send(&mut self, text: &str) -> Result<(), String> {
        match self {
            Console::Own(child) => {
                let input = child.stdin.as_mut().ok_or("The server's console is closed.")?;
                input.write_all(text.as_bytes()).and_then(|()| input.flush()).map_err(|error| error.to_string())
            }
            Console::Kept(kept) => say(&mut kept.out.locked(), &json!({ "in": text })).map_err(|error| error.to_string()),
        }
    }

    pub fn tell(&mut self, what: &str) {
        if let Console::Kept(kept) = self {
            let _ = say(&mut kept.out.locked(), &json!({ what: true }));
        }
    }

    pub fn try_wait(&mut self) -> std::io::Result<Option<Option<i32>>> {
        match self {
            Console::Own(child) => Ok(child.try_wait()?.map(|status| status.code())),
            Console::Kept(kept) => Ok(*kept.ended.locked()),
        }
    }

    pub fn kill(&mut self) {
        match self {
            Console::Own(child) => {
                let _ = child.kill();
            }
            Console::Kept(_) => self.tell("kill"),
        }
    }
}

fn folder(data: &Path) -> PathBuf {
    data.join("keeper")
}

fn note_path(data: &Path, id: &str) -> PathBuf {
    let name: String = id.chars().map(|one| if one.is_ascii_alphanumeric() || matches!(one, '-' | '_') { one } else { '_' }).collect();
    folder(data).join("run").join(format!("{name}.json"))
}

fn copy_name(exe: &Path) -> Option<String> {
    let meta = std::fs::metadata(exe).ok()?;
    Some(format!("{}-{}-{}", env!("CARGO_PKG_VERSION"), meta.len(), meta.modified().map_or(0, millis)))
}

fn program(data: &Path, exe: &Path) -> Result<PathBuf, String> {
    let name = copy_name(exe).ok_or("The app file can't be read.")?;
    let place = folder(data).join("bin").join(name);
    let ready = place.join(NAME);
    if ready.is_file() {
        return Ok(ready);
    }
    std::fs::create_dir_all(&place).map_err(|error| error.to_string())?;
    let part = place.join(format!("{}.part", std::process::id()));
    std::fs::copy(exe, &part).map_err(|error| error.to_string())?;
    std::fs::rename(&part, &ready).map_err(|error| error.to_string())?;
    Ok(ready)
}

pub fn tidy(data: &Path) {
    let now = std::env::current_exe().ok().and_then(|exe| copy_name(&exe));
    for one in std::fs::read_dir(folder(data).join("bin")).into_iter().flatten().flatten() {
        if Some(one.file_name().to_string_lossy().into_owned()) != now {
            let exe = one.path().join(NAME);
            if !exe.exists() || std::fs::remove_file(exe).is_ok() {
                let _ = std::fs::remove_dir_all(one.path());
            }
        }
    }
}

fn spawn(program: &Path) -> std::io::Result<Child> {
    let build = |breakaway: bool| {
        let mut command = crate::hidden_command(program);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const NO_WINDOW: u32 = 0x0800_0000;
            const BREAKAWAY: u32 = 0x0100_0000;
            command.creation_flags(if breakaway { NO_WINDOW | BREAKAWAY } else { NO_WINDOW });
        }
        #[cfg(not(windows))]
        let _ = breakaway;
        command.arg(FLAG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        if let Some(place) = program.parent() {
            command.current_dir(place);
        }
        command
    };
    build(true).spawn().or_else(|_| build(false).spawn())
}

pub fn launch(data: &Path, exe: &Path, id: &str, command: &Command) -> Result<(Kept, Ear), Failure> {
    let broken = |error: std::io::Error| Failure::Keeper(error.to_string());
    let text = |value: &std::ffi::OsStr| value.to_str().map(str::to_owned).ok_or(Failure::Keeper("A path isn't plain text.".into()));
    let path = note_path(data, id);
    let order = Order {
        program: text(command.get_program())?,
        args: command.get_args().map(text).collect::<Result<_, _>>()?,
        folder: text(command.get_current_dir().unwrap_or(data).as_os_str())?,
        env: command.get_envs().map(|(key, value)| Ok((text(key)?, value.map(text).transpose()?))).collect::<Result<_, Failure>>()?,
        note: path.clone(),
        id: id.to_string(),
        key: secret().map_err(Failure::Keeper)?,
        home: exe.to_path_buf(),
    };
    if let Some(place) = path.parent() {
        std::fs::create_dir_all(place).map_err(broken)?;
    }
    let _ = std::fs::remove_file(&path);
    let line = serde_json::to_string(&order).map_err(|error| Failure::Keeper(error.to_string()))?;
    let mut keeper = spawn(&program(data, exe).map_err(Failure::Keeper)?).map_err(broken)?;
    let told = (|| {
        let mut input = keeper.stdin.take().ok_or("No input.")?;
        input.write_all(format!("{line}\n").as_bytes()).map_err(|error| error.to_string())?;
        let output = keeper.stdout.take().ok_or("No output.")?;
        let (send, receive) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut reply = String::new();
            let _ = BufReader::new(output).read_line(&mut reply);
            let _ = send.send(reply);
        });
        let reply = receive.recv_timeout(HANDSHAKE).map_err(|_| "The keeper didn't answer.".to_string())?;
        serde_json::from_str::<Value>(&reply).map_err(|_| "The keeper closed early.".to_string())
    })();
    let give_up = |mut keeper: Child, error: String| {
        let _ = keeper.kill();
        let _ = keeper.wait();
        let _ = std::fs::remove_file(&path);
        Failure::Keeper(error)
    };
    let told = match told {
        Ok(told) => told,
        Err(error) => return Err(give_up(keeper, error)),
    };
    if let Some(error) = told["error"].as_str() {
        let _ = keeper.wait();
        return Err(Failure::Server(error.to_string()));
    }
    match read_note(&path).ok_or_else(|| "The keeper left no note.".to_string()).and_then(|note| attach(&note)) {
        Ok(found) => Ok(found),
        Err(error) => Err(give_up(keeper, error)),
    }
}

fn read_note(path: &Path) -> Option<Note> {
    let mut note: Note = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    note.path = path.to_path_buf();
    Some(note)
}

pub fn notes(data: &Path) -> Vec<Note> {
    let list = std::fs::read_dir(folder(data).join("run")).into_iter().flatten().flatten();
    list.filter(|one| one.path().extension().is_some_and(|end| end == "json")).filter_map(|one| read_note(&one.path())).collect()
}

pub fn attach(note: &Note) -> Result<(Kept, Ear), String> {
    let plain = |error: std::io::Error| error.to_string();
    let place = SocketAddr::from((Ipv4Addr::LOCALHOST, note.port));
    let mut stream = TcpStream::connect_timeout(&place, Duration::from_secs(2)).map_err(plain)?;
    stream.set_nodelay(true).map_err(plain)?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).map_err(plain)?;
    say(&mut stream, &json!({ "key": note.key })).map_err(plain)?;
    let mut reader = BufReader::new(stream.try_clone().map_err(plain)?);
    let mut first = String::new();
    reader.by_ref().take(LONGEST_FIRST).read_line(&mut first).map_err(plain)?;
    let hello: Value = serde_json::from_str(&first).map_err(|_| "Something else answers on the keeper's port.".to_string())?;
    if hello["id"].as_str() != Some(note.id.as_str()) {
        return Err("Something else answers on the keeper's port.".into());
    }
    reader.get_ref().set_read_timeout(None).map_err(plain)?;
    let ended: Exit = Arc::default();
    let out: Out = Arc::new(Mutex::new(stream));
    let ear = Ear { reader, out: out.clone(), ended: ended.clone(), next: hello["next"].as_u64().unwrap_or(0), note: note.clone() };
    let kept = Kept {
        pid: note.pid,
        started: UNIX_EPOCH + Duration::from_millis(note.started),
        ready: hello["ready"] == true,
        stopping: hello["stopping"] == true,
        out,
        ended,
    };
    Ok((kept, ear))
}

impl Ear {
    pub fn listen(mut self, before: impl FnOnce(Vec<Said>), mut each: impl FnMut(Said)) {
        let mut old = Vec::new();
        let mut before = Some(before);
        if self.next == 0 {
            if let Some(before) = before.take() {
                before(Vec::new());
            }
        }
        let mut line = String::new();
        let mut code = None;
        let mut heard = 0;
        let mut tries = 0;
        let mut gone = true;
        loop {
            if !self.reader.read_line(&mut line).is_ok_and(|read| read > 0) {
                line.clear();
                if tries == RECONNECTS {
                    gone = false;
                    break;
                }
                tries += 1;
                let Ok((kept, ear)) = attach(&self.note) else { break };
                if let Ok(out) = kept.out.locked().try_clone() {
                    *self.out.locked() = out;
                }
                self.reader = ear.reader;
                continue;
            }
            let told: Value = serde_json::from_str(&line).unwrap_or_default();
            line.clear();
            if told["ended"] == true {
                code = told["code"].as_i64().map(|one| one as i32);
                break;
            }
            let (Some(seq), Some(text)) = (told["n"].as_u64(), told["t"].as_str()) else { continue };
            if seq < heard {
                continue;
            }
            heard = seq + 1;
            let said = Said { err: told["e"] == true, text: text.to_string() };
            if before.is_none() {
                each(said);
                continue;
            }
            old.push(said);
            if seq + 1 >= self.next {
                if let Some(before) = before.take() {
                    before(std::mem::take(&mut old));
                }
            }
        }
        if let Some(before) = before.take() {
            before(old);
        }
        if gone {
            let _ = say(&mut self.out.locked(), &json!({ "bye": true }));
            self.note.forget();
        }
        *self.ended.locked() = Some(code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared(lines: &[&str]) -> Arc<Shared> {
        let shared = Arc::new(Shared::default());
        for one in lines {
            shared.hear(false, one.to_string());
        }
        shared
    }

    fn sleeper() -> Child {
        let mut command = if cfg!(windows) { crate::hidden_command("cmd") } else { crate::hidden_command("cat") };
        if cfg!(windows) {
            command.args(["/C", "more"]);
        }
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap()
    }

    #[test]
    fn hands_over_old_lines_then_new_ones_then_the_end() {
        let shared = shared(&["one", "two"]);
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut child = sleeper();
        let input = Mutex::new(child.stdin.take());
        let path = std::env::temp_dir().join(format!("monolab-keeper-{}.json", std::process::id()));
        let mut note = Note {
            id: "a".into(),
            key: "right".into(),
            port: listener.local_addr().unwrap().port(),
            pid: child.id(),
            started: 1_000,
            stopping: false,
            ended: None,
            path: path.clone(),
        };
        note.save(&path).unwrap();
        let kid = Arc::new(Kid { child: Mutex::new(child), input });
        let (server, held, kept) = (shared.clone(), kid.clone(), note.clone());
        let lines = Arc::new(Mutex::new(None));
        let open = lines.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                if let Some(open) = open.locked().as_mut() {
                    *open = stream.try_clone().ok();
                }
                let (server, held, kept) = (server.clone(), held.clone(), kept.clone());
                thread::spawn(move || talk(stream, &server, &held, &kept));
            }
        });
        note.key = "wrong".into();
        assert!(attach(&note).is_err());
        *lines.locked() = Some(None);
        note.key = "right".into();
        let (first, quiet) = attach(&note).unwrap();
        assert_eq!(quiet.reader.get_ref().read_timeout().unwrap(), None);
        let mut console = Console::Kept(first);
        console.tell("ready");
        console.tell("stopping");
        thread::sleep(Duration::from_millis(300));
        let (second, ear) = attach(&note).unwrap();
        assert!(second.ready && second.stopping);
        assert_eq!(second.started, UNIX_EPOCH + Duration::from_secs(1));
        shared.hear(true, "three".into());
        let ender = shared.clone();
        let cut: TcpStream = lines.locked().take().flatten().unwrap();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            cut.shutdown(std::net::Shutdown::Both).unwrap();
            thread::sleep(Duration::from_millis(300));
            ender.hear(false, "four".into());
            ender.inner.locked().ended = Some(Some(7));
            ender.changed.notify_all();
        });
        let (mut old, mut new) = (Vec::new(), Vec::new());
        ear.listen(|lines| old = lines.into_iter().map(|one| one.text).collect(), |one| new.push((one.err, one.text)));
        assert_eq!(old, ["one", "two"]);
        assert_eq!(new, [(true, "three".to_string()), (false, "four".to_string())]);
        assert_eq!(Console::Kept(second).try_wait().unwrap(), Some(Some(7)));
        assert!(!path.exists());
        kid.child.locked().kill().unwrap();
    }

    #[test]
    fn keeps_only_the_newest_lines() {
        let shared = Shared::default();
        for at in 0..MOST_LINES + 5 {
            shared.hear(false, at.to_string());
        }
        let inner = shared.inner.locked();
        assert_eq!((inner.lines.len(), inner.lines[0].seq, inner.next), (MOST_LINES, 5, MOST_LINES as u64 + 5));
    }

    #[test]
    fn reads_lines_that_are_not_clean_text() {
        let mut found = Vec::new();
        read_lines(&b"one\r\n\xff two\nlast"[..], |line| found.push(line));
        assert_eq!(found, ["one", "\u{FFFD} two", "last"]);
    }

    #[test]
    fn names_notes_safely() {
        let path = note_path(Path::new("data"), "../a b");
        assert!(path.ends_with("___a_b.json"), "{path:?}");
    }
}
