use crate::app::locks::LockExt;
use crate::network::visitors;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use iroh::endpoint::{presets, Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const ALPN_PROXY: &[u8] = b"monolab/proxy/1";
const PROXY_ID: &str = "a239a770992e59818d77b77c58d2decdd612e00f5a23901176a6ea95120d7565";
const PROXY_ADDR: &str = "204.57.36.251:7843";
const TICK: Duration = Duration::from_secs(15);
const NAMES_FRESH: Duration = Duration::from_secs(60);
const DIRECT_EVERY: Duration = Duration::from_secs(30 * 60);
const MOST_LINE: usize = 4096;
const CHUNK: usize = 16 * 1024;
const RATE_LIMIT: f64 = 2.0 * 1024.0 * 1024.0;

static MOVED: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayState {
    pub connected: bool,
    pub players: HashMap<String, u32>,
    pub today: f64,
    pub daily: f64,
    pub per_name: u32,
    pub error: String,
    pub rate: f64,
    pub rate_limit: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Held {
    pub name: String,
    pub server_id: String,
    pub mode: String,
}

#[derive(Default)]
struct Inner {
    link: Option<Connection>,
    endpoint: Option<Endpoint>,
    state: RelayState,
    names: Vec<Held>,
    names_at: Option<Instant>,
    sampled: Option<(Instant, u64)>,
    stats_moved: u64,
    direct_at: Option<Instant>,
    running: bool,
}

fn inner() -> &'static Mutex<Inner> {
    static INNER: OnceLock<Mutex<Inner>> = OnceLock::new();
    INNER.get_or_init(Default::default)
}

fn held() -> std::sync::MutexGuard<'static, Inner> {
    inner().locked()
}

pub fn state() -> RelayState {
    let moved = MOVED.load(Ordering::Relaxed);
    let mut now = held();
    let at = Instant::now();
    if let Some((then, before)) = now.sampled {
        let seconds = at.duration_since(then).as_secs_f64();
        if seconds >= 0.25 {
            now.state.rate = moved.saturating_sub(before) as f64 / seconds;
            now.sampled = Some((at, moved));
        }
    } else {
        now.sampled = Some((at, moved));
    }
    let mut out = now.state.clone();
    out.today += moved.saturating_sub(now.stats_moved) as f64;
    out.rate_limit = RATE_LIMIT;
    if !out.connected {
        out.rate = 0.0;
    }
    out
}

pub fn parse_names(answer: &Value) -> Vec<Held> {
    answer["names"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|one| {
                    Some(Held {
                        name: one["name"].as_str()?.to_string(),
                        server_id: one["serverId"].as_str()?.to_string(),
                        mode: one["mode"].as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn relay_wanted(names: &[Held], running: impl Fn(&str) -> bool) -> bool {
    names.iter().any(|one| one.mode == "relay" && running(&one.server_id))
}

pub fn relay_names_for(names: &[Held], server_id: &str) -> bool {
    names.iter().any(|one| one.mode == "relay" && one.server_id == server_id)
}

pub fn header_server(line: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(line).ok()?;
    value["serverId"].as_str().filter(|one| !one.is_empty()).map(str::to_string)
}

fn proxy_addr() -> Option<EndpointAddr> {
    let wanted = std::env::var("MONOLAB_PROXY").ok().filter(|one| !one.trim().is_empty());
    let (id, at) = match &wanted {
        Some(text) => text.trim().split_once('@')?,
        None => (PROXY_ID, PROXY_ADDR),
    };
    let id: EndpointId = id.parse().ok()?;
    Some(EndpointAddr::new(id).with_ip_addr(at.parse().ok()?))
}

fn local_port(app: &AppHandle, id: &str) -> Option<u16> {
    let one = crate::instance_by_id(app, id).ok()?;
    (one.remote_host.is_empty() && one.panel_host.is_empty()).then(|| crate::backend_port(&one))
}

struct End {
    host: String,
    port: u16,
    folder: PathBuf,
}

fn tunnel_end(app: &AppHandle, id: &str) -> Option<End> {
    let one = crate::instance_by_id(app, id).ok()?;
    let folder = crate::server::events::event_folder(Path::new(&one.path));
    let port = crate::backend_port(&one);
    one.panel_host.is_empty().then_some(End { host: one.remote_host, port, folder })
}

fn running(app: &AppHandle, id: &str) -> bool {
    tunnel_end(app, id).is_some() && crate::server_on(app, &app.state::<crate::AppState>(), id).unwrap_or(false)
}

pub fn start(app: &AppHandle) {
    {
        let mut now = held();
        if now.running {
            return;
        }
        now.running = true;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tick(&app).await;
            tokio::time::sleep(TICK).await;
        }
    });
}

pub fn refresh(app: &AppHandle) {
    {
        let mut now = held();
        now.names_at = None;
        now.direct_at = None;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { tick(&app).await });
}

fn drop_link(error: &str) {
    let mut now = held();
    if let Some(link) = now.link.take() {
        link.close(0u32.into(), b"bye");
    }
    now.state = RelayState { error: error.to_string(), ..RelayState::default() };
}

async fn tick(app: &AppHandle) {
    if !crate::monolink::account::is_signed_in(app) {
        held().names.clear();
        drop_link("");
        return;
    }
    let stale = held().names_at.is_none_or(|at| at.elapsed() > NAMES_FRESH);
    if stale {
        if let Ok(answer) = crate::monolink::account::api(app, "GET", "/v2/me/names", None).await {
            let mut now = held();
            now.names = parse_names(&answer);
            now.names_at = Some(Instant::now());
        }
    }
    let names = held().names.clone();
    let due = held().direct_at.is_none_or(|at| at.elapsed() > DIRECT_EVERY);
    if due {
        held().direct_at = Some(Instant::now());
        for one in names.iter().filter(|one| one.mode == "direct") {
            let Some(port) = local_port(app, &one.server_id) else { continue };
            let body = json!({ "serverId": one.server_id, "mode": "direct", "port": port });
            let _ = crate::monolink::account::api(app, "PUT", &format!("/v2/me/names/{}", one.name), Some(body)).await;
        }
    }
    if !relay_wanted(&names, |id| running(app, id)) {
        drop_link("");
        return;
    }
    let alive = held().link.as_ref().is_some_and(|one| one.close_reason().is_none());
    if !alive {
        if let Err(error) = connect(app).await {
            drop_link(&error);
        }
    }
}

async fn endpoint() -> Result<Endpoint, String> {
    if let Some(one) = held().endpoint.clone() {
        return Ok(one);
    }
    let made = Endpoint::builder(presets::N0)
        .relay_mode(RelayMode::Disabled)
        .clear_address_lookup()
        .bind()
        .await
        .map_err(|error| format!("Couldn't open the tunnel: {error}"))?;
    held().endpoint = Some(made.clone());
    Ok(made)
}

async fn read_line(recv: &mut RecvStream) -> Option<Vec<u8>> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    while line.len() < MOST_LINE {
        match recv.read(&mut byte).await {
            Ok(Some(1)) if byte[0] == b'\n' => return Some(line),
            Ok(Some(1)) => line.push(byte[0]),
            _ => return None,
        }
    }
    None
}

async fn connect(app: &AppHandle) -> Result<(), String> {
    let token = crate::monolink::account::session_token(app).ok_or("Sign in to use tunnel names.")?;
    let address = proxy_addr().ok_or("The relay address isn't valid.")?;
    let endpoint = endpoint().await?;
    let link = tokio::time::timeout(Duration::from_secs(10), endpoint.connect(address, ALPN_PROXY))
        .await
        .map_err(|_| "Couldn't reach the Monolab tunnel server.".to_string())?
        .map_err(|_| "Couldn't reach the Monolab tunnel server.".to_string())?;
    let (mut send, mut recv) = link.open_bi().await.map_err(|error| error.to_string())?;
    send.write_all(format!("{}\n", json!({ "token": token })).as_bytes()).await.map_err(|error| error.to_string())?;
    let answer = tokio::time::timeout(Duration::from_secs(10), read_line(&mut recv))
        .await
        .ok()
        .flatten()
        .ok_or("The Monolab tunnel server didn't answer.")?;
    let answer: Value = serde_json::from_slice(&answer).map_err(|_| "The Monolab tunnel server didn't answer.".to_string())?;
    if answer["ok"] != true {
        link.close(0u32.into(), b"denied");
        return Err(match answer["error"].as_str() {
            Some("signed_out") => "Sign in again to use tunnel names.".into(),
            _ => "The Monolab tunnel server refused the connection.".into(),
        });
    }
    {
        let mut now = held();
        now.link = Some(link.clone());
        now.state.connected = true;
        now.state.error.clear();
    }
    let watching = link.clone();
    tauri::async_runtime::spawn(async move {
        let _keep = send;
        while let Some(line) = read_line(&mut recv).await {
            let Ok(stats) = serde_json::from_slice::<Value>(&line) else { continue };
            if stats["type"] != "stats" {
                continue;
            }
            let mut now = held();
            now.state.players = stats["players"]
                .as_object()
                .map(|map| map.iter().map(|(name, count)| (name.clone(), count.as_u64().unwrap_or(0) as u32)).collect())
                .unwrap_or_default();
            now.state.today = stats["today"].as_f64().unwrap_or(0.0);
            now.state.daily = stats["daily"].as_f64().unwrap_or(0.0);
            now.state.per_name = stats["perName"].as_u64().unwrap_or(0) as u32;
            now.stats_moved = MOVED.load(Ordering::Relaxed);
        }
        let mut now = held();
        if now.link.as_ref().is_some_and(|one| one.stable_id() == watching.stable_id()) {
            now.link = None;
            now.state.connected = false;
            if now.state.error.is_empty() {
                now.state.error = "Lost the tunnel connection. Trying again…".into();
            }
        }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Ok((send, mut recv)) = link.accept_bi().await {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let Some(line) = read_line(&mut recv).await else { return };
                let Some(id) = header_server(&line) else { return };
                let relayed = relay_names_for(&held().names, &id);
                if !relayed || !running(&app, &id) {
                    return;
                }
                let Some(end) = tunnel_end(&app, &id) else { return };
                if !end.host.is_empty() {
                    let Ok(conn) = crate::remote::connect(&app, &end.host).await else { return };
                    let Ok(stream) = conn.forward("127.0.0.1", end.port).await else { return };
                    pipe(stream, send, recv).await;
                    return;
                }
                let ip = visitors::header_ip(&line);
                let Ok(stream) = visitors::connect(&id, &end.folder, ip, end.port).await else { return };
                let _ = stream.set_nodelay(true);
                pipe(stream, send, recv).await;
            });
        }
    });
    Ok(())
}

async fn pipe<S: AsyncRead + AsyncWrite>(stream: S, mut send: SendStream, mut recv: RecvStream) {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let up = async {
        let mut buffer = vec![0u8; CHUNK];
        while let Ok(Some(size)) = recv.read(&mut buffer).await {
            MOVED.fetch_add(size as u64, Ordering::Relaxed);
            if size == 0 || writer.write_all(&buffer[..size]).await.is_err() {
                break;
            }
        }
        let _ = writer.shutdown().await;
    };
    let down = async {
        let mut buffer = vec![0u8; CHUNK];
        loop {
            match reader.read(&mut buffer).await {
                Ok(0) | Err(_) => break,
                Ok(size) => {
                    MOVED.fetch_add(size as u64, Ordering::Relaxed);
                    if send.write_all(&buffer[..size]).await.is_err() {
                        break;
                    }
                }
            }
        }
        let _ = send.finish();
    };
    tokio::select! {
        _ = up => {}
        _ = down => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_headers() {
        let list = parse_names(&json!({ "names": [
            { "name": "demo", "serverId": "s1", "mode": "relay" },
            { "name": "home", "serverId": "s2", "mode": "direct" },
            { "name": "bad" }
        ] }));
        assert_eq!(list.len(), 2);
        assert!(relay_wanted(&list, |id| id == "s1"));
        assert!(!relay_wanted(&list, |id| id == "s2"));
        assert_eq!(header_server(br#"{"name":"demo","serverId":"s1"}"#).as_deref(), Some("s1"));
        assert_eq!(header_server(b"nope"), None);
        assert!(proxy_addr().is_some());
    }

    #[test]
    fn only_relay_named_servers_take_streams() {
        let names = vec![
            Held { name: "a".into(), server_id: "s1".into(), mode: "relay".into() },
            Held { name: "b".into(), server_id: "s2".into(), mode: "direct".into() },
        ];
        assert!(relay_names_for(&names, "s1"));
        assert!(!relay_names_for(&names, "s2"));
        assert!(!relay_names_for(&names, "s3"));
    }
}
