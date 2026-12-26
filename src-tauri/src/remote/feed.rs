use super::{connect, quote, Conn};
use crate::app::locks::LockExt;
use crate::server::events::{watch_blocks, watch_diff, watch_of, watch_parts, watch_world, WatchBlock, WatchChunk, WatchState};
use crate::world::blockview::LiveChunks;
use base64::Engine;
use russh::ChannelMsg;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::AppHandle;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::Notify;

const MOST_ORDERS: usize = 8;
const UNUSED: Duration = Duration::from_secs(10);
const SILENT: Duration = Duration::from_secs(15);
const WAIT: Duration = Duration::from_millis(900);
const STALE_SECS: u64 = 10;
const LONGEST: usize = 8 * 1024 * 1024;
const LONGEST_CHUNK: u64 = 16 * 1024 * 1024;
const AHEAD: &[u8] = b"\n\n";
const LINE_FILE: &str = "watch-live.json";
const LINE_OPEN: Duration = Duration::from_secs(4);
const LINE_ALIVE: Duration = Duration::from_secs(4);
const LINE_PING: Duration = Duration::from_secs(5);
const LINE_LATE_MS: i64 = 3_000;
const FILE_FOR: Duration = Duration::from_secs(10);
const FILE_PACE: Duration = Duration::from_millis(80);
const FILE_AGAIN: Duration = Duration::from_millis(15);
const FILE_TRIES: usize = 4;
const GROUND_KEPT: Duration = Duration::from_secs(60);
const GROUND_AGAIN: Duration = Duration::from_millis(2500);
const GROUND_WAIT: Duration = Duration::from_millis(1500);
const GROUND_LONG: Duration = Duration::from_millis(4000);
const GROUND_NEAR: f64 = 34.0;
const GROUND_ONCE: usize = 64;
const GROUND_MOST: usize = 192;
const GROUND_HELD: usize = 4096;
const FRESH_FOR: Duration = Duration::from_secs(15);
const FRESH_MOST: usize = 1024;
const GROUND_FRAME: u8 = 1;
const DIFF_FRAME: u8 = 2;
const FRAME_HEAD: usize = 6;
const SETTLE: Duration = Duration::from_millis(1000);

const SCRIPT: &str = r#"cd @FOLDER@ 2>/dev/null || exit 3
line() { stat -c '%i %y' watch-live.json 2>/dev/null || stat -f '%i %Fm' watch-live.json 2>/dev/null; }
n=0; same=0; was=; line=$(line)
while read -r who; do
[ -z "$who" ] || printf '%s' "$who" > watch.on
while :; do
if [ $((n % 16)) -eq 0 ] || [ $same -gt 100 ]; then touch watch.on; printf 'T%s\n' "$(date +%s)" || exit 0; [ "$(line)" = "$line" ] || [ ! -f watch-live.json ] || exit 0; fi
n=$((n + 1))
sign=$(stat -c '%i %y' watch.json 2>/dev/null || stat -f '%i %Fm' watch.json 2>/dev/null)
if [ -n "$sign" ] && [ "$sign" != "$was" ]; then was=$sign; same=0; break; fi
same=$((same + 1))
if [ $same -gt 100 ]; then sleep 1; else sleep 0.03 2>/dev/null || sleep 1; fi
done
printf D; tr -d '\n' < watch.json; echo
done"#;

#[derive(Default)]
struct Held {
    clock: u64,
    beat: Option<Instant>,
    asked: Option<Instant>,
    eyes: Option<String>,
    running: bool,
    seq: u64,
    given: u64,
    state: Option<(u64, WatchState)>,
    trouble: Option<String>,
    line: bool,
    alive: Option<Instant>,
    by_file: Option<(Instant, Option<SystemTime>)>,
    drive: Option<Drive>,
    orders: Vec<String>,
    gives: bool,
    asks: Vec<String>,
    ground: HashMap<(String, i32, i32), Ground>,
    appeared: Vec<(Instant, WatchChunk)>,
}

struct Ground {
    at: Instant,
    chunk: Option<Arc<Vec<u8>>>,
}

impl Ground {
    fn fresh(&self) -> bool {
        self.at.elapsed() < if self.chunk.is_some() { GROUND_KEPT } else { GROUND_AGAIN }
    }
}

pub enum Place<'a> {
    Here(PathBuf),
    There { host: &'a str, folder: &'a str, data: &'a str },
}

enum Spot {
    Here(PathBuf),
    There { host: String, file: String, script: String },
}

#[derive(Default)]
struct Feed {
    held: Mutex<Held>,
    fresh: Notify,
    orders: Notify,
    ground: Notify,
}

#[derive(Default)]
struct Drive {
    uuid: String,
    turn: u64,
    since: Option<Instant>,
    seen: bool,
    stopping: bool,
    sent: Option<Instant>,
}

const UNWATCHED: Duration = Duration::from_secs(2);

pub fn drive_start(id: &str, uuid: &str) -> Result<(String, u64), String> {
    let uuid = player_id(uuid).ok_or("That player can't be found.")?;
    let feed = feed(id);
    let mut held = feed.held.locked();
    if held.drive.as_ref().is_some_and(|one| !one.stopping) {
        return Err("A player is already being controlled on this server.".into());
    }
    if !held.line {
        return Err("The add-on isn't connected yet. Try again in a moment.".into());
    }
    let name = held.now().and_then(|state| state.players.iter().find(|one| one.uuid == uuid).map(|one| one.name.clone()));
    let name = name.ok_or("That player can't be found.")?;
    held.orders = held.drive.iter().filter(|one| one.uuid != uuid).map(|one| format!("drive stop {}", one.uuid)).collect();
    held.orders.push(format!("drive start {uuid}"));
    static TURNS: AtomicU64 = AtomicU64::new(1);
    let turn = TURNS.fetch_add(1, Ordering::Relaxed);
    held.drive = Some(Drive { uuid, turn, since: Some(Instant::now()), ..Drive::default() });
    drop(held);
    feed.orders.notify_one();
    Ok((name, turn))
}

pub fn drive_send(id: &str, uuid: &str, lines: Vec<String>) -> bool {
    let feed = feed(id);
    let mut held = feed.held.locked();
    if held.drive.as_ref().is_none_or(|one| one.uuid != uuid || one.stopping) {
        return false;
    }
    if let Some(drive) = held.drive.as_mut() {
        drive.sent = Some(Instant::now());
    }
    held.orders.retain(|one| !one.starts_with("drive go "));
    if held.orders.len() < MOST_ORDERS {
        held.orders.extend(lines);
    }
    drop(held);
    feed.orders.notify_one();
    true
}

pub fn drive_stop(id: &str) {
    let feed = feed(id);
    let mut held = feed.held.locked();
    let Some(drive) = held.drive.as_mut() else { return };
    drive.stopping = true;
    let line = format!("drive stop {}", drive.uuid);
    held.orders = vec![line];
    drop(held);
    feed.orders.notify_one();
}

pub fn drive_end(id: &str, uuid: &str, turn: u64) -> Option<String> {
    let feed = feed(id);
    let mut held = feed.held.locked();
    if held.drive.as_ref().is_none_or(|one| one.turn != turn) {
        return Some("stopped".into());
    }
    if !held.line {
        return Some("lost".into());
    }
    let state = held.now()?;
    if !state.players.iter().any(|one| one.uuid == uuid) {
        return Some("left".into());
    }
    let view = state.views.iter().find(|one| one.uuid == uuid).map(|one| (one.driven.is_some(), one.drive_end.clone()));
    let drive = held.drive.as_mut()?;
    match view {
        Some((true, _)) => {
            drive.seen = true;
            None
        }
        Some((_, end)) if !end.is_empty() && !drive.settling() => Some(end),
        None if !drive.stopping && drive.sent.is_some_and(|at| at.elapsed() < UNWATCHED) => None,
        _ if drive.seen || drive.stopping => Some("stopped".into()),
        _ => None,
    }
}

pub fn drive_held(id: &str) -> bool {
    feed(id).held.locked().drive.as_ref().is_some_and(|one| one.seen)
}

pub fn drive_forget(id: &str, uuid: &str, turn: u64) {
    let feed = feed(id);
    let mut held = feed.held.locked();
    if held.drive.as_ref().is_some_and(|one| one.turn == turn) {
        held.drive = None;
        held.orders = vec![format!("drive stop {uuid}")];
    }
    drop(held);
    feed.orders.notify_one();
}

pub fn ground_held(id: &str, world: &str) -> LiveChunks {
    let feed = feed(id);
    let held = feed.held.locked();
    held.ground
        .iter()
        .filter(|((at, _, _), one)| at == world && one.fresh())
        .filter_map(|((_, x, z), one)| one.chunk.clone().map(|chunk| ((*x, *z), chunk)))
        .collect()
}

pub async fn ground_ask(id: &str, world: &str, spots: &[(i32, i32)]) -> HashSet<(i32, i32)> {
    let feed = feed(id);
    let started = Instant::now();
    let asked: Vec<(i32, i32)> = {
        let mut held = feed.held.locked();
        if !held.line || !held.gives {
            return HashSet::new();
        }
        let asked = held.ground_wanted(world, spots);
        for some in asked.chunks(GROUND_ONCE) {
            let list: Vec<String> = some.iter().map(|(x, z)| format!("{x},{z}")).collect();
            held.asks.push(format!("ground {world} {}", list.join(" ")));
        }
        asked
    };
    if !asked.is_empty() {
        feed.orders.notify_one();
    }
    loop {
        let news = feed.ground.notified();
        tokio::pin!(news);
        news.as_mut().enable();
        {
            let held = feed.held.locked();
            let key = |(x, z): &(i32, i32)| (world.to_string(), *x, *z);
            let left = GROUND_WAIT.saturating_sub(started.elapsed());
            let answered = |spot: &(i32, i32)| held.ground.get(&key(spot)).is_some_and(|one| one.at >= started);
            if left.is_zero() || asked.iter().all(answered) {
                return spots
                    .iter()
                    .filter(|spot| held.ground.get(&key(spot)).is_some_and(|one| one.chunk.is_some() && one.fresh()))
                    .copied()
                    .collect();
            }
        }
        let _ = tokio::time::timeout(GROUND_WAIT.saturating_sub(started.elapsed()), news).await;
    }
}

pub async fn ground_changed(id: &str, world: &str, spots: &[(i32, i32)]) -> Option<Vec<(i32, i32)>> {
    let feed = feed(id);
    let started = Instant::now();
    let spots = &spots[..spots.len().min(GROUND_ONCE)];
    let key = |(x, z): &(i32, i32)| (world.to_string(), *x, *z);
    let was: Vec<Option<Arc<Vec<u8>>>> = {
        let mut held = feed.held.locked();
        if !held.line || !held.gives {
            return None;
        }
        let list: Vec<String> = spots.iter().map(|(x, z)| format!("{x},{z}")).collect();
        held.asks.push(format!("ground {world} changed {}", list.join(" ")));
        spots.iter().map(|spot| held.ground.get(&key(spot)).filter(|one| one.fresh()).and_then(|one| one.chunk.clone())).collect()
    };
    feed.orders.notify_one();
    loop {
        let news = feed.ground.notified();
        tokio::pin!(news);
        news.as_mut().enable();
        {
            let held = feed.held.locked();
            let answer = |spot: &(i32, i32)| held.ground.get(&key(spot)).filter(|one| one.at >= started);
            let left = GROUND_LONG.saturating_sub(started.elapsed());
            if left.is_zero() || spots.iter().all(|spot| answer(spot).is_some()) {
                let differs = |(spot, was): &(&(i32, i32), &Option<Arc<Vec<u8>>>)| answer(spot).is_some_and(|one| one.chunk != **was);
                return Some(spots.iter().zip(&was).filter(differs).map(|one| *one.0).collect());
            }
        }
        let _ = tokio::time::timeout(GROUND_LONG.saturating_sub(started.elapsed()), news).await;
    }
}

pub fn ground_sight(id: &str, world: &str, from: (i32, i32), to: (i32, i32)) {
    let feed = feed(id);
    let mut held = feed.held.locked();
    if !held.line || !held.gives || world.contains(char::is_whitespace) {
        return;
    }
    held.asks.retain(|one| !one.contains(" sight "));
    held.asks.push(format!("ground {world} sight {},{} {},{}", from.0, from.1, to.0, to.1));
    drop(held);
    feed.orders.notify_one();
}

fn feed(key: &str) -> Arc<Feed> {
    static FEEDS: OnceLock<Mutex<HashMap<String, Arc<Feed>>>> = OnceLock::new();
    FEEDS.get_or_init(Default::default).locked().entry(key.to_string()).or_default().clone()
}

impl Held {
    fn ground_wanted(&self, world: &str, spots: &[(i32, i32)]) -> Vec<(i32, i32)> {
        let people: Vec<(f64, f64)> = self
            .now()
            .map(|state| state.players.iter().filter(|one| one.world == world).map(|one| (one.x / 16.0, one.z / 16.0)).collect())
            .unwrap_or_default();
        let far = |(x, z): &(i32, i32)| {
            people.iter().map(|one| (one.0 - f64::from(*x)).abs().max((one.1 - f64::from(*z)).abs())).fold(f64::INFINITY, f64::min)
        };
        let mut wanted: Vec<(f64, (i32, i32))> = spots
            .iter()
            .filter(|(x, z)| self.ground.get(&(world.to_string(), *x, *z)).is_none_or(|one| !one.fresh()))
            .map(|spot| (far(spot), *spot))
            .filter(|one| one.0 <= GROUND_NEAR)
            .collect();
        wanted.sort_by(|a, b| a.0.total_cmp(&b.0));
        wanted.truncate(GROUND_MOST);
        wanted.into_iter().map(|one| one.1).collect()
    }

    fn hear_ground(&mut self, value: &Value) {
        let whole = |name: &str| value.get(name).and_then(Value::as_i64).and_then(|one| i32::try_from(one).ok());
        let (Some(world), Some(x), Some(z)) = (value.get("w").and_then(Value::as_str), whole("x"), whole("z")) else { return };
        let packed = value.get("d").and_then(Value::as_str).and_then(|text| base64::engine::general_purpose::STANDARD.decode(text).ok());
        let fresh = value.get("new").and_then(Value::as_bool).unwrap_or_default();
        self.keep_ground(world, (x, z), packed.as_deref().and_then(inflated), fresh);
    }

    fn keep_ground(&mut self, world: &str, (x, z): (i32, i32), chunk: Option<Vec<u8>>, fresh: bool) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        if self.ground.len() >= GROUND_HELD {
            self.ground.retain(|_, one| one.fresh());
            if self.ground.len() >= GROUND_HELD {
                self.ground.clear();
            }
        }
        if fresh && chunk.is_some() {
            self.appeared.retain(|one| one.0.elapsed() < FRESH_FOR);
            self.appeared.drain(..self.appeared.len().saturating_sub(FRESH_MOST - 1));
            let seq = SEQ.fetch_add(1, Ordering::Relaxed) as f64;
            self.appeared.push((Instant::now(), WatchChunk { seq, world: world.to_string(), x, z }));
            self.seq += 1;
        }
        self.ground.insert((world.to_string(), x, z), Ground { at: Instant::now(), chunk: chunk.map(Arc::new) });
    }

    fn told(&self, state: &WatchState, since: f64) -> WatchState {
        let fresh = self.appeared.iter().filter(|one| one.0.elapsed() < FRESH_FOR).map(|one| one.1.clone()).collect();
        WatchState { fresh, ..state.after(since) }
    }

    fn hear_frame(&mut self, kind: u8, bytes: &[u8]) -> Result<bool, String> {
        let broken = || "The add-on sent something unreadable.".to_string();
        let mut bytes = Bytes(bytes);
        match kind {
            GROUND_FRAME => {
                let world = bytes.text().ok_or_else(broken)?;
                let spot = (bytes.whole().ok_or_else(broken)?, bytes.whole().ok_or_else(broken)?);
                let [flags] = bytes.take().ok_or_else(broken)?;
                let chunk = (flags & 1 != 0).then(|| inflated(bytes.0)).flatten();
                self.keep_ground(&world, spot, chunk, flags & 4 != 0);
                Ok(false)
            }
            DIFF_FRAME => {
                let (value, blocks) = bytes.changes().ok_or_else(broken)?;
                let (_, state) = self.state.as_mut().ok_or("The add-on sent a change before the whole state.")?;
                watch_diff(state, &value);
                watch_blocks(state, blocks);
                self.alive = Some(Instant::now());
                self.seq += 1;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    fn hear(&mut self, line: &str) -> bool {
        self.beat = Some(Instant::now());
        if let Some(clock) = line.strip_prefix('T') {
            self.clock = clock.trim().parse().unwrap_or(self.clock);
            return false;
        }
        let Some(text) = line.strip_prefix('D') else { return false };
        self.state = watch_parts(text);
        self.seq += 1;
        true
    }

    fn hear_line(&mut self, line: &str) -> Result<bool, String> {
        let value: Value = serde_json::from_str(line).map_err(|_| "The add-on sent something unreadable.".to_string())?;
        match value.get("type").and_then(Value::as_str).unwrap_or_default() {
            "full" => self.state = watch_of(&value).map(|state| (0, state)),
            "diff" => {
                let (_, state) = self.state.as_mut().ok_or("The add-on sent a change before the whole state.")?;
                watch_diff(state, &value);
            }
            "beat" => {
                if value.get("age").and_then(Value::as_i64).is_some_and(|age| (0..LINE_LATE_MS).contains(&age)) {
                    self.alive = Some(Instant::now());
                }
                return Ok(false);
            }
            "ground" => {
                self.hear_ground(&value);
                return Ok(false);
            }
            "error" => return Err("The add-on said no.".into()),
            _ => return Ok(false),
        }
        self.alive = Some(Instant::now());
        self.seq += 1;
        Ok(true)
    }

    fn reads_file(&self, server: &Path) -> bool {
        self.by_file.is_some_and(|(at, seen)| at.elapsed() < FILE_FOR && line_stamp(server) == seen)
    }

    fn now(&self) -> Option<&WatchState> {
        if self.line {
            self.alive.filter(|at| at.elapsed() < LINE_ALIVE)?;
            return self.state.as_ref().map(|(_, state)| state);
        }
        self.beat.filter(|at| at.elapsed() < SILENT)?;
        let (at, state) = self.state.as_ref()?;
        (self.clock.saturating_sub(*at) <= STALE_SECS).then_some(state)
    }

    fn wanted(&self) -> bool {
        self.asked.is_some_and(|at| at.elapsed() < UNUSED)
    }
}

struct Bytes<'a>(&'a [u8]);

impl Bytes<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk::<N>()?;
        self.0 = rest;
        Some(*head)
    }

    fn whole(&mut self) -> Option<i32> {
        self.take().map(i32::from_be_bytes)
    }

    fn short(&mut self) -> Option<u16> {
        self.take().map(u16::from_be_bytes)
    }

    fn slice(&mut self, size: usize) -> Option<&[u8]> {
        let (head, rest) = self.0.split_at_checked(size)?;
        self.0 = rest;
        Some(head)
    }

    fn text(&mut self) -> Option<String> {
        let size = self.short()?;
        Some(String::from_utf8_lossy(self.slice(size.into())?).into_owned())
    }

    fn changes(&mut self) -> Option<(Value, Vec<WatchBlock>)> {
        let size = usize::try_from(self.whole()?).ok()?;
        let value = serde_json::from_slice(self.slice(size)?).ok()?;
        let count = usize::try_from(self.whole()?).ok().filter(|count| *count <= self.0.len())?;
        let names: Vec<String> = (0..count).map(|_| self.text()).collect::<Option<_>>()?;
        let count = usize::try_from(self.whole()?).ok().filter(|count| *count <= self.0.len())?;
        let seq = self.take().map(i64::from_be_bytes)?;
        let at = self.take().map(i64::from_be_bytes)?;
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            let seq = seq + i64::from(self.whole()?);
            let at = at + i64::from(self.whole()?);
            let mut name = || names.get(usize::from(self.short()?)).cloned();
            let (player, world, to) = (name()?, name()?, name()?);
            let (x, y, z) = (self.whole()?, i32::from(self.take().map(i16::from_be_bytes)?), self.whole()?);
            let place = to != "minecraft:air";
            let to = crate::world::blockview::normal_state(&to);
            out.push(WatchBlock { seq: seq as f64, at: at as f64, player, world, x, y, z, place, to });
        }
        Some((value, out))
    }
}

enum News {
    Line(String),
    Frame(u8, Vec<u8>),
}

fn whole_news(rest: &mut Vec<u8>, looked: &mut usize) -> Result<Vec<News>, String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(first) = rest.get(from) {
        if *first == 0 {
            let Some(head) = rest.get(from..from + FRAME_HEAD) else { break };
            let size = u32::from_be_bytes([head[2], head[3], head[4], head[5]]) as usize;
            if size > LONGEST {
                return Err("The add-on sent something unreadable.".into());
            }
            let kind = head[1];
            let start = from + FRAME_HEAD;
            let Some(body) = rest.get(start..start + size) else { break };
            out.push(News::Frame(kind, body.to_vec()));
            from = start + size;
        } else {
            let start = from.max(*looked);
            let Some(end) = rest[start..].iter().position(|byte| *byte == b'\n') else { break };
            out.push(News::Line(String::from_utf8_lossy(&rest[from..start + end]).into_owned()));
            from = start + end + 1;
        }
        *looked = from;
    }
    rest.drain(..from);
    *looked = if rest.first() == Some(&0) { 0 } else { rest.len() };
    Ok(out)
}

fn inflated(packed: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(packed).take(LONGEST_CHUNK).read_to_end(&mut out).ok()?;
    Some(out)
}

fn line_file(server: &Path) -> PathBuf {
    crate::server::events::event_folder(server).join(LINE_FILE)
}

fn line_stamp(server: &Path) -> Option<SystemTime> {
    std::fs::metadata(line_file(server)).and_then(|meta| meta.modified()).ok()
}

impl Drive {
    fn settling(&self) -> bool {
        !self.seen && !self.stopping && self.since.is_some_and(|at| at.elapsed() < SETTLE)
    }
}

const NOBODY: &str = "none";

fn player_id(text: &str) -> Option<String> {
    (text.len() == 36 && text.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')).then(|| text.to_string())
}

fn news_for(feed: &Feed, told: &mut Option<String>) -> Option<String> {
    let eyes = feed.held.locked().eyes.clone();
    if eyes == *told {
        return None;
    }
    told.clone_from(&eyes);
    Some(eyes.unwrap_or_else(|| NOBODY.into()))
}

async fn from_file(server: &Path, eyes: Option<&str>) -> Option<WatchState> {
    for _ in 1..FILE_TRIES {
        let state = watch_world(server, eyes);
        if state.is_some() || !crate::server::events::event_folder(server).join("watch.json").exists() {
            return state;
        }
        tokio::time::sleep(FILE_AGAIN).await;
    }
    watch_world(server, eyes)
}

pub fn command(folder: &str, data: &str) -> String {
    let at = quote(&format!("{}/{data}", folder.trim_end_matches('/')));
    format!("sh -c {}", quote(&SCRIPT.replace("@FOLDER@", &at)))
}

pub async fn watch(app: &AppHandle, id: &str, place: Place<'_>, eyes: &str, since: f64) -> Result<Option<WatchState>, String> {
    let feed = feed(id);
    let eyes = player_id(eyes);
    feed.held.locked().eyes.clone_from(&eyes);
    let eyes = eyes.as_deref();
    let here = match &place {
        Place::Here(server) => Some(server.clone()),
        Place::There { .. } => None,
    };
    if let Some(server) = here.as_ref().filter(|server| feed.held.locked().reads_file(server)) {
        tokio::time::sleep(FILE_PACE).await;
        return Ok(from_file(server, eyes).await.map(|state| state.after(since)));
    }
    let news = feed.fresh.notified();
    tokio::pin!(news);
    news.as_mut().enable();
    let (start, waiting) = {
        let mut held = feed.held.locked();
        held.asked = Some(Instant::now());
        let start = !held.running;
        if start {
            held.running = true;
            held.trouble = None;
        }
        (start, held.seq == held.given)
    };
    if start {
        let spot = match place {
            Place::Here(server) => Spot::Here(server),
            Place::There { host, folder, data } => Spot::There {
                host: host.to_string(),
                file: format!("{}/{data}/{LINE_FILE}", folder.trim_end_matches('/')),
                script: command(folder, data),
            },
        };
        let (app, feed) = (app.clone(), feed.clone());
        tauri::async_runtime::spawn(async move {
            let end = receive(&app, &spot, &feed).await;
            let mut held = feed.held.locked();
            held.running = false;
            held.line = false;
            held.state = None;
            held.trouble = end.err();
            drop(held);
            feed.fresh.notify_waiters();
        });
    }
    if waiting {
        let _ = tokio::time::timeout(WAIT, news).await;
    }
    if let Some(server) = here.filter(|server| feed.held.locked().reads_file(server)) {
        return Ok(from_file(&server, eyes).await.map(|state| state.after(since)));
    }
    let mut held = feed.held.locked();
    held.given = held.seq;
    if let Some(trouble) = held.trouble.take() {
        return Err(trouble);
    }
    Ok(held.now().map(|state| held.told(state, since)))
}

async fn receive(app: &AppHandle, spot: &Spot, feed: &Feed) -> Result<(), String> {
    match spot {
        Spot::Here(server) => {
            let stamp = line_stamp(server);
            let opened = async {
                let live = crate::studio::read_live(&std::fs::read_to_string(line_file(server)).map_err(|error| error.to_string())?)?;
                follow(crate::studio::local_line(live.port).await?, &live.token, feed).await
            };
            if opened.await.is_err() {
                feed.held.locked().by_file = Some((Instant::now(), stamp));
            }
            Ok(())
        }
        Spot::There { host, file, script } => {
            let conn = connect(app, host).await?;
            if let Ok(line) = far_line(&conn, file).await {
                if follow(line.0, &line.1, feed).await.is_ok() {
                    return Ok(());
                }
            }
            drop(conn);
            listen(app, host, script, feed).await
        }
    }
}

async fn far_line(conn: &Conn, file: &str) -> Result<(russh::ChannelStream<russh::client::Msg>, String), String> {
    let open = async {
        let text = conn.run(&format!("cat {} 2>/dev/null", quote(file))).await?.stdout;
        let live = crate::studio::read_live(&text)?;
        Ok((conn.forward("127.0.0.1", live.port).await?, live.token))
    };
    tokio::time::timeout(LINE_OPEN, open).await.map_err(|_| "The SSH server didn't open a tunnel.".to_string())?
}

async fn follow<S: AsyncRead + AsyncWrite>(stream: S, token: &str, feed: &Feed) -> Result<(), String> {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let gone = |error: std::io::Error| error.to_string();
    writer.write_all(format!("{}\n", json!({ "type": "hello", "token": token, "bin": true })).as_bytes()).await.map_err(gone)?;
    writer.flush().await.map_err(gone)?;
    let started = Instant::now();
    let (mut heard, mut said) = (started, started);
    let mut welcomed = false;
    let mut told = None;
    let mut rest: Vec<u8> = Vec::new();
    let mut looked = 0;
    let mut piece = vec![0u8; 32 * 1024];
    while feed.held.locked().wanted() && heard.elapsed() < SILENT {
        if !welcomed && started.elapsed() > LINE_OPEN {
            return Err("The add-on didn't answer.".into());
        }
        if said.elapsed() >= LINE_PING {
            said = Instant::now();
            if writer.write_all(b"ping\n").await.is_err() || writer.flush().await.is_err() {
                break;
            }
        }
        if let Some(who) = welcomed.then(|| news_for(feed, &mut told)).flatten() {
            if writer.write_all(format!("eyes {who}\n").as_bytes()).await.is_err() || writer.flush().await.is_err() {
                break;
            }
        }
        let orders = if welcomed {
            let mut held = feed.held.locked();
            let mut orders = std::mem::take(&mut held.orders);
            orders.append(&mut held.asks);
            orders
        } else {
            Vec::new()
        };
        if !orders.is_empty() {
            let text = format!("{}\n", orders.join("\n"));
            if writer.write_all(text.as_bytes()).await.is_err() || writer.flush().await.is_err() {
                break;
            }
        }
        let read = tokio::select! {
            read = tokio::time::timeout(Duration::from_secs(1), reader.read(&mut piece)) => read,
            () = feed.orders.notified() => continue,
        };
        let size = match read {
            Ok(Ok(0)) | Ok(Err(_)) => break,
            Ok(Ok(size)) => size,
            Err(_) => continue,
        };
        heard = Instant::now();
        rest.extend_from_slice(&piece[..size]);
        if rest.len() > LONGEST + FRAME_HEAD {
            break;
        }
        let mut got = 0;
        let was = feed.held.locked().seq;
        for news in whole_news(&mut rest, &mut looked)? {
            let line = match &news {
                News::Line(line) => line,
                News::Frame(kind, body) => {
                    got += usize::from(feed.held.locked().hear_frame(*kind, body)?);
                    continue;
                }
            };
            if !welcomed {
                let value: Value = serde_json::from_str(line).map_err(|_| "That isn't the add-on.".to_string())?;
                if value.get("type").and_then(Value::as_str) != Some("welcome") {
                    return Err("The add-on said no.".into());
                }
                welcomed = true;
                let mut held = feed.held.locked();
                held.line = true;
                held.gives = value.get("ground").and_then(Value::as_bool).unwrap_or_default();
                held.asks.clear();
                held.ground.clear();
                held.appeared.clear();
                held.state = None;
                held.alive = None;
                continue;
            }
            got += usize::from(feed.held.locked().hear_line(line)?);
        }
        feed.ground.notify_waiters();
        if feed.held.locked().seq != was {
            feed.fresh.notify_waiters();
        }
        if got > 0 && (writer.write_all(&vec![b'\n'; got]).await.is_err() || writer.flush().await.is_err()) {
            break;
        }
    }
    let _ = writer.shutdown().await;
    if welcomed {
        Ok(())
    } else {
        Err("The add-on didn't answer.".into())
    }
}

fn whole_lines(rest: &mut Vec<u8>, added: usize) -> String {
    let seen = rest.len() - added;
    match rest[seen..].iter().rposition(|byte| *byte == b'\n') {
        Some(at) => String::from_utf8_lossy(&rest.drain(..=seen + at).collect::<Vec<u8>>()).into_owned(),
        None => String::new(),
    }
}

async fn listen(app: &AppHandle, host_id: &str, line: &str, feed: &Feed) -> Result<(), String> {
    let conn = connect(app, host_id).await?;
    let mut channel = conn.handle.channel_open_session().await.map_err(|error| format!("Could not open an SSH channel: {error}"))?;
    channel.exec(true, line).await.map_err(|error| format!("Could not send the command: {error}"))?;
    channel.data(AHEAD).await.map_err(|error| format!("Could not send the command: {error}"))?;
    let mut rest: Vec<u8> = Vec::new();
    let mut heard = Instant::now();
    let mut told = None;
    while feed.held.locked().wanted() && heard.elapsed() < SILENT {
        let message = match tokio::time::timeout(Duration::from_secs(1), channel.wait()).await {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(_) => continue,
        };
        let ChannelMsg::Data { data } = message else { continue };
        heard = Instant::now();
        rest.extend_from_slice(&data);
        if rest.len() > LONGEST {
            break;
        }
        let mut got = 0;
        for line in whole_lines(&mut rest, data.len()).lines() {
            got += usize::from(feed.held.locked().hear(line));
        }
        if got > 0 {
            feed.fresh.notify_waiters();
            let mut reply = news_for(feed, &mut told).unwrap_or_default().into_bytes();
            reply.extend(vec![b'\n'; got]);
            if channel.data(&reply[..]).await.is_err() {
                break;
            }
        }
    }
    let _ = channel.eof().await;
    let _ = channel.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = r#"D{"at":1700000000500,"players":[{"n":"Alex","u":"y","w":"minecraft:overworld","x":1}],"blocks":[]}"#;

    #[test]
    fn keeps_the_newest_state_while_the_server_is_awake() {
        let mut held = Held::default();
        assert!(!held.hear("T1700000001"));
        assert!(held.now().is_none());
        assert!(held.hear(LINE));
        assert_eq!(held.now().unwrap().players[0].name, "Alex");
        assert!(!held.hear("T1700000060"));
        assert!(held.now().is_none());
        assert!(held.hear("Dbroken"));
        assert!(held.now().is_none());
    }

    #[test]
    fn follows_the_line_and_answers_each_state() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let feed = Feed::default();
            feed.held.locked().asked = Some(Instant::now());
            let (ours, theirs) = tokio::io::duplex(64 * 1024);
            let server = async {
                let (reader, mut writer) = tokio::io::split(theirs);
                let mut lines = tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(reader));
                assert_eq!(lines.next_line().await.unwrap().unwrap(), r#"{"bin":true,"token":"secret","type":"hello"}"#);
                writer.write_all(b"{\"type\":\"welcome\"}\n").await.unwrap();
                for line in include_str!("../../../addon/tests/watch-line.txt").lines() {
                    writer.write_all(format!("{line}\n").as_bytes()).await.unwrap();
                    assert_eq!(lines.next_line().await.unwrap().unwrap(), "");
                }
                let state = feed.held.locked().now().unwrap().clone();
                writer.shutdown().await.unwrap();
                state
            };
            let (end, state) = tokio::join!(follow(ours, "secret", &feed), server);
            end.unwrap();
            assert_eq!(state.players.iter().map(|one| one.name.as_str()).collect::<Vec<_>>(), ["Steve"]);
            assert_eq!(state.players[0].x, 2.5);
            assert_eq!(state.things.iter().map(|one| (one.id, one.x, one.yaw)).collect::<Vec<_>>(), [(7.0, 5.0, 45.0), (9.0, 1.0, 0.0)]);
            assert_eq!(state.things[0].name.as_deref(), Some("Bess \"B\""));
            assert_eq!(state.blocks.iter().map(|one| one.seq).collect::<Vec<_>>(), [1.0, 2.0, 3.0]);
            assert_eq!(state.chats.len(), 2);
            assert!(state.storms.is_empty());
            assert_eq!(state.times["minecraft:overworld"], 9000.0);
        });
    }

    #[test]
    fn a_quiet_server_is_not_live() {
        let mut held = Held { line: true, ..Default::default() };
        assert!(held.hear_line(r#"{"type":"diff","at":1}"#).is_err());
        assert_eq!(held.hear_line(r#"{"type":"beat","age":-1}"#), Ok(false));
        assert!(held.alive.is_none());
        held.hear_line(r#"{"type":"full","at":1}"#).unwrap();
        held.alive = None;
        assert_eq!(held.hear_line(r#"{"type":"beat","age":9000}"#), Ok(false));
        assert!(held.now().is_none());
        assert_eq!(held.hear_line(r#"{"type":"beat","age":40}"#), Ok(false));
        assert!(held.now().is_some());
    }

    #[test]
    fn tells_whose_eyes_only_when_they_change() {
        let feed = Feed::default();
        let mut told = None;
        assert_eq!(news_for(&feed, &mut told), None);
        feed.held.locked().eyes = player_id("069a79f4-44e9-4726-a5be-fca90e38aaf5");
        assert_eq!(news_for(&feed, &mut told).as_deref(), Some("069a79f4-44e9-4726-a5be-fca90e38aaf5"));
        assert_eq!(news_for(&feed, &mut told), None);
        feed.held.locked().eyes = player_id("x; rm -rf /");
        assert_eq!(news_for(&feed, &mut told).as_deref(), Some(NOBODY));
    }

    #[test]
    fn an_old_ending_does_not_stop_a_new_drive() {
        let mut drive = Drive { since: Some(Instant::now()), ..Drive::default() };
        assert!(drive.settling());
        drive.stopping = true;
        assert!(!drive.settling());
        let seen = Drive { seen: true, since: Some(Instant::now()), ..Drive::default() };
        assert!(!seen.settling());
        let late = Drive { since: Instant::now().checked_sub(SETTLE), ..Drive::default() };
        assert!(!late.settling());
    }

    #[test]
    fn asks_for_near_chunks_once_and_keeps_them() {
        let packed = |raw: &[u8]| {
            use std::io::Write;
            let mut out = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
            out.write_all(raw).unwrap();
            base64::engine::general_purpose::STANDARD.encode(out.finish().unwrap())
        };
        let mut held = Held { line: true, ..Default::default() };
        held.hear_line(r#"{"type":"full","at":1,"players":[{"n":"Alex","u":"y","w":"minecraft:overworld","x":100,"z":-20}]}"#).unwrap();
        let spots = [(200, 0), (6, 0), (6, -2)];
        assert_eq!(held.ground_wanted("minecraft:overworld", &spots), [(6, -2), (6, 0)]);
        assert!(held.ground_wanted("minecraft:the_nether", &spots).is_empty());
        let line = json!({ "type": "ground", "w": "minecraft:overworld", "x": 6, "z": -2, "d": packed(b"chunk") }).to_string();
        assert_eq!(held.hear_line(&line), Ok(false));
        held.hear_line(r#"{"type":"ground","w":"minecraft:overworld","x":6,"z":0}"#).unwrap();
        assert!(held.ground_wanted("minecraft:overworld", &spots).is_empty());
        let key = |z: i32| ("minecraft:overworld".to_string(), 6, z);
        assert_eq!(held.ground[&key(-2)].chunk.as_ref().unwrap().as_slice(), b"chunk");
        assert!(held.ground[&key(0)].chunk.is_none());
    }

    #[test]
    fn reads_the_frames_the_addon_writes() {
        let text = include_str!("../../../addon/tests/watch-blocks.txt").trim();
        let mut bytes: Vec<u8> = (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect();
        let whole = bytes.clone();
        let mut held = Held { line: true, ..Default::default() };
        held.hear_line(r#"{"type":"full","at":1}"#).unwrap();
        let mut looked = 0;
        let last = bytes.split_off(40);
        assert!(whole_news(&mut bytes, &mut looked).unwrap().is_empty());
        bytes.extend(last);
        bytes.extend(b"{\"type\":\"beat\",\"age\":4}\n{\"ty");
        let news = whole_news(&mut bytes, &mut looked).unwrap();
        assert_eq!((news.len(), bytes.as_slice(), looked), (2, &b"{\"ty"[..], 4));
        let News::Frame(kind, body) = &news[0] else { panic!("not a frame") };
        assert_eq!(held.hear_frame(*kind, body), Ok(true));
        assert!(held.hear_frame(*kind, &whole[6..60]).is_err());
        let blocks = &held.now().unwrap().blocks;
        assert_eq!(blocks.iter().map(|one| (one.x, one.y, one.z, one.place)).collect::<Vec<_>>(), [(5, -64, -5, false), (6, 64, 5, true)]);
        assert_eq!((blocks[1].at, blocks[1].to.as_str(), blocks[0].player.as_str()), (1002.0, "minecraft:stone", "Alex"));
    }

    #[test]
    fn tells_about_chunks_that_just_appeared() {
        use std::io::Write;
        let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        packed.write_all(b"chunk").unwrap();
        let packed = packed.finish().unwrap();
        let mut held = Held { line: true, ..Default::default() };
        held.hear_line(r#"{"type":"full","at":1}"#).unwrap();
        for flags in [1u8, 5] {
            let mut body = vec![0, 5];
            body.extend(b"world");
            body.extend((-3i32).to_be_bytes());
            body.extend(i32::from(flags).to_be_bytes());
            body.push(flags);
            body.extend(&packed);
            assert_eq!(held.hear_frame(GROUND_FRAME, &body), Ok(false));
        }
        assert_eq!(held.ground[&("world".to_string(), -3, 1)].chunk.as_ref().unwrap().as_slice(), b"chunk");
        let fresh = held.told(held.now().unwrap(), -1.0).fresh;
        assert_eq!(fresh.iter().map(|one| (one.x, one.z)).collect::<Vec<_>>(), [(-3, 5)]);
    }

    #[test]
    fn quotes_the_folder() {
        let line = command("/srv/it's/", "config/monolab");
        assert!(line.starts_with("sh -c '"), "{line}");
        assert!(line.contains("watch.json"));
        assert!(!line.contains("@FOLDER@"));
    }
}
