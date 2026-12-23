pub mod mc;
pub mod meter;

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use iroh::endpoint::{Connection, RecvStream, SendStream, presets};
use iroh::{Endpoint, RelayMode, SecretKey};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::accounts::names::{Mode, host_name};
use crate::accounts::store::Store;
use crate::accounts::util::{Limiter, now, sha256};
pub use meter::Limits;
use meter::Meter;

pub const ALPN_PROXY: &[u8] = b"monolab/proxy/1";
const KEY_FILE: &str = "proxy-key.bin";
const MOST_LINE: usize = 4096;
const CHUNK: usize = 16 * 1024;

pub struct Live {
    pub apps: AtomicUsize,
    pub players: AtomicUsize,
    pub paused: AtomicBool,
    own: Mutex<HashMap<String, Own>>,
    drops: tokio::sync::broadcast::Sender<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Own {
    pub rate: Option<u64>,
    pub daily: Option<u64>,
    pub per_name: Option<u64>,
}

impl Default for Live {
    fn default() -> Self {
        Self {
            apps: AtomicUsize::new(0),
            players: AtomicUsize::new(0),
            paused: AtomicBool::new(false),
            own: Mutex::new(HashMap::new()),
            drops: tokio::sync::broadcast::channel(64).0,
        }
    }
}

impl Live {
    pub fn own(&self, user: &str) -> Own {
        self.own.lock().expect("own limits poisoned").get(user).copied().unwrap_or_default()
    }

    pub fn set_own(&self, user: &str, own: Own) {
        let mut all = self.own.lock().expect("own limits poisoned");
        if own == Own::default() {
            all.remove(user);
        } else {
            all.insert(user.to_string(), own);
        }
    }

    pub fn drop_user(&self, user: &str) {
        let _ = self.drops.send(user.to_string());
    }

    pub fn drop_all(&self) {
        let _ = self.drops.send("*".into());
    }
}

pub struct Config {
    pub tcp: SocketAddr,
    pub udp: SocketAddr,
    pub data: std::path::PathBuf,
    pub store: Arc<Store>,
    pub limits: Limits,
    pub live: Arc<Live>,
    pub ports: Option<crate::accounts::names::Ports>,
}

pub struct Proxy {
    pub tcp: SocketAddr,
    pub endpoint: Endpoint,
    tasks: Vec<JoinHandle<()>>,
}

impl Proxy {
    pub fn stop(self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

struct AppLink {
    connection: Connection,
    round: u64,
}

struct Shared {
    store: Arc<Store>,
    limits: Limits,
    meter: Meter,
    ips: Limiter,
    apps: Mutex<HashMap<String, AppLink>>,
    players: Mutex<HashMap<String, usize>>,
    open: AtomicUsize,
    round: AtomicU64,
    live: Arc<Live>,
}

impl Shared {
    fn rate(&self, user: &str) -> u64 {
        self.live.own(user).rate.unwrap_or(self.limits.rate)
    }

    fn daily(&self, user: &str) -> u64 {
        self.live.own(user).daily.unwrap_or(self.limits.daily)
    }

    fn per_name(&self, user: &str) -> usize {
        self.live.own(user).per_name.map(|one| one as usize).unwrap_or(self.limits.per_name)
    }
}

pub fn load_or_create_key(data: &Path) -> io::Result<SecretKey> {
    let path = data.join(KEY_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => {
            let secret: [u8; 32] = bytes.try_into().map_err(|_| io::Error::other(format!("{} is damaged", path.display())))?;
            Ok(SecretKey::from_bytes(&secret))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std::fs::create_dir_all(data)?;
            let mut secret = [0u8; 32];
            getrandom::fill(&mut secret).map_err(|error| io::Error::other(error.to_string()))?;
            std::fs::write(&path, secret)?;
            Ok(SecretKey::from_bytes(&secret))
        }
        Err(error) => Err(error),
    }
}

pub async fn start(config: Config) -> io::Result<Proxy> {
    let key = load_or_create_key(&config.data)?;
    let endpoint = Endpoint::builder(presets::N0)
        .relay_mode(RelayMode::Disabled)
        .clear_address_lookup()
        .secret_key(key)
        .alpns(vec![ALPN_PROXY.to_vec()])
        .bind_addr(config.udp)
        .map_err(|error| io::Error::other(error.to_string()))?
        .bind()
        .await
        .map_err(|error| io::Error::other(error.to_string()))?;
    let listener = TcpListener::bind(config.tcp).await?;
    let tcp = listener.local_addr()?;
    let shared = Arc::new(Shared {
        store: config.store,
        limits: config.limits,
        meter: Meter::default(),
        ips: Limiter::default(),
        apps: Mutex::new(HashMap::new()),
        players: Mutex::new(HashMap::new()),
        open: AtomicUsize::new(0),
        round: AtomicU64::new(1),
        live: config.live,
    });
    let mut tasks = Vec::new();
    let apps = shared.clone();
    let accepting = endpoint.clone();
    tasks.push(tokio::spawn(async move {
        while let Some(incoming) = accepting.accept().await {
            let shared = apps.clone();
            tokio::spawn(async move {
                if let Ok(connection) = incoming.await {
                    serve_app(shared, connection).await;
                }
            });
        }
    }));
    let mut listeners = vec![(listener, None)];
    if let Some(ports) = config.ports {
        for port in ports.all() {
            listeners.push((TcpListener::bind(SocketAddr::new(config.tcp.ip(), port)).await?, Some(port)));
        }
    }
    for (listener, fixed) in listeners {
        let players = shared.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                let Ok((stream, peer)) = listener.accept().await else { continue };
                let shared = players.clone();
                tokio::spawn(async move { serve_player(shared, stream, peer, fixed).await });
            }
        }));
    }
    let flusher = shared.clone();
    tasks.push(tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_secs(60));
        loop {
            every.tick().await;
            flusher.meter.flush(&flusher.store);
        }
    }));
    Ok(Proxy { tcp, endpoint, tasks })
}

async fn read_line(recv: &mut RecvStream) -> Option<Value> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    while line.len() < MOST_LINE {
        match recv.read(&mut byte).await {
            Ok(Some(1)) if byte[0] == b'\n' => return serde_json::from_slice(&line).ok(),
            Ok(Some(1)) => line.push(byte[0]),
            _ => return None,
        }
    }
    None
}

async fn write_line(send: &mut SendStream, value: &Value) -> bool {
    let mut text = value.to_string().into_bytes();
    text.push(b'\n');
    send.write_all(&text).await.is_ok()
}

fn stats(shared: &Shared, user: &str) -> Value {
    let names: Vec<String> =
        shared.store.names_of(user).unwrap_or_default().into_iter().filter(|one| one.mode == Mode::Relay).map(|one| one.name).collect();
    let players = shared.players.lock().expect("players poisoned");
    let counts: serde_json::Map<String, Value> =
        names.iter().map(|name| (name.clone(), json!(players.get(name).copied().unwrap_or(0)))).collect();
    json!({
        "type": "stats",
        "players": counts,
        "today": shared.meter.used_today(user, now(), &shared.store),
        "daily": shared.daily(user),
        "perName": shared.per_name(user),
    })
}

async fn serve_app(shared: Arc<Shared>, connection: Connection) {
    let Ok((mut send, mut recv)) = tokio::time::timeout(Duration::from_secs(10), connection.accept_bi())
        .await
        .unwrap_or_else(|_| Err(iroh::endpoint::ConnectionError::TimedOut))
    else {
        return;
    };
    let Some(hello) = tokio::time::timeout(Duration::from_secs(10), read_line(&mut recv)).await.ok().flatten() else {
        connection.close(1u32.into(), b"hello");
        return;
    };
    let token = hello["token"].as_str().unwrap_or("").trim().to_string();
    let user = match shared.store.session(&sha256(&token), now()) {
        Ok(Some((user, _))) => user,
        _ => {
            let _ = write_line(&mut send, &json!({ "ok": false, "error": "signed_out" })).await;
            let _ = send.finish();
            tokio::time::sleep(Duration::from_millis(200)).await;
            connection.close(2u32.into(), b"signed_out");
            return;
        }
    };
    let round = shared.round.fetch_add(1, Ordering::SeqCst);
    let old = {
        let mut apps = shared.apps.lock().expect("apps poisoned");
        let old = apps.insert(user.id.clone(), AppLink { connection: connection.clone(), round });
        shared.live.apps.store(apps.len(), Ordering::SeqCst);
        old
    };
    if let Some(old) = old {
        old.connection.close(3u32.into(), b"replaced");
    }
    let mut drops = shared.live.drops.subscribe();
    if write_line(&mut send, &json!({ "ok": true, "user": user.id })).await {
        let mut every = tokio::time::interval(Duration::from_secs(10));
        loop {
            tokio::select! {
                _ = connection.closed() => break,
                dropped = drops.recv() => {
                    if matches!(&dropped, Ok(who) if who == "*" || *who == user.id) {
                        connection.close(4u32.into(), b"dropped");
                        break;
                    }
                }
                _ = every.tick() => {
                    if !write_line(&mut send, &stats(&shared, &user.id)).await {
                        break;
                    }
                }
            }
        }
    }
    let mut apps = shared.apps.lock().expect("apps poisoned");
    if apps.get(&user.id).is_some_and(|one| one.round == round) {
        apps.remove(&user.id);
        shared.live.apps.store(apps.len(), Ordering::SeqCst);
    }
}

struct Slot<'a> {
    shared: &'a Shared,
    name: Option<String>,
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.shared.open.fetch_sub(1, Ordering::SeqCst);
        if let Some(name) = &self.name {
            self.shared.live.players.fetch_sub(1, Ordering::SeqCst);
            let mut players = self.shared.players.lock().expect("players poisoned");
            if let Some(count) = players.get_mut(name) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    players.remove(name);
                }
            }
        }
    }
}

async fn serve_player(shared: Arc<Shared>, mut stream: TcpStream, peer: SocketAddr, fixed: Option<u16>) {
    if shared.open.fetch_add(1, Ordering::SeqCst) >= shared.limits.total {
        shared.open.fetch_sub(1, Ordering::SeqCst);
        return;
    }
    let mut slot = Slot { shared: &shared, name: None };
    if !shared.ips.allow(&format!("proxy:{}", peer.ip()), shared.limits.per_ip_minute, 60) {
        return;
    }
    let _ = stream.set_nodelay(true);
    let Ok((shake, raw)) = mc::read_handshake(&mut stream, shared.limits.handshake).await else { return };
    let owned = match fixed {
        Some(port) => shared.store.name_on_port(port).ok().flatten(),
        None => host_name(&shake.host).and_then(|name| shared.store.name(&name).ok().flatten()),
    };
    let Some(owned) = owned.filter(|one| one.mode == Mode::Relay) else {
        return mc::refuse(&mut stream, &shake, "No server uses this address.", "No server uses this address.").await;
    };
    if shared.live.paused.load(Ordering::SeqCst) {
        return mc::refuse(&mut stream, &shake, "Paused", "The Monolab relay is paused for maintenance. Try again later.").await;
    }
    let name = owned.name.clone();
    let link = shared.apps.lock().expect("apps poisoned").get(&owned.user).map(|one| one.connection.clone());
    let Some(link) = link.filter(|one| one.close_reason().is_none()) else {
        return mc::refuse(&mut stream, &shake, "Offline", "This server is offline right now.").await;
    };
    let joining = shake.next != 1;
    if joining {
        if shared.meter.used_today(&owned.user, now(), &shared.store) >= shared.daily(&owned.user) {
            return mc::refuse(&mut stream, &shake, "Offline", "This server used up today's relay traffic.").await;
        }
        let full = {
            let mut players = shared.players.lock().expect("players poisoned");
            let count = players.entry(name.clone()).or_insert(0);
            if *count >= shared.per_name(&owned.user) {
                true
            } else {
                *count += 1;
                shared.live.players.fetch_add(1, Ordering::SeqCst);
                false
            }
        };
        if full {
            return mc::refuse(&mut stream, &shake, "Full", "This server is full.").await;
        }
        slot.name = Some(name.clone());
    }
    let Ok((mut send, recv)) = link.open_bi().await else {
        return mc::refuse(&mut stream, &shake, "Offline", "This server is offline right now.").await;
    };
    if !write_line(&mut send, &json!({ "name": name, "serverId": owned.server_id, "ip": peer.ip().to_canonical().to_string() })).await
        || send.write_all(&raw).await.is_err()
    {
        return;
    }
    let (reader, writer) = stream.into_split();
    let user = owned.user.clone();
    let up = pump_up(&shared, &user, reader, send);
    let down = pump_down(&shared, &user, recv, writer);
    tokio::select! {
        _ = up => {}
        _ = down => {}
    }
    drop(slot);
}

async fn pace(shared: &Shared, user: &str, bytes: usize) -> bool {
    let at = now();
    let wait = shared.meter.charge(user, bytes as u64, shared.rate(user), at, &shared.store);
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
    shared.meter.used_today(user, at, &shared.store) < shared.daily(user)
}

async fn pump_up(shared: &Shared, user: &str, mut reader: tokio::net::tcp::OwnedReadHalf, mut send: SendStream) {
    let mut buffer = vec![0u8; CHUNK];
    loop {
        let size = match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(size) => size,
        };
        if !pace(shared, user, size).await || send.write_all(&buffer[..size]).await.is_err() {
            break;
        }
    }
    let _ = send.finish();
}

async fn pump_down(shared: &Shared, user: &str, mut recv: RecvStream, mut writer: tokio::net::tcp::OwnedWriteHalf) {
    let mut buffer = vec![0u8; CHUNK];
    loop {
        let size = match recv.read(&mut buffer).await {
            Ok(Some(size)) if size > 0 => size,
            _ => break,
        };
        if !pace(shared, user, size).await || writer.write_all(&buffer[..size]).await.is_err() {
            break;
        }
    }
    let _ = writer.shutdown().await;
}
