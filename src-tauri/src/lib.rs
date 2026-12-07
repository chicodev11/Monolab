mod addons;
mod agent;
mod app;
mod backups;
mod client;
mod files;
mod monolink;
mod network;
mod remote;
mod server;
mod studio;
mod web;
mod world;
use addons::commands::*;
use agent::commands::*;
use app::commands::*;
use backups::commands::*;
use files::commands::*;
use monolink::commands::*;
use network::commands::*;
use remote::commands::*;
use server::commands::*;
use studio::commands::*;
use web::commands::*;
use world::commands::*;

use crate::app::data_root::MonolabDirs;
use app::hashes::{verify_java_archive, verify_md5, verify_sha1, verify_sha256, verify_sha512};
use serde::{Deserialize, Serialize};
use server::cores::download_server_jar;
use server::java::resolve_java_runtime;
use server::ping::query_server_ping;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::{Disks, Pid, System};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static INSTANCE_STORE: Mutex<()> = Mutex::new(());

fn lock_instance_store() -> std::sync::MutexGuard<'static, ()> {
    INSTANCE_STORE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn in_parallel<T, R, F>(items: Vec<T>, work: F) -> Vec<R>
where
    T: Send,
    R: Send,
    F: Fn(T) -> R + Send + Sync,
{
    let lanes = std::thread::available_parallelism().map(|one| one.get()).unwrap_or(4).clamp(1, 8);
    if lanes == 1 || items.len() < 2 {
        return items.into_iter().map(work).collect();
    }
    let chunk = items.len().div_ceil(lanes);
    let work = &work;
    let mut parts: Vec<Vec<T>> = Vec::new();
    let mut rest = items;
    while !rest.is_empty() {
        let take = chunk.min(rest.len());
        parts.push(rest.drain(..take).collect());
    }
    std::thread::scope(|scope| {
        let handles: Vec<_> = parts.into_iter().map(|part| scope.spawn(move || part.into_iter().map(work).collect::<Vec<R>>())).collect();
        handles.into_iter().filter_map(|handle| handle.join().ok()).flatten().collect()
    })
}

fn off_runtime<T, F>(work: F) -> T
where
    F: FnOnce() -> T + Send,
    T: Send,
{
    let run =
        || std::thread::scope(|scope| scope.spawn(work).join().unwrap_or_else(|_| panic!("The network worker thread ended unexpectedly.")));
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => tokio::task::block_in_place(run),
        _ => run(),
    }
}

fn plain_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy().to_string();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

pub(crate) fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let _ = hidden_command("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ServerInstance {
    id: String,
    name: String,
    path: String,
    core: String,
    version: String,
    #[serde(default = "default_launch_mode")]
    launch_mode: String,
    server_jar: Option<String>,
    java_path: String,
    max_memory_mib: u32,
    #[serde(default)]
    min_memory_mib: u32,
    jvm_args: String,
    port: u16,
    #[serde(default)]
    sort_order: u32,
    #[serde(default)]
    group: String,
    #[serde(default)]
    start_with_app: bool,
    #[serde(default)]
    crash_restart: bool,
    #[serde(default)]
    core_build: String,
    created_at: u64,
    #[serde(default)]
    last_run_at: u64,
    #[serde(default)]
    custom_command: String,
    #[serde(default)]
    start_script: String,
    #[serde(default)]
    start_script_hash: String,
    #[serde(default)]
    remote_host: String,
    #[serde(default)]
    linked: bool,
    #[serde(default)]
    panel_host: String,
    #[serde(default)]
    panel_server: String,
    #[serde(default)]
    panel_daemon: String,
    #[serde(default)]
    named: bool,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct CreateInstanceInput {
    name: String,
    core: String,
    version: String,
    #[serde(default)]
    core_build: String,
    #[serde(default = "default_memory_mib")]
    max_memory_mib: u32,
    #[serde(default)]
    min_memory_mib: u32,
    eula_accepted: bool,
    #[serde(default)]
    operation_id: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct LaunchSettingsInput {
    id: String,
    max_memory_mib: u32,
    #[serde(default)]
    min_memory_mib: u32,
    jvm_args: String,
    #[serde(default = "default_java_path")]
    java_path: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct UpgradeInput {
    id: String,
    target_version: String,
    #[serde(default)]
    target_build: Option<String>,
    #[serde(default)]
    skip_backup: bool,
    #[serde(default)]
    target_core: Option<String>,
}

const PLUGIN_CORES: &[&str] = &["Paper", "Purpur", "Leaf", "Folia"];

fn core_after(current: &str, wanted: Option<&str>) -> Result<String, String> {
    let wanted = wanted.map(str::trim).filter(|one| !one.is_empty() && *one != current);
    let Some(next) = wanted else { return Ok(current.to_string()) };
    let carries = PLUGIN_CORES.contains(&next) && (PLUGIN_CORES.contains(&current) || current == "Vanilla");
    if carries {
        Ok(next.to_string())
    } else {
        Err(format!("Switching from {current} to {next} isn't supported: worlds or add-ons don't carry over."))
    }
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct RenameInstanceInput {
    id: String,
    name: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MrpackImportInput {
    id: String,
    path: String,
    include_client_only: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MrpackFileEntry {
    path: String,
    compatibility: String,
    download_count: usize,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PlayerAccessResult {
    via_console: bool,
    added: bool,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PlayerAccessInput {
    id: String,
    name: String,
    uuid: String,
    action: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct InstanceView {
    #[serde(flatten)]
    instance: ServerInstance,
    status: String,
    uptime_seconds: Option<u64>,
    crash_reason: Option<String>,
    ready: bool,
    #[serde(default)]
    checking: bool,
    #[serde(default)]
    unreachable: bool,
    #[serde(default)]
    missing: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct TrashEntry {
    id: String,
    name: String,
    original_path: String,
    trash_path: String,
    deleted_at: u64,
    #[serde(default)]
    instance: Option<ServerInstance>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ServerLogEvent {
    server_id: String,
    line: String,
    stream: String,
    #[serde(default)]
    noise: bool,
    #[serde(default)]
    ansi: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[specta(optional)]
    by: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ParsedLogEntry {
    line: String,
    level: String,
    event: String,
    source: String,
}

#[derive(Clone, Debug)]
pub(crate) struct DownloadSource {
    pub url: String,
    pub sha1: Option<String>,
    pub sha256: Option<String>,
    pub md5: Option<String>,
}

impl DownloadSource {
    pub fn unchecked(url: impl Into<String>) -> Self {
        Self { url: url.into(), sha1: None, sha256: None, md5: None }
    }
}

struct ManagedProcess {
    child: Child,
    pid: u32,
    started_at: SystemTime,
    stop_requested_at: Option<SystemTime>,
    ready: bool,
    stop_when_ready: bool,
    stop_from_log: bool,
    crash_seen: bool,
}

impl ManagedProcess {
    fn send_stop(&mut self) -> Result<(), String> {
        let stdin = self.child.stdin.as_mut().ok_or("The server's console is closed.")?;
        stdin.write_all(b"stop\n").map_err(|error| format!("Could not send the stop command: {error}"))?;
        stdin.flush().map_err(|error| error.to_string())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PropertyEntry {
    key: String,
    value: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ResourceSnapshot {
    cpu_percent: f32,
    memory_mib: u64,
    disk_free_mib: u64,
    disk_total_mib: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct TpsSnapshot {
    tps: Option<f32>,
    mspt: Option<f32>,
    updated_at: u64,
    heap_mib: Option<u64>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PingSnapshot {
    pub online: u32,
    pub max: u32,
    pub names: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PlayerEntry {
    name: String,
    uuid: String,
    whitelisted: bool,
    operator: bool,
    banned: bool,
    source: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PlayerActivityEntry {
    name: String,
    sessions: u32,
    last_seen_at: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonEntry {
    file_name: String,
    name: String,
    kind: String,
    enabled: bool,
    metadata: String,
    compatibility: String,
    version: String,
    icon: Option<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct WorldEntry {
    name: String,
    size_mib: f64,
    modified_at: u64,
    has_level_data: bool,
    realm: String,
    world: String,
    inside_parent: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AutomationHistoryEntry {
    server_id: String,
    action: String,
    detail: String,
    created_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AuditEntry {
    id: String,
    server_id: String,
    category: String,
    action: String,
    detail: String,
    created_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct UpgradeHistoryEntry {
    server_id: String,
    from_version: String,
    to_version: String,
    previous_jar: String,
    created_at: u64,
    from_core: Option<String>,
    to_core: Option<String>,
}

type RegionKey = (String, String, i32, i32);

#[derive(Clone, Debug, Default)]
struct ChunkFolder {
    folder: String,
    regions: HashMap<String, (u64, u64)>,
    entities: HashMap<String, (u64, u64)>,
}
type TileKey = (String, String, i32, i32, i32);
type CoarseKey = (String, String, i32, i32, usize, Option<(u64, u64)>);

struct Lru<K, V> {
    map: HashMap<K, (V, u64)>,
    clock: u64,
    cap: usize,
}

impl<K: std::hash::Hash + Eq, V> Lru<K, V> {
    fn new(cap: usize) -> Self {
        Lru { map: HashMap::new(), clock: 0, cap }
    }

    fn get(&mut self, key: &K) -> Option<&V> {
        self.clock += 1;
        let clock = self.clock;
        self.map.get_mut(key).map(|(value, used)| {
            *used = clock;
            &*value
        })
    }

    fn insert(&mut self, key: K, value: V) {
        self.clock += 1;
        self.map.insert(key, (value, self.clock));
        if self.map.len() > self.cap {
            let mut ages: Vec<u64> = self.map.values().map(|(_, used)| *used).collect();
            let gone = self.map.len() - self.cap * 3 / 4;
            let cut = *ages.select_nth_unstable(gone - 1).1;
            self.map.retain(|_, (_, used)| *used > cut);
        }
    }

    fn retain(&mut self, mut keep: impl FnMut(&K, &mut V) -> bool) {
        self.map.retain(|key, (value, _)| keep(key, value));
    }

    fn clear(&mut self) {
        self.map.clear();
    }
}
type RegionStamps = HashMap<(i32, i32), (u64, u64)>;
type MapIndex = HashMap<(String, String), Arc<RegionStamps>>;

struct AppState {
    processes: Arc<Mutex<HashMap<String, ManagedProcess>>>,
    crashed: Arc<Mutex<HashMap<String, String>>>,
    logs: Arc<Mutex<HashMap<String, Vec<ServerLogEvent>>>>,
    tps: Arc<Mutex<HashMap<String, TpsSnapshot>>>,
    cancelled_downloads: Arc<Mutex<HashSet<String>>>,
    remote_tailing: Arc<Mutex<HashSet<String>>>,
    remote_checked: Arc<Mutex<HashSet<String>>>,
    remote_unreachable: Arc<Mutex<HashSet<String>>>,
    remote_failures: Arc<Mutex<HashMap<String, u32>>>,
    remote_running: Arc<Mutex<HashMap<String, remote::Live>>>,
    remote_starting: Arc<Mutex<HashMap<String, std::time::Instant>>>,
    remote_kick: Arc<tokio::sync::Notify>,
    panel_live: Arc<Mutex<HashMap<String, remote::panel_live::PanelLive>>>,
    panel_checked: Arc<Mutex<HashSet<String>>>,
    panel_unreachable: Arc<Mutex<HashSet<String>>>,
    panel_sockets: Arc<Mutex<HashSet<String>>>,
    panel_backlog: Arc<Mutex<HashSet<String>>>,
    panel_kick: Arc<tokio::sync::Notify>,
    system: Arc<Mutex<System>>,
    map_cells: Arc<Mutex<Lru<RegionKey, Arc<world::worldmap::Tile>>>>,
    map_coarse: Arc<Mutex<Lru<CoarseKey, Arc<world::worldmap::Tile>>>>,
    map_tiles: Arc<Mutex<Lru<TileKey, Arc<Vec<u8>>>>>,
    map_palettes: Arc<Mutex<HashMap<String, Arc<world::worldmap::Palette>>>>,
    map_index: Arc<Mutex<MapIndex>>,
    resource_history: Arc<Mutex<HashMap<String, VecDeque<ResourceSample>>>>,
    spark_reports: Arc<Mutex<HashMap<String, server::spark::SparkReport>>>,
    chunky: Arc<Mutex<HashMap<String, world::chunky::ChunkyProgress>>>,
    chunk_stats: Arc<Mutex<HashMap<RegionKey, Arc<world::chunkstats::RegionStats>>>>,
    chunk_entities: Arc<Mutex<HashMap<RegionKey, Arc<world::chunkstats::Grid>>>>,
    chunk_folders: Arc<Mutex<HashMap<(String, String), ChunkFolder>>>,
}

#[derive(Clone, Copy, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ResourceSample {
    at: u64,
    cpu_percent: f32,
    memory_mib: Option<u64>,
    tps: Option<f32>,
}

fn instances_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("instances.json"))
}

fn trash_entries_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("instance-trash.json"))
}

fn load_trash_entries(app: &AppHandle) -> Result<Vec<TrashEntry>, String> {
    Ok(app::store::read(&trash_entries_path(app)?)?.unwrap_or_default())
}

fn announce(app: &AppHandle, server_id: &str, kind: &str, message: &str) -> Result<(), String> {
    static LAST: Mutex<Option<HashMap<(String, String), u64>>> = Mutex::new(None);
    let now = unix_now();
    {
        let mut last = LAST.lock().expect("announce state poisoned");
        let last = last.get_or_insert_with(HashMap::new);
        let key = (server_id.to_string(), kind.to_string());
        if last.get(&key).is_some_and(|at| now.saturating_sub(*at) < 60) {
            return Ok(());
        }
        last.insert(key, now);
    }
    let alert = serde_json::json!({ "serverId": server_id, "kind": kind, "message": message });
    remember_for_web(app, "server-alert", &alert);
    let _ = app.emit("server-alert", alert);
    let name = instance_by_id(app, server_id).map(|one| one.name).unwrap_or_default();
    app::webhook::send(app, server_id, &name, &kind.to_ascii_lowercase(), message);
    Ok(())
}

fn automation_history_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("automation-history.json"))
}

fn audit_log_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("audit-log.json"))
}

fn record_automation(app: &AppHandle, server_id: &str, action: &str, detail: &str) {
    let Ok(path) = automation_history_path(app) else {
        return;
    };
    let mut entries =
        fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Vec<AutomationHistoryEntry>>(&text).ok()).unwrap_or_default();
    entries.push(AutomationHistoryEntry {
        server_id: server_id.into(),
        action: action.into(),
        detail: detail.into(),
        created_at: unix_now(),
    });
    if entries.len() > 500 {
        entries.drain(..entries.len() - 500);
    }
    let _ = serde_json::to_string_pretty(&entries)
        .map_err(|error| error.to_string())
        .and_then(|text| fs::write(path, text).map_err(|error| error.to_string()));
}

fn saved_since(now: Option<&str>, opened: Option<&str>) -> bool {
    match (now, opened) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(text), Some(want)) => studio::hash(text) != want,
    }
}

pub(crate) fn note_writes(app: &AppHandle, server_id: &str, command: &str, body: &serde_json::Value, who: &str) {
    let paths = files::authorship::paths_of(command, body);
    if paths.is_empty() {
        return;
    }
    let root = instance_by_id(app, server_id).ok().and_then(|one| studio_root(&one));
    for path in paths {
        files::authorship::note(server_id, &files::authorship::with_studio_root(&path, root), who);
    }
}

fn record_audit(app: &AppHandle, server_id: &str, category: &str, action: &str, detail: &str) {
    for name in monolink::team::added_plugins(category, action, detail) {
        monolink::team::report(app, server_id, "plugin_added", serde_json::json!({ "name": name }));
    }
    let Ok(path) = audit_log_path(app) else {
        return;
    };
    let mut entries =
        fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Vec<AuditEntry>>(&text).ok()).unwrap_or_default();
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    entries.push(AuditEntry {
        id: format!("audit-{millis}"),
        server_id: server_id.into(),
        category: category.into(),
        action: action.into(),
        detail: detail.chars().take(500).collect(),
        created_at: unix_now(),
    });
    if entries.len() > 1_000 {
        entries.drain(..entries.len() - 1_000);
    }
    let _ = serde_json::to_string_pretty(&entries)
        .map_err(|error| error.to_string())
        .and_then(|text| fs::write(path, text).map_err(|error| error.to_string()));
}

fn load_instances(app: &AppHandle) -> Result<Vec<ServerInstance>, String> {
    let path = instances_path(app)?;
    let mut instances: Vec<ServerInstance> =
        app::store::read(&path).map_err(|error| format!("Could not read the server list: {error}"))?.unwrap_or_default();
    for instance in &mut instances {
        instance.path = plain_path(PathBuf::from(&instance.path)).to_string_lossy().to_string();
        if let Some(jar) = &instance.server_jar {
            instance.server_jar = Some(plain_path(PathBuf::from(jar)).to_string_lossy().to_string());
        }
    }
    let homes = app_server_homes(app);
    for instance in &mut instances {
        instance.linked = !instance.remote_host.is_empty() || !inside_any(&instance.path, &homes);
    }
    Ok(instances)
}

fn app_server_homes(app: &AppHandle) -> Vec<String> {
    let mut homes = Vec::new();
    for root in [managed_servers_root(app).ok(), default_servers_root(app).ok()].into_iter().flatten() {
        for one in [Some(root.clone()), root.canonicalize().ok().map(plain_path)].into_iter().flatten() {
            let text = one.to_string_lossy().replace('\\', "/").to_lowercase();
            let text = text.trim_end_matches('/').to_string();
            if !text.is_empty() && !homes.contains(&text) {
                homes.push(text);
            }
        }
    }
    homes
}

fn inside_any(path: &str, homes: &[String]) -> bool {
    let path = path.replace('\\', "/").to_lowercase();
    homes.iter().any(|home| path.strip_prefix(home.as_str()).is_some_and(|rest| rest.starts_with('/')))
}

fn save_instances(app: &AppHandle, instances: &[ServerInstance]) -> Result<(), String> {
    let path = instances_path(app)?;
    let text = serde_json::to_string_pretty(instances).map_err(|error| error.to_string())?;
    app::store::write(&path, &text).map_err(|error| format!("Could not save the server list: {error}"))
}

fn mark_last_run(app: &AppHandle, id: &str) {
    let _store = lock_instance_store();
    let Ok(mut instances) = load_instances(app) else {
        return;
    };
    if let Some(found) = instances.iter_mut().find(|instance| instance.id == id) {
        found.last_run_at = unix_now();
        let _ = save_instances(app, &instances);
    }
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn instance_id() -> String {
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    format!("instance-{millis}")
}

fn sane_min_memory(min: u32, max: u32) -> u32 {
    if min == 0 {
        return max;
    }
    min.clamp(256, max)
}

fn default_memory_mib() -> u32 {
    4096
}
fn default_java_path() -> String {
    "java".into()
}
fn default_launch_mode() -> String {
    "jar".into()
}
fn servers_root_setting_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("servers-root.txt"))
}

fn default_servers_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(appdata) = std::env::var("APPDATA") {
        let path = PathBuf::from(appdata).join("Monolab").join("servers");
        if path.is_dir() {
            return Ok(path);
        }
    }
    let fallback = app.path().monolab_data_dir().or_else(|_| app.path().document_dir()).map_err(|error| error.to_string())?;
    Ok(fallback.join("servers"))
}

fn managed_servers_root(app: &AppHandle) -> Result<PathBuf, String> {
    let chosen = servers_root_setting_path(app)
        .ok()
        .filter(|path| path.is_file())
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|text| PathBuf::from(text.trim()))
        .filter(|path| !path.as_os_str().is_empty() && path.is_dir());
    let root = match chosen {
        Some(path) => path,
        None => default_servers_root(app)?,
    };
    fs::create_dir_all(&root).map_err(|error| format!("Could not create the default server folder: {error}"))?;
    Ok(root)
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
struct AppSettings {
    auto_backup_on_save: bool,
    open_console_on_start: bool,
    default_memory_mib: u32,
    keep_backup_days: u32,
    #[serde(default)]
    keep_auto_backups: u32,
    console_line_limit: u32,
    #[serde(default)]
    backup_root: String,
    #[serde(default)]
    backup_worlds_only: bool,
    #[serde(default)]
    backup_include_git: bool,
    #[serde(default)]
    web_panel: bool,
    #[serde(default = "default_web_port")]
    web_panel_port: u16,
    #[serde(default)]
    web_direct: bool,
    #[serde(default)]
    web_https: bool,
    #[serde(default)]
    web_bind: String,
    #[serde(default)]
    web_accounts: Vec<web::auth::Account>,
    #[serde(default)]
    web_invites: Vec<web::auth::Invite>,
    #[serde(default)]
    custom_roles: Vec<web::auth::CustomRole>,
    #[serde(default)]
    relay_name: String,
    #[serde(default)]
    monolink_teams: Vec<monolink::team::TeamLink>,
    #[serde(default = "default_true")]
    close_to_tray: bool,
    #[serde(default)]
    tray_hint_shown: bool,
    #[serde(default)]
    discord_presence: bool,
    #[serde(default = "default_update_channel")]
    update_channel: String,
    #[serde(default = "default_true")]
    anonymous_stats: bool,
    #[serde(default)]
    stats_notice_seen: bool,
}

fn default_update_channel() -> String {
    "stable".into()
}

fn default_true() -> bool {
    true
}

fn default_web_port() -> u16 {
    25566
}
const OLD_WEB_PORT: u16 = 25580;

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            auto_backup_on_save: false,
            open_console_on_start: true,
            default_memory_mib: 4096,
            keep_backup_days: 30,
            keep_auto_backups: 0,
            console_line_limit: 2000,
            backup_root: String::new(),
            backup_worlds_only: false,
            backup_include_git: false,
            web_panel: false,
            web_panel_port: default_web_port(),
            web_direct: false,
            web_https: false,
            web_bind: String::new(),
            web_accounts: Vec::new(),
            web_invites: Vec::new(),
            custom_roles: Vec::new(),
            relay_name: String::new(),
            monolink_teams: Vec::new(),
            close_to_tray: true,
            tray_hint_shown: false,
            discord_presence: false,
            update_channel: default_update_channel(),
            anonymous_stats: true,
            stats_notice_seen: false,
        }
    }
}

fn app_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("settings.json"))
}

pub(crate) fn read_app_settings(app: &AppHandle) -> AppSettings {
    let mut settings: AppSettings = match app_settings_path(app) {
        Ok(path) => match app::store::read(&path) {
            Ok(found) => found.unwrap_or_default(),
            Err(_) => {
                app::store::set_aside(&path);
                AppSettings::default()
            }
        },
        Err(_) => AppSettings::default(),
    };
    if settings.web_panel_port == OLD_WEB_PORT {
        settings.web_panel_port = default_web_port();
    }
    backups::INCLUDE_GIT.store(settings.backup_include_git, std::sync::atomic::Ordering::Relaxed);
    settings
}

impl AppSettings {
    fn without_secrets(mut self) -> Self {
        for account in &mut self.web_accounts {
            account.hash.clear();
        }
        for invite in &mut self.web_invites {
            invite.digest.clear();
        }
        self
    }
}

fn relay_name_or_default(name: &str) -> String {
    let name = relay_proto::clean_name(name);
    if name != "Monolab" || std::env::var("COMPUTERNAME").is_err() {
        return name;
    }
    let computer = std::env::var("COMPUTERNAME").unwrap_or_default();
    match dev_profile() {
        Some(profile) => relay_proto::clean_name(&format!("{computer} ({profile})")),
        None => relay_proto::clean_name(&computer),
    }
}

pub(crate) fn role_name(role: &str, custom: &[web::auth::CustomRole]) -> String {
    custom.iter().find(|one| one.id == role).map(|one| one.name.clone()).unwrap_or_else(|| role.to_string())
}

pub(crate) fn custom_roles(app: &AppHandle) -> Vec<web::auth::CustomRole> {
    read_app_settings(app).custom_roles
}

#[cfg(test)]
mod portable_settings_tests {
    #[test]
    fn secrets_and_web_switches_stay_home() {
        let settings = super::AppSettings { web_panel: true, relay_name: "pc".into(), default_memory_mib: 8192, ..Default::default() };
        let portable = super::portable_settings(&settings);
        assert_eq!(portable.get("defaultMemoryMib"), Some(&serde_json::json!(8192)));
        for key in ["webPanel", "webAccounts", "webInvites", "webDirect", "customRoles", "monolinkTeams", "relayName"] {
            assert!(!portable.contains_key(key), "{key} must not travel");
        }
    }

    #[test]
    fn import_takes_only_portable_keys_and_lists_changes() {
        let current = super::AppSettings::default();
        let incoming = serde_json::json!({ "defaultMemoryMib": 2048, "webPanel": true, "webDirect": true, "closeToTray": true });
        let merged = super::merged_settings(&current, &incoming).unwrap();
        assert_eq!(merged.default_memory_mib, 2048);
        assert!(!merged.web_panel && !merged.web_direct);
        let changes = super::setting_changes(&current, &incoming).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].key, "defaultMemoryMib");
        assert_eq!((changes[0].from.as_str(), changes[0].to.as_str()), ("4096", "2048"));
    }
}

#[cfg(test)]
mod role_tests {
    use crate::web::auth::CustomRole;

    #[test]
    fn role_names_for_logs() {
        let custom = vec![CustomRole { id: "role:x".into(), name: "Helper".into(), perms: vec![] }];
        assert_eq!(super::role_name("role:x", &custom), "Helper");
        assert_eq!(super::role_name("Viewer", &custom), "Viewer");
    }

    #[test]
    fn moving_people_off_a_role_reaches_everyone() {
        let mut settings = super::AppSettings {
            custom_roles: vec![CustomRole { id: "role:x".into(), name: "Helper".into(), perms: vec![] }],
            ..Default::default()
        };
        settings.web_accounts.push(crate::web::auth::Account { name: "a".into(), role: "role:x".into(), ..Default::default() });
        settings.monolink_teams.push(crate::monolink::team::TeamLink {
            team: "t".into(),
            servers: vec![],
            people: vec![crate::monolink::team::TeamPersonRole { handle: "c".into(), role: "role:x".into() }],
        });
        assert_eq!(super::role_users(&settings, "role:x"), 2);
        super::move_role(&mut settings, "role:x", "Viewer");
        assert_eq!(super::role_users(&settings, "role:x"), 0);
        assert_eq!(settings.web_accounts[0].role, "Viewer");
        assert_eq!(settings.monolink_teams[0].people[0].role, "Viewer");
    }
}

struct MonolinkUpload {
    peer: relay_proto::DeviceId,
    slot: PathBuf,
    size: u64,
    written: u64,
    touched: std::time::Instant,
}

const MONOLINK_UPLOAD_MAX: u64 = 4 * 1024 * 1024 * 1024;
const MONOLINK_UPLOAD_PART: usize = 4 * 1024 * 1024;

fn monolink_uploads() -> &'static Mutex<HashMap<String, MonolinkUpload>> {
    static UPLOADS: std::sync::OnceLock<Mutex<HashMap<String, MonolinkUpload>>> = std::sync::OnceLock::new();
    UPLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn monolink_upload(
    app: &AppHandle,
    peer: &relay_proto::DeviceId,
    command: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    use base64::Engine;
    use std::io::Write;
    let text = |name: &str| body.get(name).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
    let mut uploads = monolink_uploads().lock().expect("uploads poisoned");
    uploads.retain(|_, one| {
        let keep = one.touched.elapsed() < Duration::from_secs(3600);
        if !keep {
            let _ = fs::remove_file(&one.slot);
        }
        keep
    });
    match command {
        "__upload_begin" => {
            let size = body.get("size").and_then(serde_json::Value::as_u64).ok_or("Say how big the file is.")?;
            if size > MONOLINK_UPLOAD_MAX {
                return Err("Files larger than 4 GB can't be uploaded.".into());
            }
            if uploads.values().filter(|one| one.peer == *peer).count() >= 4 {
                return Err("Too many uploads at once. Wait for the others to finish.".into());
            }
            let slot = stash_slot(app, &text("name"))?;
            fs::File::create(&slot).map_err(|error| error.to_string())?;
            let mut random = [0u8; 16];
            getrandom::fill(&mut random).map_err(|error| error.to_string())?;
            let id = relay_proto::hex(&random);
            uploads.insert(id.clone(), MonolinkUpload { peer: *peer, slot, size, written: 0, touched: std::time::Instant::now() });
            Ok(serde_json::json!({ "upload": id }))
        }
        "__upload_part" => {
            let id = text("upload");
            let upload = uploads.get_mut(&id).filter(|one| one.peer == *peer).ok_or("That upload isn't open any more.")?;
            let at = body.get("at").and_then(serde_json::Value::as_u64).ok_or("Say where this piece goes.")?;
            if at != upload.written {
                return Err("A piece of the file went missing. Try again.".into());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(text("data"))
                .map_err(|_| "A piece of the file was damaged.".to_string())?;
            if bytes.len() > MONOLINK_UPLOAD_PART || upload.written + bytes.len() as u64 > upload.size {
                return Err("The file is bigger than it said.".into());
            }
            let mut file = fs::OpenOptions::new().append(true).open(&upload.slot).map_err(|error| error.to_string())?;
            file.write_all(&bytes).map_err(|error| error.to_string())?;
            upload.written += bytes.len() as u64;
            upload.touched = std::time::Instant::now();
            Ok(serde_json::json!(upload.written))
        }
        _ => {
            let id = text("upload");
            let upload = uploads.remove(&id).filter(|one| one.peer == *peer).ok_or("That upload isn't open any more.")?;
            if upload.written != upload.size {
                let _ = fs::remove_file(&upload.slot);
                return Err("The file didn't arrive whole. Try again.".into());
            }
            Ok(serde_json::Value::String(upload_token(&upload.slot)))
        }
    }
}

fn monolink_label(device: &relay_proto::DeviceId, team: &str) -> String {
    let mut label = format!("monolink-{}-", device.text().to_ascii_lowercase());
    label.extend(team.bytes().map(|byte| format!("{byte:02x}")));
    label
}

const MONOLINK_WINDOW_COMMANDS: &[&str] = &["monolink_call", "monolink_team_route", "monolink_close"];

const MAIN_WINDOW_MONOLINK: &[&str] = &["__team_log"];

fn monolink_guard(label: &str, command: &str, args: Option<&serde_json::Value>) -> Option<&'static str> {
    let text = |key: &str| args.and_then(|one| one.get(key)).and_then(|one| one.as_str()).unwrap_or_default().to_string();
    if !label.starts_with("monolink-") {
        if command == "monolink_call" && !MAIN_WINDOW_MONOLINK.contains(&text("command").as_str()) {
            return Some("Open their servers in a Monolink window.");
        }
        return None;
    }
    if !MONOLINK_WINDOW_COMMANDS.contains(&command) {
        return Some("A Monolink window can't use this.");
    }
    let peer = if command == "monolink_team_route" { text("host") } else { text("peer") };
    let team = text("team");
    let Some(device) = relay_proto::DeviceId::parse(&peer) else {
        return Some("Unknown device.");
    };
    if team.is_empty() || monolink_label(&device, &team) != label {
        return Some("This window is for another device.");
    }
    None
}

fn fit_main_to_screen(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let monitor = match window.current_monitor() {
        Ok(Some(one)) => one,
        _ => match window.primary_monitor() {
            Ok(Some(one)) => one,
            _ => return,
        },
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let free_width = f64::from(area.size.width) / scale;
    let free_height = f64::from(area.size.height) / scale;
    let width = (free_width * 0.8).clamp(960.0, 1600.0).min(free_width);
    let height = (free_height * 0.85).clamp(600.0, 1000.0).min(free_height);
    if width < 1600.0 || height < 1000.0 {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
        let _ = window.center();
    }
}

fn run_due_tasks(app: &AppHandle) {
    let mut list = read_tasks(app);
    if list.is_empty() {
        return;
    }
    let now = unix_now();
    let minutes_today = local_minutes_of_day();
    let weekday = {
        use chrono::Datelike;
        chrono::Local::now().weekday().num_days_from_monday() as u8
    };
    let mut due = Vec::new();
    for task in &mut list {
        if server::tasks::is_due(task, now, minutes_today, weekday) {
            task.last_run_at = now;
            due.push(task.clone());
        }
    }
    if due.is_empty() {
        return;
    }
    let _ = write_tasks(app, &list);
    for task in due {
        let app = app.clone();
        thread::spawn(move || {
            let state = app.state::<AppState>();
            let result = do_task(&app, &state, &task);
            finish_task(&app, &task, &result);
        });
    }
}

fn finish_task(app: &AppHandle, task: &server::tasks::Task, result: &Result<String, String>) {
    let (ok, detail) = match result {
        Ok(message) => (true, message.clone()),
        Err(error) => (false, format!("Failed: {error}")),
    };
    record_automation(app, &task.server_id, &task.name, &detail);
    let mut list = read_tasks(app);
    if let Some(saved) = list.iter_mut().find(|one| one.id == task.id) {
        saved.last_ok = ok;
        saved.last_result = detail;
        let _ = write_tasks(app, &list);
    }
}

fn local_minutes_of_day() -> u32 {
    let now = chrono::Local::now();
    use chrono::Timelike;
    now.hour() * 60 + now.minute()
}

fn tasks_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("tasks.json"))
}

fn read_tasks(app: &AppHandle) -> Vec<server::tasks::Task> {
    tasks_path(app)
        .ok()
        .filter(|path| path.is_file())
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_tasks(app: &AppHandle, list: &[server::tasks::Task]) -> Result<(), String> {
    app::store::write(&tasks_path(app)?, &serde_json::to_string_pretty(list).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save the task: {error}"))
}

fn server_on(app: &AppHandle, state: &AppState, id: &str) -> Result<bool, String> {
    let instance = instance_by_id(app, id)?;
    Ok(instance_view(instance, state).status == "running")
}

fn say_to(app: &AppHandle, state: &AppState, id: &str, line: &str) {
    let Ok(instance) = instance_by_id(app, id) else { return };
    if is_far(&instance) {
        let app = app.clone();
        let line = line.to_string();
        let _ = off_runtime(move || {
            tauri::async_runtime::block_on(async {
                if !instance.panel_host.is_empty() {
                    if let Ok((api, target)) = panel_of(&app, &instance) {
                        let _ = api.command(&target, &line).await;
                    }
                } else {
                    let session = session_of(&app.state::<AppState>(), &instance.id);
                    let _ = remote::send_line(&app, &instance.remote_host, &instance.id, &line, session).await;
                }
            });
            Ok::<(), String>(())
        });
    } else {
        let _ = send_process_command(state, id, line);
    }
}

fn warn_players(app: &AppHandle, state: &AppState, task: &server::tasks::Task) {
    let marks = server::tasks::warn_marks(task);
    for (index, seconds) in marks.iter().enumerate() {
        let line = server::tasks::announce_line(&task.warn_style, &server::tasks::warn_text(task, *seconds));
        say_to(app, state, &task.server_id, &line);
        let next = marks.get(index + 1).copied().unwrap_or(0);
        thread::sleep(Duration::from_secs(u64::from(seconds - next)));
    }
    if !task.final_message.is_empty() {
        say_to(app, state, &task.server_id, &server::tasks::announce_line(&task.warn_style, &task.final_message));
        thread::sleep(Duration::from_secs(1));
    }
}

fn power_task(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    let on = server_on(app, state, &task.server_id)?;
    match task.kind.as_str() {
        "start" if on => return Ok("Already running, skipped.".into()),
        "restart" | "stop" if !on => return Ok("Skipped because the server is off.".into()),
        _ => {}
    }
    if task.kind != "start" {
        warn_players(app, state, task);
        if !server_on(app, state, &task.server_id)? {
            return Ok("Skipped because the server stopped during the warning.".into());
        }
    }
    let (app_for, id, kind) = (app.clone(), task.server_id.clone(), task.kind.clone());
    off_runtime(move || {
        tauri::async_runtime::block_on(async {
            let state = app_for.state::<AppState>();
            match kind.as_str() {
                "start" => start_instance_as(app_for.clone(), &state, id, false).await,
                "restart" => restart_instance_as(app_for.clone(), &state, id, false).await,
                _ => stop_instance_as(app_for.clone(), &state, id).await,
            }
        })
    })?;
    Ok(match task.kind.as_str() {
        "start" => "Started the server.".to_string(),
        "restart" => "Restarted the server.".to_string(),
        _ => "Stopped the server.".to_string(),
    })
}

fn do_task(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    if matches!(task.kind.as_str(), "restart" | "start" | "stop") {
        return power_task(app, state, task);
    }
    if task.kind == "update" {
        let (app, id) = (app.clone(), task.server_id.clone());
        return off_runtime(move || tauri::async_runtime::block_on(update_task(&app, &id)));
    }
    if task.kind != "notify" {
        if let Ok(instance) = instance_by_id(app, &task.server_id) {
            if is_far(&instance) {
                let (app, task) = (app.clone(), task.clone());
                return off_runtime(move || tauri::async_runtime::block_on(far_task(&app, &instance, &task)));
            }
        }
    }
    match task.kind.as_str() {
        "command" => {
            let done = send_process_command(state, &task.server_id, &task.command)?;
            if done {
                Ok(format!("Command sent: {}", task.command))
            } else {
                Ok("Skipped because the server is off.".into())
            }
        }
        "notify" => {
            announce(app, &task.server_id, "Task", &task.message)?;
            Ok(format!("Notified: {}", task.message))
        }
        "backup" => backup_for_task(app, state, &task.server_id),
        _ => Err("Unknown task type.".into()),
    }
}

fn backup_for_task(app: &AppHandle, state: &AppState, id: &str) -> Result<String, String> {
    let instance = instance_by_id(app, id)?;
    let running = send_process_command(state, id, "save-off").unwrap_or(false);
    if running {
        let _ = send_process_command(state, id, "save-all flush");
        thread::sleep(Duration::from_secs(5));
    }

    let folder = instance.path.clone();
    let set = read_app_settings(app);
    let vault = backup_folder(app, &instance)?;
    let worlds = set.backup_worlds_only;
    let made = {
        let vault = vault.clone();
        off_runtime(move || backups::create(Path::new(&folder), "Auto", &vault, worlds))
    };

    if running {
        let _ = send_process_command(state, id, "save-on");
    }

    let made = made?;
    record_audit(app, id, "Server", "Scheduled backup", &made.file_name);
    backups::cloud::copy_after_backup(app, vault.join(&made.file_name), &instance.name);
    let (keep, count) = (set.keep_backup_days, set.keep_auto_backups);
    off_runtime(move || backups::sweep(&vault, keep, count));
    Ok(if running { format!("Paused saving and backed up: {}", made.file_name) } else { format!("Backed up: {}", made.file_name) })
}

async fn update_task(app: &AppHandle, id: &str) -> Result<String, String> {
    let updates = check_addon_updates(app.clone(), id.to_string()).await?;
    let (safe, risky): (Vec<_>, Vec<_>) = updates.into_iter().partition(|one| one.issues.is_empty());
    let skipped = if risky.is_empty() {
        String::new()
    } else {
        format!(" Skipped {} that may not work with this server; update those by hand.", risky.len())
    };
    if safe.is_empty() {
        return Ok(format!("Everything is up to date.{skipped}"));
    }
    let names: Vec<String> = safe.iter().map(|one| one.file_name.clone()).collect();
    let result = apply_addon_updates(app.clone(), app.state::<AppState>(), id.to_string(), names.clone()).await?;
    record_audit(app, id, "Plugins", "Scheduled update", &names.join(", "));
    Ok(if result.queued > 0 {
        format!("Downloaded {} update(s); they apply on the next start.{skipped}", result.queued)
    } else {
        format!("Updated {}.{skipped}", result.applied)
    })
}

async fn far_task(app: &AppHandle, instance: &ServerInstance, task: &server::tasks::Task) -> Result<String, String> {
    match task.kind.as_str() {
        "command" => {
            let line = server::launch::console_line(&task.command)?;
            if !instance.panel_host.is_empty() {
                let (api, target) = panel_of(app, instance)?;
                api.command(&target, &line).await?;
            } else {
                let session = session_of(&app.state::<AppState>(), &instance.id);
                if let Err(error) = remote::send_line(app, &instance.remote_host, &instance.id, &line, session).await {
                    if error.contains("isn't running") {
                        return Ok("Skipped because the server is off.".into());
                    }
                    return Err(error);
                }
            }
            Ok(format!("Command sent: {}", task.command))
        }
        "backup" => {
            if !instance.panel_host.is_empty() {
                let (api, target) = panel_of(app, instance)?;
                let name = format!("Monolab auto {}", unix_now());
                api.create_backup(&target, &name).await?;
                record_audit(app, &instance.id, "Server", "Automatic backup (panel)", &name);
                return Ok(format!("Asked the panel to back up: {name}"));
            }
            let name = remote_backup(app, instance, "auto", read_app_settings(app).backup_worlds_only, &[]).await?;
            record_audit(app, &instance.id, "Server", "Automatic backup (SSH)", &name);
            let keep = read_app_settings(app).keep_backup_days;
            let _ = remote::sweep_backups(app, &instance.remote_host, &instance.path, keep).await;
            Ok(format!("Backed up: {name}"))
        }
        _ => Err("Unknown task type.".into()),
    }
}

async fn remote_backup(
    app: &AppHandle,
    instance: &ServerInstance,
    label: &str,
    worlds_only: bool,
    picked: &[String],
) -> Result<String, String> {
    let mut only = picked.to_vec();
    if worlds_only {
        for (name, dir, _) in server_names(app, instance, "").await {
            if !dir || name.starts_with('.') {
                continue;
            }
            let world = name.ends_with("_nether")
                || name.ends_with("_the_end")
                || server_names(app, instance, &name).await.iter().any(|(one, dir, _)| !dir && one == "level.dat");
            if world {
                only.push(name);
            }
        }
        if only.is_empty() {
            return Err("No world folder to back up. Start the server once.".into());
        }
    }
    let label = if worlds_only {
        format!("{label}_worlds_only")
    } else if !picked.is_empty() {
        format!("{label}_picked")
    } else {
        label.to_string()
    };
    let session = session_of(&app.state::<AppState>(), &instance.id);
    let mut paused = false;
    if let Some(name) = &session {
        paused = remote::send_line(app, &instance.remote_host, &instance.id, "save-off", Some(name.clone())).await.is_ok();
        if paused {
            let _ = remote::send_line(app, &instance.remote_host, &instance.id, "save-all flush", Some(name.clone())).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
    let made = remote::make_backup(app, &instance.remote_host, &instance.path, &label, &only).await;
    if paused {
        let _ = remote::send_line(app, &instance.remote_host, &instance.id, "save-on", session.clone()).await;
    }
    made
}

fn backup_root(app: &AppHandle) -> Option<PathBuf> {
    let set = read_app_settings(app).backup_root;
    let path = PathBuf::from(set.trim());
    (path.is_dir()).then_some(path)
}

pub(crate) fn note_run(app: &AppHandle, id: &str, kind: &str, detail: &str) {
    if let Ok(folder) = instance_data_dir(app, id) {
        server::runlog::record(&folder, kind, detail);
    }
}

fn ran_minutes(process: &ManagedProcess) -> u64 {
    process.started_at.elapsed().map(|one| one.as_secs() / 60).unwrap_or(0)
}

static REWIND_LOCK: Mutex<()> = Mutex::new(());

fn rewind_store(app: &AppHandle, id: &str) -> Result<(backups::rewind::Store, PathBuf), String> {
    let instance = instance_by_id(app, id)?;
    if !instance.remote_host.is_empty() || !instance.panel_host.is_empty() {
        return Err("Rewind keeps history for servers on this PC only.".into());
    }
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|_| "The server folder is missing.".to_string())?;
    Ok((backups::rewind::Store::open(instance_data_dir(app, id)?.join("rewind")), root))
}

fn rewind_off_marker(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("rewind-off"))
}

static SYNC_BUSY: std::sync::LazyLock<Mutex<HashSet<String>>> = std::sync::LazyLock::new(|| Mutex::new(HashSet::new()));
static SYNC_SEEN: std::sync::LazyLock<Mutex<HashMap<String, addons::content_sync::Listing>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

fn sync_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("content-sync.json"))
}

async fn sync_link(app: &AppHandle, id: &str, link_id: &str) -> Result<String, String> {
    let key = format!("{id}/{link_id}");
    if !SYNC_BUSY.lock().expect("sync lock poisoned").insert(key.clone()) {
        return Ok("Already copying.".into());
    }
    let done = sync_link_inner(app, id, link_id).await;
    SYNC_BUSY.lock().expect("sync lock poisoned").remove(&key);
    let note = match &done {
        Ok(note) => note.clone(),
        Err(error) => error.clone(),
    };
    if let Ok(path) = sync_file(app, id) {
        let mut saved = addons::content_sync::read(&path);
        if let Some(link) = saved.links.iter_mut().find(|one| one.id == link_id) {
            link.last_at = unix_now();
            link.last_note = note.clone();
            let _ = addons::content_sync::write(&path, &saved);
        }
    }
    let payload = serde_json::json!({ "serverId": id, "linkId": link_id, "note": note, "failed": done.is_err() });
    remember_for_web(app, "content-sync", &payload);
    let _ = app.emit("content-sync", payload);
    done
}

async fn sync_link_inner(app: &AppHandle, id: &str, link_id: &str) -> Result<String, String> {
    let instance = instance_by_id(app, id)?;
    let path = sync_file(app, id)?;
    let saved = addons::content_sync::read(&path);
    let link = saved.links.iter().find(|one| one.id == link_id).cloned().ok_or("That sync link is gone.")?;
    let source = PathBuf::from(&link.source);
    let now = {
        let source = source.clone();
        off_runtime(move || addons::content_sync::scan(&source))?
    };
    let mut pushed = saved.pushed.get(link_id).cloned().unwrap_or_default();
    let (changed, removed) = addons::content_sync::plan(&now, &pushed, link.mirror_deletes);
    let far = is_far(&instance);
    let mut copied = 0;
    let mut failed = None;
    for one in &changed {
        let relative = format!("{}/{one}", link.target);
        let sent = match fs::read(source.join(one)) {
            Err(error) => Err(format!("Could not read {one}: {error}")),
            Ok(bytes) if far => far_upload(app, &instance, &relative, &bytes, one).await,
            Ok(bytes) => {
                let to = Path::new(&instance.path).join(&relative);
                to.parent()
                    .map_or(Ok(()), fs::create_dir_all)
                    .and_then(|_| fs::write(&to, &bytes))
                    .map_err(|error| format!("Could not write {relative}: {error}"))
            }
        };
        match sent {
            Ok(()) => {
                copied += 1;
                pushed.insert(one.clone(), now[one]);
            }
            Err(error) => {
                failed = Some(error);
                break;
            }
        }
    }
    let mut taken = 0;
    if failed.is_none() && !far {
        for one in &removed {
            let at = Path::new(&instance.path).join(format!("{}/{one}", link.target));
            match fs::remove_file(&at) {
                Ok(()) => taken += 1,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    failed = Some(format!("Could not remove {one}: {error}"));
                    break;
                }
            }
            pushed.remove(one);
        }
    }
    let mut saved = addons::content_sync::read(&path);
    saved.pushed.insert(link_id.to_string(), pushed);
    addons::content_sync::write(&path, &saved)?;
    if let Some(error) = failed {
        return Err(error);
    }
    if (copied > 0 || taken > 0) && !link.after_command.is_empty() {
        let state = app.state::<AppState>();
        let _ = send_console_command_inner(app, &state, id, &link.after_command).await;
    }
    Ok(match (copied, taken) {
        (0, 0) => "Nothing changed.".to_string(),
        (copied, 0) => format!("Copied {copied} file(s)."),
        (copied, taken) => format!("Copied {copied} file(s), removed {taken}."),
    })
}

fn start_content_sync(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(3));
        let Ok(instances) = load_instances(&app) else { continue };
        for instance in instances {
            let Ok(path) = sync_file(&app, &instance.id) else { continue };
            if !path.is_file() {
                continue;
            }
            let saved = addons::content_sync::read(&path);
            for link in saved.links.iter().filter(|one| one.auto) {
                let Ok(now) = addons::content_sync::scan(Path::new(&link.source)) else { continue };
                let pushed = saved.pushed.get(&link.id).cloned().unwrap_or_default();
                let (changed, removed) = addons::content_sync::plan(&now, &pushed, link.mirror_deletes);
                let key = format!("{}/{}", instance.id, link.id);
                let still = {
                    let mut seen = SYNC_SEEN.lock().expect("sync lock poisoned");
                    let still = seen.get(&key) == Some(&now);
                    seen.insert(key, now);
                    still
                };
                if still && (!changed.is_empty() || !removed.is_empty()) {
                    let _ = tauri::async_runtime::block_on(sync_link(&app, &instance.id, &link.id));
                }
            }
        }
    });
}

fn start_rewind_watcher(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(6));
        let Ok(instances) = load_instances(&app) else { continue };
        for instance in instances.iter().filter(|one| one.remote_host.is_empty() && one.panel_host.is_empty()) {
            if rewind_off_marker(&app, &instance.id).map(|one| one.exists()).unwrap_or(true) {
                continue;
            }
            let Ok((store, root)) = rewind_store(&app, &instance.id) else { continue };
            let found = {
                let _held = REWIND_LOCK.lock().expect("rewind lock poisoned");
                store.scan(&root, &|path, at| files::authorship::who_changed(&instance.id, path, at))
            };
            if let Ok(found) = found {
                if !found.is_empty() {
                    let _ = app.emit("rewind-changed", serde_json::json!({ "serverId": instance.id, "count": found.len() }));
                }
            }
        }
    });
}

pub(crate) fn memo_for_agent(app: &AppHandle, id: &str) -> Result<String, String> {
    let dir = instance_data_dir(app, id)?;
    let doc: serde_json::Value = app::store::read(&dir.join("memo.json"))?.unwrap_or_default();
    Ok(server::memo::as_text(&doc, &dir.join("memo-images")))
}

pub(crate) fn update_todo(app: &AppHandle, id: &str, change: &server::memo::TodoChange) -> Result<String, String> {
    let file = instance_data_dir(app, id)?.join("memo.json");
    let mut doc: serde_json::Value = app::store::read(&file)?.unwrap_or_default();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0);
    let said = server::memo::apply_todo(&mut doc, change, stamp)?;
    app::store::write(&file, &doc.to_string()).map_err(|error| format!("Could not save the memo: {error}"))?;
    memo_changed(app, id);
    if change.action == "assign" {
        if let Some(who) = change.assignee.filter(|one| !one.is_empty()) {
            let text = change
                .todo
                .and_then(|wanted| {
                    doc["todos"].as_array()?.iter().find(|one| one["id"].as_str() == Some(wanted))?["text"].as_str().map(str::to_string)
                })
                .unwrap_or_default();
            monolink::team_notice::send(app, id, monolink::team_notice::NoticeKind::Assigned, Some(who), &text);
        }
    }
    Ok(said)
}

pub(crate) fn memo_changed(app: &AppHandle, id: &str) {
    let _ = app.emit("memo-changed", id.to_string());
    remember_for_web(app, "memo-changed", &serde_json::json!({ "serverId": id }));
}

fn team_storage_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("team-storage"))
}

pub(crate) fn team_storage_of(app: &AppHandle, team: &str) -> Result<monolink::team_storage::Storage, String> {
    monolink::team_storage::Storage::open(&team_storage_root(app)?, team)
}

pub(crate) async fn storage_into_server(
    app: &AppHandle,
    team: &str,
    item: &str,
    version: u32,
    server: &str,
    folder: &str,
) -> Result<String, String> {
    let storage = team_storage_of(app, team)?;
    let name =
        storage.index().items.into_iter().find(|one| one.id == item).map(|one| one.name).ok_or("There is no such file in Storage.")?;
    let source = storage.file(item, version)?;
    let target = monolink::team_storage::target_in_server(folder, &name)?;
    let instance = instance_by_id(app, server)?;
    if is_far(&instance) {
        let size = fs::metadata(&source).map(|one| one.len()).unwrap_or(0);
        if size > 256 * 1024 * 1024 {
            return Err("Files over 256 MB go into SSH and panel servers from the Files tab.".into());
        }
        let bytes = fs::read(&source).map_err(|error| format!("Could not read the file: {error}"))?;
        server_write_bytes(app, &instance, &target, &bytes).await?;
    } else {
        let root = Path::new(&instance.path);
        if let Some(parent) = Path::new(&target).parent().filter(|one| !one.as_os_str().is_empty()) {
            fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not make the folder: {error}"))?;
        }
        let path = app::paths::resolve_new_in_server(root, &target).map_err(|_| "Pick a folder inside the server.".to_string())?;
        fs::copy(&source, path).map_err(|error| format!("Could not copy the file: {error}"))?;
    }
    monolink::team::report(app, server, "storage_used", serde_json::json!({ "name": name }));
    Ok(target)
}

pub(crate) async fn storage_from_server(
    app: &AppHandle,
    team: &str,
    server: &str,
    path: &str,
    by: &str,
) -> Result<monolink::team_storage::StorageItem, String> {
    let instance = instance_by_id(app, server)?;
    let name = path.replace('\\', "/").rsplit('/').next().unwrap_or_default().to_string();
    let storage = team_storage_of(app, team)?;
    let item = if is_far(&instance) {
        let bytes = server_bytes(app, &instance, path, 256 * 1024 * 1024).await?;
        let temp = std::env::temp_dir().join(format!("monolab-storage-{}", unix_now()));
        fs::write(&temp, bytes).map_err(|error| error.to_string())?;
        let done = storage.put(&temp, &name, "", &[], by);
        let _ = fs::remove_file(&temp);
        done?
    } else {
        let source = app::paths::resolve_in_server(Path::new(&instance.path), path)
            .map_err(|_| "There is no such file in the server.".to_string())?;
        storage.put(&source, &name, "", &[], by)?
    };
    monolink::team::report(app, server, "storage_added", serde_json::json!({ "name": item.name }));
    Ok(item)
}

fn proposals_store(app: &AppHandle) -> Result<files::proposals::Proposals, String> {
    files::proposals::Proposals::open(&app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("proposals"))
}

pub(crate) fn proposals_of(app: &AppHandle, server: &str) -> Result<Vec<files::proposals::Proposal>, String> {
    Ok(proposals_store(app)?.list(server))
}

async fn file_hash_now(app: &AppHandle, instance: &ServerInstance, path: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let bytes = server_bytes(app, instance, path, 64 * 1024 * 1024).await.ok()?;
    Some(Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect())
}

async fn hashes_now(
    app: &AppHandle,
    instance: &ServerInstance,
    command: &str,
    body: &serde_json::Value,
) -> Vec<files::proposals::FileBefore> {
    let root = studio_root(instance);
    let mut out = Vec::new();
    for path in files::authorship::paths_of(command, body) {
        let path = files::authorship::with_studio_root(&path, root);
        out.push(files::proposals::FileBefore { hash: file_hash_now(app, instance, &path).await, path });
    }
    out
}

pub(crate) async fn propose(
    app: &AppHandle,
    server: &str,
    by: &str,
    command: &str,
    body: &serde_json::Value,
) -> Result<files::proposals::Proposal, String> {
    let instance = instance_by_id(app, server)?;
    let before = hashes_now(app, &instance, command, body).await;
    let upload = if command == "studio_asset_add_upload" {
        Some(PathBuf::from(remote_upload_path(app, body.get("upload").and_then(serde_json::Value::as_str).unwrap_or_default())?))
    } else {
        None
    };
    let mut kept = body.clone();
    if let Some(map) = kept.as_object_mut() {
        map.remove("expectHash");
    }
    let proposal = files::proposals::Proposal {
        id: format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0)),
        server: server.to_string(),
        by: by.to_string(),
        at: unix_now(),
        command: command.to_string(),
        body: kept,
        before,
        ..Default::default()
    };
    let done = proposals_store(app)?.add(proposal, upload.as_deref())?;
    let paths: Vec<String> = done.before.iter().map(|one| one.path.clone()).collect();
    monolink::team_notice::send(app, server, monolink::team_notice::NoticeKind::ProposalNew, None, &paths.join(", "));
    Ok(done)
}

pub(crate) async fn merge_proposal(app: &AppHandle, server: &str, id: &str, by: &str) -> Result<(), String> {
    use base64::Engine;
    let store = proposals_store(app)?;
    let proposal = store.get(server, id)?;
    if proposal.state != "open" {
        return Err("This proposal was already answered.".into());
    }
    let instance = instance_by_id(app, server)?;
    let mut now = Vec::new();
    for one in &proposal.before {
        now.push((one.path.clone(), file_hash_now(app, &instance, &one.path).await));
    }
    if files::proposals::moved_on(&proposal.before, &|path| now.iter().find(|(one, _)| one == path).and_then(|(_, hash)| hash.clone())) {
        return Err("Conflicts with a newer change. Reject it, or ask for it again.".into());
    }
    let (command, mut body) = (proposal.command.clone(), proposal.body.clone());
    let command = if command == "studio_asset_add_upload" {
        let file = proposal.file.clone().ok_or("The proposal's file is gone.")?;
        let bytes = fs::read(&file).map_err(|error| format!("Could not read the proposal's file: {error}"))?;
        if let Some(map) = body.as_object_mut() {
            map.remove("upload");
            map.insert("data".into(), serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(bytes)));
        }
        "studio_asset_add".to_string()
    } else {
        command
    };
    let run = {
        let app = app.clone();
        let command = command.clone();
        let body = body.clone();
        tauri::async_runtime::spawn_blocking(move || web_invoke(&app, &command, &body)).await.map_err(|error| error.to_string())?
    };
    run?;
    for one in &proposal.before {
        files::authorship::note(server, &one.path, &proposal.by);
    }
    store.close(server, id, "merged", "")?;
    monolink::team_notice::send(
        app,
        server,
        monolink::team_notice::NoticeKind::ProposalDone,
        Some(proposal.by.trim_end_matches("'s AI")),
        &format!("{by} merged your change to {}.", proposal.before.iter().map(|one| one.path.as_str()).collect::<Vec<_>>().join(", ")),
    );
    Ok(())
}

pub(crate) fn reject_proposal(app: &AppHandle, server: &str, id: &str, reason: &str) -> Result<(), String> {
    let done = proposals_store(app)?.close(server, id, "rejected", reason)?;
    let paths = done.before.iter().map(|one| one.path.as_str()).collect::<Vec<_>>().join(", ");
    let said = if reason.trim().is_empty() {
        format!("Your change to {paths} was not taken.")
    } else {
        format!("Your change to {paths} was not taken: {}", reason.trim())
    };
    monolink::team_notice::send(
        app,
        server,
        monolink::team_notice::NoticeKind::ProposalDone,
        Some(done.by.trim_end_matches("'s AI")),
        &said,
    );
    Ok(())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProposalTexts {
    pub path: String,
    pub now: Option<String>,
    pub proposed: Option<String>,
}

pub(crate) async fn proposal_texts_of(app: &AppHandle, server: &str, id: &str) -> Result<ProposalTexts, String> {
    let proposal = proposals_store(app)?.get(server, id)?;
    let instance = instance_by_id(app, server)?;
    let path = proposal.before.first().map(|one| one.path.clone()).unwrap_or_default();
    let now = if path.is_empty() { None } else { server_text(app, &instance, &path).await.ok().flatten() };
    let text = |key: &str| proposal.body.get(key).and_then(serde_json::Value::as_str).map(str::to_string);
    let command = proposal.command.as_str();
    let proposed = if command == "save_editable_file" {
        text("content")
    } else if command == "studio_save" {
        text("text")
    } else if command == "create_server_file" {
        Some(String::new())
    } else {
        None
    };
    Ok(ProposalTexts { path, now, proposed })
}

fn instance_data_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let safe: String =
        id.chars().map(|letter| if letter.is_ascii_alphanumeric() || letter == '-' || letter == '_' { letter } else { '_' }).collect();
    if safe.is_empty() {
        return Err("The server number is malformed.".into());
    }
    let path = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("server-data").join(safe);
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the server storage folder: {error}"))?;
    Ok(path)
}

fn backup_folder(app: &AppHandle, instance: &ServerInstance) -> Result<PathBuf, String> {
    if let Some(root) = backup_root(app) {
        let name =
            Path::new(&instance.path).file_name().map(|one| one.to_string_lossy().to_string()).unwrap_or_else(|| instance.id.clone());
        return Ok(root.join(name));
    }
    Ok(instance_data_dir(app, &instance.id)?.join("backups"))
}

fn pending_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("pending"))
}

fn upgrade_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = instance_data_dir(app, id)?.join("upgrade");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the upgrade storage folder: {error}"))?;
    Ok(path)
}

fn addon_trash_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = instance_data_dir(app, id)?.join("trash");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the trash folder: {error}"))?;
    Ok(path)
}

fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to)?;
    fs::remove_file(from)
}

fn move_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if !to.exists() && fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            move_tree(&entry.path(), &target)?;
        } else if target.exists() {
            let _ = fs::remove_file(entry.path());
        } else {
            move_file(&entry.path(), &target)?;
        }
    }
    fs::remove_dir_all(from)
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ProxyBackend {
    id: String,
    name: String,
    core: String,
    port: u16,
    address: String,
    linked: bool,
    state: String,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ProxyNetwork {
    modern: bool,
    first: String,
    proxy_port: u16,
    backends: Vec<ProxyBackend>,
}

async fn server_text(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<Option<String>, String> {
    if is_far(instance) {
        return match far_read(app, instance, relative).await {
            Ok(text) => Ok(Some(text)),
            Err(error) if remote::is_missing(&error) => Ok(None),
            Err(error) => Err(error),
        };
    }
    match app::paths::resolve_in_server(Path::new(&instance.path), relative) {
        Ok(path) => fs::read_to_string(path).map(Some).map_err(|error| format!("Could not read {relative}: {error}")),
        Err(app::paths::PathError::Missing) => Ok(None),
        Err(_) => Err(format!("Could not read {relative}.")),
    }
}

async fn server_write_text(app: &AppHandle, instance: &ServerInstance, relative: &str, text: &str) -> Result<(), String> {
    if is_far(instance) {
        return far_write(app, instance, relative, text).await;
    }
    let root = Path::new(&instance.path);
    let checked = app::paths::check_relative(relative).map_err(|_| format!("Could not write {relative}."))?;
    if let Some(parent) = checked.parent().filter(|one| !one.as_os_str().is_empty()) {
        fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not write {relative}: {error}"))?;
    }
    let path = app::paths::resolve_new_in_server(root, relative).map_err(|_| format!("Could not write {relative}."))?;
    fs::write(path, text).map_err(|error| format!("Could not write {relative}: {error}"))
}

fn backend_port(instance: &ServerInstance) -> u16 {
    if is_far(instance) {
        instance.port
    } else {
        port_from_properties(instance)
    }
}

fn is_local_address(address: &str, port: u16) -> bool {
    let Some((host, at)) = address.rsplit_once(':') else { return false };
    at.parse::<u16>().ok() == Some(port) && matches!(host, "127.0.0.1" | "localhost" | "0.0.0.0")
}

fn backend_address(app: &AppHandle, proxy: &ServerInstance, backend: &ServerInstance) -> Result<String, String> {
    let port = backend_port(backend);
    if backend.remote_host == proxy.remote_host {
        return Ok(format!("127.0.0.1:{port}"));
    }
    let host = remote::host(app, &backend.remote_host)?.address.trim().to_string();
    Ok(if host.contains(':') && !host.starts_with('[') { format!("[{host}]:{port}") } else { format!("{host}:{port}") })
}

fn same_backend(listed: &str, address: &str, port: u16) -> bool {
    if address.starts_with("127.0.0.1:") {
        is_local_address(listed, port)
    } else {
        listed.eq_ignore_ascii_case(address)
    }
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct GameFiles {
    version: String,
    files: HashMap<String, String>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct StudioAssets {
    version: String,
    ready: bool,
}

fn studio_assets_ready(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let version = world::textures::art_version(app, &instance.version)?;
    if world::textures::has_client(app, &version) {
        Ok(())
    } else {
        Err(format!("Download the Minecraft {version} pictures in the studio first."))
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct CoreBuildNews {
    current: String,
    newest: String,
    channel: String,
    behind: bool,
    unknown: bool,
}

pub(crate) type WebEvents = Arc<Mutex<Vec<(u64, String, serde_json::Value)>>>;

fn remember_for_web<T: serde::Serialize>(app: &AppHandle, event: &str, payload: &T) {
    let Ok(value) = serde_json::to_value(payload) else {
        return;
    };
    let held = app.state::<WebEvents>();
    let mut queue = held.lock().expect("web events poisoned");
    let at = queue.last().map(|(at, _, _)| *at).unwrap_or(0) + 1;
    queue.push((at, event.to_string(), value));
    if queue.len() > 2000 {
        let cut = queue.len() - 2000;
        queue.drain(..cut);
    }
}

pub(crate) fn web_invoke(app: &AppHandle, command: &str, body: &serde_json::Value) -> Result<serde_json::Value, String> {
    fn arg<T: serde::de::DeserializeOwned>(body: &serde_json::Value, name: &str) -> Result<T, String> {
        serde_json::from_value(body.get(name).cloned().unwrap_or(serde_json::Value::Null))
            .map_err(|error| format!("{name} is invalid: {error}"))
    }
    fn ok<T: serde::Serialize>(value: T) -> Result<serde_json::Value, String> {
        serde_json::to_value(value).map_err(|error| error.to_string())
    }
    match command {
        "list_instances" => ok(list_instances(app.clone(), app.state())?),
        "get_app_settings" => ok(get_app_settings(app.clone())?),
        "app_version" => ok(app_version(app.clone())),
        "get_servers_root" => ok(get_servers_root(app.clone())?),
        "list_trash_instances" => ok(list_trash_instances(app.clone())?),
        "read_live" => ok(tauri::async_runtime::block_on(read_live(app.clone(), arg(body, "id")?))?),
        "list_runs" => ok(list_runs(app.clone(), arg(body, "id")?)?),
        "server_memo" => ok(server_memo(app.clone(), arg(body, "id")?)?),
        "set_server_memo" => ok(set_server_memo(app.clone(), arg(body, "id")?, arg(body, "memo")?, arg(body, "expectHash")?)?),
        "agent_read_memo" => ok(agent_read_memo(app.clone(), arg(body, "id")?)?),
        "agent_update_todo" => ok(agent_update_todo(
            app.clone(),
            arg(body, "id")?,
            arg(body, "action")?,
            arg(body, "todo")?,
            arg(body, "text")?,
            arg(body, "status")?,
            arg(body, "assignee")?,
        )?),
        "rewind_scan" => ok(rewind_scan(app.clone(), arg(body, "id")?)?),
        "rewind_list" => ok(rewind_list(app.clone(), arg(body, "id")?, arg(body, "path")?, arg(body, "limit")?)?),
        "rewind_versions" => ok(rewind_versions(app.clone(), arg(body, "id")?, arg(body, "entry")?)?),
        "rewind_restore" => ok(rewind_restore(app.clone(), arg(body, "id")?, arg(body, "entry")?, arg(body, "side")?)?),
        "rewind_enabled" => ok(rewind_enabled(app.clone(), arg(body, "id")?)?),
        "msmp_state" => ok(tauri::async_runtime::block_on(msmp_state(app.clone(), app.state(), arg(body, "id")?))?),
        "msmp_setup" => ok(tauri::async_runtime::block_on(msmp_setup(app.clone(), arg(body, "id")?))?),
        "msmp_settings" => ok(tauri::async_runtime::block_on(msmp_settings(app.clone(), arg(body, "id")?))?),
        "msmp_set_setting" => {
            ok(tauri::async_runtime::block_on(msmp_set_setting(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "value")?))?)
        }
        "msmp_rules" => ok(tauri::async_runtime::block_on(msmp_rules(app.clone(), arg(body, "id")?))?),
        "msmp_set_rule" => {
            ok(tauri::async_runtime::block_on(msmp_set_rule(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "value")?))?)
        }
        "set_rewind_enabled" => ok(set_rewind_enabled(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "create_web_invite" => ok(create_web_invite(app.clone(), app.state(), arg(body, "id")?, arg(body, "role")?)?),
        "list_web_invites" => ok(list_web_invites(app.clone(), arg(body, "id")?)?),
        "revoke_web_invite" => ok(revoke_web_invite(app.clone(), arg(body, "invite")?)?),
        "server_people" => ok(server_people(app.clone(), app.state(), arg(body, "id")?)?),
        "remove_server_access" => ok(remove_server_access(app.clone(), app.state(), arg(body, "id")?, arg(body, "name")?)?),
        "web_online" => ok(web_online(app.state())),
        "add_memo_image" => ok(add_memo_image(app.clone(), arg(body, "id")?, arg(body, "extension")?, arg(body, "data")?)?),
        "memo_image" => ok(memo_image(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "delete_memo_image" => ok(delete_memo_image(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "map_surface_height" => {
            ok(map_surface_height(app.state(), arg(body, "id")?, arg(body, "realm")?, arg(body, "x")?, arg(body, "z")?))
        }
        "disk_usage" => ok(tauri::async_runtime::block_on(disk_usage(app.clone(), arg(body, "id")?))?),
        "chunk_stats" => ok(tauri::async_runtime::block_on(chunk_stats(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "realm")?,
            arg(body, "metric")?,
            arg(body, "rx")?,
            arg(body, "rz")?,
        ))?),
        "chunky_status" => ok(tauri::async_runtime::block_on(chunky_status(app.clone(), app.state(), arg(body, "id")?))?),
        "chunky_run" => ok(tauri::async_runtime::block_on(chunky_run(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "action")?,
            arg(body, "world")?,
            arg(body, "x")?,
            arg(body, "z")?,
            arg(body, "radius")?,
            arg(body, "radiusZ")?,
            arg(body, "shape")?,
        ))?),
        "clean_disk" => ok(tauri::async_runtime::block_on(clean_disk(app.clone(), arg(body, "id")?, arg(body, "kind")?))?),
        "read_loaded_chunks" => ok(tauri::async_runtime::block_on(read_loaded_chunks(app.clone(), arg(body, "id")?))?),
        "diagnose_lag" => ok(tauri::async_runtime::block_on(diagnose_lag(app.clone(), app.state(), arg(body, "id")?))?),
        "addon_status" => ok(tauri::async_runtime::block_on(addon_status(app.clone(), app.state(), arg(body, "id")?))?),
        "read_server_properties" => ok(tauri::async_runtime::block_on(read_server_properties(app.clone(), arg(body, "id")?))?),
        "list_worlds" => ok(tauri::async_runtime::block_on(list_worlds(app.clone(), arg(body, "id")?))?),
        "browse_server_files" => ok(tauri::async_runtime::block_on(browse_server_files(
            app.clone(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "offset")?,
            arg(body, "limit")?,
        ))?),
        "list_clients" => ok(client::clients::list_clients(app.clone())?),
        "create_client" => {
            ok(client::clients::create_client(app.clone(), arg(body, "name")?, arg(body, "version")?, arg(body, "loader")?)?)
        }
        "rename_client" => ok(client::clients::rename_client(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "delete_client" => ok(client::clients::delete_client(app.clone(), arg(body, "id")?)?),
        "client_content" => ok(client::content::client_content(app.clone(), arg(body, "id")?)?),
        "client_content_cards" => ok(client::content::client_content_cards(app.clone(), arg(body, "id")?)?),
        "set_client_content_enabled" => ok(client::content::set_client_content_enabled(
            app.clone(),
            arg(body, "id")?,
            arg(body, "kind")?,
            arg(body, "fileName")?,
            arg(body, "enabled")?,
        )?),
        "remove_client_content" => {
            ok(client::content::remove_client_content(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "fileNames")?)?)
        }
        "update_client_content" => {
            ok(client::content::update_client_content(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "fileNames")?)?)
        }
        "get_client_account" => ok(client::launch::get_client_account(app.clone())?),
        "set_offline_name" => ok(client::launch::set_offline_name(app.clone(), arg(body, "name")?)?),
        "launch_client" => ok(client::launch::launch_client(app.clone(), arg(body, "id")?)?),
        "client_runs" => ok(client::launch::client_runs()),
        "bundled_forks" => ok(addons::forks::bundled_forks()),
        "stop_client" => ok(client::launch::stop_client(arg(body, "id")?)?),
        "dismiss_client_run" => {
            client::launch::dismiss_client_run(arg(body, "id")?);
            ok(())
        }
        "nbt_open" => ok(world::nbt_edit::nbt_open(app.clone(), arg(body, "id")?, arg(body, "path")?)?),
        "nbt_open_chunk" => ok(world::nbt_edit::nbt_open_chunk(arg(body, "session")?, arg(body, "index")?)?),
        "nbt_act" => ok(world::nbt_edit::nbt_act(arg(body, "session")?, arg(body, "action")?, arg(body, "search")?)?),
        "nbt_copy" => ok(world::nbt_edit::nbt_copy(arg(body, "session")?, arg(body, "path")?, arg(body, "pretty")?)?),
        "nbt_save" => ok(world::nbt_edit::nbt_save(app.clone(), arg(body, "id")?, arg(body, "session")?, arg(body, "force")?)?),
        "nbt_close" => {
            world::nbt_edit::nbt_close(arg(body, "session")?);
            ok(())
        }
        "studio_overview" => ok(tauri::async_runtime::block_on(studio_overview(app.clone(), arg(body, "id")?))?),
        "studio_read" => {
            ok(tauri::async_runtime::block_on(studio_read(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "name")?))?)
        }
        "studio_save" => ok(tauri::async_runtime::block_on(studio_save(
            app.clone(),
            arg(body, "id")?,
            arg(body, "kind")?,
            arg(body, "name")?,
            arg(body, "text")?,
            arg(body, "hash")?,
        ))?),
        "studio_template" => ok(studio_template(arg(body, "kind")?, arg(body, "name")?)?),
        "studio_worldgen_preview" => ok(studio_worldgen_preview(
            arg(body, "generator")?,
            arg(body, "seed")?,
            arg(body, "world")?,
            arg(body, "x")?,
            arg(body, "z")?,
            arg(body, "size")?,
            arg(body, "step")?,
        )?),
        "studio_watch" => ok(tauri::async_runtime::block_on(studio_watch_for(app.clone(), arg(body, "id")?, true))?),
        "studio_unwatch" => {
            let _server: String = arg(body, "id")?;
            ok(())
        }
        "read_server_agents_md" => ok(agent::team_agent::read_server_agents_md(app.clone(), arg(body, "id")?)?),
        "save_server_agents_md" => ok(agent::team_agent::save_server_agents_md(app.clone(), arg(body, "id")?, arg(body, "content")?)?),
        "read_editable_file" => ok(tauri::async_runtime::block_on(read_editable_file(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "read_server_image" => ok(tauri::async_runtime::block_on(read_server_image(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "view_server_file" => ok(tauri::async_runtime::block_on(view_server_file(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "read_texture_animation" => {
            ok(tauri::async_runtime::block_on(read_texture_animation(app.clone(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "read_server_file_download" => {
            ok(tauri::async_runtime::block_on(read_server_file_download(app.clone(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "list_backups" => ok(tauri::async_runtime::block_on(list_backups(app.clone(), arg(body, "id")?))?),
        "list_log_files" => ok(tauri::async_runtime::block_on(list_log_files(app.clone(), arg(body, "id")?))?),
        "list_crash_reports" => ok(tauri::async_runtime::block_on(list_crash_reports(app.clone(), arg(body, "id")?))?),
        "inspect_addons" => ok(tauri::async_runtime::block_on(inspect_addons(app.clone(), arg(body, "id")?))?),
        "list_event_days" => ok(list_event_days(app.clone(), arg(body, "id")?)?),
        "perf_history" => ok(perf_history(app.clone(), arg(body, "id")?, arg(body, "day")?)?),
        "server_commands" => ok(tauri::async_runtime::block_on(server_commands(app.clone(), arg(body, "id")?))?),
        "list_java_runtimes" => ok(list_java_runtimes(app.clone())?),
        "required_java" => ok(required_java(app.clone(), arg(body, "id")?)?),
        "list_tasks" => ok(list_tasks(app.clone())?),
        "list_audit_entries" => ok(list_audit_entries(app.clone(), arg(body, "id")?)?),
        "get_console_logs" => ok(get_console_logs(app.state(), arg(body, "id")?)),
        "panel_usage" => ok(panel_usage(app.state(), arg(body, "id")?)),
        "get_resource_snapshot" => ok(tauri::async_runtime::block_on(get_resource_snapshot(app.clone(), app.state(), arg(body, "id")?))?),
        "system_memory_mib" => ok(system_memory_mib(app.state())),
        "get_server_icon" => ok(tauri::async_runtime::block_on(get_server_icon(app.clone(), arg(body, "id")?))?),
        "list_players" => ok(tauri::async_runtime::block_on(list_players(app.clone(), arg(body, "id")?))?),
        "read_world_settings" => {
            ok(tauri::async_runtime::block_on(read_world_settings(app.clone(), arg(body, "id")?, arg(body, "world")?))?)
        }
        "list_bookmarks" => ok(list_bookmarks(app.clone(), arg(body, "id")?)?),
        "summarize_logs" => ok(tauri::async_runtime::block_on(summarize_logs(app.clone(), arg(body, "id")?))?),
        "read_log_timeline" => ok(tauri::async_runtime::block_on(read_log_timeline(
            app.clone(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "list_log_entries" => ok(tauri::async_runtime::block_on(list_log_entries(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "query")?,
            arg(body, "level")?,
            arg(body, "fileName")?,
        ))?),
        "list_player_activity" => ok(tauri::async_runtime::block_on(list_player_activity(app.clone(), arg(body, "id")?))?),
        "list_core_versions" => ok(list_core_versions(arg(body, "core")?, arg(body, "snapshots")?)?),
        "precheck_instance" => ok(tauri::async_runtime::block_on(precheck_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "list_remote_javas" => ok(tauri::async_runtime::block_on(list_remote_javas(app.clone(), arg(body, "id")?))?),
        "start_instance" => {
            ok(tauri::async_runtime::block_on(start_instance_as(app.clone(), app.state::<AppState>().inner(), arg(body, "id")?, false))?)
        }
        "stop_instance" => ok(tauri::async_runtime::block_on(stop_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "restart_instance" => {
            ok(tauri::async_runtime::block_on(restart_instance_as(app.clone(), app.state::<AppState>().inner(), arg(body, "id")?, false))?)
        }
        "send_console_command" => {
            ok(tauri::async_runtime::block_on(send_console_command(app.clone(), app.state(), arg(body, "id")?, arg(body, "command")?))?)
        }
        "plugin_integrations" => ok(tauri::async_runtime::block_on(plugin_integrations(app.clone(), arg(body, "id")?))?),
        "essentials_data" => ok(tauri::async_runtime::block_on(essentials_data(app.clone(), arg(body, "id")?))?),
        "essentials_set_setting" => ok(tauri::async_runtime::block_on(essentials_set_setting(
            app.clone(),
            arg(body, "id")?,
            arg(body, "key")?,
            arg(body, "value")?,
        ))?),
        "luckperms_data" => ok(tauri::async_runtime::block_on(luckperms_data(app.clone(), app.state(), arg(body, "id")?))?),
        "addon_config" => ok(tauri::async_runtime::block_on(addon_config(app.clone(), arg(body, "id")?))?),
        "set_addon_config" => {
            ok(tauri::async_runtime::block_on(set_addon_config(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "on")?))?)
        }
        "extension_data" => ok(tauri::async_runtime::block_on(extension_data(app.clone(), arg(body, "id")?))?),
        "run_extension_action" => ok(tauri::async_runtime::block_on(run_extension_action(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "label")?,
            arg(body, "argsJson")?,
        ))?),
        "extension_set" => ok(tauri::async_runtime::block_on(extension_set(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "index")?,
            arg(body, "value")?,
        ))?),
        "save_server_properties" => ok(tauri::async_runtime::block_on(save_server_properties(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "properties")?,
        ))?),
        "save_editable_file" => ok(tauri::async_runtime::block_on(save_editable_file(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "content")?,
            arg(body, "expectHash")?,
        ))?),
        "rename_server_path" => ok(tauri::async_runtime::block_on(rename_server_path(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "newName")?,
        ))?),
        "trash_server_path" => {
            ok(tauri::async_runtime::block_on(trash_server_path(app.clone(), app.state(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "list_server_trash" => ok(tauri::async_runtime::block_on(list_server_trash(app.clone(), arg(body, "id")?))?),
        "restore_server_trash" => {
            ok(tauri::async_runtime::block_on(restore_server_trash(app.clone(), app.state(), arg(body, "id")?, arg(body, "stored")?))?)
        }
        "delete_server_trash" => {
            ok(tauri::async_runtime::block_on(delete_server_trash(app.clone(), arg(body, "id")?, arg(body, "stored")?))?)
        }
        "empty_server_trash" => ok(tauri::async_runtime::block_on(empty_server_trash(app.clone(), arg(body, "id")?))?),
        "create_server_folder" => ok(tauri::async_runtime::block_on(create_server_folder(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "name")?,
        ))?),
        "create_server_file" => ok(tauri::async_runtime::block_on(create_server_file(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "name")?,
        ))?),
        "add_server_files" => ok(tauri::async_runtime::block_on(add_server_files(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "sources")?,
            arg::<Option<bool>>(body, "merge")?.unwrap_or(false),
        ))?),
        "add_server_uploads" => ok(tauri::async_runtime::block_on(add_server_uploads(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "uploads")?,
        ))?),
        "zip_server_paths" => {
            ok(tauri::async_runtime::block_on(zip_server_paths(app.clone(), arg(body, "id")?, arg(body, "paths")?, arg(body, "name")?))?)
        }
        "unzip_server_path" => {
            ok(tauri::async_runtime::block_on(unzip_server_path(app.clone(), app.state(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "create_backup" => ok(tauri::async_runtime::block_on(create_backup(
            app.clone(),
            arg(body, "id")?,
            arg(body, "note")?,
            arg(body, "worldsOnly").unwrap_or(false),
            arg(body, "paths").unwrap_or_default(),
        ))?),
        "update_launch_settings" => {
            let input: LaunchSettingsInput = arg(body, "input")?;
            remote_java_allowed(app, &input)?;
            ok(update_launch_settings(app.clone(), app.state(), input)?)
        }
        "toggle_addon" => ok(tauri::async_runtime::block_on(toggle_addon(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "save_task" => ok(save_task(app.clone(), arg(body, "task")?)?),
        "delete_task" => ok(delete_task(app.clone(), arg(body, "id")?)?),
        "run_task_now" => ok(run_task_now(app.clone(), app.state(), arg(body, "id")?)?),
        "save_bookmark" => ok(save_bookmark(app.clone(), arg(body, "input")?)?),
        "save_world_settings" => ok(tauri::async_runtime::block_on(save_world_settings(app.clone(), app.state(), arg(body, "input")?))?),
        "toggle_player_access" => ok(tauri::async_runtime::block_on(toggle_player_access(app.clone(), app.state(), arg(body, "input")?))?),
        "scan_addons" => ok(tauri::async_runtime::block_on(scan_addons(app.clone(), arg(body, "id")?))?),
        "list_addon_rollbacks" => ok(list_addon_rollbacks(app.clone(), arg(body, "id")?)?),
        "list_automation_history" => ok(list_automation_history(app.clone(), arg(body, "id")?)?),
        "list_upgrade_history" => ok(list_upgrade_history(app.clone(), arg(body, "id")?)),
        "get_resource_history" => ok(get_resource_history(app.state(), arg(body, "id")?)),
        "get_tps_snapshot" => ok(get_tps_snapshot(app.clone(), app.state(), arg(body, "id")?)?),
        "check_core_build" => ok(check_core_build(app.clone(), arg(body, "id")?)?),
        "list_core_builds" => ok(server::cores::list_core_builds(&arg::<String>(body, "core")?, &arg::<String>(body, "version")?)?),
        "suggest_server_name" => ok(suggest_server_name(app.clone())?),
        "create_instance" => ok(create_instance(app.clone(), app.state(), arg(body, "input")?)?),
        "create_from_modpack" => ok(create_from_modpack(app.clone(), app.state(), arg(body, "input")?)?),
        "set_server_icon_upload" => ok(tauri::async_runtime::block_on(set_server_icon_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "name")?,
            arg(body, "data")?,
        ))?),
        "add_addon_upload" => {
            ok(tauri::async_runtime::block_on(add_addon_upload(app.clone(), app.state(), arg(body, "id")?, arg(body, "files")?))?)
        }
        "stash_upload" => ok(stash_upload(app.clone(), arg(body, "name")?, arg(body, "data")?)?),
        "preview_mrpack" => ok(preview_mrpack(remote_upload_path(app, &arg::<String>(body, "path")?)?)?),
        "search_modpacks" => ok(search_modpacks(arg(body, "query")?, arg(body, "page")?)?),
        "download_modpack" => ok(download_modpack(app.clone(), arg(body, "projectId")?)?),
        "datapack_folder" => ok(tauri::async_runtime::block_on(datapack_folder(app.clone(), arg(body, "id")?))?),
        "search_datapacks" => ok(search_datapacks(app.clone(), arg(body, "id")?, arg(body, "query")?, arg(body, "page")?)?),
        "install_datapack" => ok(tauri::async_runtime::block_on(install_datapack(app.clone(), arg(body, "id")?, arg(body, "projectId")?))?),
        "import_mrpack" => {
            let mut input: MrpackImportInput = arg(body, "input")?;
            input.path = remote_upload_path(app, &input.path)?;
            ok(tauri::async_runtime::block_on(import_mrpack(app.clone(), app.state(), input))?)
        }
        "preview_cfpack" => ok(preview_cfpack(remote_upload_path(app, &arg::<String>(body, "path")?)?)?),
        "import_cfpack" => ok(tauri::async_runtime::block_on(import_cfpack(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            remote_upload_path(app, &arg::<String>(body, "path")?)?,
        ))?),
        "list_java_processes" => ok(list_java_processes(app.clone(), app.state())?),
        "list_pending_addons" => ok(list_pending_addons(app.clone(), arg(body, "id")?)?),
        "item_icons" => ok(item_icons(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "item_ids" => ok(item_ids(app.clone(), arg(body, "version")?)?),
        "game_files" => ok(game_files(app.clone(), arg(body, "version")?, arg(body, "paths")?)?),
        "studio_assets" => ok(studio_assets(app.clone(), arg(body, "id")?)?),
        "studio_asset_list" => ok(tauri::async_runtime::block_on(studio_asset_list(app.clone(), arg(body, "id")?))?),
        "studio_asset_image" => ok(tauri::async_runtime::block_on(studio_asset_image(app.clone(), arg(body, "id")?, arg(body, "file")?))?),
        "studio_expansions" => ok(tauri::async_runtime::block_on(studio::expansions::studio_expansions(app.clone(), arg(body, "id")?))?),
        "studio_asset_add_upload" => ok(tauri::async_runtime::block_on(studio_asset_add_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
            arg(body, "upload")?,
        ))?),
        "studio_asset_add" => ok(tauri::async_runtime::block_on(studio_asset_add(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
            arg(body, "data")?,
        ))?),
        "studio_asset_remove" => ok(tauri::async_runtime::block_on(studio_asset_remove(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
        ))?),
        "studio_pack_build" => ok(tauri::async_runtime::block_on(studio_pack_build(app.clone(), arg(body, "id")?))?),
        "studio_bundle_peek_upload" => ok(tauri::async_runtime::block_on(studio::bundle::studio_bundle_peek_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "upload")?,
        ))?),
        "studio_bundle_import_upload" => ok(tauri::async_runtime::block_on(studio::bundle::studio_bundle_import_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "upload")?,
            arg(body, "replace")?,
        ))?),
        "download_studio_assets" => ok(download_studio_assets(app.clone(), arg(body, "id")?)?),
        "item_names" => ok(app::lang::item_names(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "enchantment_names" => ok(app::lang::enchantment_names(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "cancel_pending_addon" => ok(cancel_pending_addon(app.clone(), arg(body, "id")?, arg(body, "entryId")?)?),
        "kill_java_process" => ok(kill_java_process(app.clone(), arg(body, "pid")?)?),
        "export_mrpack_download" => ok(tauri::async_runtime::block_on(export_mrpack_download(app.clone(), arg(body, "id")?))?),
        "add_addon_files" => {
            let paths: Vec<String> =
                arg::<Vec<String>>(body, "paths")?.iter().map(|one| remote_upload_path(app, one)).collect::<Result<_, _>>()?;
            let done = tauri::async_runtime::block_on(add_addon_files(app.clone(), app.state(), arg(body, "id")?, paths.clone()));
            for one in &paths {
                unstash(Path::new(one));
            }
            ok(done?)
        }
        "get_rcon_status" => ok(get_rcon_status(app.clone(), arg(body, "id")?)?),
        "get_server_ping" => ok(get_server_ping(app.clone(), app.state(), arg(body, "id")?)?),
        "list_addon_versions" => {
            ok(list_addon_versions(app.clone(), arg(body, "id")?, arg(body, "projectId")?, arg(body, "projectType")?)?)
        }
        "modrinth_project_detail" => ok(modrinth_project_detail(arg(body, "projectId")?)?),
        "list_player_spots" => ok(tauri::async_runtime::block_on(list_player_spots(app.clone(), arg(body, "id")?))?),
        "lookup_mojang_profile" => ok(lookup_mojang_profile(app.clone(), arg(body, "name")?)?),
        "plan_addon_install" => ok(plan_addon_install(app.clone(), arg(body, "id")?, arg(body, "projectId")?, arg(body, "installed")?)?),
        "read_player_nbt" => ok(tauri::async_runtime::block_on(read_player_nbt(app.clone(), arg(body, "id")?, arg(body, "uuid")?))?),
        "edit_player_item" => ok(tauri::async_runtime::block_on(edit_player_item(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "uuid")?,
            arg(body, "ender")?,
            arg(body, "slot")?,
            arg(body, "count")?,
        ))?),
        "render_map_tile" => ok(tauri::async_runtime::block_on(render_map_tile(
            app.clone(),
            arg(body, "id")?,
            arg(body, "realm")?,
            arg(body, "z")?,
            arg(body, "tx")?,
            arg(body, "ty")?,
            arg(body, "night")?,
        ))?),
        "world_map_bounds" => {
            ok(tauri::async_runtime::block_on(world_map_bounds(app.clone(), app.state(), arg(body, "id")?, arg(body, "realm")?))?)
        }
        "map_changes" => ok(tauri::async_runtime::block_on(map_changes(app.clone(), app.state(), arg(body, "id")?, arg(body, "realm")?))?),
        "search_addon_catalog" => ok(search_addon_catalog(
            app.clone(),
            arg(body, "id")?,
            arg(body, "query")?,
            arg(body, "page")?,
            arg(body, "categories")?,
            arg(body, "environment")?,
            arg(body, "versions")?,
            arg(body, "loader")?,
        )?),
        "check_addon_updates" => ok(tauri::async_runtime::block_on(check_addon_updates(app.clone(), arg(body, "id")?))?),
        "enrich_addons" => ok(tauri::async_runtime::block_on(enrich_addons(app.clone(), arg(body, "id")?))?),
        "apply_addon_updates" => {
            ok(tauri::async_runtime::block_on(apply_addon_updates(app.clone(), app.state(), arg(body, "id")?, arg(body, "fileNames")?))?)
        }
        "delete_addon" => ok(tauri::async_runtime::block_on(delete_addon(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "delete_backup" => ok(tauri::async_runtime::block_on(delete_backup(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?),
        "delete_bookmark" => ok(delete_bookmark(app.clone(), arg(body, "id")?)?),
        "force_stop_instance" => ok(tauri::async_runtime::block_on(force_stop_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "install_addon" => ok(tauri::async_runtime::block_on(install_addon(app.clone(), app.state(), arg(body, "id")?))?),
        "pumpkin_addon_allowed" => ok(tauri::async_runtime::block_on(pumpkin_addon_allowed(app.clone(), arg(body, "id")?))?),
        "set_pumpkin_addon_allowed" => {
            ok(tauri::async_runtime::block_on(set_pumpkin_addon_allowed(app.clone(), arg(body, "id")?, arg(body, "allow")?))?)
        }
        "pumpkin_refused_permissions" => {
            ok(tauri::async_runtime::block_on(pumpkin_refused_permissions(app.clone(), arg(body, "id")?, arg(body, "plugin")?))?)
        }
        "allow_pumpkin_plugin" => ok(tauri::async_runtime::block_on(allow_pumpkin_plugin(
            app.clone(),
            arg(body, "id")?,
            arg(body, "plugin")?,
            arg(body, "permissions")?,
        ))?),
        "install_addon_with_dependencies" => ok(install_addon_with_dependencies(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "projectId")?,
            arg(body, "dependencies")?,
            arg(body, "installed")?,
        )?),
        "install_modrinth" => ok(install_modrinth(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "projectId")?,
            arg(body, "projectType")?,
            arg(body, "versionId")?,
        )?),
        "remove_addon" => ok(tauri::async_runtime::block_on(remove_addon(app.clone(), app.state(), arg(body, "id")?))?),
        "rollback_addon_update" => ok(rollback_addon_update(app.clone(), app.state(), arg(body, "id")?, arg(body, "storedName")?)?),
        "send_rcon_command" => ok(send_rcon_command(app.clone(), arg(body, "id")?, arg(body, "command")?)?),
        "clear_server_icon" => ok(tauri::async_runtime::block_on(clear_server_icon(app.clone(), arg(body, "id")?))?),
        "share_log" => ok(tauri::async_runtime::block_on(share_log(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?),
        "preview_share_log" => {
            ok(tauri::async_runtime::block_on(preview_share_log(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?)
        }
        "set_start_with_app" => ok(set_start_with_app(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "set_crash_restart" => ok(set_crash_restart(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "rename_instance" => ok(rename_instance(app.clone(), app.state(), arg(body, "input")?)?),
        "set_server_group" => ok(set_server_group(app.clone(), app.state(), arg(body, "id")?, arg(body, "group")?)?),
        "rename_server_group" => ok(rename_server_group(app.clone(), arg(body, "from")?, arg(body, "to")?)?),
        "duplicate_instance" => ok(tauri::async_runtime::block_on(duplicate_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "trash_instance" => ok(tauri::async_runtime::block_on(trash_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "restore_trash_instance" => ok(restore_trash_instance(app.clone(), app.state(), arg(body, "id")?)?),
        "purge_trash_instance" => ok(purge_trash_instance(app.clone(), arg(body, "id")?)?),
        "empty_trash" => ok(empty_trash(app.clone())?),
        "reorder_instances" => ok(reorder_instances(app.clone(), arg(body, "ids")?)?),
        "upgrade_instance" => ok(tauri::async_runtime::block_on(upgrade_instance(app.clone(), app.state(), arg(body, "input")?))?),
        "rollback_last_upgrade" => ok(tauri::async_runtime::block_on(rollback_last_upgrade(app.clone(), app.state(), arg(body, "id")?))?),
        "restore_backup" => {
            ok(tauri::async_runtime::block_on(restore_backup(app.clone(), app.state(), arg(body, "id")?, arg(body, "fileName")?))?)
        }
        "proxy_network" => ok(tauri::async_runtime::block_on(proxy_network(app.clone(), arg(body, "id")?))?),
        "link_proxy" => {
            ok(tauri::async_runtime::block_on(link_proxy(app.clone(), arg(body, "id")?, arg(body, "servers")?, arg(body, "first")?))?)
        }
        "backup_contents" => ok(tauri::async_runtime::block_on(backup_contents(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?),
        "backup_entry_text" => ok(tauri::async_runtime::block_on(backup_entry_text(
            app.clone(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "path")?,
        ))?),
        "restore_backup_paths" => ok(tauri::async_runtime::block_on(restore_backup_paths(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "paths")?,
        ))?),
        "set_app_settings" => ok(set_app_settings(app.clone(), arg(body, "settings")?)?),
        "playit_state" => ok(playit_state(app.clone())),
        "lan_ip" => ok(lan_ip()),
        "playit_expose" => ok(playit_expose(app.clone(), arg(body, "id")?)?),
        "playit_unexpose" => ok(playit_unexpose(app.clone(), arg(body, "id")?)?),
        "list_web_accounts" => ok(list_web_accounts(app.clone())),
        "save_web_account" => ok(save_web_account(
            app.clone(),
            app.state(),
            arg(body, "name")?,
            arg(body, "password")?,
            arg(body, "role")?,
            arg(body, "servers")?,
        )?),
        "delete_web_account" => ok(delete_web_account(app.clone(), app.state(), arg(body, "name")?)?),
        "role_catalog" => ok(role_catalog(app.clone())),
        "save_custom_role" => ok(save_custom_role(app.clone(), arg(body, "id")?, arg(body, "name")?, arg(body, "perms")?)?),
        "delete_custom_role" => ok(delete_custom_role(app.clone(), arg(body, "id")?, arg(body, "moveTo")?)?),
        "download_java" => ok(download_java(app.clone(), arg(body, "major")?)?),
        "remove_java_runtime" => ok(remove_java_runtime(app.clone(), arg(body, "path")?)?),
        "cancel_create_download" => ok(cancel_create_download(app.state(), arg(body, "operationId")?)?),
        _ => Err("Not available from the web.".into()),
    }
}

fn stash(app: &AppHandle, name: &str, data: &str) -> Result<PathBuf, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "Could not read the uploaded file.".to_string())?;
    let path = stash_slot(app, name)?;
    fs::write(&path, bytes).map_err(|error| format!("Could not store the uploaded file: {error}"))?;
    Ok(path)
}

pub(crate) fn upload_token(slot: &Path) -> String {
    slot.strip_prefix(slot.parent().and_then(|one| one.parent()).unwrap_or(slot))
        .map(|one| one.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

pub(crate) fn stash_slot(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = uploads_dir(app)?;
    let safe: String = Path::new(name)
        .file_name()
        .map(|one| one.to_string_lossy().to_string())
        .unwrap_or_else(|| "upload".into())
        .chars()
        .filter(|letter| !matches!(letter, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    sweep_uploads(&dir)?;
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|error| error.to_string())?;
    let folder = dir.join(random.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    Ok(folder.join(safe))
}

const UPLOADS_KEEP: Duration = Duration::from_secs(24 * 60 * 60);
const UPLOADS_MAX_BYTES: u64 = 16 * 1024 * 1024 * 1024;

fn sweep_uploads(dir: &Path) -> Result<(), String> {
    let mut total = 0u64;
    for entry in fs::read_dir(dir).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        let old =
            entry.metadata().and_then(|one| one.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > UPLOADS_KEEP);
        if old {
            let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
            continue;
        }
        total += if path.is_dir() { folder_size(&path) } else { entry.metadata().map(|one| one.len()).unwrap_or(0) };
    }
    if total > UPLOADS_MAX_BYTES {
        return Err("The host has too many unfinished uploads (16 GB). Try again later, or ask the host to restart the app.".into());
    }
    Ok(())
}

fn folder_size(path: &Path) -> u64 {
    fs::read_dir(path)
        .map(|list| {
            list.flatten()
                .map(|one| if one.path().is_dir() { folder_size(&one.path()) } else { one.metadata().map(|meta| meta.len()).unwrap_or(0) })
                .sum()
        })
        .unwrap_or(0)
}

fn uploads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("uploads");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn uploaded_path(app: &AppHandle, token: &str) -> Result<PathBuf, String> {
    let relative = app::paths::check_relative(token).map_err(|_| "The uploaded file list is malformed.".to_string())?;
    if relative.components().count() != 2 {
        return Err("The uploaded file list is malformed.".into());
    }
    let path = uploads_dir(app)?.join(relative);
    if !path.is_file() {
        return Err("The uploaded file could not be found. Please upload it again.".into());
    }
    Ok(path)
}

fn remote_upload_path(app: &AppHandle, text: &str) -> Result<String, String> {
    let text = text.trim();
    let outside = || "Upload the file first: only uploaded files can be used from here.".to_string();
    let path = if Path::new(text).is_absolute() { PathBuf::from(text) } else { uploaded_path(app, text).map_err(|_| outside())? };
    let real = fs::canonicalize(&path).map_err(|_| outside())?;
    let base = fs::canonicalize(uploads_dir(app)?).map_err(|error| error.to_string())?;
    if !real.starts_with(&base) || !real.is_file() {
        return Err(outside());
    }
    Ok(path.to_string_lossy().to_string())
}

fn unstash(path: &Path) {
    let _ = fs::remove_file(path);
    if let Some(folder) = path.parent() {
        let _ = fs::remove_dir(folder);
    }
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct UploadFile {
    name: String,
    data: String,
}

pub(crate) fn web_accounts(app: &AppHandle) -> Vec<web::auth::Account> {
    read_app_settings(app).web_accounts
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct WebPanelView {
    on: bool,
    port: u16,
    key: String,
    address: String,
    accounts: usize,
    viewers: usize,
    direct: bool,
    https: bool,
    bind: String,
    fingerprint: String,
}

pub(crate) fn lan_address() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("8.8.8.8:80")?;
            socket.local_addr()
        })
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct WebAccountView {
    name: String,
    role: String,
    servers: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct RoleView {
    id: String,
    name: String,
    builtin: bool,
    perms: Vec<String>,
    people: u32,
    holders: Vec<RoleHolder>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct RoleHolder {
    name: String,
    via: String,
    team: String,
}

fn role_holders(settings: &AppSettings, role: &str) -> Vec<RoleHolder> {
    let web = settings.web_accounts.iter().filter(|one| one.role == role).map(|one| RoleHolder {
        name: one.name.clone(),
        via: "web".into(),
        team: String::new(),
    });
    let team = settings.monolink_teams.iter().flat_map(|link| {
        link.people.iter().filter(|one| one.role == role).map(|one| RoleHolder {
            name: format!("@{}", one.handle),
            via: "monolink".into(),
            team: link.team.clone(),
        })
    });
    web.chain(team).collect()
}

fn role_users(settings: &AppSettings, role: &str) -> u32 {
    role_holders(settings, role).len() as u32
}

fn move_role(settings: &mut AppSettings, from: &str, to: &str) {
    settings.web_accounts.iter_mut().filter(|one| one.role == from).for_each(|one| one.role = to.to_string());
    settings.web_invites.iter_mut().filter(|one| one.role == from).for_each(|one| one.role = to.to_string());
    settings
        .monolink_teams
        .iter_mut()
        .flat_map(|one| one.people.iter_mut())
        .filter(|one| one.role == from)
        .for_each(|one| one.role = to.to_string());
}

pub(crate) fn write_app_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    app::store::write(&app_settings_path(app)?, &serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct InviteLink {
    id: String,
    link: String,
    role: String,
    expires: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ServerPerson {
    name: String,
    role: String,
    online: bool,
    here: bool,
}

pub(crate) fn accept_web_invite(app: &AppHandle, token: &str, name: &str, password: &str) -> Result<String, String> {
    static ACCEPTING: Mutex<()> = Mutex::new(());
    let _held = ACCEPTING.lock().expect("invite lock poisoned");
    let now = unix_now();
    let mut settings = read_app_settings(app);
    let invite = web::auth::find_invite(&settings.web_invites, token, now)
        .cloned()
        .ok_or("This invite link has expired or was already used. Ask for a new one.")?;
    if instance_by_id(app, &invite.server).is_err() {
        return Err("The server this invite was for is gone.".into());
    }
    web::auth::accept_invite(&mut settings.web_accounts, &invite, name, password, &settings.custom_roles)?;
    settings.web_invites.retain(|one| one.id != invite.id && one.expires > now);
    write_app_settings(app, &settings)?;
    record_audit(
        app,
        &invite.server,
        "People",
        "Joined",
        &format!("{} joined as {}", name.trim(), role_name(&invite.role, &settings.custom_roles)),
    );
    Ok(name.trim().to_string())
}

pub(crate) fn web_invite_info(app: &AppHandle, token: &str) -> Option<serde_json::Value> {
    let settings = read_app_settings(app);
    let invite = web::auth::find_invite(&settings.web_invites, token, unix_now())?;
    let server = instance_by_id(app, &invite.server).ok()?;
    Some(serde_json::json!({ "server": server.name, "role": invite.role, "roleName": role_name(&invite.role, &settings.custom_roles) }))
}

pub(crate) fn web_servers_of(app: &AppHandle, command: &str, body: &serde_json::Value) -> Vec<String> {
    let text = |value: &serde_json::Value| value.as_str().filter(|one| !one.is_empty()).map(str::to_string);
    let id = body.get("id").and_then(text);
    match command {
        "delete_task" | "run_task_now" => {
            let task = read_tasks(app).into_iter().find(|one| Some(&one.id) == id.as_ref());
            return task.map(|one| vec![one.server_id]).unwrap_or_else(|| vec![String::new()]);
        }
        "delete_bookmark" => {
            let mark = load_bookmarks(app).into_iter().find(|one| Some(&one.id) == id.as_ref());
            return mark.map(|one| vec![one.server_id]).unwrap_or_else(|| vec![String::new()]);
        }
        "save_task" => {
            let task = body.get("task");
            let mut out: Vec<String> = task.and_then(|one| one.get("serverId")).and_then(text).into_iter().collect();
            let existing = task.and_then(|one| one.get("id")).and_then(text);
            if let Some(found) = existing.and_then(|wanted| read_tasks(app).into_iter().find(|one| one.id == wanted)) {
                out.push(found.server_id);
            }
            if out.is_empty() {
                out.push(String::new());
            }
            return out;
        }
        _ => {}
    }
    if let Some(input) = body.get("input") {
        if let Some(server) = input.get("serverId").and_then(text).or_else(|| input.get("id").and_then(text)) {
            return vec![server];
        }
    }
    id.into_iter().collect()
}

pub(crate) fn web_server_ports(app: &AppHandle) -> Vec<(String, u16)> {
    load_instances(app).unwrap_or_default().into_iter().map(|one| (one.id, one.port)).collect()
}

pub(crate) fn web_audit(app: &AppHandle, server: &str, who: &str, command: &str) {
    if matches!(command, "stash_upload" | "set_server_memo" | "search_modpacks" | "preview_mrpack" | "preview_cfpack") {
        return;
    }
    record_audit(app, server, "Web", &command.replace('_', " "), &format!("by {who}"));
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PanelProbe {
    servers: Vec<remote::panel::PanelServer>,
    kind: remote::panel::PanelKind,
    daemon: String,
    permissions: Vec<String>,
    username: String,
    admin: bool,
    account_key: bool,
}

fn drop_servers_of(app: &AppHandle, matches: impl Fn(&ServerInstance) -> bool) -> Result<Vec<String>, String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let gone: Vec<String> = instances.iter().filter(|one| matches(one)).map(|one| one.id.clone()).collect();
    if gone.is_empty() {
        return Ok(gone);
    }
    instances.retain(|one| !matches(one));
    save_instances(app, &instances)?;
    for id in &gone {
        record_audit(
            app,
            id,
            "Server",
            "Remove from list (connection deleted)",
            "Removed from the list because the connection was deleted. Files are untouched.",
        );
    }
    Ok(gone)
}

fn game_version_of(text: &str) -> String {
    text.trim().split(['-', '@', '+', ' ']).next().unwrap_or_default().to_string()
}

fn is_game_version(text: &str) -> bool {
    let text = text.trim();
    text.contains('.') && text.starts_with(|c: char| c.is_ascii_digit()) && text.chars().all(|c| c.is_ascii_digit() || c == '.')
}

async fn panel_new_instance(api: &remote::panel::Api, host_id: &str, row: &remote::panel::PanelServer) -> ServerInstance {
    let ident = row.identifier.clone();
    let daemon = api.daemon(&ident).await.unwrap_or_else(|_| api.kind().fallback_daemon().into());
    let target = remote::panel::Target { ident: ident.clone(), daemon: daemon.clone() };
    let (core, version, jar) = panel_detect(api, &target).await;
    ServerInstance {
        id: instance_id(),
        name: row.name.clone(),
        path: format!("panel:{ident}"),
        core,
        version,
        launch_mode: default_launch_mode(),
        server_jar: (!jar.is_empty()).then_some(jar),
        java_path: "java".into(),
        max_memory_mib: row.memory_limit_mib,
        min_memory_mib: row.memory_limit_mib,
        jvm_args: String::new(),
        port: row.port,
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: String::new(),
        created_at: unix_now(),
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: true,
        panel_host: host_id.to_string(),
        panel_server: ident,
        panel_daemon: daemon,
        named: false,
    }
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PanelSync {
    pub added: u32,
    pub removed: u32,
    pub failed: Vec<String>,
}

async fn sync_panel_all(app: &AppHandle, state: &AppState) -> PanelSync {
    let mut out = PanelSync::default();
    let Ok(hosts) = remote::panel::load_hosts(app) else { return out };
    for host in hosts {
        let Ok(api) = remote::panel::api(app, &host.id) else { continue };
        if !api.has_account_key() {
            continue;
        }
        let listed = match api.my_servers().await {
            Ok(list) => list,
            Err(error) => {
                out.failed.push(format!("{}: {error}", host.name));
                continue;
            }
        };
        let wanted: Vec<&remote::panel::PanelServer> =
            listed.iter().filter(|one| host.role != remote::panel::PanelRole::Admin || one.owner).collect();
        let have: Vec<ServerInstance> =
            load_instances(app).unwrap_or_default().into_iter().filter(|one| one.panel_host == host.id).collect();
        let mut made = Vec::new();
        for row in &wanted {
            if have.iter().any(|one| one.panel_server == row.identifier) || host.hidden.contains(&row.identifier) {
                continue;
            }
            made.push(panel_new_instance(&api, &host.id, row).await);
        }
        let mut learned: Vec<(String, String, String, String)> = Vec::new();
        for one in have.iter().filter(|one| {
            one.core == server::sniff::UNKNOWN
                || if addons::pumpkin::is_pumpkin(&one.core) { one.version == "Needs review" } else { !is_game_version(&one.version) }
        }) {
            let (core, version, jar) = panel_detect(&api, &remote::panel_live::target_of(one)).await;
            if core != one.core || version != one.version {
                learned.push((one.id.clone(), core, version, jar));
            }
        }
        let gone: Vec<String> =
            have.iter().filter(|one| !wanted.iter().any(|row| row.identifier == one.panel_server)).map(|one| one.id.clone()).collect();
        if made.is_empty()
            && gone.is_empty()
            && learned.is_empty()
            && !have.iter().any(|one| wanted.iter().any(|row| row.identifier == one.panel_server && row.name != one.name))
        {
            continue;
        }
        let _store = lock_instance_store();
        let Ok(mut instances) = load_instances(app) else { continue };
        instances.retain(|one| !gone.contains(&one.id));
        for one in instances.iter_mut().filter(|one| one.panel_host == host.id) {
            if let Some(row) = wanted.iter().find(|row| row.identifier == one.panel_server) {
                if !row.name.is_empty() {
                    one.name = row.name.clone();
                }
            }
            if let Some((_, core, version, jar)) = learned.iter().find(|each| each.0 == one.id) {
                if core != server::sniff::UNKNOWN {
                    one.core = core.clone();
                }
                if is_game_version(version) || (addons::pumpkin::is_pumpkin(core) && version != "Needs review") {
                    one.version = version.clone();
                }
                if !jar.is_empty() {
                    one.server_jar = Some(jar.clone());
                }
            }
        }
        out.added += made.len() as u32;
        out.removed += gone.len() as u32;
        instances.extend(made);
        if save_instances(app, &instances).is_ok() {
            for id in &gone {
                record_audit(app, id, "Server", "Removed from list (gone from panel)", &host.name);
            }
        }
    }
    if out.added > 0 {
        state.panel_kick.notify_one();
    }
    out
}

fn drop_orphan_servers(app: &AppHandle) {
    let (Ok(ssh), Ok(panels)) = (remote::load_hosts(app), remote::panel::load_hosts(app)) else { return };
    let ssh: Vec<String> = ssh.into_iter().map(|one| one.id).collect();
    let panels: Vec<String> = panels.into_iter().map(|one| one.id).collect();
    let orphan = |one: &ServerInstance| {
        (!one.remote_host.is_empty() && !ssh.contains(&one.remote_host))
            || (!one.panel_host.is_empty() && !panels.contains(&one.panel_host))
            || (one.panel_host.is_empty() && one.remote_host.is_empty() && one.path.starts_with("panel:"))
    };
    let _ = drop_servers_of(app, orphan);
}

fn start_panel_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            drop_orphan_servers(&app);
            let state = app.state::<AppState>();
            sync_panel_all(&app, &state).await;
            tokio::time::sleep(Duration::from_secs(5 * 60)).await;
        }
    });
}

async fn panel_detect(api: &remote::panel::Api, target: &remote::panel::Target) -> (String, String, String) {
    let mut core = String::new();
    let mut version = String::new();
    let mut jar = String::new();
    if let Ok(startup) = api.startup(target).await {
        for one in &startup.variables {
            let env = one.env.to_ascii_uppercase();
            let value = one.value.trim();
            if env.contains("JAR") && value.ends_with(".jar") {
                jar = value.to_string();
            }
            if (env == "MINECRAFT_VERSION" || env == "MC_VERSION" || env == "VERSION")
                && !value.is_empty()
                && !value.eq_ignore_ascii_case("latest")
            {
                version = value.to_string();
            }
        }
    }
    if let Ok(rows) = api.list(target, "").await {
        let jars: Vec<&str> = rows.iter().filter(|one| !one.directory && one.name.ends_with(".jar")).map(|one| one.name.as_str()).collect();
        if jar.is_empty() {
            jar = jars.iter().find(|one| **one == "server.jar").or(jars.first()).map(|one| one.to_string()).unwrap_or_default();
        }
        core = jars.iter().chain(std::iter::once(&jar.as_str())).find_map(|one| server::sniff::core_in_name(one)).unwrap_or_default();
    }
    if core.is_empty() {
        if let Some(egg) = api.egg_name(&target.ident).await {
            core = server::sniff::core_in_name(&egg)
                .or_else(|| egg.to_lowercase().contains("vanilla").then(|| "Vanilla".to_string()))
                .unwrap_or_default();
        }
    }
    if core.is_empty() {
        if let Ok(rows) = api.list(target, "").await {
            if rows.iter().any(|one| one.directory && one.name == "plugins") {
                core = "Paper".into();
            }
        }
    }
    if version.is_empty() {
        if let Ok(text) = api.read_text(target, "version_history.json").await {
            if let Some(at) = text.find("(MC: ") {
                version = text[at + 5..].chars().take_while(|one| *one != ')').collect();
            }
        }
    }
    if version.is_empty() {
        if let Ok(rows) = api.list(target, "versions").await {
            if let Some(found) = rows
                .iter()
                .filter(|one| one.directory && is_game_version(&one.name))
                .map(|one| one.name.clone())
                .max_by_key(|one| one.split('.').map(|part| part.parse::<u32>().unwrap_or(0)).collect::<Vec<_>>())
            {
                version = found;
            }
        }
    }
    if version.is_empty() {
        if let Ok(bytes) = api.read_head(target, "logs/latest.log", 128 * 1024).await {
            let text = String::from_utf8_lossy(&bytes);
            if let Some(found) = text.lines().find_map(|line| {
                let lower = line.to_lowercase();
                if !(line.contains("(MC: ")
                    || lower.contains("running")
                    || lower.contains("server version")
                    || lower.contains("starting pumpkin"))
                {
                    return None;
                }
                let one = remote::version_in_log(line)?;
                let one = if addons::pumpkin::is_pumpkin(&core) { one } else { game_version_of(&one) };
                (addons::pumpkin::is_pumpkin(&core) || is_game_version(&one)).then_some(one)
            }) {
                version = found;
            }
        }
    }
    (
        if core.is_empty() { server::sniff::UNKNOWN.to_string() } else { core },
        if version.is_empty() { "Needs review".into() } else { version },
        jar,
    )
}

fn tell_job(app: &AppHandle, kind: &str, name: &str, stage: &str, sent: u64, total: u64) {
    let _ = app.emit("remote-upload", serde_json::json!({ "kind": kind, "name": name, "stage": stage, "sent": sent, "total": total }));
}

fn tell_upload(app: &AppHandle, name: &str, stage: &str, sent: u64, total: u64) {
    tell_job(app, "upload", name, stage, sent, total);
}

async fn watched_upload(app: &AppHandle, host: &str, folder: &str, relative: &str, bytes: &[u8], shown: &str) -> Result<(), String> {
    let step = std::sync::atomic::AtomicU64::new(u64::MAX);
    let done = remote::upload_watched(app, host, folder, relative, bytes, &|sent, total| {
        let at = (sent * 100).checked_div(total).unwrap_or(0);
        if step.swap(at, std::sync::atomic::Ordering::Relaxed) != at {
            tell_upload(app, shown, "uploading", sent, total);
        }
    })
    .await;
    tell_upload(app, shown, "done", 0, 0);
    done
}

fn guess_java(command: &str) -> (String, Option<String>) {
    let flat = command.replace('\\', "/");
    let low = flat.to_lowercase();

    if low.contains("net.minecraft.client.main.main") || low.contains("--assetsdir") || low.contains("--gamedir") {
        return ("Minecraft game".into(), Some("Not a server".into()));
    }

    if low.contains("pumpkin.exe") {
        let folder = flat
            .split('"')
            .find(|piece| piece.to_lowercase().ends_with("pumpkin.exe"))
            .and_then(|piece| piece.rsplit_once('/').map(|(dir, _)| dir.to_string()))
            .and_then(|dir| dir.rsplit('/').next().map(str::to_owned));
        return ("Pumpkin server".into(), folder);
    }

    let jar_path = flat
        .split(|letter: char| letter.is_whitespace() || letter == '"')
        .rfind(|piece| piece.to_lowercase().ends_with(".jar"))
        .map(|one| one.to_string());
    let jar = jar_path.as_deref().map(|path| path.rsplit('/').next().unwrap_or(path).to_string());

    let name = jar.clone().unwrap_or_default().to_lowercase();
    let core = [
        ("folia", "Folia"),
        ("purpur", "Purpur"),
        ("leaf", "Leaf"),
        ("pufferfish", "Pufferfish"),
        ("paper", "Paper"),
        ("spigot", "Spigot"),
        ("craftbukkit", "CraftBukkit"),
        ("neoforge", "NeoForge"),
        ("fabric", "Fabric"),
        ("quilt", "Quilt"),
        ("forge", "Forge"),
        ("velocity", "Velocity"),
        ("waterfall", "Waterfall"),
        ("bungeecord", "BungeeCord"),
        ("minecraft_server", "Vanilla"),
    ]
    .into_iter()
    .find(|(key, _)| name.contains(key))
    .map(|(_, shown)| shown);

    let version = name
        .split(|letter: char| !letter.is_ascii_digit() && letter != '.')
        .map(|piece| piece.trim_matches('.'))
        .find(|piece| piece.contains('.') && piece.starts_with(|one: char| one.is_ascii_digit()))
        .map(|piece| piece.to_string());

    let folder = jar_path.as_deref().filter(|path| path.contains('/')).and_then(|path| path.rsplit('/').nth(1)).map(|one| one.to_string());

    let why: Vec<String> = folder.into_iter().chain(jar.clone()).collect();
    let why = (!why.is_empty()).then(|| why.join(" · "));

    if let Some(core) = core {
        return match version {
            Some(version) => (format!("{core} {version} server"), why),
            None => (format!("{core} server"), why),
        };
    }
    if low.contains("nogui") || name == "server.jar" {
        return ("Minecraft server".into(), why);
    }
    ("Other Java program".into(), why)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct JavaProcess {
    pid: u32,
    label: String,
    detail: Option<String>,
    server_id: Option<String>,
    orphan: bool,
    memory_mib: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonCard {
    file_name: String,
    project_id: String,
    title: String,
    icon_url: Option<String>,
    compatibility: String,
    warn: bool,
}

fn ascii_folder_name(name: &str) -> String {
    let mut out = String::new();
    for character in name.trim().chars() {
        if character.is_ascii_alphanumeric() {
            out.push(character.to_ascii_lowercase());
        } else if !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
    }
    let out = out.trim_matches('_').to_string();
    if out.is_empty() {
        "server".into()
    } else if !out.chars().any(|character| character.is_ascii_alphabetic()) {
        format!("server_{out}")
    } else {
        out
    }
}

fn free_folder(root: &Path) -> PathBuf {
    loop {
        let mut bytes = [0_u8; 4];
        let _ = getrandom::fill(&mut bytes);
        let number = 100_000 + u32::from_le_bytes(bytes) % 900_000;
        let folder = root.join(format!("server_{number}"));
        if !folder.exists() {
            return folder;
        }
    }
}

fn find_jar(folder: &Path) -> Option<PathBuf> {
    let standard = folder.join("server.jar");
    if standard.is_file() {
        return Some(standard);
    }
    fs::read_dir(folder).ok()?.flatten().map(|entry| entry.path()).find(|path| {
        path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("jar"))
            && !path.file_name().is_some_and(|name| name.to_string_lossy().contains("installer"))
    })
}

pub(crate) fn download_file(client: &reqwest::blocking::Client, url: &str, destination: &Path) -> Result<(), String> {
    download_file_watched(client, url, destination, &mut |_, _| {})
}

pub(crate) fn download_file_watched(
    client: &reqwest::blocking::Client,
    url: &str,
    destination: &Path,
    tick: &mut dyn FnMut(u64, Option<u64>),
) -> Result<(), String> {
    app::net::check_download_url(url)?;
    let mut response = client
        .get(url)
        .send()
        .map_err(|error| format!("The download request failed: {error}"))?
        .error_for_status()
        .map_err(|error| format!("The download server did not provide the file: {error}"))?;
    let total = response.content_length();
    let temporary = destination.with_extension("part");
    let mut file = fs::File::create(&temporary).map_err(|error| format!("Could not create the download file: {error}"))?;
    let mut buffer = [0_u8; 64 * 1024];
    let mut received = 0_u64;
    loop {
        let read = response.read(&mut buffer).map_err(|error| format!("Problem while downloading: {error}"))?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read]).map_err(|error| format!("Could not save the file: {error}"))?;
        received += read as u64;
        tick(received, total);
    }
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    fs::rename(&temporary, destination).map_err(|error| format!("Could not finish the download file: {error}"))
}

fn download_cancelled(app: &AppHandle, operation_id: &str) -> bool {
    !operation_id.is_empty() && app.state::<AppState>().cancelled_downloads.lock().expect("download state poisoned").contains(operation_id)
}

const CONSOLE_FLAGS: [&str; 3] = ["-Dterminal.ansi=true", "-Duser.language=en", "-Duser.country=US"];

fn strip_ansi(line: &str) -> String {
    if !line.contains('\u{1b}') {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(one) = chars.next() {
        if one != '\u{1b}' {
            out.push(one);
            continue;
        }
        match chars.next() {
            Some('[') => {
                for inside in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&inside) {
                        break;
                    }
                }
            }
            Some(other) => {
                out.push('\u{1b}');
                out.push(other);
            }
            None => out.push('\u{1b}'),
        }
    }
    out
}

pub(crate) fn download_server_file(
    app: &AppHandle,
    client: &reqwest::blocking::Client,
    source: &DownloadSource,
    destination: &Path,
    core: &str,
    version: &str,
    operation_id: &str,
) -> Result<(), String> {
    app::net::check_download_url(&source.url)?;
    let temporary = destination.with_extension("part");
    let mut file = fs::File::create(&temporary).map_err(|error| format!("Could not create the download file: {error}"))?;
    let mut buffer = [0_u8; 64 * 1024];
    let mut received = 0_u64;
    let mut total: Option<u64> = None;
    let mut attempt = 0;
    loop {
        attempt += 1;
        let mut request = client.get(&source.url).timeout(Duration::from_secs(20));
        if received > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={received}-"));
        }
        let response = request.send().and_then(|one| one.error_for_status());
        let mut response = match response {
            Ok(one) => one,
            Err(_) if attempt < 8 && received > 0 => {
                std::thread::sleep(Duration::from_secs(2));
                continue;
            }
            Err(error) => return Err(format!("The download server did not provide the file: {error}")),
        };
        if received > 0 && response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            file = fs::File::create(&temporary).map_err(|error| format!("Could not create the download file: {error}"))?;
            received = 0;
        }
        if total.is_none() {
            total = response.content_length().map(|left| left + received);
        }
        let stalled = loop {
            if download_cancelled(app, operation_id) {
                drop(file);
                let _ = fs::remove_file(&temporary);
                let _ = app.emit("server-download", serde_json::json!({ "stage": "cancelled", "core": core, "version": version }));
                return Err("Download cancelled.".into());
            }
            let read = match response.read(&mut buffer) {
                Ok(read) => read,
                Err(error) => break Some(error),
            };
            if read == 0 {
                break None;
            }
            file.write_all(&buffer[..read]).map_err(|error| format!("Could not save the file: {error}"))?;
            received += read as u64;
            let _ = app.emit(
                "server-download",
                serde_json::json!({ "stage": "downloading", "core": core, "version": version, "received": received, "total": total }),
            );
        };
        let short = total.is_some_and(|whole| received < whole);
        match stalled {
            None if !short => break,
            Some(error) if attempt >= 8 => return Err(format!("Problem while downloading: {error}")),
            None if attempt >= 8 => return Err("The download ended before the whole file arrived.".into()),
            _ => std::thread::sleep(Duration::from_secs(1)),
        }
    }
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    if let Some(expected) = &source.sha256 {
        if let Err(error) = verify_sha256(&temporary, expected) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    if let Some(expected) = &source.sha1 {
        if let Err(error) = verify_sha1(&temporary, expected) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    if let Some(expected) = &source.md5 {
        if let Err(error) = verify_md5(&temporary, expected) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    if source.sha256.is_none() && source.sha1.is_none() && source.md5.is_none() {
        let check = if core == "Pumpkin" { app::hashes::verify_windows_exe(&temporary) } else { verify_java_archive(&temporary) };
        if let Err(error) = check {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    fs::rename(&temporary, destination).map_err(|error| format!("Could not finish the download file: {error}"))
}

fn installed_args_file(folder: &Path) -> Option<String> {
    let mine = if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" };
    let exists = |relative: &str| folder.join(relative).is_file();
    for runner in ["run.bat", "run.sh"] {
        let Ok(text) = fs::read_to_string(folder.join(runner)) else {
            continue;
        };
        for token in text.split_whitespace().filter_map(|token| token.strip_prefix('@')) {
            let token = token.trim_matches(|c| c == '"' || c == '\'');
            for suffix in ["win_args.txt", "unix_args.txt"] {
                if let Some(stem) = token.strip_suffix(suffix) {
                    let wanted = format!("{stem}{mine}");
                    if exists(&wanted) {
                        return Some(wanted);
                    }
                }
            }
        }
    }
    let mut found: Vec<(Vec<u64>, String)> = Vec::new();
    for base in ["libraries/net/neoforged/neoforge", "libraries/net/neoforged/forge", "libraries/net/minecraftforge/forge"] {
        let Ok(entries) = fs::read_dir(folder.join(base)) else {
            continue;
        };
        for entry in entries.flatten() {
            let version = entry.file_name().to_string_lossy().to_string();
            let relative = format!("{base}/{version}/{mine}");
            if exists(&relative) {
                found.push((version_key(&version), relative));
            }
        }
    }
    found.sort();
    found.pop().map(|(_, path)| path)
}

fn version_key(version: &str) -> Vec<u64> {
    version.split(|c: char| !c.is_ascii_digit()).filter(|part| !part.is_empty()).map(|part| part.parse().unwrap_or(0)).collect()
}

fn script_args_file(folder: &Path) -> Result<String, String> {
    installed_args_file(folder).ok_or_else(|| {
        "The args file (libraries/…/win_args.txt) for this installed server could not be found. The server folder may have moved or installation did not finish.".into()
    })
}

fn update_script_memory(path: &Path, memory_mib: u32, min_memory_mib: u32, jvm_args: &str, previous_jvm_args: &str) -> Result<(), String> {
    let previous_arguments = previous_jvm_args.split_whitespace().collect::<HashSet<_>>();
    let current = fs::read_to_string(path).unwrap_or_default();
    let mut lines = current
        .lines()
        .filter(|line| {
            let value = line.trim();
            !value.starts_with("-Xms") && !value.starts_with("-Xmx") && !previous_arguments.contains(value)
        })
        .map(str::to_owned)
        .collect::<Vec<_>>();
    lines.push(format!("-Xms{}M", sane_min_memory(min_memory_mib, memory_mib)));
    lines.push(format!("-Xmx{memory_mib}M"));
    for argument in server::launch::jvm_arguments(jvm_args)? {
        if !lines.contains(&argument) {
            lines.push(argument);
        }
    }
    fs::write(path, format!("{}\n", lines.join("\n"))).map_err(|error| format!("Could not save the memory settings: {error}"))
}

fn ensure_port_available(port: u16) -> Result<(), String> {
    TcpListener::bind(("0.0.0.0", port)).map(drop).map_err(|_| format!("Port {port} is already in use by another program or server. Change Connection port under Server settings → General, or stop that server first."))
}

fn level_name_of(instance: &ServerInstance) -> String {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::level_name(Path::new(&instance.path));
    }
    fs::read_to_string(Path::new(&instance.path).join("server.properties"))
        .ok()
        .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
        .unwrap_or_else(|| "world".into())
}

fn port_from_properties(instance: &ServerInstance) -> u16 {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::port(Path::new(&instance.path)).unwrap_or(instance.port);
    }
    if instance.core == "Velocity" {
        let config = Path::new(&instance.path).join("velocity.toml");
        if let Some(port) = fs::read_to_string(config).ok().and_then(|text| {
            text.lines()
                .find_map(|line| line.trim().strip_prefix("bind ="))
                .and_then(|value| value.trim().trim_matches('"').rsplit_once(':').and_then(|(_, port)| port.parse::<u16>().ok()))
        }) {
            return port;
        }
    }
    if instance.core == "BungeeCord" {
        let config = Path::new(&instance.path).join("config.yml");
        if let Some(port) = fs::read_to_string(config).ok().and_then(|text| {
            text.lines()
                .find_map(|line| line.trim().strip_prefix("host:"))
                .and_then(|value| value.trim().trim_matches('"').rsplit_once(':').and_then(|(_, port)| port.parse::<u16>().ok()))
        }) {
            return port;
        }
    }
    let properties = Path::new(&instance.path).join("server.properties");
    fs::read_to_string(properties)
        .ok()
        .and_then(|text| {
            text.lines().find_map(|line| {
                let (key, value) = line.trim().split_once('=')?;
                (key.trim() == "server-port").then(|| value.trim().parse::<u16>().ok()).flatten()
            })
        })
        .unwrap_or(instance.port)
}

fn replace_config_line(text: &str, key: &str, replacement: &str) -> String {
    let mut replaced = false;
    let mut lines = text
        .lines()
        .map(|line| {
            let trimmed = line.trim_start();
            if !replaced && (trimmed.starts_with(&format!("{key} =")) || trimmed.starts_with(&format!("{key}:"))) {
                replaced = true;
                replacement.to_string()
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>();
    if !replaced {
        lines.push(replacement.to_string());
    }
    format!("{}\n", lines.join("\n"))
}

fn needs_args_file(instance: &ServerInstance) -> bool {
    let root = Path::new(&instance.path);
    let has_jar = instance.server_jar.as_ref().map(|jar| root.join(jar).is_file()).unwrap_or(false) || find_jar(root).is_some();
    (!has_jar || matches!(instance.core.as_str(), "Forge" | "NeoForge")) && installed_args_file(root).is_some()
}

fn detect_launch_mode(_core: &str, folder: &Path) -> String {
    if installed_args_file(folder).is_some() {
        "script".into()
    } else {
        default_launch_mode()
    }
}

fn remote_still_starting(state: &AppState, id: &str) -> bool {
    state.remote_starting.lock().expect("remote state poisoned").get(id).is_some_and(|since| since.elapsed() < Duration::from_secs(600))
}

fn instance_view(instance: ServerInstance, state: &AppState) -> InstanceView {
    if !instance.panel_host.is_empty() {
        let live = state.panel_live.lock().expect("panel state poisoned").get(&instance.id).cloned();
        let checking = live.is_none() && !state.panel_checked.lock().expect("panel state poisoned").contains(&instance.id);
        let unreachable = live.is_none() && state.panel_unreachable.lock().expect("panel state poisoned").contains(&instance.id);
        let now = live.as_ref().map(|one| one.stats.state.as_str()).unwrap_or("offline");
        let status = match now {
            "running" | "starting" => "running",
            "stopping" => "stopping",
            _ => "stopped",
        };
        return InstanceView {
            uptime_seconds: live.as_ref().filter(|one| one.stats.uptime_ms > 0.0).map(|one| (one.stats.uptime_ms / 1000.0) as u64),
            crash_reason: None,
            ready: now == "running",
            checking,
            unreachable,
            missing: false,
            status: status.into(),
            instance,
        };
    }
    if !instance.remote_host.is_empty() {
        let live = state.remote_running.lock().expect("remote state poisoned").get(&instance.id).cloned();
        let starting = remote_still_starting(state, &instance.id);
        let unreachable = live.is_none() && state.remote_unreachable.lock().expect("remote state poisoned").contains(&instance.remote_host);
        let checking = live.is_none() && !state.remote_checked.lock().expect("remote state poisoned").contains(&instance.remote_host);
        return InstanceView {
            instance,
            status: if live.is_some() { "running".into() } else { "stopped".into() },
            uptime_seconds: None,
            crash_reason: live.as_ref().and_then(|one| {
                if one.ours {
                    None
                } else if one.session.is_empty() {
                    Some(format!("Running outside the app (pid {}) · console can't attach", one.pid))
                } else {
                    Some(format!("Running outside the app · took over session {}", one.session))
                }
            }),
            ready: live.is_some() && !starting,
            checking,
            unreachable,
            missing: false,
        };
    }
    let process_map = state.processes.lock().expect("process state poisoned");
    if let Some(process) = process_map.get(&instance.id) {
        let uptime = process.started_at.elapsed().ok().map(|duration| duration.as_secs());
        let status = if process.stop_requested_at.is_some() { "stopping" } else { "running" };
        return InstanceView {
            instance,
            status: status.into(),
            uptime_seconds: uptime,
            crash_reason: None,
            ready: process.ready,
            checking: false,
            unreachable: false,
            missing: false,
        };
    }
    drop(process_map);
    let missing = !Path::new(&instance.path).is_dir();
    let crashed = state.crashed.lock().expect("crash state poisoned").get(&instance.id).cloned();
    if let Some(reason) = crashed {
        return InstanceView {
            instance,
            status: "crashed".into(),
            uptime_seconds: None,
            crash_reason: Some(reason),
            ready: false,
            checking: false,
            unreachable: false,
            missing,
        };
    }
    InstanceView {
        instance,
        status: "stopped".into(),
        uptime_seconds: None,
        crash_reason: None,
        ready: false,
        checking: false,
        unreachable: false,
        missing,
    }
}

fn resniff_unknown_cores(instances: &mut [ServerInstance]) -> bool {
    let mut changed = false;
    for instance in instances
        .iter_mut()
        .filter(|instance| instance.core == server::sniff::UNKNOWN && instance.remote_host.is_empty() && instance.panel_host.is_empty())
    {
        let folder = Path::new(&instance.path);
        let pumpkin = folder.join(server::cores::PUMPKIN_EXE);
        let jar =
            instance.server_jar.clone().map(PathBuf::from).or_else(|| if pumpkin.is_file() { Some(pumpkin) } else { find_jar(folder) });
        let found = server::sniff::sniff(folder, jar.as_deref());
        if found.core == server::sniff::UNKNOWN {
            continue;
        }
        instance.core = found.core;
        if instance.version == "Needs review" {
            if let Some(version) = found.version {
                instance.version = version;
            }
        }
        changed = true;
    }
    changed
}

fn archive_root_prefix(names: &[String]) -> Option<String> {
    let markers = ["server.properties", "server.jar", "eula.txt", "run.bat", "velocity.toml", "bungeecord.jar"];
    let is_marker = |name: &str| markers.iter().any(|marker| name.eq_ignore_ascii_case(marker));
    if names.iter().any(|name| is_marker(name)) {
        return None;
    }
    names.iter().find_map(|name| {
        let (prefix, rest) = name.split_once('/')?;
        is_marker(rest).then(|| format!("{prefix}/"))
    })
}

fn chosen_root(into: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(picked) = into.map(str::trim).filter(|one| !one.is_empty()) else {
        return Ok(None);
    };
    let path = PathBuf::from(picked);
    if !path.is_dir() {
        return Err("The folder to extract into was not found.".into());
    }
    path.canonicalize().map(plain_path).map(Some).map_err(|error| format!("Could not verify the folder to extract into: {error}"))
}

fn count_files(folder: &Path) -> usize {
    fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| {
                    let path = entry.path();
                    if path.is_dir() {
                        if path.file_name().is_some_and(|name| name == ".monolab-backups") {
                            0
                        } else {
                            count_files(&path)
                        }
                    } else {
                        1
                    }
                })
                .sum()
        })
        .unwrap_or(0)
}

fn copy_instance_folder(source: &Path, destination: &Path, tick: &mut dyn FnMut()) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        let target = destination.join(entry.file_name());
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name == ".monolab-backups") {
                continue;
            }
            copy_instance_folder(&path, &target, tick)?;
        } else if path.is_file() {
            fs::copy(&path, &target).map_err(|error| format!("Could not duplicate the server files: {error}"))?;
            tick();
        }
    }
    Ok(())
}

fn new_server_port(instances: &[ServerInstance], from: u16) -> u16 {
    let mut port = from;
    while port < u16::MAX
        && (instances.iter().any(|instance| !is_far(instance) && instance.port == port) || TcpListener::bind(("0.0.0.0", port)).is_err())
    {
        port += 1;
    }
    port
}

fn next_free_port(instances: &[ServerInstance], from: u16) -> u16 {
    let mut port = from.saturating_add(1).max(1024);
    while instances.iter().any(|instance| instance.port == port) {
        port = port.saturating_add(1);
    }
    port
}

fn check_script_name(name: &str, remote: bool) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Pick a start file.".into());
    }
    if name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err("The start file must be a single file name at the top of the server folder.".into());
    }
    if name.chars().any(|letter| "&|<>^%\"'$`;\n\r\0*?".contains(letter)) {
        return Err("The start file name has characters that can't be used.".into());
    }
    let lower = name.to_ascii_lowercase();
    let fits = if remote { lower.ends_with(".sh") } else { lower.ends_with(".bat") || lower.ends_with(".cmd") };
    if !fits {
        return Err(if remote {
            "SSH servers can start from a .sh file.".into()
        } else {
            "Local servers can start from a .bat or .cmd file.".into()
        });
    }
    Ok(name.to_string())
}

async fn script_digest(app: &AppHandle, instance: &ServerInstance, name: &str) -> Result<String, String> {
    if instance.remote_host.is_empty() {
        let bytes = std::fs::read(Path::new(&instance.path).join(name))
            .map_err(|_| format!("Start file {name} was not found in the server folder."))?;
        return Ok(format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&bytes)));
    }
    let conn = remote::connect(app, &instance.remote_host).await?;
    let path = format!("{}/{}", instance.path.trim_end_matches('/'), name);
    let out = conn.run(&format!("sha256sum -- {}", remote::quote(&path))).await?;
    let digest = out.stdout.split_whitespace().next().unwrap_or("").to_string();
    if digest.len() != 64 {
        return Err(format!("Start file {name} was not found in the server folder on the SSH server."));
    }
    Ok(digest)
}

async fn approve_script(app: &AppHandle, instance: &ServerInstance, trusted: bool) -> Result<String, String> {
    let name = check_script_name(&instance.start_script, !instance.remote_host.is_empty())?;
    let digest = script_digest(app, instance, &name).await?;
    if digest == instance.start_script_hash {
        return Ok(name);
    }
    if !trusted {
        return Err(format!(
            "Start file {name} changed since it was last started in the app. For safety, start it once from the app on this computer."
        ));
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    if let Some(found) = instances.iter_mut().find(|one| one.id == instance.id) {
        found.start_script_hash = digest;
        save_instances(app, &instances)?;
    }
    record_audit(app, &instance.id, "Server", "Check start file", &name);
    Ok(name)
}

fn watch_script_shell(pid: u32) {
    thread::spawn(move || {
        let root = Pid::from_u32(pid);
        let mut system = System::new();
        let mut seen_java = false;
        let mut gone_for = 0;
        loop {
            thread::sleep(Duration::from_secs(1));
            system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            if system.process(root).is_none() {
                return;
            }
            let has_java = system.processes().values().any(|process| {
                let name = process.name().to_string_lossy().to_ascii_lowercase();
                if !name.starts_with("java") {
                    return false;
                }
                let mut current = process.parent();
                for _ in 0..16 {
                    match current {
                        Some(parent) if parent == root => return true,
                        Some(parent) => current = system.process(parent).and_then(|one| one.parent()),
                        None => return false,
                    }
                }
                false
            });
            if has_java {
                seen_java = true;
                gone_for = 0;
            } else if seen_java {
                gone_for += 1;
                if gone_for >= 2 {
                    kill_process_tree(pid);
                    return;
                }
            }
        }
    });
}

fn remote_java_allowed(app: &AppHandle, input: &LaunchSettingsInput) -> Result<(), String> {
    let java = input.java_path.trim();
    if java.is_empty() || java == "java" {
        return Ok(());
    }
    let instance = instance_by_id(app, &input.id)?;
    if instance.java_path.trim() == java {
        return Ok(());
    }
    if !instance.remote_host.is_empty() {
        return Err("The Java path of an SSH server can only be changed on the host PC.".into());
    }
    let same = |one: &str| plain_path(PathBuf::from(one)) == plain_path(PathBuf::from(java));
    if server::java::scan_installed_javas(app).iter().any(|one| same(&one.path)) {
        return Ok(());
    }
    Err("Pick one of the Java versions found on the host PC. Other paths can only be set on the host PC.".into())
}

fn watch_process(
    app: AppHandle,
    state: Arc<Mutex<HashMap<String, ManagedProcess>>>,
    crashed: Arc<Mutex<HashMap<String, String>>>,
    server_id: String,
) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let mut processes = state.lock().expect("process state poisoned");
        let Some(process) = processes.get_mut(&server_id) else {
            return;
        };
        match process.child.try_wait() {
            Ok(Some(exit)) => {
                let stop_requested = process.stop_requested_at.is_some();
                let crashed_now = !stop_requested || (process.stop_from_log && process.crash_seen);
                let ran = ran_minutes(process);
                processes.remove(&server_id);
                if crashed_now {
                    crashed.lock().expect("crash state poisoned").insert(server_id.clone(), format!("exit code {:?}", exit.code()));
                    let _ = announce(&app, &server_id, "Crash", "The server process crashed.");
                    note_run(
                        &app,
                        &server_id,
                        "crash",
                        &format!("exit code {} · ran {} min", exit.code().map_or("?".into(), |code| code.to_string()), ran),
                    );
                } else {
                    note_run(&app, &server_id, "stop", &format!("Ran {} min", ran));
                    crashed.lock().expect("crash state poisoned").remove(&server_id);
                }
                drop(processes);
                let done = serde_json::json!({ "serverId": server_id, "status": if crashed_now { "crashed" } else { "stopped" } });
                monolink::team::report(
                    &app,
                    &server_id,
                    if crashed_now { "server_crashed" } else { "server_stopped" },
                    serde_json::json!({}),
                );
                remember_for_web(&app, "server-status", &done);
                let _ = app.emit("server-status", done);
                if crashed_now {
                    restart_after_crash(&app, &server_id);
                }
                return;
            }
            Err(error) => {
                processes.remove(&server_id);
                crashed.lock().expect("crash state poisoned").insert(server_id.clone(), error.to_string());
                drop(processes);
                let _ = announce(&app, &server_id, "Crash", "Could not check the server process.");
                note_run(&app, &server_id, "crash", &error.to_string());
                let _ = app.emit("server-status", serde_json::json!({ "serverId": server_id, "status": "crashed" }));
                restart_after_crash(&app, &server_id);
                return;
            }
            Ok(None) => {}
        }
    });
}

fn publish_log(app: &AppHandle, logs: &Arc<Mutex<HashMap<String, Vec<ServerLogEvent>>>>, mut event: ServerLogEvent) {
    event.noise = server::doctor::harmless(&event.line.to_ascii_lowercase());
    if is_ready_line(&event.line) {
        mark_ready(app, &event.server_id);
    }
    if is_stop_line(&event.line) {
        mark_stop_intended(app, &event.server_id);
    }
    if is_crash_line(&event.line) {
        mark_crash_seen(app, &event.server_id);
    }
    pumpkin_permission_watch(app, &event);
    if event.stream != "input" {
        if let Some(seen) = server::logs::classify(&event.line).filter(|one| one.kind == "Join" || one.kind == "Leave") {
            let _ =
                app.emit("player-presence", serde_json::json!({ "serverId": event.server_id, "kind": seen.kind, "player": seen.player }));
            let name = instance_by_id(app, &event.server_id).map(|one| one.name).unwrap_or_default();
            let (what, said) = if seen.kind == "Join" { ("join", "joined the server.") } else { ("leave", "left the server.") };
            app::webhook::send(app, &event.server_id, &name, what, &format!("{} {said}", seen.player));
        }
    }
    if let Some(progress) = world::chunky::read_line(&event.line, unix_now()) {
        app.state::<AppState>().chunky.lock().expect("chunky state poisoned").insert(event.server_id.clone(), progress);
    }
    if let Some(url) = server::spark::report_url(&event.line) {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0);
        app.state::<AppState>()
            .spark_reports
            .lock()
            .expect("spark state poisoned")
            .insert(event.server_id.clone(), server::spark::SparkReport { url, at });
    }
    if let Some(snapshot) = parse_tps_line(&event.line) {
        let state = app.state::<AppState>();
        let mut snapshots = state.tps.lock().expect("tps state poisoned");
        let current = snapshots.get(&event.server_id).cloned();
        snapshots.insert(
            event.server_id.clone(),
            TpsSnapshot {
                tps: snapshot.tps.or(current.as_ref().and_then(|value| value.tps)),
                mspt: snapshot.mspt.or(current.as_ref().and_then(|value| value.mspt)),
                updated_at: snapshot.updated_at,
                heap_mib: current.and_then(|value| value.heap_mib),
            },
        );
    }
    {
        let mut stored = logs.lock().expect("log state poisoned");
        let entries = stored.entry(event.server_id.clone()).or_default();
        entries.push(event.clone());
        let limit = read_app_settings(app).console_line_limit as usize;
        if entries.len() > limit {
            entries.drain(..entries.len() - limit);
        }
    }
    app.state::<app::logbatch::Batcher<ServerLogEvent>>().push(event);
}

fn log_message_body(line: &str) -> &str {
    line.rsplit_once("]: ").map(|(_, rest)| rest).unwrap_or(line).trim()
}

fn strip_color_codes(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut characters = text.chars();
    while let Some(character) = characters.next() {
        if character == '§' {
            characters.next();
        } else {
            result.push(character);
        }
    }
    result
}

fn first_number(text: &str) -> Option<f32> {
    text.split(|value: char| !value.is_ascii_digit() && value != '.')
        .filter(|part| !part.is_empty())
        .find_map(|part| part.trim_matches('.').parse::<f32>().ok())
}

fn is_ready_line(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    (low.contains("done (") && low.contains("s)!")) || low.contains("started server;")
}

fn is_stop_command(line: &str) -> bool {
    let word = line.trim().trim_start_matches('/').split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    matches!(word.as_str(), "stop" | "end" | "shutdown")
}

fn is_stop_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("stopping the server") || lower.contains("issued server command: /stop") || lower.contains("shutting down the proxy")
}

fn mark_stop_intended(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.lock().expect("process state poisoned");
    match processes.get_mut(server_id) {
        Some(process) => {
            if process.stop_requested_at.is_none() {
                process.stop_requested_at = Some(SystemTime::now());
                process.stop_from_log = true;
            }
        }
        None => server::runlog::heard_stop(server_id),
    }
}

fn is_crash_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "---- minecraft crash report ----",
        "crash report has been saved to",
        "crash report saved to",
        "encountered an unexpected exception",
        "exception in server tick loop",
        "the server has stopped responding",
        "considering it to be crashed",
        "java.lang.outofmemoryerror",
    ]
    .iter()
    .any(|mark| lower.contains(mark))
}

fn mark_crash_seen(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.lock().expect("process state poisoned");
    match processes.get_mut(server_id) {
        Some(process) => process.crash_seen = true,
        None => server::runlog::heard_crash(server_id),
    }
}

fn mark_ready(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.lock().expect("process state poisoned");
    let Some(process) = processes.get_mut(server_id) else {
        server::runlog::started(server_id);
        return;
    };
    if process.ready {
        return;
    }
    process.ready = true;
    if !process.stop_when_ready {
        return;
    }
    process.stop_when_ready = false;
    let _ = process.send_stop();
}

#[cfg(test)]
mod crash_restart_tests {
    use super::*;

    #[test]
    fn tells_a_stop_from_a_crash() {
        assert!(is_stop_line("[12:00:01] [Server thread/INFO]: Stopping the server"));
        assert!(is_stop_line("[12:00:01 INFO]: [Steve: Stopping the server...]"));
        assert!(is_stop_line("[12:00:01 INFO]: Steve issued server command: /stop"));
        assert!(is_stop_line("[12:00:01 INFO]: Shutting down the proxy..."));
        assert!(!is_stop_line("[12:00:01] [Server thread/INFO]: Stopping server"));
        assert!(!is_stop_line("[12:00:01] [Server Watchdog/ERROR]: The server has stopped responding!"));
        assert!(is_stop_command("stop"));
        assert!(is_stop_command(" /stop "));
        assert!(is_stop_command("end"));
        assert!(!is_stop_command("stopsound @a"));
        assert!(!is_stop_command("say stop it"));
    }

    #[test]
    fn sees_a_crash_even_when_a_stop_follows() {
        assert!(is_crash_line("[12:00:01] [Server thread/ERROR]: Encountered an unexpected exception"));
        assert!(is_crash_line(
            "[12:00:01] [Server thread/ERROR]: This crash report has been saved to: C:\\server\\crash-reports\\crash.txt"
        ));
        assert!(is_crash_line("[12:00:01] [Server Watchdog/FATAL]: Considering it to be crashed, server will forcibly shutdown."));
        assert!(is_crash_line("java.lang.OutOfMemoryError: Java heap space"));
        assert!(!is_crash_line("[12:00:01] [Server thread/INFO]: Stopping the server"));
        assert!(!is_crash_line("[12:00:01] [Server thread/WARN]: Can't keep up! Is the server overloaded?"));
    }
}

fn parse_tps_line(line: &str) -> Option<TpsSnapshot> {
    let body = strip_color_codes(log_message_body(line));
    let body = body.trim();
    let normalized = body.to_ascii_lowercase();
    if normalized.starts_with("tps from last") {
        let values = body.rsplit_once(':')?.1;
        return Some(TpsSnapshot {
            tps: first_number(values).map(|value| value.min(20.0)),
            mspt: None,
            updated_at: unix_now(),
            heap_mib: None,
        });
    }
    if body.contains('/') && body.chars().all(|character| character.is_ascii_digit() || " ./,*-◴".contains(character)) {
        return Some(TpsSnapshot { tps: None, mspt: first_number(body), updated_at: unix_now(), heap_mib: None });
    }
    None
}

fn restart_after_crash(app: &AppHandle, server_id: &str) {
    static RECENT: Mutex<Option<HashMap<String, Vec<SystemTime>>>> = Mutex::new(None);
    const WINDOW: Duration = Duration::from_secs(600);
    const MOST: usize = 3;
    fn wanted(app: &AppHandle, id: &str) -> Option<ServerInstance> {
        load_instances(app)
            .ok()
            .and_then(|all| all.into_iter().find(|one| one.id == id))
            .filter(|one| one.crash_restart && one.remote_host.is_empty() && one.panel_host.is_empty())
    }
    if wanted(app, server_id).is_none() {
        return;
    }
    let tries = {
        let mut guard = RECENT.lock().expect("restart state poisoned");
        let map = guard.get_or_insert_with(HashMap::new);
        let list = map.entry(server_id.to_string()).or_default();
        let now = SystemTime::now();
        list.retain(|at| now.duration_since(*at).map(|gap| gap < WINDOW).unwrap_or(false));
        if list.len() >= MOST {
            None
        } else {
            list.push(now);
            Some(list.len())
        }
    };
    let Some(tries) = tries else {
        let _ = announce(app, server_id, "Crash", "Auto-restart stopped after three crashes within 10 minutes. Please check the logs.");
        record_audit(app, server_id, "Server", "Auto-restart stopped", "Crashed three times within 10 minutes.");
        return;
    };
    let app = app.clone();
    let id = server_id.to_string();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(5));
        let Some(instance) = wanted(&app, &id) else {
            return;
        };
        let state = app.state::<AppState>();
        let approved = if instance.start_script.trim().is_empty() {
            Ok(String::new())
        } else {
            tauri::async_runtime::block_on(approve_script(&app, &instance, false))
        };
        match approved.and_then(|_| start_instance_inner(app.clone(), &state, id.clone())) {
            Ok(()) => {
                let note = format!("Restarted after a crash ({tries}/{MOST}).");
                let _ = announce(&app, &id, "Crash", &note);
                record_audit(&app, &id, "Server", "Auto-restart after crash", &note);
                note_run(&app, &id, "restart", &note);
            }
            Err(reason) if reason.contains("already running") => {}
            Err(reason) => {
                let _ = announce(&app, &id, "Crash", &format!("Auto-restart failed: {reason}"));
                record_audit(&app, &id, "Server", "Auto-restart failed", &reason);
            }
        }
    });
}

fn start_marked_servers(app: &AppHandle) {
    let Ok(instances) = load_instances(app) else {
        return;
    };
    let marked: Vec<ServerInstance> = instances
        .into_iter()
        .filter(|instance| instance.start_with_app && instance.remote_host.is_empty() && instance.panel_host.is_empty())
        .collect();
    if marked.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    for instance in marked {
        let approved = if instance.start_script.trim().is_empty() {
            Ok(String::new())
        } else {
            tauri::async_runtime::block_on(approve_script(app, &instance, false))
        };
        if let Err(reason) = approved.and_then(|_| start_instance_inner(app.clone(), &state, instance.id.clone())) {
            record_audit(app, &instance.id, "Server", "Start with app failed", &reason);
        }
        thread::sleep(Duration::from_secs(3));
    }
}

fn ensure_folder_present(instance: &ServerInstance) -> Result<(), String> {
    if Path::new(&instance.path).is_dir() {
        return Ok(());
    }
    let path = &instance.path;
    Err(format!(
        "The server folder {path} is missing. It may have been moved, renamed or deleted, or its drive is unplugged. Put it back, or remove the server from the list."
    ))
}

fn start_instance_inner(app: AppHandle, state: &AppState, id: String) -> Result<(), String> {
    if state.processes.lock().expect("process state poisoned").contains_key(&id) {
        return Err("This server is already running.".into());
    }
    state.crashed.lock().expect("crash state poisoned").remove(&id);
    state.logs.lock().expect("log state poisoned").remove(&id);
    let instance = load_instances(&app)?.into_iter().find(|instance| instance.id == id).ok_or("Server not found.")?;
    ensure_folder_present(&instance)?;
    ensure_port_available(port_from_properties(&instance))?;
    apply_pending_addons(&app, &instance);
    if addons::pumpkin::is_pumpkin(&instance.core) && instance.version == addons::forks::PUMPKIN_FORK {
        app::updates::before_pumpkin_start(&app, Path::new(&instance.path), instance.server_jar.as_deref());
    }
    if addons::pumpkin::is_pumpkin(&instance.core)
        && server::events::installed_addon(Path::new(&instance.path), server::events::AddonKind::Pumpkin).is_some()
    {
        if let Err(error) = server::events::write_timezone(Path::new(&instance.path)) {
            eprintln!("[pumpkin] timezone.json: {error}");
        }
    }
    let custom = instance.custom_command.trim();
    let script = instance.start_script.trim();
    let mut command = if !script.is_empty() {
        let name = check_script_name(script, false)?;
        if !Path::new(&instance.path).join(&name).is_file() {
            return Err(format!("Start file {name} was not found in the server folder."));
        }
        let mut command = hidden_command("cmd");
        command.current_dir(&instance.path).arg("/c").arg(format!(".\\{name}"));
        command
    } else if !custom.is_empty() && instance.core != "Pumpkin" {
        let (program, rest) = server::launch::custom_command(custom)?;
        let java = if program == "java" { PathBuf::from("java") } else { PathBuf::from(&program) };
        if program != "java" {
            server::launch::verify_java(&java, server::java::ask_java_major)?;
        }
        let mut command = hidden_command(&java);
        command.current_dir(&instance.path);
        if !rest.iter().any(|token| token.starts_with("-Dstdout.encoding")) {
            command.arg("-Dstdout.encoding=UTF-8").arg("-Dstderr.encoding=UTF-8");
        }
        command.args(CONSOLE_FLAGS);
        command.args(rest);
        command
    } else if instance.core == "Pumpkin" {
        let exe = instance
            .server_jar
            .clone()
            .map(PathBuf::from)
            .filter(|path| path.is_file())
            .or_else(|| {
                let guess = Path::new(&instance.path).join(server::cores::PUMPKIN_EXE);
                guess.is_file().then_some(guess)
            })
            .ok_or("The Pumpkin executable is missing. Recreate the server or put the file in the server folder.")?;
        let mut command = hidden_command(exe);
        command.current_dir(&instance.path);
        command
    } else if instance.launch_mode == "script" || needs_args_file(&instance) {
        update_script_memory(
            &Path::new(&instance.path).join("user_jvm_args.txt"),
            instance.max_memory_mib,
            instance.min_memory_mib,
            &instance.jvm_args,
            "",
        )?;
        let args_file = script_args_file(Path::new(&instance.path))?;
        let java = resolve_java_runtime(&app, &instance.core, &instance.version, &instance.java_path)?;
        let mut command = hidden_command(java);
        command
            .current_dir(&instance.path)
            .arg("-Dstdout.encoding=UTF-8")
            .arg("-Dstderr.encoding=UTF-8")
            .args(CONSOLE_FLAGS)
            .arg("@user_jvm_args.txt")
            .arg(format!("@{args_file}"))
            .arg("nogui");
        command
    } else {
        let jar = instance
            .server_jar
            .clone()
            .map(PathBuf::from)
            .or_else(|| find_jar(Path::new(&instance.path)))
            .ok_or("No .jar to run. Put a jar in the server folder and try again.")?;
        if !jar.is_file() {
            return Err("The registered server jar was not found.".into());
        }
        let java = resolve_java_runtime(&app, &instance.core, &instance.version, &instance.java_path)?;
        let mut command = hidden_command(java);
        command
            .current_dir(&instance.path)
            .arg(format!("-Xms{}M", sane_min_memory(instance.min_memory_mib, instance.max_memory_mib)))
            .arg(format!("-Xmx{}M", instance.max_memory_mib))
            .arg("-Dstdout.encoding=UTF-8")
            .arg("-Dstderr.encoding=UTF-8")
            .args(CONSOLE_FLAGS);
        if instance.jvm_args.trim().is_empty() {
            command.arg("-XX:+UseG1GC");
        }
        for argument in server::launch::jvm_arguments(&instance.jvm_args)? {
            command.arg(argument);
        }
        command.arg("-jar").arg(&jar);
        if !server::kinds::is_proxy(&instance.core) {
            command.arg("nogui");
        }
        command
    };
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.stdin(Stdio::piped()).spawn().map_err(|error| format!("Could not start the server: {error}"))?;
    app::child_job::bind(&child);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let server_id = instance.id.clone();
    if let Some(output) = stdout {
        let handle = app.clone();
        let event_id = server_id.clone();
        let logs = state.logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                publish_log(
                    &handle,
                    &logs,
                    ServerLogEvent {
                        server_id: event_id.clone(),
                        line: strip_ansi(&line),
                        stream: "stdout".into(),
                        noise: false,
                        ansi: if line.contains('\u{1b}') { line.clone() } else { String::new() },
                        by: String::new(),
                    },
                );
            }
        });
    }
    if let Some(output) = stderr {
        let handle = app.clone();
        let event_id = server_id.clone();
        let logs = state.logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                publish_log(
                    &handle,
                    &logs,
                    ServerLogEvent {
                        server_id: event_id.clone(),
                        line: strip_ansi(&line),
                        stream: "stderr".into(),
                        noise: false,
                        ansi: if line.contains('\u{1b}') { line.clone() } else { String::new() },
                        by: String::new(),
                    },
                );
            }
        });
    }
    let pid = child.id();
    if !instance.start_script.trim().is_empty() {
        watch_script_shell(pid);
    }
    state.processes.lock().expect("process state poisoned").insert(
        instance.id.clone(),
        ManagedProcess {
            child,
            pid,
            started_at: SystemTime::now(),
            stop_requested_at: None,
            ready: false,
            stop_when_ready: false,
            stop_from_log: false,
            crash_seen: false,
        },
    );
    let _ = app.emit("server-status", serde_json::json!({ "serverId": instance.id, "status": "running" }));
    remember_for_web(&app, "server-status", &serde_json::json!({ "serverId": instance.id, "status": "running" }));
    monolink::team::report(&app, &instance.id, "server_started", serde_json::json!({}));
    record_audit(&app, &instance.id, "Server", "Server start", "Server process started.");
    mark_last_run(&app, &instance.id);
    note_run(&app, &server_id, "start", "");
    watch_process(app, state.processes.clone(), state.crashed.clone(), server_id);
    Ok(())
}

async fn restart_instance_as(app: AppHandle, state: &AppState, id: String, trusted: bool) -> Result<(), String> {
    if panel_power(&app, state, &id, "restart").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        return restart_remote(&app, state, &instance, trusted).await;
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.start_script.trim().is_empty() {
        approve_script(&app, &instance, trusted).await?;
    }
    request_stop(&app, state, &id)?;
    let waited = std::time::Instant::now();
    loop {
        {
            let processes = state.processes.lock().expect("process state poisoned");
            if !processes.contains_key(&id) {
                break;
            }
        }
        if waited.elapsed() > Duration::from_secs(180) {
            return Err("Timed out waiting for the stop. Try End task.".into());
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    record_audit(&app, &id, "Server", "Restart", "Stops, then starts again.");
    start_instance_inner(app, state, id)?;
    Ok(())
}

async fn restart_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance, trusted: bool) -> Result<(), String> {
    if !instance.start_script.trim().is_empty() {
        approve_script(app, instance, trusted).await?;
    }
    let id = instance.id.clone();
    let host = instance.remote_host.clone();
    let live = state.remote_running.lock().expect("remote state poisoned").get(&id).cloned();
    if let Some(live) = live {
        if live.session.is_empty() {
            return Err(format!(
                "This server wasn't started by the app (pid {}), so the console can't attach. Stop it on Ubuntu, then press Start.",
                live.pid
            ));
        }
        remote::send_line(app, &host, &id, "stop", Some(live.session.clone())).await?;
        server::runlog::asked_to_stop(&id);
        record_audit(app, &id, "Server", "Restart via SSH", "Stops, then starts again.");
        let _ = app.emit("server-status", serde_json::json!({ "serverId": id, "status": "stopping" }));
        let waited = std::time::Instant::now();
        let who = [(id.clone(), instance.path.clone())];
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if let Ok(seen) = remote::live_state_checked(app, &host, &who).await {
                if !seen.contains_key(&id) {
                    break;
                }
            }
            if waited.elapsed() > Duration::from_secs(180) {
                return Err("Timed out waiting for the stop. Try End task.".into());
            }
        }
        state.remote_running.lock().expect("remote state poisoned").remove(&id);
        state.remote_starting.lock().expect("remote state poisoned").remove(&id);
    }
    start_remote(app, state, instance, trusted).await
}

async fn start_instance_as(app: AppHandle, state: &AppState, id: String, trusted: bool) -> Result<(), String> {
    if panel_power(&app, state, &id, "start").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        return start_remote(&app, state, &instance, trusted).await;
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.start_script.trim().is_empty() {
        approve_script(&app, &instance, trusted).await?;
    }
    start_instance_inner(app, state, id)
}

async fn start_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance, trusted: bool) -> Result<(), String> {
    let id = instance.id.clone();
    let script_line = if instance.start_script.trim().is_empty() {
        String::new()
    } else {
        format!("bash ./{}", approve_script(app, instance, trusted).await?)
    };
    let native = addons::pumpkin::is_pumpkin(&instance.core) && instance.custom_command.trim().is_empty() && script_line.is_empty();
    let launch = if instance.custom_command.trim().is_empty() && script_line.is_empty() && !native {
        remote_jar(app, instance).await?
    } else {
        remote::Launch::default()
    };
    let line = if native {
        "chmod +x ./pumpkin 2>/dev/null; ./pumpkin".to_string()
    } else {
        remote::launch_line(
            if script_line.is_empty() { &instance.custom_command } else { &script_line },
            &instance.java_path,
            &launch,
            instance.min_memory_mib.max(1),
            instance.max_memory_mib.max(1),
            &instance.jvm_args,
        )?
    };
    let already = |live: &remote::Live| {
        if live.session.is_empty() {
            format!(
                "This server is already running (pid {}). It wasn't started by the app, so the console can't attach — stop it on that machine and try again.",
                live.pid
            )
        } else {
            format!("This server is already running (session {}).", live.session)
        }
    };
    let seen = state.remote_running.lock().expect("remote state poisoned").get(&id).cloned();
    if let Some(live) = seen {
        return Err(already(&live));
    }
    if let Ok(found) = remote::live_state_checked(app, &instance.remote_host, &[(id.clone(), instance.path.clone())]).await {
        if let Some(live) = found.get(&id) {
            return Err(already(live));
        }
    }
    apply_pending_remote(app, instance).await;
    remote::start(app, &instance.remote_host, &instance.path, &id, &line, instance.crash_restart).await?;
    state.remote_starting.lock().expect("remote state poisoned").insert(id.clone(), std::time::Instant::now());
    state
        .remote_running
        .lock()
        .expect("remote state poisoned")
        .insert(id.clone(), remote::Live { pid: 0, session: remote::Holder::session(&id), ours: true });
    state.remote_kick.notify_one();
    if let Err(error) = remote::confirm_started(app, &instance.remote_host, &id).await {
        state.remote_running.lock().expect("remote state poisoned").remove(&id);
        state.remote_starting.lock().expect("remote state poisoned").remove(&id);
        return Err(error);
    }
    record_audit(app, &id, "Server", "Start via SSH", &instance.path);
    Ok(())
}

fn session_of(state: &AppState, id: &str) -> Option<String> {
    state.remote_running.lock().expect("remote state poisoned").get(id).map(|live| live.session.clone()).filter(|name| !name.is_empty())
}

async fn remote_jar(app: &AppHandle, instance: &ServerInstance) -> Result<remote::Launch, String> {
    let wanted = instance.server_jar.clone().unwrap_or_default();
    let launch = remote::resolve_launch(app, &instance.remote_host, &instance.path, &wanted, &instance.core).await?;
    let jar = launch.jar.clone();
    if launch.args.is_empty() && jar != wanted {
        let _store = lock_instance_store();
        let mut list = load_instances(app)?;
        if let Some(mine) = list.iter_mut().find(|item| item.id == instance.id) {
            mine.server_jar = (!jar.is_empty()).then(|| jar.clone());
            save_instances(app, &list)?;
        }
    }
    Ok(launch)
}

fn remote_instance(app: &AppHandle, id: &str) -> Result<Option<ServerInstance>, String> {
    Ok(load_instances(app)?.into_iter().find(|one| one.id == id && !one.remote_host.is_empty()))
}

fn panel_instance(app: &AppHandle, id: &str) -> Result<Option<(ServerInstance, remote::panel::Api, remote::panel::Target)>, String> {
    let Some(instance) = load_instances(app)?.into_iter().find(|one| one.id == id && !one.panel_host.is_empty()) else {
        return Ok(None);
    };
    let api = remote::panel::api(app, &instance.panel_host)?;
    let target = remote::panel_live::target_of(&instance);
    Ok(Some((instance, api, target)))
}

fn only_local(app: &AppHandle, id: &str, what: &str) -> Result<(), String> {
    if panel_instance(app, id)?.is_some() {
        return Err(format!("{what} isn't available on panel servers yet."));
    }
    if remote_instance(app, id)?.is_none() {
        return Ok(());
    }
    Err(format!("{what} isn't available on SSH servers yet."))
}

fn panel_of(app: &AppHandle, instance: &ServerInstance) -> Result<(remote::panel::Api, remote::panel::Target), String> {
    Ok((remote::panel::api(app, &instance.panel_host)?, remote::panel_live::target_of(instance)))
}

fn is_far(instance: &ServerInstance) -> bool {
    !instance.remote_host.is_empty() || !instance.panel_host.is_empty()
}

async fn far_read(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<String, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.read_text(&target, relative).await;
    }
    remote::read_text(app, &instance.remote_host, &instance.path, relative).await
}

async fn far_read_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, limit: u64) -> Result<Vec<u8>, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.read_bytes(&target, relative, limit).await;
    }
    remote::read_bytes(app, &instance.remote_host, &instance.path, relative, limit).await
}

async fn far_write(app: &AppHandle, instance: &ServerInstance, relative: &str, text: &str) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.write_text(&target, relative, text).await;
    }
    remote::write_text(app, &instance.remote_host, &instance.path, relative, text).await
}

async fn far_list(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<Vec<remote::FileRow>, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.list(&target, relative).await;
    }
    remote::list_dir(app, &instance.remote_host, &instance.path, relative).await
}

async fn far_upload(app: &AppHandle, instance: &ServerInstance, relative: &str, bytes: &[u8], shown: &str) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        let (dir, name) = remote::panel::split_path(relative)?;
        tell_upload(app, shown, "uploading", 0, bytes.len() as u64);
        let sent = api.upload(&target, &dir, &name, bytes.to_vec()).await;
        tell_upload(app, shown, "done", 0, 0);
        return sent;
    }
    watched_upload(app, &instance.remote_host, &instance.path, relative, bytes, shown).await
}

async fn ensure_panel_stopped(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let now =
        remote::panel_live::state_now(app, instance).await.map_err(|error| format!("Could not confirm the server is stopped: {error}"))?;
    if now != "offline" {
        return Err("The server is running. Please stop it first.".into());
    }
    Ok(())
}

async fn panel_power(app: &AppHandle, state: &AppState, id: &str, signal: &str) -> Result<bool, String> {
    let Some((instance, api, target)) = panel_instance(app, id)? else { return Ok(false) };
    if signal == "start" {
        if let Ok(now) = remote::panel_live::state_now(app, &instance).await {
            if now != "offline" {
                return Err(format!("This server is already {}.", if now == "stopping" { "Stopping" } else { "Running" }));
            }
        }
    }
    api.power(&target, signal).await?;
    if signal == "stop" || signal == "kill" {
        server::runlog::asked_to_stop(id);
    }
    let what = match signal {
        "start" => "Start via panel",
        "stop" => "Stop via panel",
        "restart" => "Restart via panel",
        _ => "End task via panel",
    };
    record_audit(app, id, "Server", what, &instance.panel_server);
    remote::panel_live::ensure_console(app, &instance);
    state.panel_kick.notify_one();
    Ok(true)
}

async fn stop_instance_as(app: AppHandle, state: &AppState, id: String) -> Result<(), String> {
    if panel_power(&app, state, &id, "stop").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        remote::send_line(&app, &instance.remote_host, &id, "stop", session_of(state, &id)).await?;
        server::runlog::asked_to_stop(&id);
        record_audit(&app, &id, "Server", "Stop via SSH", "Sent stop to the console.");
        return Ok(());
    }
    request_stop(&app, state, &id)?;
    Ok(())
}

fn request_stop(app: &AppHandle, state: &AppState, id: &str) -> Result<bool, String> {
    let mut processes = state.processes.lock().expect("process state poisoned");
    let process = processes.get_mut(id).ok_or("The server is not running.")?;
    let deferred = !process.ready;
    if deferred {
        process.stop_when_ready = true;
    } else {
        process.send_stop()?;
    }
    process.stop_requested_at = Some(SystemTime::now());
    let _ = app.emit("server-status", serde_json::json!({ "serverId": id, "status": "stopping" }));
    record_audit(
        app,
        id,
        "Server",
        "Stop requested",
        if deferred { "Stop is queued until startup finishes." } else { "Sent stop to the console." },
    );
    Ok(deferred)
}

fn write_console(state: &AppState, id: &str, line: &str) -> Result<(), String> {
    let mut processes = state.processes.lock().expect("process state poisoned");
    let process = processes.get_mut(id).ok_or("The server is not running.")?;
    if is_stop_command(line) && process.stop_requested_at.is_none() {
        process.stop_requested_at = Some(SystemTime::now());
    }
    let line = server::launch::console_line(line)?;
    let stdin = process.child.stdin.as_mut().ok_or("Could not connect to the server console.")?;
    stdin.write_all(format!("{line}\n").as_bytes()).map_err(|error| format!("Could not send the command: {error}"))?;
    stdin.flush().map_err(|error| error.to_string())
}

async fn send_console_command_inner(app: &AppHandle, state: &State<'_, AppState>, id: &str, command: &str) -> Result<(), String> {
    let (app, state, id, command) = (app.clone(), state, id.to_string(), command.to_string());
    if let Some((_, api, target)) = panel_instance(&app, &id)? {
        api.command(&target, &server::launch::console_line(&command)?).await?;
        record_audit(&app, &id, "Console", "Command via panel", &command);
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        remote::send_line(&app, &instance.remote_host, &id, &server::launch::console_line(&command)?, session_of(state, &id)).await?;
        record_audit(&app, &id, "Console", "Send console command (SSH)", "Command contents are not stored in the audit log for security.");
        return Ok(());
    }
    write_console(state, &id, &command)?;
    record_audit(&app, &id, "Console", "Console command", "Command contents are not stored in the audit log for security.");
    Ok(())
}

fn instance_by_id(app: &AppHandle, id: &str) -> Result<ServerInstance, String> {
    load_instances(app)?.into_iter().find(|instance| instance.id == id).ok_or("Server not found.".into())
}

fn ensure_stopped(state: &AppState, id: &str) -> Result<(), String> {
    if state.processes.lock().expect("process state poisoned").contains_key(id) {
        Err("Stop the server completely before changing data.".into())
    } else {
        Ok(())
    }
}

fn restore_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("restore"))
}

fn editable_file(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|one| one.to_str()) else {
        return true;
    };
    !matches!(
        extension.to_ascii_lowercase().as_str(),
        "jar"
            | "zip"
            | "gz"
            | "7z"
            | "rar"
            | "exe"
            | "dll"
            | "mca"
            | "dat"
            | "dat_old"
            | "nbt"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "mp3"
            | "ogg"
            | "wav"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
            | "pdf"
            | "db"
            | "mv"
            | "lock"
            | "class"
            | "so"
            | "dylib"
            | "bin"
            | "hprof"
            | "jfr"
            | "pyc"
            | "tar"
            | "xz"
            | "bz2"
            | "zst"
            | "mp4"
            | "webm"
            | "pump"
            | "mcr"
    )
}

pub(crate) fn looks_binary(text: &str) -> bool {
    let head: Vec<char> = text.chars().take(8192).collect();
    let broken = head.iter().filter(|one| **one == '\u{FFFD}').count();
    head.contains(&'\0') || broken * 20 > head.len().max(1)
}

fn send_process_command(state: &AppState, id: &str, command: &str) -> Result<bool, String> {
    let mut processes = state.processes.lock().expect("process state poisoned");
    let Some(process) = processes.get_mut(id) else {
        return Ok(false);
    };
    let stdin = process.child.stdin.as_mut().ok_or("Could not connect to the running server's console.")?;
    let command = server::launch::console_line(command)?;
    stdin.write_all(format!("{command}\n").as_bytes()).map_err(|error| format!("Could not send the server command: {error}"))?;
    stdin.flush().map_err(|error| error.to_string())?;
    Ok(true)
}

fn start_backup_scheduler(app: AppHandle) {
    {
        let handle = app.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(30));
            run_due_tasks(&handle);
        });
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonStatus {
    supported: bool,
    reason: String,
    kind: String,
    installed: bool,
    installed_version: Option<u32>,
    latest_version: u32,
    needs_update: bool,
    running: bool,
    folder: String,
}

fn addon_status_of(state: &AppState, instance: &ServerInstance) -> AddonStatus {
    let server = Path::new(&instance.path);
    let kind = server::events::addon_kind(&instance.core);
    let picked = kind.and_then(|kind| app::updates::current().pick(kind, &instance.version));
    let latest = picked.as_ref().map(|(version, _)| *version).unwrap_or(server::events::ADDON_VERSION);
    let wanted = picked.map(|(_, name)| name);
    let installed = kind.and_then(|kind| server::events::installed_addon(server, kind));
    AddonStatus {
        supported: wanted.is_some(),
        reason: match (kind, &wanted) {
            (_, Some(_)) => String::new(),
            (None, _) => format!(
                "Nothing is available for {} yet. Only Paper, Purpur, Folia, NeoForge, Fabric and Pumpkin are supported.",
                instance.core
            ),
            (Some(server::events::AddonKind::Pumpkin), None) => format!(
                "No plugin is available for Pumpkin {} yet. Right now it works on {}.",
                instance.version,
                server::events::supported_games(server::events::AddonKind::Pumpkin).join(", ")
            ),
            (Some(kind), None) => format!(
                "No mod is available for Minecraft {} yet. Currently available for {}.",
                instance.version,
                server::events::supported_games(kind).join(", ")
            ),
        },
        kind: match kind {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "Mod".into(),
            _ => "Plugin".into(),
        },
        installed: installed.is_some(),
        installed_version: installed.as_ref().map(|(_, version)| *version),
        latest_version: latest,
        needs_update: match (&installed, &wanted) {
            (Some((name, version)), Some(jar)) => name != jar || *version < latest,
            _ => false,
        },
        running: state.processes.lock().expect("process state poisoned").contains_key(&instance.id),
        folder: server::events::event_folder(server).to_string_lossy().to_string(),
    }
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonAddResult {
    added: Vec<String>,
    replaced: Vec<String>,
    queued: Vec<String>,
}

pub(crate) fn pumpkin_exe_in_use(app: &AppHandle, exe: &Path) -> bool {
    let state = app.state::<AppState>();
    let running: HashSet<String> = state.processes.lock().expect("process state poisoned").keys().cloned().collect();
    if running.is_empty() {
        return false;
    }
    let wanted = fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    load_instances(app)
        .unwrap_or_default()
        .into_iter()
        .filter(|one| running.contains(&one.id) && addons::pumpkin::is_pumpkin(&one.core))
        .any(|one| {
            let root = Path::new(&one.path);
            let path = one.server_jar.as_ref().map(|jar| root.join(jar)).unwrap_or_else(|| root.join(server::cores::PUMPKIN_EXE));
            fs::canonicalize(&path).unwrap_or(path) == wanted
        })
}

fn is_running(state: &AppState, id: &str) -> bool {
    state.processes.lock().expect("process state poisoned").contains_key(id)
}

const TILE: u32 = 128;

fn map_tile_protocol(app: AppHandle, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    tauri::async_runtime::spawn(async move {
        let uri = request.uri();
        let probe = uri.query().is_some_and(|query| query.split('&').any(|one| one == "probe"));
        let parts: Vec<String> = uri.path().trim_start_matches('/').split('/').map(web::unescape).collect();
        let answer = match parts.as_slice() {
            [id, layer, z, tx, ty, mode] => match (z.parse(), tx.parse(), ty.parse()) {
                (Ok(z), Ok(tx), Ok(ty)) => map_tile_png(app, id.clone(), Some(layer.clone()), z, tx, ty, mode == "n").await,
                _ => Err("Bad map tile address.".to_string()),
            },
            _ => Err("Bad map tile address.".to_string()),
        };
        let builder = tauri::http::Response::builder()
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Expose-Headers", "X-Partial");
        let response = match answer {
            Ok((png, partial)) => builder
                .status(if probe { 204 } else { 200 })
                .header("Content-Type", "image/png")
                .header("X-Partial", if partial { "1" } else { "0" })
                .body(if probe { Vec::new() } else { png.to_vec() }),
            Err(error) => builder.status(500).header("Content-Type", "text/plain; charset=utf-8").body(error.into_bytes()),
        };
        responder.respond(response.unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
    });
}

async fn map_tile_png(
    app: AppHandle,
    id: String,
    realm: Option<String>,
    z: i32,
    tx: i32,
    ty: i32,
    night: bool,
) -> Result<(Arc<Vec<u8>>, bool), String> {
    let z = z.clamp(-4, 5);
    let realm_name = world::worldmap::realm_key(realm.as_deref().unwrap_or("overworld"));
    let key = (id.clone(), if night { format!("{realm_name}#night") } else { realm_name.clone() }, z, tx, ty);
    let (cells, coarse, tiles, palettes, index) = {
        let state = app.state::<AppState>();
        if let Some(found) = state.map_tiles.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&key) {
            return Ok((found.clone(), false));
        }
        let index = state.map_index.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&(id.clone(), realm_name.clone())).cloned();
        (state.map_cells.clone(), state.map_coarse.clone(), state.map_tiles.clone(), state.map_palettes.clone(), index)
    };
    let instance = instance_by_id(&app, &id)?;

    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let bpp = 2f32.powi(z);
            let span = (TILE as f32 * bpp) as i32;
            let saved = index.as_ref().and_then(|known| {
                use std::hash::{Hash, Hasher};
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                ("tile-v2", night, z).hash(&mut hasher);
                for rz in (ty * span).div_euclid(512) - 1..=((ty + 1) * span - 1).div_euclid(512) + 1 {
                    for rx in (tx * span).div_euclid(512) - 1..=((tx + 1) * span - 1).div_euclid(512) + 1 {
                        if let Some(stamp) = known.get(&(rx, rz)) {
                            (rx, rz, format!("{stamp:?}")).hash(&mut hasher);
                        }
                    }
                }
                let dir = instance_data_dir(&app, &id).ok()?.join("map-tiles").join(&realm_name);
                let name = format!("{}{z}_{tx}_{ty}", if night { "n" } else { "d" });
                Some((dir.join(format!("{name}.png")), dir.join(format!("{name}.sig")), format!("{:016x}", hasher.finish())))
            });
            if let Some((png, sig, hash)) = &saved {
                if fs::read_to_string(sig).ok().as_deref() == Some(hash.as_str()) {
                    if let Ok(bytes) = fs::read(png) {
                        let bytes = Arc::new(bytes);
                        tiles.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(key, bytes.clone());
                        return Ok((bytes, false));
                    }
                }
            }
            static PALETTE_LOAD: Mutex<()> = Mutex::new(());
            let _loading = PALETTE_LOAD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let held = palettes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&id).cloned();
            let mut palette_failed = false;
            let palette = match held {
                Some(found) => found,
                None => {
                    let mut failed = false;
                    let mut read = |name: &str| {
                        map_file_bytes(&app, &instance, name).unwrap_or_else(|_| {
                            failed = true;
                            None
                        })
                    };
                    let grass = read("grass.png");
                    let foliage = read("foliage.png");
                    let palette_json = read("palette.json").unwrap_or_default();
                    const DRAFT: &[u8] = b"\"vanilla\":false";
                    if palette_json.windows(DRAFT.len()).any(|one| one == DRAFT) {
                        supply_client_jar(&app, &instance);
                    }
                    let one = Arc::new(world::worldmap::Palette::parse(&palette_json, grass.as_deref(), foliage.as_deref()));
                    if !failed {
                        palettes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.clone(), one.clone());
                    }
                    palette_failed = failed;
                    one
                }
            };
            drop(_loading);
            let missed = std::cell::Cell::new(false);
            let scale = world::worldmap::shrink_for(z);
            let full = |rx: i32, rz: i32| -> Arc<world::worldmap::Tile> {
                let key = (id.clone(), realm_name.clone(), rx, rz);
                if let Some(found) = cells.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&key) {
                    return found.clone();
                }
                let stamp = match index.as_ref() {
                    Some(known) => match known.get(&(rx, rz)) {
                        Some(stamp) => Some(*stamp),
                        None => return world::worldmap::Tile::blank(),
                    },
                    None => None,
                };
                let read = map_region_bytes(&app, &instance, &realm_name, rx, rz, stamp);
                let Ok(found) = read else {
                    missed.set(true);
                    return world::worldmap::Tile::blank();
                };
                let one =
                    found.and_then(|bytes| world::worldmap::parse_tile(&bytes)).map(Arc::new).unwrap_or_else(world::worldmap::Tile::blank);
                if scale == 1 && one.present {
                    cells.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(key, one.clone());
                }
                one
            };
            let mut fetch = |rx: i32, rz: i32| -> Arc<world::worldmap::Tile> {
                if scale == 1 {
                    return full(rx, rz);
                }
                let stamp = index.as_ref().and_then(|known| known.get(&(rx, rz)).copied());
                let key = (id.clone(), realm_name.clone(), rx, rz, scale, stamp);
                if stamp.is_some() {
                    if let Some(found) = coarse.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&key) {
                        return found.clone();
                    }
                }
                let whole = full(rx, rz);
                if !whole.present {
                    return whole;
                }
                let small = Arc::new(whole.shrink(scale));
                if stamp.is_some() {
                    coarse.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(key, small.clone());
                }
                small
            };
            let map = Arc::new(world::worldmap::render_view(
                &mut fetch,
                &palette,
                tx * span,
                ty * span,
                TILE,
                TILE,
                bpp,
                night,
                world::worldmap::void_color(&realm_name),
            )?);
            if missed.get() || palette_failed {
                return Ok((map, true));
            }
            tiles.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(key, map.clone());
            if let Some((png, sig, hash)) = saved {
                if let Some(dir) = png.parent() {
                    let _ = fs::create_dir_all(dir);
                }
                if fs::write(&png, map.as_slice()).is_ok() {
                    let _ = fs::write(&sig, hash);
                }
            }
            Ok((map, false))
        })
    })
    .await
    .map_err(|error| format!("Could not draw the map tile: {error}"))?
}

fn map_tile_folder(instance: &ServerInstance, realm: &str) -> String {
    let base = if is_far(instance) {
        format!("{}/map", remote_addon_data_dir(instance))
    } else {
        server::events::event_folder(Path::new(&instance.path)).join("map").to_string_lossy().into_owned()
    };
    if realm.is_empty() {
        base
    } else {
        format!("{base}/{realm}")
    }
}

fn supply_client_jar(app: &AppHandle, instance: &ServerInstance) {
    static TRIED: std::sync::OnceLock<Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    let version = if addons::pumpkin::is_pumpkin(&instance.core) {
        pumpkin_game_version(&instance.version)
    } else {
        instance.version.trim().to_string()
    };
    if !looks_like_version(&version) {
        return;
    }
    let tried = TRIED.get_or_init(Default::default);
    if !tried.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(format!("{}|{version}", instance.id)) {
        return;
    }
    let (app, instance) = (app.clone(), instance.clone());
    std::thread::spawn(move || {
        let done = (|| -> Result<(), String> {
            let jar = world::textures::client_jar(&app, &version)?;
            if addons::pumpkin::is_pumpkin(&instance.core) {
                return supply_map_palette(&app, &instance, &jar);
            }
            let name = format!("client-{version}.jar");
            let folder = map_tile_folder(&instance, "");
            if is_far(&instance) {
                let bytes = fs::read(&jar).map_err(|error| error.to_string())?;
                tauri::async_runtime::block_on(far_upload(&app, &instance, &format!("{folder}/{name}"), &bytes, &name))
            } else {
                let target = Path::new(&folder).join(&name);
                fs::copy(&jar, &target).map(|_| ()).map_err(|error| error.to_string())
            }
        })();
        if let Err(error) = done {
            eprintln!("[map] Could not supply the client jar: {error}");
        }
    });
}

fn pumpkin_game_version(version: &str) -> String {
    let version = match server::events::pumpkin_target(version) {
        Some(target) if version == addons::forks::PUMPKIN_FORK => target.games.first().map(String::as_str).unwrap_or(version),
        _ => version,
    };
    version.split('+').nth(1).and_then(|rest| rest.split('-').next()).unwrap_or_default().trim().to_string()
}

fn supply_map_palette(app: &AppHandle, instance: &ServerInstance, jar: &Path) -> Result<(), String> {
    let palette = world::textures::map_palette(jar)?;
    let folder = map_tile_folder(instance, "");
    let mut files = vec![("palette.json", palette.json.into_bytes())];
    files.extend(palette.grass.map(|bytes| ("grass.png", bytes)));
    files.extend(palette.foliage.map(|bytes| ("foliage.png", bytes)));
    for (name, bytes) in files.iter().rev() {
        if is_far(instance) {
            tauri::async_runtime::block_on(far_upload(app, instance, &format!("{folder}/{name}"), bytes, name))?;
        } else {
            fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
            fs::write(Path::new(&folder).join(name), bytes).map_err(|error| error.to_string())?;
        }
    }
    let state = app.state::<AppState>();
    state.map_palettes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&instance.id);
    state.map_tiles.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).retain(|key, _| key.0 != instance.id);
    for (key, stamps) in state.map_index.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter_mut() {
        if key.0 == instance.id {
            *stamps = Arc::new(RegionStamps::default());
        }
    }
    if let Ok(dir) = instance_data_dir(app, &instance.id) {
        let _ = fs::remove_dir_all(dir.join("map-tiles"));
    }
    Ok(())
}

fn map_file_bytes(app: &AppHandle, instance: &ServerInstance, name: &str) -> Result<Option<Vec<u8>>, String> {
    let folder = map_tile_folder(instance, "");
    if !is_far(instance) {
        return match fs::read(Path::new(&folder).join(name)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        };
    }
    const LIMIT: u64 = 16 * 1024 * 1024;
    let relative = format!("{folder}/{name}");
    let read = tauri::async_runtime::block_on(async {
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(app, instance)?;
            api.read_bytes(&target, &relative, LIMIT).await
        } else {
            remote::read_bytes(app, &instance.remote_host, &instance.path, &relative, LIMIT).await
        }
    });
    match read {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if remote::is_missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

fn map_region_bytes(
    app: &AppHandle,
    instance: &ServerInstance,
    realm: &str,
    rx: i32,
    rz: i32,
    stamp: Option<(u64, u64)>,
) -> Result<Option<Vec<u8>>, String> {
    let name = format!("{realm}/{}", world::worldmap::tile_name(rx, rz));
    let (Some((at, size)), true) = (stamp, is_far(instance)) else {
        return map_file_bytes(app, instance, &name);
    };
    let folder = instance_data_dir(app, &instance.id)?.join("map-cache").join(realm);
    let prefix = format!("r.{rx}.{rz}.");
    let kept = folder.join(format!("{prefix}{at}-{size}.mnm"));
    if let Ok(bytes) = fs::read(&kept) {
        return Ok(Some(bytes));
    }
    let found = map_file_bytes(app, instance, &name)?;
    if let Some(bytes) = &found {
        let _ = fs::create_dir_all(&folder);
        if let Ok(entries) = fs::read_dir(&folder) {
            for one in entries.flatten() {
                if one.file_name().to_string_lossy().starts_with(&prefix) {
                    let _ = fs::remove_file(one.path());
                }
            }
        }
        let _ = fs::write(&kept, bytes);
    }
    Ok(found)
}

fn changed_regions(old: &RegionStamps, fresh: &RegionStamps) -> Vec<(i32, i32)> {
    let mut out: Vec<(i32, i32)> = fresh
        .iter()
        .filter(|(spot, stamp)| old.get(spot) != Some(stamp))
        .map(|(spot, _)| *spot)
        .chain(old.keys().filter(|spot| !fresh.contains_key(spot)).copied())
        .collect();
    out.sort_unstable();
    out
}

fn tile_touches_region(z: i32, tx: i32, ty: i32, rx: i32, rz: i32) -> bool {
    let span = (TILE as f64 * 2f64.powi(z)) as i64;
    let (left, top) = (tx as i64 * span, ty as i64 * span);
    let (rleft, rtop) = (rx as i64 * 512 - 1, rz as i64 * 512 - 1);
    left < rleft + 514 && rleft < left + span && top < rtop + 514 && rtop < top + span
}

static NO_ADDON: Mutex<Option<HashSet<String>>> = Mutex::new(None);
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct LoadedWorld {
    world: String,
    chunks: Vec<i32>,
    forced: Vec<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct LoadedChunks {
    at: f64,
    worlds: Vec<LoadedWorld>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ChunkyStatus {
    installed: bool,
    tool: String,
    folder: String,
    worlds: Vec<String>,
    spawn: Option<[i32; 2]>,
    progress: Option<world::chunky::ChunkyProgress>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MapWebView {
    supported: bool,
    reason: String,
    addon_ready: bool,
    enabled: bool,
    port: u16,
    private: bool,
    players: bool,
    running: bool,
    error: String,
    path: String,
    lan_url: String,
}

async fn level_name_any(app: &AppHandle, instance: &ServerInstance) -> String {
    if !is_far(instance) {
        return level_name_of(instance);
    }
    far_read(app, instance, "server.properties")
        .await
        .ok()
        .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
        .unwrap_or_else(|| "world".into())
}

fn local_free_bytes(folder: &Path) -> u64 {
    let Ok(folder) = folder.canonicalize().map(plain_path) else { return 0 };
    let disks = Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|disk| folder.starts_with(disk.mount_point()))
        .max_by_key(|disk| disk.mount_point().as_os_str().len())
        .map_or(0, |disk| disk.available_space())
}

async fn read_live_inner(app: &AppHandle, id: &str) -> Result<Option<server::events::LiveState>, String> {
    let app = app.clone();
    let instance = instance_by_id(&app, id)?;
    if is_far(&instance) {
        let at = format!("{}/live.json", remote_addon_data_dir(&instance));
        return Ok(match far_read(&app, &instance, &at).await {
            Ok(text) => server::events::live_from_text(&text),
            Err(_) => None,
        });
    }
    Ok(server::events::read_live(Path::new(&instance.path)))
}

fn remote_addon_data_dir(instance: &ServerInstance) -> &'static str {
    if crate::addons::pumpkin::is_pumpkin(&instance.core) {
        "plugins/data/monolab"
    } else {
        match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "config/monolab",
            _ => "plugins/Monolab",
        }
    }
}

async fn lag_report(app: &AppHandle, state: &AppState, id: &str) -> Result<server::lag::LagDiagnosis, String> {
    let app = app.clone();
    let id = id.to_string();
    let instance = instance_by_id(&app, &id)?;
    let server = Path::new(&instance.path);
    let far = is_far(&instance);
    let live = if far { read_live(app.clone(), id.clone()).await.ok().flatten() } else { server::events::read_live(server) };
    let (machine_memory_mib, cpu_percent) = if far {
        (0, None)
    } else {
        let pid = state.processes.lock().expect("process state poisoned").get(&id).map(|process| process.pid);
        let mut system = state.system.lock().expect("system state poisoned");
        system.refresh_memory();
        let machine = system.total_memory() / 1024 / 1024;
        let cpu = pid.map(|pid| {
            system.refresh_processes_specifics(
                sysinfo::ProcessesToUpdate::All,
                true,
                sysinfo::ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            process_tree_usage(&system, Pid::from_u32(pid)).0
        });
        (machine, cpu)
    };
    let properties = if addons::pumpkin::is_pumpkin(&instance.core) {
        String::new()
    } else if far {
        far_read(&app, &instance, "server.properties").await.unwrap_or_default()
    } else {
        fs::read_to_string(server.join("server.properties")).unwrap_or_default()
    };
    let property = |key: &str| -> Option<u32> {
        properties.lines().find_map(|line| {
            let (name, value) = line.trim().split_once('=')?;
            (name.trim() == key).then(|| value.trim().parse::<u32>().ok())?
        })
    };
    let perf = perf_history(app.clone(), id.clone(), String::new()).unwrap_or_default();
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0);
    let mut found = server::lag::diagnose(&server::lag::Input {
        live: live.as_ref(),
        max_memory_mib: u64::from(instance.max_memory_mib),
        machine_memory_mib,
        cpu_percent,
        view_distance: property("view-distance"),
        simulation_distance: property("simulation-distance"),
        jvm_args: &instance.jvm_args,
        perf: &perf,
        now_ms,
    });
    let mut info = if far {
        let mut has_jar = false;
        for folder in ["mods", "plugins"] {
            if let Ok(rows) = far_list(&app, &instance, folder).await {
                has_jar |= rows.iter().any(|row| !row.directory && server::spark::jar_name_is_spark(&row.name));
            }
        }
        server::spark::info_with(&instance.core, &instance.version, has_jar)
    } else {
        server::spark::info(&instance.core, &instance.version, server)
    };
    info.report = state.spark_reports.lock().expect("spark state poisoned").get(&id).cloned();
    found.spark = Some(info);
    Ok(found)
}

const LAG_ALERT_TPS: f64 = 15.0;
const LAG_ALERT_HOLD_SECS: u64 = 60;
const LAG_ALERT_COOLDOWN_SECS: u64 = 600;

const RELOOK_EVERY: u64 = 60;

async fn relook_remote(app: &AppHandle, instances: &[ServerInstance], looked: &mut HashMap<String, u64>) {
    let now = unix_now();
    for one in instances.iter().filter(|one| !one.remote_host.is_empty()) {
        if ssh_paused(app, &one.remote_host) {
            continue;
        }
        if one.core != server::sniff::UNKNOWN && looks_like_version(&one.version) {
            continue;
        }
        let last = looked.entry(one.id.clone()).or_insert(0);
        if now.saturating_sub(*last) < RELOOK_EVERY {
            continue;
        }
        *last = now;
        let found = match remote::detect(app, &one.remote_host, &one.path).await {
            Ok(found) => found,
            Err(error) => {
                eprintln!("[remote] relook {}: {error}", one.name);
                continue;
            }
        };
        let fresh_core = found.core != server::sniff::UNKNOWN && one.core == server::sniff::UNKNOWN;
        let fresh_version = looks_like_version(&found.version) && !looks_like_version(&one.version);
        if !fresh_core && !fresh_version {
            continue;
        }
        let _store = lock_instance_store();
        let Ok(mut list) = load_instances(app) else {
            continue;
        };
        let Some(mine) = list.iter_mut().find(|item| item.id == one.id) else {
            continue;
        };
        if fresh_core {
            mine.core = found.core.clone();
        }
        if fresh_version {
            mine.version = found.version.clone();
        }
        let _ = save_instances(app, &list);
    }
}

const SSH_GIVE_UP_AFTER: u32 = 3;

fn ssh_paused(app: &AppHandle, host: &str) -> bool {
    app.state::<AppState>()
        .remote_failures
        .lock()
        .expect("remote state poisoned")
        .get(host)
        .is_some_and(|failed| *failed >= SSH_GIVE_UP_AFTER)
}

fn start_remote_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut looked: HashMap<String, u64> = HashMap::new();
        let mut answered: HashMap<String, std::time::Instant> = HashMap::new();
        let kick = app.state::<AppState>().remote_kick.clone();
        let mut first = true;
        let mut rounds: u64 = 0;
        loop {
            if !first {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                    _ = kick.notified() => {}
                }
            }
            first = false;
            let instances = load_instances(&app).unwrap_or_default();
            let mut alive: HashMap<String, remote::Live> = HashMap::new();
            let mut blind: Vec<String> = Vec::new();
            let mut by_host: HashMap<String, Vec<(String, String)>> = HashMap::new();
            for one in instances.iter().filter(|one| !one.remote_host.is_empty()) {
                by_host.entry(one.remote_host.clone()).or_default().push((one.id.clone(), one.path.clone()));
            }
            for (host, servers) in by_host {
                const KEEP_BLIND: Duration = Duration::from_secs(30);
                if ssh_paused(&app, &host) {
                    continue;
                }
                match remote::live_state_checked(&app, &host, &servers).await {
                    Ok(found) => {
                        app.state::<AppState>().remote_failures.lock().expect("remote state poisoned").remove(&host);
                        alive.extend(found);
                        answered.insert(host.clone(), std::time::Instant::now());
                        app.state::<AppState>().remote_unreachable.lock().expect("remote state poisoned").remove(&host);
                    }
                    Err(_) => {
                        *app.state::<AppState>().remote_failures.lock().expect("remote state poisoned").entry(host.clone()).or_insert(0) +=
                            1;
                        app.state::<AppState>().remote_unreachable.lock().expect("remote state poisoned").insert(host.clone());
                        let fresh = answered.get(&host).is_some_and(|when| when.elapsed() < KEEP_BLIND);
                        if fresh {
                            blind.push(host.clone());
                        }
                    }
                }
                app.state::<AppState>().remote_checked.lock().expect("remote state poisoned").insert(host);
            }
            relook_remote(&app, &instances, &mut looked).await;
            let state = app.state::<AppState>();
            {
                let mut have = state.remote_running.lock().expect("remote state poisoned");
                let mut starting = state.remote_starting.lock().expect("remote state poisoned");
                for one in instances.iter().filter(|one| blind.contains(&one.remote_host)) {
                    if let Some(kept) = have.get(&one.id).cloned() {
                        alive.entry(one.id.clone()).or_insert(kept);
                    }
                }
                for (id, since) in starting.iter() {
                    if since.elapsed() < Duration::from_secs(10) && !alive.contains_key(id) {
                        if let Some(one) = have.get(id).cloned() {
                            alive.insert(id.clone(), one);
                        }
                    }
                }
                starting.retain(|id, _| alive.contains_key(id));
                if rounds > 0 {
                    for one in instances.iter().filter(|one| !one.remote_host.is_empty() && !blind.contains(&one.remote_host)) {
                        let was = have.contains_key(&one.id);
                        let now = alive.contains_key(&one.id);
                        let reachable = !state.remote_unreachable.lock().expect("remote state poisoned").contains(&one.remote_host);
                        if was && !now && reachable {
                            if server::runlog::take_asked(&one.id) {
                                note_run(&app, &one.id, "stop", "");
                            } else {
                                note_run(&app, &one.id, "crash", "Stopped without a stop request (crash or stopped outside the app)");
                            }
                        } else if !was && now {
                            server::runlog::started(&one.id);
                            note_run(&app, &one.id, "start", "");
                        }
                    }
                }
                rounds += 1;
                *have = alive.clone();
            }
            for one in instances.iter().filter(|one| alive.contains_key(&one.id)) {
                if !app.state::<AppState>().remote_tailing.lock().expect("remote state poisoned").insert(one.id.clone()) {
                    continue;
                }
                let app = app.clone();
                let id = one.id.clone();
                let host = one.remote_host.clone();
                let folder = one.path.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let logs = state.logs.clone();
                    let running = state.remote_running.clone();
                    let mine = id.clone();
                    let app_for_lines = app.clone();
                    let starting = state.remote_starting.clone();
                    let tail_began = std::time::Instant::now();
                    let backlog_is_fresh = starting
                        .lock()
                        .ok()
                        .and_then(|have| have.get(&id).map(|since| since.elapsed() > Duration::from_millis(2500)))
                        .unwrap_or(false);
                    let result = remote::tail_log(
                        &app,
                        &host,
                        &folder,
                        |line| {
                            if is_ready_line(&line) && (backlog_is_fresh || tail_began.elapsed() > Duration::from_millis(1500)) {
                                if let Ok(mut have) = starting.lock() {
                                    have.remove(&mine);
                                }
                            }
                            publish_log(
                                &app_for_lines,
                                &logs,
                                ServerLogEvent {
                                    server_id: mine.clone(),
                                    line,
                                    stream: "stdout".into(),
                                    noise: false,
                                    ansi: String::new(),
                                    by: String::new(),
                                },
                            );
                        },
                        || running.lock().map(|have| have.contains_key(&id)).unwrap_or(false),
                    )
                    .await;
                    if let Err(error) = result {
                        eprintln!("[remote] tail: {error}");
                    }
                    app.state::<AppState>().remote_tailing.lock().expect("remote state poisoned").remove(&id);
                });
            }
        }
    });
}

fn start_lag_watcher(app: AppHandle) {
    struct Watch {
        low_since: Option<u64>,
        last_notified: u64,
        recovered: bool,
    }
    thread::spawn(move || {
        let mut watches: HashMap<String, Watch> = HashMap::new();
        loop {
            thread::sleep(Duration::from_secs(10));
            let state = app.state::<AppState>();
            let running: Vec<String> = state.processes.lock().expect("process state poisoned").keys().cloned().collect();
            watches.retain(|id, _| running.contains(id));
            let now = unix_now();
            for id in running {
                let Ok(instance) = instance_by_id(&app, &id) else { continue };
                let Some(tps) = server::events::read_live(Path::new(&instance.path)).and_then(|live| live.tps) else { continue };
                let watch = watches.entry(id.clone()).or_insert(Watch { low_since: None, last_notified: 0, recovered: true });
                if tps >= server::lag::LAGGY_TPS {
                    watch.recovered = true;
                }
                if tps >= LAG_ALERT_TPS {
                    watch.low_since = None;
                    continue;
                }
                let since = *watch.low_since.get_or_insert(now);
                if now.saturating_sub(since) < LAG_ALERT_HOLD_SECS
                    || !watch.recovered
                    || now.saturating_sub(watch.last_notified) < LAG_ALERT_COOLDOWN_SECS
                {
                    continue;
                }
                watch.last_notified = now;
                watch.recovered = false;
                let findings = tauri::async_runtime::block_on(lag_report(&app, &state, &id))
                    .map(|report| report.findings.into_iter().take(3).collect::<Vec<_>>())
                    .unwrap_or_default();
                let payload = serde_json::json!({
                    "serverId": id,
                    "name": instance.name,
                    "tps": tps,
                    "findings": findings,
                });
                remember_for_web(&app, "server-lag", &payload);
                let _ = app.emit("server-lag", payload);
                app::webhook::send(&app, &id, &instance.name, "lag", &format!("Lagging: {tps:.1} TPS for a minute."));
            }
        }
    });
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct BrowseEntry {
    name: String,
    path: String,
    is_dir: bool,
    size_bytes: u64,
    editable: bool,
    modified_at: u64,
    item_count: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct BrowsePage {
    entries: Vec<BrowseEntry>,
    total: u64,
    offset: u64,
}

const BROWSE_PAGE: usize = 500;

fn browse_dir(root: &Path, target: &Path, offset: Option<u32>, limit: Option<u32>) -> Result<BrowsePage, String> {
    if !target.is_dir() {
        return Err("Not a folder.".into());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(target).map_err(|error| error.to_string())? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with(".monolab-") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        entries.push(BrowseEntry {
            name: name.to_string(),
            path: relative,
            is_dir: meta.is_dir(),
            size_bytes: if meta.is_dir() { 0 } else { meta.len() },
            editable: !meta.is_dir() && editable_file(&path),
            modified_at: meta.modified().ok().and_then(|when| when.duration_since(UNIX_EPOCH).ok()).map(|gap| gap.as_secs()).unwrap_or(0),
            item_count: 0,
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let total = entries.len() as u64;
    let offset = (offset.unwrap_or(0) as usize).min(entries.len());
    let limit = (limit.unwrap_or(BROWSE_PAGE as u32) as usize).clamp(1, BROWSE_PAGE);
    let mut page: Vec<BrowseEntry> = entries.into_iter().skip(offset).take(limit).collect();
    for entry in page.iter_mut().filter(|entry| entry.is_dir) {
        entry.item_count = fs::read_dir(root.join(&entry.path)).map(|list| list.count() as u64).unwrap_or(0);
    }
    Ok(BrowsePage { entries: page, total, offset: offset as u64 })
}

#[cfg(test)]
mod browse_tests {
    #[test]
    fn pages_a_big_folder_and_counts_only_what_it_sends() {
        let dir = std::env::temp_dir().join(format!("se-browse-{}", super::unix_now()));
        std::fs::create_dir_all(dir.join("region")).unwrap();
        std::fs::write(dir.join("region/r.0.0.mca"), b"x").unwrap();
        std::fs::write(dir.join("region/r.0.1.mca"), b"x").unwrap();
        std::fs::create_dir_all(dir.join(".monolab-pending")).unwrap();
        for n in 0..1203 {
            std::fs::write(dir.join(format!("f{n:04}.txt")), b"x").unwrap();
        }
        let first = super::browse_dir(&dir, &dir, None, None).unwrap();
        assert_eq!(first.total, 1204, "one folder + 1203 files, without the hidden folder");
        assert_eq!(first.offset, 0);
        assert_eq!(first.entries.len(), super::BROWSE_PAGE);
        assert!(first.entries[0].is_dir && first.entries[0].name == "region");
        assert_eq!(first.entries[0].item_count, 2);
        assert_eq!(first.entries[1].name, "f0000.txt");
        let last = super::browse_dir(&dir, &dir, Some(1000), None).unwrap();
        assert_eq!(last.entries.len(), 204);
        assert_eq!(last.entries[0].name, "f0999.txt");
        let past = super::browse_dir(&dir, &dir, Some(9999), Some(10)).unwrap();
        assert!(past.entries.is_empty());
        assert_eq!(past.total, 1204);
        assert!(super::browse_dir(&dir, &dir.join("f0000.txt"), None, None).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

pub(crate) fn image_kind(name: &str) -> Option<&'static str> {
    let extension = name.rsplit('.').next()?.to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

async fn server_names(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Vec<(String, bool, u64)> {
    if is_far(instance) {
        return far_list(app, instance, relative)
            .await
            .map(|rows| rows.into_iter().map(|row| (row.name, row.directory, row.modified_at)).collect())
            .unwrap_or_default();
    }
    let Ok(dir) = app::paths::resolve_in_server(Path::new(&instance.path), relative) else {
        return Vec::new();
    };
    fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|one| {
                    let meta = one.metadata().ok();
                    let modified = meta
                        .as_ref()
                        .and_then(|meta| meta.modified().ok())
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .map(|time| time.as_secs())
                        .unwrap_or(0);
                    (one.file_name().to_string_lossy().into_owned(), meta.is_some_and(|meta| meta.is_dir()), modified)
                })
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonSwitch {
    key: String,
    on: bool,
    restart: bool,
}

fn addon_config_path(instance: &ServerInstance) -> Option<&'static str> {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        Some("plugins/data/monolab/config.yml")
    } else {
        match server::kinds::addon_word(&instance.core) {
            "plugin" => Some("plugins/Monolab/config.yml"),
            "mod" => Some("config/monolab/config.yml"),
            _ => None,
        }
    }
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MsmpState {
    supported: bool,
    reason: String,
    ready: bool,
    running: bool,
    connected: bool,
    api_version: String,
    error: String,
}

fn studio_root(instance: &ServerInstance) -> Option<&'static str> {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        Some(studio::PUMPKIN_ROOT)
    } else if server::events::addon_kind(&instance.core) == Some(server::events::AddonKind::Paper) {
        Some(studio::PAPER_ROOT)
    } else {
        None
    }
}

fn studio_supported(instance: &ServerInstance) -> bool {
    studio_root(instance).is_some()
}

fn studio_kinds(instance: &ServerInstance) -> &'static [&'static str] {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        &studio::PUMPKIN_KINDS
    } else {
        &studio::KINDS
    }
}

fn studio_path(instance: &ServerInstance, kind: &str, name: &str) -> Result<String, String> {
    let root = studio_root(instance).ok_or("The studio needs a Paper, Purpur, Folia, Leaf or Pumpkin server.")?;
    if studio::valid_kind(kind) && !studio_kinds(instance).contains(&kind) {
        return Err("This server's add-on doesn't run this kind.".into());
    }
    studio::path_of(root, kind, name)
}

async fn server_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, limit: u64) -> Result<Vec<u8>, String> {
    if is_far(instance) {
        return far_read_bytes(app, instance, relative, limit).await;
    }
    let path = app::paths::resolve_in_server(Path::new(&instance.path), relative).map_err(|_| format!("Could not read {relative}."))?;
    if fs::metadata(&path).map(|one| one.len()).unwrap_or(0) > limit {
        return Err(format!("{relative} is too big."));
    }
    fs::read(path).map_err(|error| format!("Could not read {relative}: {error}"))
}

async fn server_write_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, bytes: &[u8]) -> Result<(), String> {
    if is_far(instance) {
        let shown = relative.rsplit('/').next().unwrap_or(relative).to_string();
        return far_upload(app, instance, relative, bytes, &shown).await;
    }
    let root = Path::new(&instance.path);
    let checked = app::paths::check_relative(relative).map_err(|_| format!("Could not write {relative}."))?;
    if let Some(parent) = checked.parent().filter(|one| !one.as_os_str().is_empty()) {
        fs::create_dir_all(root.join(parent)).map_err(|error| format!("Could not write {relative}: {error}"))?;
    }
    let path = app::paths::resolve_new_in_server(root, relative).map_err(|_| format!("Could not write {relative}."))?;
    let staging = path.with_extension("monolab-part");
    fs::write(&staging, bytes).map_err(|error| format!("Could not write {relative}: {error}"))?;
    fs::rename(&staging, &path).map_err(|error| format!("Could not write {relative}: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct StudioAsset {
    folder: String,
    file: String,
    name: String,
    modified: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct StudioAssetList {
    assets: Vec<StudioAsset>,
    pack: Option<studio::pack::PackInfo>,
}

async fn studio_asset_rows(app: &AppHandle, instance: &ServerInstance, root: &str) -> Vec<StudioAsset> {
    let mut out = Vec::new();
    for folder in studio::pack::FOLDERS {
        for (file, dir, modified) in server_names(app, instance, &format!("{root}/assets/{folder}")).await {
            if let Some(name) = studio::pack::asset_name(folder, &file).filter(|_| !dir) {
                out.push(StudioAsset { folder: folder.into(), name: name.into(), file, modified });
            }
        }
    }
    out.sort_by(|a, b| (&a.folder, &a.file).cmp(&(&b.folder, &b.file)));
    out
}

async fn studio_kind_files(
    app: &AppHandle,
    instance: &ServerInstance,
    root: &str,
    kind: &str,
) -> Vec<(String, serde_json::Map<String, serde_json::Value>)> {
    let mut out = Vec::new();
    for (file, dir, _) in server_names(app, instance, &format!("{root}/{kind}")).await {
        let Some(id) = file.strip_suffix(".json").filter(|id| !dir && studio::valid_id(id)) else { continue };
        if let Some(text) = server_text(app, instance, &format!("{root}/{kind}/{file}")).await.ok().flatten() {
            if let Ok(map) = studio_format::check(id, &text) {
                out.push((id.to_string(), map));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

async fn studio_pack_info(app: &AppHandle, instance: &ServerInstance, root: &str) -> Option<studio::pack::PackInfo> {
    let text = server_text(app, instance, &format!("{root}/pack/pack.json")).await.ok().flatten()?;
    serde_json::from_str(&text).ok()
}

async fn studio_pack_write(app: &AppHandle, instance: &ServerInstance, root: &str) -> Result<studio::pack::PackInfo, String> {
    let mut sources = Vec::new();
    for asset in studio_asset_rows(app, instance, root).await {
        let bytes =
            server_bytes(app, instance, &format!("{root}/assets/{}/{}", asset.folder, asset.file), studio::pack::MOST_SOUND as u64).await?;
        sources.push((asset.folder, asset.file, bytes));
    }
    let items = studio_kind_files(app, instance, root, "item").await;
    let fonts = studio_kind_files(app, instance, root, "font").await;
    let models = studio_kind_files(app, instance, root, "model").await;
    let blocks = studio_kind_files(app, instance, root, "block").await;
    let furniture = studio_kind_files(app, instance, root, "furniture").await;
    let paintings = studio_kind_files(app, instance, root, "painting").await;
    let mut ids: studio::pack::Ids = server_text(app, instance, &format!("{root}/pack/ids.json"))
        .await
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    ids.schema = 1;
    let ids_before = serde_json::to_string(&ids).unwrap_or_default();
    let version = if addons::pumpkin::is_pumpkin(&instance.core) {
        Some(pumpkin_game_version(&instance.version)).filter(|one| looks_like_version(one)).unwrap_or_else(|| "26.1".to_string())
    } else {
        instance.version.clone()
    };
    let (zip, mut info, ids, glyphs, rigs) = tauri::async_runtime::spawn_blocking(move || {
        let mut extra = studio::pack_items::item_files(&version, &items, &mut ids);
        for (texture, path) in studio::pack_items::item_copies(&version, &items) {
            if let Some((_, _, bytes)) = sources.iter().find(|(folder, file, _)| folder == "textures" && *file == format!("{texture}.png"))
            {
                extra.push((path, bytes.clone()));
            }
        }
        for (id, data) in paintings.iter().filter(|(_, data)| studio_format::enabled(data)) {
            let texture = studio_format::painting::texture(data);
            if let Some((_, _, bytes)) = sources.iter().find(|(folder, file, _)| folder == "textures" && *file == format!("{texture}.png"))
            {
                extra.push((studio_format::painting::pack_path(id), bytes.clone()));
            }
        }
        let more = studio::pack_blocks::block_files(&version, &blocks, &furniture, &mut ids);
        studio::pack_blocks::merge(&mut extra, more);
        let (table, fonts): (Vec<_>, Vec<_>) = studio::pack_fonts::font_files(&fonts, &sources, &mut ids)
            .into_iter()
            .partition(|(path, _)| path == studio::pack_fonts::TABLE_FILE);
        extra.extend(fonts);
        let modeled = studio::pack_models::model_files(&version, &models, &sources);
        extra.extend(modeled.files);
        let (zip, info) = studio::pack::build(&version, &sources, &extra)?;
        Ok::<_, String>((zip, info, ids, table.into_iter().next().map(|(_, bytes)| bytes), modeled.rigs))
    })
    .await
    .map_err(|error| error.to_string())??;
    let ids_text = serde_json::to_string_pretty(&ids).map_err(|error| error.to_string())?;
    if serde_json::to_string(&ids).unwrap_or_default() != ids_before {
        server_write_text(app, instance, &format!("{root}/pack/ids.json"), &ids_text).await?;
    }
    if let Some(glyphs) = glyphs {
        server_write_bytes(app, instance, &format!("{root}/pack/glyphs.json"), &glyphs).await?;
    }
    let rig_folder = format!("{root}/{}", studio::pack_models::RIG_FOLDER);
    for (id, bytes) in &rigs {
        server_write_bytes(app, instance, &format!("{rig_folder}/{id}.json"), bytes).await?;
    }
    for (file, dir, _) in server_names(app, instance, &rig_folder).await {
        if !dir && file.ends_with(".json") && !rigs.iter().any(|(id, _)| format!("{id}.json") == file) {
            let _ = server_remove_file(app, instance, &format!("{rig_folder}/{file}")).await;
        }
    }
    let before = studio_pack_info(app, instance, root).await;
    info.sending = before.as_ref().map(|one| one.sending.clone()).unwrap_or_default();
    info.built =
        if before.as_ref().is_some_and(|one| one.sha1 == info.sha1) { before.map(|one| one.built).unwrap_or_default() } else { unix_now() };
    server_write_bytes(app, instance, &format!("{root}/pack/monolab.zip"), &zip).await?;
    let text = serde_json::to_string_pretty(&info).map_err(|error| error.to_string())?;
    server_write_text(app, instance, &format!("{root}/pack/pack.json"), &text).await?;
    Ok(info)
}

async fn studio_guide(app: &AppHandle, instance: &ServerInstance, root: &str) {
    let path = format!("{root}/AGENTS.md");
    let next = studio::guide(root, studio_kinds(instance));
    let Ok(now) = server_text(app, instance, &path).await else { return };
    if studio::guide_update(now.as_deref(), &next) {
        let _ = server_write_text(app, instance, &path, &next).await;
    }
}

async fn server_remove_file(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return files::pfs::trash_path(&api, &target, relative).await;
    }
    if !instance.remote_host.is_empty() {
        return remote::trash_path(app, &instance.remote_host, &instance.path, relative).await;
    }
    let path = Path::new(&instance.path).join(relative);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove {relative}: {error}")),
    }
}

async fn pumpkin_reload(app: &AppHandle, instance: &ServerInstance) -> bool {
    let root = studio::PUMPKIN_ROOT;
    let at = |text: Option<String>| {
        text.and_then(|one| serde_json::from_str::<serde_json::Value>(&one).ok())
            .and_then(|one| one.get("at").and_then(serde_json::Value::as_f64))
            .unwrap_or(0.0)
    };
    let before = at(server_text(app, instance, &format!("{root}/status.json")).await.ok().flatten());
    if server_write_text(app, instance, &format!("{root}/live/reload"), "").await.is_err() {
        return false;
    }
    for _ in 0..10 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if at(server_text(app, instance, &format!("{root}/status.json")).await.ok().flatten()) > before {
            return true;
        }
    }
    false
}

async fn studio_line(
    app: &AppHandle,
    instance: &ServerInstance,
) -> Result<(Box<dyn studio::Line>, String, Option<Arc<remote::Conn>>), String> {
    if !instance.panel_host.is_empty() {
        return Err("Panel servers have no live line.".into());
    }
    let root = studio_root(instance).ok_or("This server has no studio.")?;
    let live = server_text(app, instance, &format!("{root}/live.json")).await?.ok_or("The add-on isn't listening.")?;
    let live = studio::read_live(&live)?;
    if instance.remote_host.is_empty() {
        return Ok((Box::new(studio::local_line(live.port).await?), live.token, None));
    }
    let conn = remote::connect(app, &instance.remote_host).await?;
    let tunnel = tokio::time::timeout(std::time::Duration::from_secs(4), conn.forward("127.0.0.1", live.port))
        .await
        .map_err(|_| "The SSH server didn't open a tunnel.".to_string())??;
    Ok((Box::new(tunnel), live.token, Some(conn)))
}

struct StudioWatch {
    stop: Arc<std::sync::atomic::AtomicBool>,
    here: usize,
    guests: bool,
}

fn studio_watchers() -> &'static std::sync::Mutex<HashMap<String, StudioWatch>> {
    static ALL: std::sync::OnceLock<std::sync::Mutex<HashMap<String, StudioWatch>>> = std::sync::OnceLock::new();
    ALL.get_or_init(Default::default)
}

#[derive(Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
struct StudioLiveEvent {
    server_id: String,
    data: String,
}

async fn studio_watch_for(app: AppHandle, id: String, guest: bool) -> Result<bool, String> {
    let instance = instance_by_id(&app, &id)?;
    if !studio_supported(&instance) || !instance.panel_host.is_empty() {
        return Ok(false);
    }
    let join = |all: &mut HashMap<String, StudioWatch>| match all.get_mut(&id) {
        Some(open) => {
            if guest {
                open.guests = true;
            } else {
                open.here += 1;
            }
            true
        }
        None => false,
    };
    if join(&mut studio_watchers().lock().unwrap_or_else(|poison| poison.into_inner())) {
        return Ok(true);
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return Ok(studio_watch_pumpkin(app, instance, id, guest));
    }
    let Ok((line, token, conn)) = studio_line(&app, &instance).await else { return Ok(false) };
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut all = studio_watchers().lock().unwrap_or_else(|poison| poison.into_inner());
        if join(&mut all) {
            return Ok(true);
        }
        all.insert(id.clone(), StudioWatch { stop: stop.clone(), here: usize::from(!guest), guests: guest });
    }
    tauri::async_runtime::spawn(async move {
        let tell = |data: String| {
            let event = StudioLiveEvent { server_id: id.clone(), data };
            remember_for_web(&app, "studio-live", &event);
            let _ = app.emit("studio-live", event);
        };
        let _ = studio::watch_on(line, &token, &stop, |message| tell(message.to_string())).await;
        drop(conn);
        let mut all = studio_watchers().lock().unwrap_or_else(|poison| poison.into_inner());
        if all.get(&id).is_some_and(|now| Arc::ptr_eq(&now.stop, &stop)) {
            all.remove(&id);
            drop(all);
            tell(String::new());
        }
    });
    Ok(true)
}

fn studio_watch_pumpkin(app: AppHandle, instance: ServerInstance, id: String, guest: bool) -> bool {
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut all = studio_watchers().lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(open) = all.get_mut(&id) {
            if guest {
                open.guests = true;
            } else {
                open.here += 1;
            }
            return true;
        }
        all.insert(id.clone(), StudioWatch { stop: stop.clone(), here: usize::from(!guest), guests: guest });
    }
    tauri::async_runtime::spawn(async move {
        let path = format!("{}/live/out.jsonl", studio::PUMPKIN_ROOT);
        let stamp = |line: &str| {
            serde_json::from_str::<serde_json::Value>(line)
                .ok()
                .and_then(|one| one.get("at").and_then(serde_json::Value::as_f64))
                .unwrap_or(0.0)
        };
        let mut seen = server_text(&app, &instance, &path).await.ok().flatten().unwrap_or_default().lines().map(stamp).fold(0.0, f64::max);
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let Ok(Some(text)) = server_text(&app, &instance, &path).await else { continue };
            for line in text.lines() {
                let at = stamp(line);
                if at > seen {
                    seen = at;
                    let event = StudioLiveEvent { server_id: id.clone(), data: line.to_string() };
                    remember_for_web(&app, "studio-live", &event);
                    let _ = app.emit("studio-live", event);
                }
            }
        }
    });
    true
}

#[derive(Serialize, specta::Type)]
struct StudioStructureInfo {
    blocks: u32,
    size: [i32; 3],
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct StudioSyncTarget {
    id: String,
    name: String,
    core: String,
    network: bool,
}

#[derive(Default)]
struct PumpkinAsked {
    asked: HashMap<(String, String), Vec<String>>,
    reading: HashMap<String, String>,
}

fn pumpkin_asked() -> &'static Mutex<PumpkinAsked> {
    static ASKED: std::sync::OnceLock<Mutex<PumpkinAsked>> = std::sync::OnceLock::new();
    ASKED.get_or_init(Default::default)
}

fn pumpkin_permission_watch(app: &AppHandle, event: &ServerLogEvent) {
    if event.stream == "input" {
        return;
    }
    let Some(seen) = addons::pumpkin::permission_line(&event.line) else {
        if !event.line.trim().is_empty() {
            pumpkin_asked().lock().unwrap_or_else(|poison| poison.into_inner()).reading.remove(&event.server_id);
        }
        return;
    };
    let mut held = pumpkin_asked().lock().unwrap_or_else(|poison| poison.into_inner());
    match seen {
        addons::pumpkin::PermissionLine::Asks(plugin) => {
            held.asked.insert((event.server_id.clone(), plugin.clone()), Vec::new());
            held.reading.insert(event.server_id.clone(), plugin);
        }
        addons::pumpkin::PermissionLine::Wants(permission) => {
            if let Some(plugin) = held.reading.get(&event.server_id).cloned() {
                let list = held.asked.entry((event.server_id.clone(), plugin)).or_default();
                if !list.contains(&permission) && list.len() < 32 {
                    list.push(permission);
                }
            }
        }
        addons::pumpkin::PermissionLine::Denied(plugin) => {
            held.reading.remove(&event.server_id);
            drop(held);
            let payload = serde_json::json!({ "serverId": event.server_id, "plugin": plugin });
            remember_for_web(app, "pumpkin-permission-denied", &payload);
            let _ = app.emit("pumpkin-permission-denied", payload);
        }
    }
}

fn trash_root(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let entry = load_trash_entries(app)?.into_iter().find(|entry| entry.id == id).ok_or("Trashed server not found.")?;
    Path::new(&entry.trash_path).canonicalize().map(plain_path).map_err(|_| "The trashed server folder was not found.".to_string())
}

fn in_trash(root: &Path, relative: &str) -> Result<PathBuf, String> {
    app::paths::resolve_in_server(root, relative).map_err(|error| match error {
        app::paths::PathError::Escape => "Cannot browse outside the server folder.".to_string(),
        app::paths::PathError::Missing => "File not found.".to_string(),
        other => other.to_string(),
    })
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct SqliteFile {
    path: String,
    size_bytes: u64,
    modified_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct SqliteScan {
    files: Vec<SqliteFile>,
    incomplete: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MarketInstall {
    file_name: String,
    project_id: String,
    version: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct MarketUpdate {
    file_name: String,
    project_id: String,
    title: String,
    version: String,
    latest: String,
}

#[derive(serde::Serialize, specta::Type, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TextureAnimation {
    frametime: u32,
    interpolate: bool,
    width: u32,
    height: u32,
    frames: Vec<TextureFrame>,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TextureFrame {
    index: u32,
    time: u32,
}

fn read_animation(text: &str) -> Option<TextureAnimation> {
    let whole: serde_json::Value = serde_json::from_str(text).ok()?;
    let one = whole.get("animation")?;
    let number = |name: &str| one.get(name).and_then(|value| value.as_u64()).unwrap_or(0).min(u32::MAX as u64) as u32;
    let mut frames = Vec::new();
    if let Some(list) = one.get("frames").and_then(|value| value.as_array()) {
        for item in list {
            if let Some(index) = item.as_u64() {
                frames.push(TextureFrame { index: index as u32, time: 0 });
            } else if let Some(index) = item.get("index").and_then(|value| value.as_u64()) {
                let time = item.get("time").and_then(|value| value.as_u64()).unwrap_or(0) as u32;
                frames.push(TextureFrame { index: index as u32, time });
            }
        }
    }
    Some(TextureAnimation {
        frametime: number("frametime").max(1),
        interpolate: one.get("interpolate").and_then(|value| value.as_bool()).unwrap_or(false),
        width: number("width"),
        height: number("height"),
        frames,
    })
}

fn parent_of(relative: &str) -> String {
    let normal = relative.replace('\\', "/");
    let trimmed = normal.trim().trim_matches('/');
    match trimmed.rsplit_once('/') {
        Some((head, _)) => head.to_string(),
        None => String::new(),
    }
}

fn plain_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Please enter a name.".into());
    }
    if name.contains(['/', '\\']) {
        return Err("Names cannot contain slashes.".into());
    }
    Ok(name)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct TrashFile {
    stored: String,
    name: String,
    came_from: String,
    size_bytes: u64,
    at: u64,
    directory: bool,
}

pub(crate) fn copy_tree_counting(from: &Path, to: &Path, tick: &dyn Fn()) -> Result<u32, String> {
    fs::create_dir_all(to).map_err(|error| error.to_string())?;
    let mut count = 0_u32;
    for entry in fs::read_dir(from).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        let next = to.join(entry.file_name());
        if kind.is_dir() {
            count += copy_tree_counting(&entry.path(), &next, tick)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &next).map_err(|error| error.to_string())?;
            count += 1;
            tick();
        }
    }
    Ok(count)
}

fn zip_into<W: std::io::Write + std::io::Seek>(
    writer: &mut ZipWriter<W>,
    base: &Path,
    path: &Path,
    skip: &Path,
    options: SimpleFileOptions,
) -> Result<(), String> {
    zip_into_counted(writer, base, path, skip, options, &app::progress::Task::quiet(), &mut 0, 0)
}

#[allow(clippy::too_many_arguments)]
fn zip_into_counted<W: std::io::Write + std::io::Seek>(
    writer: &mut ZipWriter<W>,
    base: &Path,
    path: &Path,
    skip: &Path,
    options: SimpleFileOptions,
    task: &app::progress::Task,
    done: &mut u64,
    total: u64,
) -> Result<(), String> {
    task.check()?;
    if path == skip {
        return Ok(());
    }
    let inside = path.strip_prefix(base).unwrap_or(path).to_string_lossy().replace('\\', "/");
    if path.is_dir() {
        writer.add_directory(format!("{inside}/"), options).map_err(|error| error.to_string())?;
        for entry in fs::read_dir(path).map_err(|error| error.to_string())?.flatten() {
            zip_into_counted(writer, base, &entry.path(), skip, options, task, done, total)?;
        }
        return Ok(());
    }
    let Ok(mut file) = fs::File::open(path) else {
        return Ok(());
    };
    writer.start_file(inside.as_str(), options).map_err(|error| error.to_string())?;
    task.copy(&mut file, writer, done, total, &inside).map_err(|error| {
        if error == app::progress::CANCELLED {
            error
        } else {
            format!("Could not include {}: {error}", path.display())
        }
    })?;
    Ok(())
}

fn process_tree(system: &System, root: Pid) -> HashSet<Pid> {
    let mut targets: HashSet<Pid> = HashSet::new();
    targets.insert(root);
    for (pid, process) in system.processes() {
        let mut current = process.parent();
        let mut depth = 0;
        while let Some(parent) = current {
            if depth > 16 {
                break;
            }
            if parent == root {
                targets.insert(*pid);
                break;
            }
            current = system.process(parent).and_then(|parent| parent.parent());
            depth += 1;
        }
    }
    targets
}

fn process_tree_usage(system: &System, root: Pid) -> (f32, u64) {
    let targets = process_tree(system, root);
    let mut cpu = 0.0_f32;
    let mut memory = 0_u64;
    for pid in &targets {
        if let Some(process) = system.process(*pid) {
            cpu += process.cpu_usage();
            memory = memory.saturating_add(process.memory());
        }
    }
    let cores = thread::available_parallelism().map(|value| value.get()).unwrap_or(1).max(1) as f32;
    ((cpu / cores).clamp(0.0, 100.0), memory)
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ProcessDetails {
    cores: Vec<f32>,
    disk_read_kib: f64,
    disk_write_kib: f64,
    processes: u32,
    run_seconds: u64,
    system_memory_used_mib: u64,
    system_memory_total_mib: u64,
    swap_used_mib: u64,
    swap_total_mib: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonVersion {
    id: String,
    name: String,
    channel: String,
    game_versions: Vec<String>,
    loaders: Vec<String>,
    fits: bool,
    changelog: Option<String>,
    changelog_html: Option<String>,
    published: String,
    downloads: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ProjectDetail {
    project_id: String,
    title: String,
    description: String,
    body_html: String,
    icon_url: Option<String>,
    gallery: Vec<GalleryItem>,
    categories: Vec<String>,
    loaders: Vec<String>,
    game_versions: Vec<String>,
    downloads: u64,
    followers: u64,
    published: String,
    updated: String,
    license: Option<String>,
    source_url: Option<String>,
    issues_url: Option<String>,
    wiki_url: Option<String>,
    discord_url: Option<String>,
    page_url: String,
    team: Vec<String>,
    client_side: String,
    server_side: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct GalleryItem {
    url: String,
    title: Option<String>,
    description: Option<String>,
    featured: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct CfImportResult {
    overrides: usize,
    left: usize,
    list_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ModpackTarget {
    name: String,
    core: String,
    version: String,
    build: String,
}

fn modpack_target(index: &serde_json::Value) -> Result<ModpackTarget, String> {
    let deps = index
        .get("dependencies")
        .and_then(|value| value.as_object())
        .ok_or("The modpack does not say which Minecraft version or loader it needs.")?;
    let text =
        |key: &str| deps.get(key).and_then(|value| value.as_str()).map(str::trim).filter(|value| !value.is_empty()).map(str::to_string);
    let version = text("minecraft").ok_or("The modpack does not say which Minecraft version it needs.")?;
    let (core, build) = if let Some(loader) = text("fabric-loader") {
        ("Fabric", loader)
    } else if let Some(loader) = text("neoforge") {
        ("NeoForge", loader)
    } else if let Some(loader) = text("forge") {
        ("Forge", loader)
    } else if text("quilt-loader").is_some() {
        return Err("Quilt modpacks can't be created yet. Please pick a Fabric, NeoForge or Forge pack.".into());
    } else {
        ("Vanilla", String::new())
    };
    let name = index
        .get("name")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Modpack server")
        .to_string();
    Ok(ModpackTarget { name, core: core.into(), version, build })
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ModpackCreateInput {
    project_id: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    operation_id: String,
    #[serde(default = "default_memory_mib")]
    max_memory_mib: u32,
}

async fn ensure_remote_stopped(app: &AppHandle, state: &AppState, instance: &ServerInstance) -> Result<(), String> {
    let listed = state.remote_running.lock().expect("remote state poisoned").contains_key(&instance.id);
    if listed {
        return Err("Stop the server first.".into());
    }
    let who = [(instance.id.clone(), instance.path.clone())];
    if let Ok(found) = remote::live_state_checked(app, &instance.remote_host, &who).await {
        if found.contains_key(&instance.id) {
            return Err("Stop the server first.".into());
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct RconStatus {
    enabled: bool,
    port: u16,
    has_password: bool,
}

fn player_file(server: &Path, level: &str, kind: &str, name: &str) -> Option<PathBuf> {
    let world = server.join(level);
    let modern = world.join("players").join(kind).join(name);
    if modern.is_file() {
        return Some(modern);
    }
    let old_dir = if kind == "data" { "playerdata" } else { kind };
    let old = world.join(old_dir).join(name);
    old.is_file().then_some(old)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct PlayerSpot {
    name: String,
    uuid: String,
    dimension: String,
    x: f64,
    z: f64,
    saved_at: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct TrimReport {
    regions: u32,
    chunks: u32,
    removed: u32,
    bytes_before: f64,
    bytes_after: f64,
    applied: bool,
    backup: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct WorldSettingsInput {
    id: String,
    world: String,
    difficulty: Option<u8>,
    hardcore: Option<bool>,
    spawn: Option<[i32; 3]>,
    #[serde(default)]
    game_rules: Vec<world::nbt::GameRule>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct CatalogPage {
    hits: Vec<addons::catalog::CatalogHit>,
    has_more: bool,
    page: u32,
}

fn looks_like_version(text: &str) -> bool {
    let text = text.trim();
    !text.is_empty() && text.starts_with(|c: char| c.is_ascii_digit()) && text.chars().all(|c| c.is_ascii_graphic())
}

fn instance_loader(instance: &ServerInstance) -> Result<(&'static str, &'static str), String> {
    match instance.core.as_str() {
        "Fabric" => Ok(("mods", "fabric")),
        "Forge" => Ok(("mods", "forge")),
        "NeoForge" => Ok(("mods", "neoforge")),
        "Paper" | "Purpur" | "Folia" | "Leaf" => Ok(("plugins", "paper")),
        "Velocity" => Ok(("plugins", "velocity")),
        "BungeeCord" => Ok(("plugins", "bungeecord")),
        _ => Err("This core does not support automatic mod/plugin management.".into()),
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonReport {
    addons: Vec<addons::InstalledAddon>,
    conflicts: Vec<addons::AddonConflict>,
    unknown: usize,
    offline: bool,
}

type JarFactsCache = Mutex<HashMap<String, (u64, u64, (String, String, String))>>;

async fn apply_pending_remote(app: &AppHandle, instance: &ServerInstance) {
    let Ok(resting) = pending_dir(app, &instance.id) else { return };
    let Ok((folder_name, _)) = instance_loader(instance) else { return };
    let mut done = Vec::new();
    for one in files::pending::list(&resting) {
        let Ok(bytes) = fs::read(resting.join(&one.staged)) else { continue };
        if !one.replaces.is_empty() && one.replaces != one.file_name {
            remote::drop_path(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", one.replaces)).await;
        }
        let put = remote::upload(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", one.file_name), &bytes).await;
        if put.is_ok() {
            let _ = files::pending::cancel(&resting, &one.id);
            record_audit(
                app,
                &instance.id,
                "Mod",
                "Applied queued update (SSH)",
                &format!("{} {} -> {}", one.display_name, one.from_version, one.to_version),
            );
            done.push(one.display_name);
        }
    }
    if !done.is_empty() {
        let _ = announce(app, &instance.id, "Server", &format!("Applied {} pending update(s): {}", done.len(), done.join(", ")));
    }
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonUpdateResult {
    applied: usize,
    queued: usize,
}

fn apply_pending_addons(app: &AppHandle, instance: &ServerInstance) {
    let home = Path::new(&instance.path);
    let Ok(resting) = pending_dir(app, &instance.id) else {
        return;
    };
    if files::pending::list(&resting).is_empty() {
        return;
    }
    let folder_name = match instance_loader(instance) {
        Ok((folder_name, _)) => folder_name,
        Err(_) if addons::pumpkin::is_pumpkin(&instance.core) => "plugins",
        Err(_) => return,
    };
    let Ok(keep) = addon_restore_dir(app, &instance.id) else {
        return;
    };
    let done = files::pending::apply(&resting, &home.join(folder_name), &keep, unix_now());
    for one in &done {
        record_audit(
            app,
            &instance.id,
            "Mod",
            "Queued updates applied",
            &format!("{} {} -> {}", one.display_name, one.from_version, one.to_version),
        );
    }
    if !done.is_empty() {
        let names: Vec<String> = done.iter().map(|one| one.display_name.clone()).collect();
        let _ = announce(app, &instance.id, "Server", &format!("Applied {} pending update(s): {}", done.len(), names.join(", ")));
    }
}

fn addon_restore_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = restore_dir(app, id)?.join("addons");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the folder for previous mods: {error}"))?;
    Ok(path)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonRollbackEntry {
    file_name: String,
    stored_name: String,
    created_at: u64,
}

fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for byte in text.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*byte as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct SharePreview {
    lines: u32,
    masked: server::logs::Masked,
    sample: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct Bookmark {
    id: String,
    server_id: String,
    name: String,
    dimension: String,
    x: i64,
    y: i64,
    z: i64,
    #[serde(default)]
    note: String,
    created_at: u64,
}

fn bookmarks_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("bookmarks.json"))
}

fn load_bookmarks(app: &AppHandle) -> Vec<Bookmark> {
    bookmarks_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct BookmarkInput {
    id: Option<String>,
    server_id: String,
    name: String,
    dimension: String,
    x: i64,
    y: i64,
    z: i64,
    #[serde(default)]
    note: String,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct Handed {
    name: String,
    data: String,
}

struct PackFile {
    relative: String,
    sha512: String,
    size: u64,
    local: Option<PathBuf>,
}

const PORTABLE_SETTINGS: &[&str] = &[
    "autoBackupOnSave",
    "openConsoleOnStart",
    "defaultMemoryMib",
    "keepBackupDays",
    "keepAutoBackups",
    "consoleLineLimit",
    "backupRoot",
    "backupWorldsOnly",
    "backupIncludeGit",
    "closeToTray",
    "discordPresence",
    "updateChannel",
];

fn portable_settings(settings: &AppSettings) -> serde_json::Map<String, serde_json::Value> {
    let all = serde_json::to_value(settings).unwrap_or_default();
    PORTABLE_SETTINGS.iter().filter_map(|key| all.get(*key).map(|value| (key.to_string(), value.clone()))).collect()
}

fn merged_settings(current: &AppSettings, incoming: &serde_json::Value) -> Result<AppSettings, String> {
    let mut all = serde_json::to_value(current).map_err(|error| error.to_string())?;
    if let (Some(target), Some(source)) = (all.as_object_mut(), incoming.as_object()) {
        for key in PORTABLE_SETTINGS {
            if let Some(value) = source.get(*key) {
                target.insert(key.to_string(), value.clone());
            }
        }
    }
    serde_json::from_value(all).map_err(|error| format!("The app settings in the file are malformed: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct SettingChange {
    key: String,
    from: String,
    to: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct SettingsImportPreview {
    changes: Vec<SettingChange>,
    new_servers: Vec<String>,
    skipped_servers: usize,
    new_bookmarks: usize,
    display: String,
}

fn setting_changes(current: &AppSettings, incoming: &serde_json::Value) -> Result<Vec<SettingChange>, String> {
    let before = portable_settings(current);
    let after = portable_settings(&merged_settings(current, incoming)?);
    Ok(PORTABLE_SETTINGS
        .iter()
        .filter_map(|key| {
            let from = before.get(*key)?;
            let to = after.get(*key)?;
            (from != to).then(|| SettingChange { key: key.to_string(), from: from.to_string(), to: to.to_string() })
        })
        .collect())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct ImportSummary {
    instances: usize,
    bookmarks: usize,
    skipped: usize,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AppRelease {
    version: String,
    published: String,
}

fn newer_version(a: &str, b: &str) -> bool {
    match (semver::Version::parse(a.trim_start_matches('v')), semver::Version::parse(b.trim_start_matches('v'))) {
        (Ok(a), Ok(b)) => a > b,
        _ => false,
    }
}

#[cfg(test)]
mod channel_tests {
    #[test]
    fn releases_beat_their_betas() {
        assert!(super::newer_version("2.0.0", "2.0.0-beta.3"));
        assert!(super::newer_version("1.10.0", "1.9.9"));
        assert!(!super::newer_version("2.0.0-beta.1", "2.0.0"));
        assert!(!super::newer_version("junk", "1.0.0"));
    }
}

fn sweep_stray_helpers(app: &AppHandle) {
    let Ok(dir) = app.path().monolab_data_dir() else { return };
    let dir = dir.to_string_lossy().to_lowercase();
    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always),
    );
    for process in system.processes().values() {
        let Some(exe) = process.exe() else { continue };
        let path = exe.to_string_lossy().to_lowercase();
        let name = exe.file_name().map(|one| one.to_string_lossy().to_lowercase()).unwrap_or_default();
        let owned = process
            .parent()
            .and_then(|pid| system.process(pid))
            .is_some_and(|parent| parent.name().to_string_lossy().to_lowercase().starts_with("monolab"));
        if !owned && path.starts_with(&dir) && (name == "cloudflared.exe" || name.starts_with("playitd")) {
            process.kill();
        }
    }
}

fn shutdown_managed_servers(app: &AppHandle) {
    let state = app.state::<AppState>();
    let pending = {
        let mut processes = state.processes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for process in processes.values_mut() {
            if let Some(stdin) = process.child.stdin.as_mut() {
                let _ = stdin.write_all(b"stop\n");
                let _ = stdin.flush();
            }
            if process.stop_requested_at.is_none() {
                process.stop_requested_at = Some(SystemTime::now());
            }
        }
        processes.len()
    };
    if pending == 0 {
        return;
    }
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        {
            let mut processes = state.processes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            processes.retain(|_, process| !matches!(process.child.try_wait(), Ok(Some(_))));
            if processes.is_empty() {
                return;
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(250));
    }
    let mut processes = state.processes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for process in processes.values_mut() {
        kill_process_tree(process.pid);
        let _ = process.child.kill();
    }
    processes.clear();
}

fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .dangerously_cast_bigints_to_number()
        .commands(tauri_specta::collect_commands![
            web_bind_choices,
            set_web_https,
            set_web_bind,
            app::tray::quit_app,
            app::tray::autostart_enabled,
            app::tray::set_autostart,
            list_instances,
            reorder_instances,
            import_instance,
            import_instance_archive,
            suggest_server_name,
            rename_instance,
            duplicate_instance,
            trash_instance,
            list_trash_instances,
            get_servers_root,
            servers_root_free_bytes,
            client::clients::list_clients,
            client::clients::create_client,
            client::clients::rename_client,
            client::clients::delete_client,
            client::clients::open_client_folder,
            client::content::client_content,
            client::content::client_content_cards,
            client::content::set_client_content_enabled,
            client::content::remove_client_content,
            client::content::add_client_content,
            client::content::update_client_content,
            client::content::open_client_content_folder,
            client::launch::get_client_account,
            addons::forks::bundled_forks,
            client::launch::set_offline_name,
            client::launch::launch_client,
            client::launch::client_runs,
            client::launch::stop_client,
            client::launch::dismiss_client_run,
            world::nbt_edit::nbt_open,
            world::nbt_edit::nbt_open_chunk,
            world::nbt_edit::nbt_act,
            world::nbt_edit::nbt_copy,
            world::nbt_edit::nbt_save,
            world::nbt_edit::nbt_close,
            list_java_runtimes,
            enrich_addons,
            list_java_processes,
            kill_java_process,
            get_server_icon,
            set_server_icon,
            clear_server_icon,
            list_core_versions,
            list_core_builds,
            check_core_build,
            web_panel_state,
            set_web_panel,
            set_web_direct,
            monolink::account::account_state,
            monolink::account::account_sign_in,
            monolink::account::account_cancel_sign_in,
            monolink::account::account_check_handle,
            monolink::account::account_finish,
            monolink::account::account_sign_out,
            monolink::account::account_api,
            monolink::account::take_pending_invite,
            role_catalog,
            save_custom_role,
            delete_custom_role,
            monolink_call,
            monolink_open,
            monolink_close,
            monolink::team::monolink_team_links,
            monolink::teamlog::team_log,
            monolink::teamlog::export_team_log,
            monolink::teamlog::clear_team_log,
            files::gitlink::git_state,
            files::gitlink::git_start,
            files::gitlink::git_commit,
            files::gitlink::git_log,
            files::gitlink::git_diff,
            files::gitlink::git_restore,
            files::gitlink::git_set_remote,
            files::gitlink::git_push,
            files::gitlink::git_pull,
            files::gitlink::dev_repos,
            files::gitlink::dev_repo_add,
            files::gitlink::dev_repo_set,
            files::gitlink::dev_repo_remove,
            files::gitlink::dev_repo_build,
            monolink::team::monolink_team_attach,
            monolink::team::monolink_team_detach,
            monolink::team::monolink_team_admin_only,
            monolink::team::monolink_team_person_role,
            monolink::team::team_presence,
            monolink::team::monolink_team_agents,
            agent::team_agent::team_agent_asks,
            agent::team_agent::team_agent_answer,
            agent::team_agent::read_server_agents_md,
            agent::team_agent::save_server_agents_md,
            monolink_team_route,
            list_web_accounts,
            save_web_account,
            delete_web_account,
            set_server_icon_upload,
            add_addon_upload,
            stash_upload,
            app::lang::item_names,
            app::lang::enchantment_names,
            server_commands,
            precheck_instance,
            list_remote_javas,
            create_backup,
            list_backups,
            restore_backup,
            backup_contents,
            cancel_task,
            player_info,
            proxy_network,
            link_proxy,
            backup_entry_text,
            restore_backup_paths,
            delete_backup,
            required_java,
            download_java,
            remove_java_runtime,
            item_icons,
            item_ids,
            game_files,
            studio_assets,
            download_studio_assets,
            list_tasks,
            save_task,
            delete_task,
            run_task_now,
            get_app_settings,
            check_beta_update,
            install_beta_update,
            pending_crash,
            answer_crash,
            save_ui_crash,
            curseforge_key_set,
            set_curseforge_key,
            search_ftb_packs,
            download_curseforge_pack,
            fetch_curseforge_mods,
            preview_settings_import,
            discord_presence_available,
            set_discord_presence,
            set_app_settings,
            set_servers_root,
            reset_servers_root,
            restore_trash_instance,
            purge_trash_instance,
            empty_trash,
            create_instance,
            create_instance_from_jar,
            cancel_create_download,
            update_launch_settings,
            set_custom_command,
            set_start_script,
            list_start_scripts,
            open_server_folder,
            app_version,
            open_notices,
            start_instance,
            restart_instance,
            stop_instance,
            force_stop_instance,
            stop_servers_for_update,
            app_releases,
            set_server_group,
            rename_server_group,
            plugin_integrations,
            essentials_data,
            essentials_set_setting,
            luckperms_data,
            addon_config,
            set_addon_config,
            extension_data,
            extension_set,
            run_extension_action,
            process_details,
            view_server_file,
            browse_trash_files,
            view_trash_file,
            server_databases,
            db_hosts,
            save_db_host,
            check_db_host,
            delete_db_host,
            create_server_database,
            link_server_database,
            server_database_password,
            rotate_server_database_password,
            delete_server_database,
            orphan_databases,
            delete_orphan_database,
            db_plugin_targets,
            fill_plugin_database,
            database_tables,
            database_rows,
            server_sqlite_files,
            sqlite_tables,
            sqlite_rows,
            market_installed,
            install_market_plugin,
            market_project_detail,
            market_updates,
            install_app_version,
            set_start_with_app,
            set_crash_restart,
            send_console_command,
            get_console_logs,
            list_log_entries,
            list_audit_entries,
            read_server_properties,
            save_server_properties,
            browse_server_files,
            rename_server_path,
            trash_server_path,
            list_server_trash,
            restore_server_trash,
            delete_server_trash,
            empty_server_trash,
            create_server_folder,
            create_server_file,
            add_server_files,
            add_server_folders,
            folders_in_the_way,
            add_server_uploads,
            zip_server_paths,
            unzip_server_path,
            read_server_file_download,
            copy_server_file_out,
            read_editable_file,
            read_server_image,
            read_texture_animation,
            save_editable_file,
            list_worlds,
            get_resource_snapshot,
            system_memory_mib,
            get_tps_snapshot,
            addon_status,
            install_addon,
            pumpkin_addon_allowed,
            set_pumpkin_addon_allowed,
            pumpkin_refused_permissions,
            allow_pumpkin_plugin,
            add_addon_files,
            remove_addon,
            render_map_tile,
            world_map_bounds,
            map_changes,
            list_event_days,
            perf_history,
            read_live,
            read_loaded_chunks,
            map_surface_height,
            disk_usage,
            clean_disk,
            chunky_status,
            chunky_run,
            map_web_state,
            map_web_set,
            public_address,
            map_web_probe,
            count_tab,
            chunk_stats,
            list_runs,
            server_memo,
            set_server_memo,
            rewind_scan,
            rewind_list,
            rewind_versions,
            rewind_restore,
            rewind_enabled,
            set_rewind_enabled,
            create_web_invite,
            list_web_invites,
            revoke_web_invite,
            server_people,
            remove_server_access,
            web_online,
            add_memo_image,
            memo_image,
            delete_memo_image,
            trim_chunks,
            diagnose_lag,
            get_server_ping,
            list_players,
            list_player_activity,
            toggle_player_access,
            install_modrinth,
            install_geyser,
            webhook_info,
            set_webhook,
            test_webhook,
            studio_asset_list,
            studio_asset_add,
            studio_asset_remove,
            studio_asset_image,
            studio_pack_build,
            studio_pack_sending,
            studio::expansions::studio_expansions,
            studio::bundle::studio_bundle_export,
            studio::bundle::studio_bundle_peek,
            studio::bundle::studio_bundle_import,
            studio::bundle::studio_bundle_peek_upload,
            studio::bundle::studio_bundle_import_upload,
            studio_asset_add_upload,
            cloud_info,
            set_cloud,
            test_cloud,
            list_addon_versions,
            modrinth_project_detail,
            preview_mrpack,
            search_modpacks,
            download_modpack,
            datapack_folder,
            search_datapacks,
            install_datapack,
            preview_cfpack,
            import_cfpack,
            import_mrpack,
            scan_addons,
            toggle_addon,
            delete_addon,
            upgrade_instance,
            list_upgrade_history,
            rollback_last_upgrade,
            list_automation_history,
            get_resource_history,
            send_rcon_command,
            get_rcon_status,
            read_player_nbt,
            edit_player_item,
            list_player_spots,
            read_world_settings,
            save_world_settings,
            lookup_mojang_profile,
            get_player_heads,
            get_heads_by_name,
            list_crash_reports,
            search_addon_catalog,
            inspect_addons,
            check_addon_updates,
            apply_addon_updates,
            list_pending_addons,
            cancel_pending_addon,
            list_addon_rollbacks,
            rollback_addon_update,
            plan_addon_install,
            install_addon_with_dependencies,
            list_log_files,
            share_log,
            preview_share_log,
            read_log_timeline,
            summarize_logs,
            list_bookmarks,
            save_bookmark,
            delete_bookmark,
            export_mrpack,
            export_mrpack_download,
            export_settings,
            save_map_png,
            import_settings,
            list_panel_hosts,
            save_panel_host,
            delete_panel_host,
            test_panel_host,
            panel_create_options,
            sync_panel_servers,
            panel_unhide,
            panel_call,
            sftp_list,
            claude_info,
            claude_chat_state,
            claude_chat_open,
            claude_chat_send,
            claude_chat_answer,
            claude_chat_interrupt,
            claude_chat_mode,
            claude_chat_model,
            claude_chat_history,
            claude_chat_sessions,
            agent_skills,
            save_agent_skill,
            set_agent_skill_enabled,
            delete_agent_skill,
            copy_agent_skill,
            claude_chat_rename,
            claude_chat_terminal,
            claude_chat_mark_terminal,
            claude_chat_delete,
            claude_chat_close,
            claude_chat_screen,
            claude_chat_view,
            claude_chat_code_mode,
            shell_backlog,
            acp_agents,
            acp_install,
            acp_uninstall,
            acp_open,
            acp_authenticate,
            acp_prompt,
            acp_cancel,
            acp_answer,
            acp_set_mode,
            acp_set_config,
            acp_state,
            acp_close,
            acp_chats,
            acp_chat_read,
            acp_chat_save,
            acp_chat_delete,
            studio_overview,
            studio_read,
            studio_save,
            studio_template,
            studio_held_item,
            studio_sync_targets,
            studio_sync,
            studio_structure_import,
            studio_set_held_item,
            studio_test_event,
            studio_worldgen_preview,
            studio_watch,
            studio_unwatch,
            msmp_state,
            msmp_setup,
            msmp_settings,
            msmp_set_setting,
            msmp_rules,
            msmp_set_rule,
            claude_open_folder,
            claude_accounts,
            claude_attach_paths,
            claude_attach_bytes,
            claude_account_add,
            claude_account_rename,
            claude_account_remove,
            claude_account_logout,
            claude_account_use,
            claude_account_login,
            codex_login,
            codex_models,
            claude_account_login_code,
            claude_account_login_cancel,
            sftp_make_dir,
            sftp_rename,
            sftp_delete,
            sftp_read_text,
            sftp_write_text,
            sftp_transfer,
            sftp_cancel,
            shell_open,
            agent_read_memo,
            proposals_list,
            proposal_merge,
            proposal_reject,
            proposal_texts,
            monolink::team::monolink_team_proposals,
            storage_view,
            storage_put_file,
            storage_trash,
            storage_empty_trash,
            storage_edit,
            storage_drop_version,
            storage_set_limit,
            storage_to_server,
            storage_put_from_server,
            storage_save_copy,
            copy_between_servers,
            memo_people,
            agent_update_todo,
            file_editing,
            live_file,
            content_sync_links,
            content_sync_save,
            content_sync_now,
            shell_input,
            shell_resize,
            shell_close,
            panel_startup,
            set_panel_variable,
            panel_free_allocations,
            panel_create_server,
            list_ssh_hosts,
            browse_remote_dir,
            scan_remote_servers,
            import_remote_instance,
            import_remote_archive,
            upload_instance_to_host,
            move_instance_to_host,
            panel_usage,
            probe_ssh_host,
            save_ssh_host,
            ensure_ssh_root,
            delete_ssh_host,
            test_ssh_host,
            retry_ssh_host,
            playit_state,
            lan_ip,
            playit_claim,
            playit_expose,
            playit_unexpose,
            playit_forget,
            vps_tunnel_state,
            relay_state,
            names_refresh,
            vps_tunnel_start,
            vps_tunnel_stop,
            create_from_modpack
        ])
}

fn export_bindings(path: &std::path::Path) -> Result<(), String> {
    let path = path.to_path_buf();
    std::thread::Builder::new()
        .stack_size(64 * 1024 * 1024)
        .spawn(move || export_bindings_here(&path))
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|_| "Exporting bindings stopped.".to_string())?
}

fn export_bindings_here(path: &std::path::Path) -> Result<(), String> {
    specta_builder().export(specta_typescript::Typescript::default().header(""), path).map_err(|error| error.to_string())?;
    let text = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let from = "import { invoke as __TAURI_INVOKE } from \"@tauri-apps/api/core\";";
    if !text.contains(from) {
        return Err("The bindings have no invoke import line — did tauri-specta change?".into());
    }
    let text = strip_comments(&text.replace(from, "import { call as __TAURI_INVOKE } from \"./bridge\";"));
    fs::write(path, text).map_err(|error| error.to_string())
}

fn strip_comments(text: &str) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut in_block = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if in_block {
            in_block = !trimmed.ends_with("*/");
            continue;
        }
        if trimmed.starts_with("/*") {
            in_block = !trimmed.ends_with("*/");
            continue;
        }
        if trimmed.starts_with("//") {
            continue;
        }
        kept.push(match line.find(" // ").or_else(|| line.find("\t// ")) {
            Some(at) => line[..at].trim_end(),
            None => line,
        });
    }
    let mut out = String::new();
    let mut blank = false;
    for line in kept {
        if line.trim().is_empty() {
            if blank {
                continue;
            }
            blank = true;
            out.push('\n');
        } else {
            blank = false;
            out.push_str(line);
            out.push('\n');
        }
    }
    out.trim_start().to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn record_panics() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let where_at = info.location().map(|at| format!("{}:{}", at.file(), at.line())).unwrap_or_else(|| "?".into());
        let trace = std::backtrace::Backtrace::force_capture().to_string();
        let line = format!("[{}] {where_at} — {info}\n{trace}\n\n", unix_now());
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| text.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".into());
        app::app_crash::keep(&app::app_crash::make("panic", &message, &format!("{where_at}\n{trace}"), unix_now()));
        if let Some(dir) = app::data_root::current() {
            let path = dir.join("logs");
            let _ = fs::create_dir_all(&path);
            let path = path.join("crash-log.txt");
            if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
                use std::io::Write;
                let _ = file.write_all(line.as_bytes());
            }
        }
        eprintln!("{line}");
        previous(info);
    }));
}

pub fn run() {
    record_panics();
    let specta = specta_builder();
    let mut args = std::env::args().skip(1);
    let first = args.next();
    if first.as_deref() == Some(agent::acp::MCP_STDIO_FLAG) {
        std::process::exit(agent::acp::mcp_stdio_bridge(&args.next().unwrap_or_default()));
    }
    if first.as_deref() == Some("--export-bindings") {
        let path = args.next().expect("--export-bindings needs a path");
        match export_bindings(std::path::Path::new(&path)) {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
    }
    #[cfg(debug_assertions)]
    export_bindings(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/bindings.ts")))
        .expect("Could not export the TypeScript bindings");
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("maptile", |context, request, responder| {
            map_tile_protocol(context.app_handle().clone(), request, responder)
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            for arg in args.iter().filter(|one| one.starts_with("monolab://")) {
                monolink::account::open_link(app, arg);
            }
            app::tray::show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![app::tray::HIDDEN_ARG])))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    app::tray::on_close(window);
                }
            }
        })
        .manage(AppState {
            processes: Arc::new(Mutex::new(HashMap::new())),
            crashed: Arc::new(Mutex::new(HashMap::new())),
            logs: Arc::new(Mutex::new(HashMap::new())),
            tps: Arc::new(Mutex::new(HashMap::new())),
            cancelled_downloads: Arc::new(Mutex::new(HashSet::new())),
            remote_running: Arc::new(Mutex::new(HashMap::new())),
            remote_checked: Arc::new(Mutex::new(HashSet::new())),
            remote_unreachable: Arc::new(Mutex::new(HashSet::new())),
            remote_failures: Arc::new(Mutex::new(HashMap::new())),
            remote_tailing: Arc::new(Mutex::new(HashSet::new())),
            remote_starting: Arc::new(Mutex::new(HashMap::new())),
            remote_kick: Arc::new(tokio::sync::Notify::new()),
            panel_live: Arc::new(Mutex::new(HashMap::new())),
            panel_checked: Arc::new(Mutex::new(HashSet::new())),
            panel_unreachable: Arc::new(Mutex::new(HashSet::new())),
            panel_sockets: Arc::new(Mutex::new(HashSet::new())),
            panel_backlog: Arc::new(Mutex::new(HashSet::new())),
            panel_kick: Arc::new(tokio::sync::Notify::new()),
            system: Arc::new(Mutex::new(System::new())),
            map_cells: Arc::new(Mutex::new(Lru::new(64))),
            map_coarse: Arc::new(Mutex::new(Lru::new(256))),
            map_tiles: Arc::new(Mutex::new(Lru::new(1200))),
            map_palettes: Arc::new(Mutex::new(HashMap::new())),
            map_index: Arc::new(Mutex::new(HashMap::new())),
            resource_history: Arc::new(Mutex::new(HashMap::new())),
            spark_reports: Arc::new(Mutex::new(HashMap::new())),
            chunky: Arc::new(Mutex::new(HashMap::new())),
            chunk_stats: Arc::new(Mutex::new(HashMap::new())),
            chunk_entities: Arc::new(Mutex::new(HashMap::new())),
            chunk_folders: Arc::new(Mutex::new(HashMap::new())),
        })
        .manage(web::Running::default())
        .manage(WebEvents::default())
        .setup(|app| {
            app::data_root::init(app.handle());
            app::tray::build(app.handle())?;
            fit_main_to_screen(app.handle());
            if !std::env::args().any(|one| one == app::tray::HIDDEN_ARG) {
                app::tray::show_main(app.handle());
            }
            addons::forks::init(app.handle());
            app::updates::init(app.handle());
            if let Ok(root) = app.path().monolab_data_dir() {
                app::store::set_root(root.clone());
                let ids: Vec<String> = load_instances(app.handle()).unwrap_or_default().into_iter().map(|one| one.id).collect();
                agent::tidy::tidy(&root, &ids);
            }
            let handle = app.handle().clone();
            app.manage(app::logbatch::Batcher::start(move |batch: Vec<ServerLogEvent>| {
                remember_for_web(&handle, app::logbatch::EVENT, &batch);
                let _ = handle.emit(app::logbatch::EVENT, batch);
            }));
            start_backup_scheduler(app.handle().clone());
            start_lag_watcher(app.handle().clone());
            start_rewind_watcher(app.handle().clone());
            start_content_sync(app.handle().clone());
            start_remote_watcher(app.handle().clone());
            remote::panel_live::start_watcher(app.handle().clone());
            start_panel_sync(app.handle().clone());
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let set = read_app_settings(&handle);
                for instance in load_instances(&handle).unwrap_or_default() {
                    if let Ok(vault) = backup_folder(&handle, &instance) {
                        backups::sweep(&vault, set.keep_backup_days, set.keep_auto_backups);
                    }
                }
            });
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                thread::sleep(Duration::from_secs(2));
                start_marked_servers(&handle);
            });
            sweep_stray_helpers(app.handle());
            if let Ok(dir) = app.path().monolab_data_dir() {
                let _ = std::fs::remove_dir_all(dir.join("tunnel"));
            }
            if network::playit::read_secret(app.handle()).is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let _ = network::playit::start(&handle);
                });
            }
            let settings = read_app_settings(app.handle());
            if settings.web_panel {
                let _ = web::start(app.handle(), settings.web_panel_port);
            }
            #[cfg(debug_assertions)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }
            for arg in std::env::args().filter(|one| one.starts_with("monolab://")) {
                monolink::account::open_link(app.handle(), &arg);
            }
            monolink::account::start_live(app.handle());
            network::names::start(app.handle());
            Ok(())
        })
        .invoke_handler({
            let handler = specta.invoke_handler();
            move |invoke| {
                let label = invoke.message.webview_ref().label().to_string();
                let args = match invoke.message.payload() {
                    tauri::ipc::InvokeBody::Json(value) => Some(value),
                    _ => None,
                };
                if let Some(refusal) = monolink_guard(&label, invoke.message.command(), args) {
                    invoke.resolver.reject(refusal);
                    return true;
                }
                handler(invoke)
            }
        })
        .build(app_context())
        .expect("error while running Monolab")
        .run(|handle, event| {
            if matches!(event, RunEvent::Exit) {
                monolink::account::stop(handle);
                app::updates::stop();
                network::playit::stop();
                agent::claude_chat::close_all();
                agent::codex_chat::close_all();
                agent::acp::close_all();
                shutdown_managed_servers(handle);
            }
        });
}

pub(crate) fn dev_profile() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let name = std::env::var("MONOLAB_PROFILE").ok()?.trim().to_ascii_lowercase();
    (!name.is_empty() && name.len() <= 16 && name.chars().all(|letter| letter.is_ascii_alphanumeric())).then_some(name)
}

fn app_context() -> tauri::Context<tauri::Wry> {
    let mut context = tauri::generate_context!();
    if let Some(profile) = dev_profile() {
        let config = context.config_mut();
        config.identifier = format!("{}.{profile}", config.identifier);
        for window in &mut config.app.windows {
            window.title = format!("{} ({profile})", window.title);
        }
    }
    context
}

#[cfg(test)]
mod tests {
    #[test]
    fn saves_without_a_hash_like_before() {
        assert!(!super::saved_since(Some("a: 1"), None));
        assert!(!super::saved_since(None, None));
    }

    #[test]
    fn refuses_when_the_file_changed() {
        let opened = crate::studio::hash("a: 1");
        assert!(!super::saved_since(Some("a: 1"), Some(&opened)));
        assert!(super::saved_since(Some("a: 2"), Some(&opened)));
        assert!(super::saved_since(None, Some(&opened)));
    }

    #[test]
    fn hash_is_of_the_text_the_editor_got() {
        let text = "a: 1\r\nb: 2\r\n";
        assert!(!super::saved_since(Some(text), Some(&crate::studio::hash(text))));
        assert!(super::saved_since(Some(text), Some(&crate::studio::hash("a: 1\nb: 2\n"))));
    }

    #[test]
    fn monolink_windows_only_reach_their_own_host() {
        let host = relay_proto::DeviceId([7; 16]);
        let other = relay_proto::DeviceId([9; 16]);
        let teammate = super::monolink_label(&host, "team-1");
        let call = |peer: &relay_proto::DeviceId, team: &str, command: &str| serde_json::json!({ "peer": peer.text(), "team": team, "command": command, "body": "{}" });
        let guard = |label: &str, command: &str, args: serde_json::Value| super::monolink_guard(label, command, Some(&args));
        assert!(guard("main", "set_custom_command", serde_json::json!({})).is_none());
        assert!(guard("main", "monolink_call", call(&host, "team-1", "__team_log")).is_none());
        assert!(guard("main", "monolink_call", call(&host, "team-1", "send_command")).is_some());
        assert!(guard(&teammate, "monolink_call", call(&host, "team-1", "send_command")).is_none());
        assert!(guard(&teammate, "monolink_call", call(&other, "team-1", "list_instances")).is_some());
        assert!(guard(&teammate, "monolink_call", call(&host, "", "list_instances")).is_some());
        assert!(guard(&teammate, "monolink_call", call(&host, "team-1", "list_instances")).is_none());
        assert!(guard(&teammate, "monolink_call", call(&host, "team-2", "list_instances")).is_some());
        assert!(guard(&teammate, "monolink_team_route", serde_json::json!({ "team": "team-1", "host": host.text() })).is_none());
        assert!(guard(&teammate, "set_custom_command", serde_json::json!({})).is_some());
        assert!(guard(&teammate, "read_editable_file", serde_json::json!({})).is_some());
        assert!(super::monolink_guard(&teammate, "monolink_call", None).is_some());
        assert!(guard(&teammate, "monolink_close", call(&host, "team-1", "")).is_none());
        assert!(guard(&teammate, "monolink_close", call(&other, "team-1", "")).is_some());
    }

    #[test]
    fn switches_only_between_cores_that_keep_worlds_and_plugins() {
        assert_eq!(super::core_after("Paper", None).unwrap(), "Paper");
        assert_eq!(super::core_after("Paper", Some("Purpur")).unwrap(), "Purpur");
        assert_eq!(super::core_after("Vanilla", Some("Leaf")).unwrap(), "Leaf");
        assert!(super::core_after("Paper", Some("Vanilla")).is_err());
        assert!(super::core_after("Fabric", Some("Paper")).is_err());
        assert_eq!(super::core_after("Fabric", Some("Fabric")).unwrap(), "Fabric");
    }

    #[test]
    fn map_cache_drops_the_least_recently_used() {
        let mut cache = super::Lru::new(4);
        for at in 0..4 {
            cache.insert(at, at);
        }
        assert_eq!(cache.get(&0), Some(&0));
        cache.insert(4, 4);
        assert_eq!(cache.map.len(), 3);
        assert!(cache.get(&0).is_some() && cache.get(&4).is_some() && cache.get(&1).is_none());
    }

    #[test]
    fn zips_a_folder_and_a_file_without_itself() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("se-zip-{}", super::unix_now()));
        std::fs::create_dir_all(dir.join("plugins/sub")).unwrap();
        std::fs::write(dir.join("plugins/a.jar"), b"a").unwrap();
        std::fs::write(dir.join("plugins/sub/b.yml"), b"b").unwrap();
        std::fs::write(dir.join("server.properties"), b"p").unwrap();
        let target = dir.join("out.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&target).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        super::zip_into(&mut writer, &dir, &dir.join("plugins"), &target, options).unwrap();
        super::zip_into(&mut writer, &dir, &dir.join("server.properties"), &target, options).unwrap();
        super::zip_into(&mut writer, &dir, &target, &target, options).unwrap();
        writer.finish().unwrap().flush().unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect();
        assert!(names.contains(&"plugins/a.jar".to_string()), "{names:?}");
        assert!(names.contains(&"plugins/sub/b.yml".to_string()), "{names:?}");
        assert!(names.contains(&"server.properties".to_string()), "{names:?}");
        assert!(!names.iter().any(|one| one.contains("out.zip")), "it included itself: {names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_file_names_inside_their_folder() {
        assert_eq!(super::parent_of("plugins/Foo.jar"), "plugins");
        assert_eq!(super::parent_of(r"plugins\deep\Foo.jar"), "plugins/deep");
        assert_eq!(super::parent_of("/server.properties"), "");
        assert_eq!(super::parent_of("world"), "");
        assert_eq!(super::plain_name("  Foo.jar ").unwrap(), "Foo.jar");
        assert!(super::plain_name("").is_err());
        assert!(super::plain_name("../x").is_err());
        assert!(super::plain_name(r"a\b").is_err());
    }

    #[test]
    fn moves_an_old_folder_even_when_the_new_one_is_there() {
        let dir = std::env::temp_dir().join(format!("se-tidy-{}", super::unix_now()));
        let old = dir.join("server/.monolab-backups");
        let new = dir.join("data/backups");
        std::fs::create_dir_all(old.join("addons")).unwrap();
        std::fs::write(old.join("1-manual.zip"), b"new").unwrap();
        std::fs::write(old.join("addons/9-mine.jar"), b"jar").unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("1-manual.zip"), b"first").unwrap();

        super::move_tree(&old, &new).unwrap();

        assert!(!old.exists(), "the old folder is still there");
        assert!(new.join("addons/9-mine.jar").is_file(), "the subfolder did not come along");
        assert_eq!(std::fs::read(new.join("1-manual.zip")).unwrap(), b"first", "overwrote something already moved");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn copies_a_server_folder_with_a_progress_count() {
        let dir = std::env::temp_dir().join(format!("se-copy-test-{}", super::unix_now()));
        let source = dir.join("src");
        std::fs::create_dir_all(source.join("world/region")).unwrap();
        std::fs::create_dir_all(source.join(".monolab-backups")).unwrap();
        std::fs::write(source.join("server.jar"), b"jar").unwrap();
        std::fs::write(source.join("world/level.dat"), b"lvl").unwrap();
        std::fs::write(source.join("world/region/r.0.0.mca"), b"mca").unwrap();
        std::fs::write(source.join(".monolab-backups/old.zip"), b"zip").unwrap();

        assert_eq!(super::count_files(&source), 3);
        let destination = super::free_folder(&dir);
        let folder_name = destination.file_name().unwrap().to_str().unwrap().to_string();
        assert!(folder_name
            .strip_prefix("server_")
            .is_some_and(|digits| digits.len() == 6 && digits.chars().all(|one| one.is_ascii_digit())));
        let mut ticks = 0;
        super::copy_instance_folder(&source, &destination, &mut || ticks += 1).unwrap();
        assert_eq!(ticks, 3);
        assert!(destination.join("world/region/r.0.0.mca").is_file());
        assert!(!destination.join(".monolab-backups").exists());
        assert!(source.join("server.jar").is_file());
        std::fs::create_dir_all(&destination).unwrap();
        let again = super::free_folder(&dir);
        assert_ne!(again, destination);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pours_a_folder_into_one_that_is_already_there() {
        let dir = std::env::temp_dir().join(format!("se-merge-test-{}", super::unix_now()));
        let from = dir.join("new/pack");
        let to = dir.join("server/pack");
        std::fs::create_dir_all(from.join("assets")).unwrap();
        std::fs::create_dir_all(to.join("assets")).unwrap();
        std::fs::write(from.join("config.yml"), b"new").unwrap();
        std::fs::write(from.join("newfile.txt"), b"fresh").unwrap();
        std::fs::write(from.join("assets/image.txt"), b"art").unwrap();
        std::fs::write(to.join("config.yml"), b"old").unwrap();
        std::fs::write(to.join("existing.txt"), b"keep").unwrap();
        std::fs::write(to.join("assets/old-image.txt"), b"keep").unwrap();

        let ticks = std::cell::Cell::new(0_u32);
        let sent = super::copy_tree_counting(&from, &to, &|| ticks.set(ticks.get() + 1)).unwrap();
        assert_eq!(sent, 3);
        assert_eq!(ticks.get(), 3);
        assert_eq!(std::fs::read(to.join("config.yml")).unwrap(), b"new", "same name is replaced with the new one");
        assert!(to.join("newfile.txt").is_file(), "a new file was added");
        assert!(to.join("assets/image.txt").is_file(), "including inner folders");
        assert!(to.join("existing.txt").is_file(), "existing files stay");
        assert!(to.join("assets/old-image.txt").is_file(), "including what was inside");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_an_animated_texture_mcmeta() {
        let plain = super::read_animation(r#"{ "animation": { "frametime": 3, "interpolate": true, "width": 16, "height": 16 } }"#)
            .expect("animation");
        assert_eq!(plain.frametime, 3);
        assert!(plain.interpolate);
        assert_eq!((plain.width, plain.height), (16, 16));
        assert!(plain.frames.is_empty(), "frames play in order when none are given");

        let picked = super::read_animation(r#"{ "animation": { "frames": [0, 1, { "index": 2, "time": 10 }, 3] } }"#).expect("animation");
        assert_eq!(picked.frametime, 1, "one tick when not given");
        assert_eq!(picked.frames.iter().map(|one| (one.index, one.time)).collect::<Vec<_>>(), vec![(0, 0), (1, 0), (2, 10), (3, 0)]);

        assert!(super::read_animation(r#"{ "pack": { "pack_format": 34 } }"#).is_none());
        assert!(super::read_animation("{ this is not json }").is_none());
    }

    #[test]
    fn reads_which_server_a_modpack_wants() {
        let fabric = serde_json::json!({
            "name": "Fabulously Optimized",
            "dependencies": { "minecraft": "1.21.1", "fabric-loader": "0.16.5" }
        });
        let target = super::modpack_target(&fabric).unwrap();
        assert_eq!(target.core, "Fabric");
        assert_eq!(target.version, "1.21.1");
        assert_eq!(target.build, "0.16.5");
        assert_eq!(target.name, "Fabulously Optimized");
        let neo = serde_json::json!({
            "dependencies": { "minecraft": "1.21.1", "neoforge": "21.1.72" }
        });
        let target = super::modpack_target(&neo).unwrap();
        assert_eq!((target.core.as_str(), target.build.as_str()), ("NeoForge", "21.1.72"));
        assert_eq!(target.name, "Modpack server");
        let quilt = serde_json::json!({
            "dependencies": { "minecraft": "1.20.1", "quilt-loader": "0.26.0" }
        });
        assert!(super::modpack_target(&quilt).unwrap_err().contains("Quilt"));
        let plain = serde_json::json!({ "dependencies": { "minecraft": "1.21.4" } });
        assert_eq!(super::modpack_target(&plain).unwrap().core, "Vanilla");
    }

    #[test]
    fn guesses_what_a_java_process_is() {
        let cases: &[(&str, &str, Option<&str>)] = &[
            (
                r#""C:\Program Files\Java\jdk-21\bin\java.exe" -Xmx4G -jar "D:\smp\paper-1.21.4-232.jar" nogui"#,
                "Paper 1.21.4 server",
                Some("smp · paper-1.21.4-232.jar"),
            ),
            (
                r"java -Xms2G -jar C:/servers/hardcore/purpur-1.21.1-2333.jar nogui",
                "Purpur 1.21.1 server",
                Some("hardcore · purpur-1.21.1-2333.jar"),
            ),
            (r"java -jar C:/mc/folia-26.1.2-15.jar nogui", "Folia 26.1.2 server", Some("mc · folia-26.1.2-15.jar")),
            (
                r"java -jar fabric-server-mc.1.21.4-loader.0.16.9-launcher.1.0.1.jar nogui",
                "Fabric 1.21.4 server",
                Some("fabric-server-mc.1.21.4-loader.0.16.9-launcher.1.0.1.jar"),
            ),
            (r"java -jar D:/proxy/velocity-3.4.0.jar", "Velocity 3.4.0 server", Some("proxy · velocity-3.4.0.jar")),
            (r"java -Xmx2G -jar C:/vanilla/server.jar nogui", "Minecraft server", Some("vanilla · server.jar")),
            (
                r"javaw.exe -cp C:/Users/me/AppData/Roaming/.minecraft/libraries/... net.minecraft.client.main.Main --username me --gameDir C:/Users/me/AppData/Roaming/.minecraft",
                "Minecraft game",
                Some("Not a server"),
            ),
            (r"java -jar C:/tools/jetbrains/gradle-wrapper.jar --daemon", "Other Java program", Some("jetbrains · gradle-wrapper.jar")),
        ];
        for (command, expected, why) in cases {
            let (label, detail) = super::guess_java(command);
            assert_eq!(&label, expected, "command line: {command}");
            assert_eq!(detail.as_deref(), *why, "command line: {command}");
        }
    }
    #[test]
    fn knows_when_the_server_finished_starting() {
        assert!(super::is_ready_line("[13:54:20 INFO]: Done (10.725s)! For help, type \"help\""));
        assert!(super::is_ready_line("2026-08-30 15:36:37  INFO main pumpkin: Started server; took 57ms"));
        assert!(!super::is_ready_line("[13:54:10 INFO]: Preparing spawn area: 42%"));
        assert!(!super::is_ready_line("[13:54:11 INFO]: Done preparing level \"world\" (2.054s)"));
    }

    #[test]
    fn strips_the_colour_codes_pumpkin_prints() {
        let esc = '\u{1b}';
        let line = format!(
            "{esc}[2m2026-08-26 15:36:37{esc}[0m {esc}[32m INFO{esc}[0m main {esc}[2mpumpkin{esc}[0m{esc}[2m:{esc}[0m Started server; took {esc}[33m57ms{esc}[0m"
        );
        assert_eq!(super::strip_ansi(&line), "2026-08-26 15:36:37  INFO main pumpkin: Started server; took 57ms");
        let plain = "[15:36:37 INFO]: Done (1.234s)! For help, type \"help\"";
        assert_eq!(super::strip_ansi(plain), plain);
        assert_eq!(super::strip_ansi(&format!("{esc}[1;31;40mred{esc}[0m")), "red");
        assert_eq!(super::strip_ansi(&format!("{esc}[2Jend")), "end");
    }

    #[test]
    fn encodes_a_form_body() {
        assert_eq!(super::percent_encode("abcXYZ019-_.~"), "abcXYZ019-_.~");
        assert_eq!(super::percent_encode("a b"), "a%20b");
        assert_eq!(super::percent_encode("a+b&c=d"), "a%2Bb%26c%3Dd");
        assert_eq!(super::percent_encode("\n"), "%0A");
        assert_eq!(super::percent_encode("\u{AC00}"), "%EA%B0%80");
    }

    #[test]
    fn opens_anything_that_is_text() {
        use std::path::Path;
        let can = |name: &str| super::editable_file(Path::new(name));
        assert!(can("run.bat"));
        assert!(can("start.sh"));
        assert!(can("latest.log"));
        assert!(can("user_jvm_args.txt"));
        assert!(can("pumpkin.toml"));
        assert!(can("Dockerfile"));
        assert!(can("server.properties"));
        assert!(can("ops.json"));
        assert!(!can("server.jar"));
        assert!(!can("r.0.0.mca"));
        assert!(!can("level.dat"));
        assert!(!can("pack.png"));
        assert!(!can("world.zip"));
    }

    #[test]
    fn finds_player_files_in_both_layouts() {
        let root = std::env::temp_dir().join("monolab-player-file-test");
        std::fs::remove_dir_all(&root).ok();

        let modern = root.join("world/players/data");
        std::fs::create_dir_all(&modern).unwrap();
        std::fs::write(modern.join("a.dat"), b"x").unwrap();
        assert_eq!(super::player_file(&root, "world", "data", "a.dat"), Some(modern.join("a.dat")));

        let old = root.join("world/playerdata");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("b.dat"), b"x").unwrap();
        assert_eq!(super::player_file(&root, "world", "data", "b.dat"), Some(old.join("b.dat")));

        let stats = root.join("world/stats");
        std::fs::create_dir_all(&stats).unwrap();
        std::fs::write(stats.join("c.json"), b"{}").unwrap();
        assert_eq!(super::player_file(&root, "world", "stats", "c.json"), Some(stats.join("c.json")));

        assert_eq!(super::player_file(&root, "world", "data", "missing.dat"), None);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn finds_the_args_file_a_run_script_uses() {
        let mine = if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" };
        let folder = std::env::temp_dir().join("monolab-args-test");
        std::fs::remove_dir_all(&folder).ok();
        let deep = folder.join("libraries/net/neoforged/neoforge/21.1.248");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join(mine), "--launchTarget forgeserver").unwrap();
        std::fs::write(
            folder.join("run.bat"),
            "@echo off\nREM note\njava @user_jvm_args.txt              @libraries/net/neoforged/neoforge/21.1.248/win_args.txt %*\npause\n",
        )
        .unwrap();
        let wanted = format!("libraries/net/neoforged/neoforge/21.1.248/{mine}");
        assert_eq!(super::script_args_file(&folder).unwrap(), wanted);

        std::fs::remove_file(folder.join("run.bat")).unwrap();
        let newer = folder.join("libraries/net/neoforged/neoforge/21.1.251");
        std::fs::create_dir_all(&newer).unwrap();
        std::fs::write(newer.join(mine), "x").unwrap();
        let older = folder.join("libraries/net/neoforged/neoforge/21.1.77");
        std::fs::create_dir_all(&older).unwrap();
        std::fs::write(older.join(mine), "x").unwrap();
        assert_eq!(super::script_args_file(&folder).unwrap(), format!("libraries/net/neoforged/neoforge/21.1.251/{mine}"));
        assert_eq!(super::detect_launch_mode("Custom", &folder), "script");

        std::fs::remove_dir_all(folder.join("libraries")).unwrap();
        let forge = folder.join("libraries/net/minecraftforge/forge/1.20.1-47.2.0");
        std::fs::create_dir_all(&forge).unwrap();
        std::fs::write(forge.join(mine), "x").unwrap();
        assert!(super::script_args_file(&folder).unwrap().contains("forge/1.20.1-47.2.0"));

        std::fs::remove_dir_all(folder.join("libraries")).unwrap();
        assert!(super::script_args_file(&folder).is_err());
        assert_ne!(super::detect_launch_mode("NeoForge", &folder), "script");
        std::fs::remove_dir_all(&folder).ok();
    }

    use super::{parse_tps_line, replace_config_line};

    #[test]
    fn unwraps_a_zipped_server_folder() {
        let names = |list: &[&str]| list.iter().map(|one| one.to_string()).collect::<Vec<_>>();
        assert_eq!(super::archive_root_prefix(&names(&["Pack/server.jar", "Pack/eula.txt"])), Some("Pack/".into()));
    }

    #[test]
    fn unpacks_where_you_point_it() {
        use super::chosen_root;
        let here = std::env::temp_dir().join("se-chosen-root");
        std::fs::create_dir_all(&here).unwrap();

        assert_eq!(chosen_root(None).unwrap(), None);
        assert_eq!(chosen_root(Some("   ")).unwrap(), None);

        let got = chosen_root(Some(here.to_str().unwrap())).unwrap().unwrap();
        assert_eq!(got, here.canonicalize().map(super::plain_path).unwrap());

        let missing = here.join("missing-folder");
        assert!(chosen_root(Some(missing.to_str().unwrap())).is_err());

        let _ = std::fs::remove_dir_all(&here);
    }

    #[test]
    fn relabels_servers_registered_before_the_sniffer() {
        use super::{resniff_unknown_cores, ServerInstance};
        let here = std::env::temp_dir().join("se-resniff");
        let _ = std::fs::remove_dir_all(&here);
        let paper = here.join("paper");
        std::fs::create_dir_all(paper.join("plugins")).unwrap();
        let bare = here.join("bare");
        std::fs::create_dir_all(&bare).unwrap();
        let make = |path: &std::path::Path, core: &str| ServerInstance {
            id: String::new(),
            name: String::new(),
            path: path.to_string_lossy().to_string(),
            core: core.into(),
            version: "Needs review".into(),
            launch_mode: super::default_launch_mode(),
            server_jar: None,
            java_path: "java".into(),
            max_memory_mib: 4096,
            min_memory_mib: 4096,
            jvm_args: String::new(),
            port: 25565,
            sort_order: 0,
            group: String::new(),
            start_with_app: false,
            crash_restart: false,
            core_build: String::new(),
            created_at: 0,
            last_run_at: 0,
            custom_command: String::new(),
            start_script: String::new(),
            start_script_hash: String::new(),
            remote_host: String::new(),
            linked: false,
            panel_host: String::new(),
            panel_server: String::new(),
            panel_daemon: String::new(),
            named: false,
        };
        let mut instances =
            vec![make(&paper, super::server::sniff::UNKNOWN), make(&bare, super::server::sniff::UNKNOWN), make(&paper, "Fabric")];
        assert!(resniff_unknown_cores(&mut instances));
        assert_eq!(instances[0].core, "Paper");
        assert_eq!(instances[1].core, super::server::sniff::UNKNOWN);
        assert_eq!(instances[2].core, "Fabric");
        assert!(!resniff_unknown_cores(&mut instances));
        let _ = std::fs::remove_dir_all(&here);
    }

    #[test]
    fn new_server_port_skips_ports_of_local_servers() {
        let make = |port: u16, remote: &str| super::ServerInstance {
            id: String::new(),
            name: String::new(),
            path: String::new(),
            core: "Paper".into(),
            version: String::new(),
            launch_mode: super::default_launch_mode(),
            server_jar: None,
            java_path: "java".into(),
            max_memory_mib: 4096,
            min_memory_mib: 4096,
            jvm_args: String::new(),
            port,
            sort_order: 0,
            group: String::new(),
            start_with_app: false,
            crash_restart: false,
            core_build: String::new(),
            created_at: 0,
            last_run_at: 0,
            custom_command: String::new(),
            start_script: String::new(),
            start_script_hash: String::new(),
            remote_host: remote.into(),
            linked: false,
            panel_host: String::new(),
            panel_server: String::new(),
            panel_daemon: String::new(),
            named: false,
        };
        let held = std::net::TcpListener::bind(("0.0.0.0", 47213)).unwrap();
        let instances = vec![make(47210, ""), make(47211, ""), make(47212, "host-a")];
        assert_eq!(super::new_server_port(&instances, 47210), 47212);
        assert_eq!(super::new_server_port(&instances, 47213), 47214);
        drop(held);
    }

    #[test]
    fn makes_english_folder_names() {
        use super::ascii_folder_name;
        assert_eq!(ascii_folder_name("Server 3"), "server_3");
        assert_eq!(ascii_folder_name("My Server"), "my_server");
        assert_eq!(ascii_folder_name("\u{C11C}\u{BC84}"), "server");
        assert_eq!(ascii_folder_name("  survival  world  "), "survival_world");
        assert_eq!(ascii_folder_name("Paper 1.21.4"), "paper_1_21_4");
    }

    #[test]
    fn reads_tps_from_the_value_list_not_the_timestamp() {
        let snapshot =
            parse_tps_line("[13:45:22 INFO]: TPS from last 1m, 5m, 15m: 19.8, 20.0, 20.0").expect("should recognise the TPS line");
        assert_eq!(snapshot.tps, Some(19.8));
        assert_eq!(snapshot.mspt, None);
    }

    #[test]
    fn reads_tps_with_color_codes() {
        let snapshot = parse_tps_line("[13:45:22 INFO]: TPS from last 1m, 5m, 15m: §a20.0, §a20.0, §a20.0")
            .expect("should recognise it even with color codes");
        assert_eq!(snapshot.tps, Some(20.0));
    }

    #[test]
    fn reads_average_tick_time_from_the_numeric_row() {
        let snapshot = parse_tps_line("[13:45:22 INFO]: ◴ 1.2/0.5/8.0, 1.3/0.4/9.1, 1.4/0.3/22.0").expect("should recognise the MSPT line");
        assert_eq!(snapshot.mspt, Some(1.2));
        assert_eq!(snapshot.tps, None);
    }

    #[test]
    fn ignores_ordinary_log_lines() {
        assert!(parse_tps_line("[13:45:22 INFO]: Steve joined the game").is_none());
        assert!(parse_tps_line("[13:45:22 INFO]: Done (12.345s)! For help, type \"help\"").is_none());
    }

    #[test]
    fn replaces_a_configuration_line_in_place() {
        let updated = replace_config_line("# comment\nbind = \"0.0.0.0:25577\"\nmotd = \"hi\"", "bind", "bind = \"0.0.0.0:25578\"");
        assert!(updated.contains("bind = \"0.0.0.0:25578\""));
        assert!(updated.contains("motd = \"hi\""));
        assert!(!updated.contains("25577"));
    }
}

#[cfg(test)]
mod panel_version_tests {
    #[test]
    fn keeps_only_the_game_version() {
        assert_eq!(super::game_version_of("26.3-42-main@08ca088"), "26.3");
        assert_eq!(super::game_version_of("1.21.8-40"), "1.21.8");
        assert!(super::is_game_version("26.3"));
        assert!(super::is_game_version("1.21.8"));
        assert!(!super::is_game_version("Needs review"));
        assert!(!super::is_game_version("26.3-42-main@08ca088"));
        assert!(!super::is_game_version("latest"));
    }
}

#[cfg(test)]
mod start_script_tests {
    use super::check_script_name;

    #[test]
    fn takes_only_a_plain_script_name() {
        assert_eq!(check_script_name("start.bat", false).unwrap(), "start.bat");
        assert_eq!(check_script_name(" Run Server.CMD ", false).unwrap(), "Run Server.CMD");
        assert_eq!(check_script_name("start.sh", true).unwrap(), "start.sh");
        assert!(check_script_name("start.sh", false).is_err());
        assert!(check_script_name("start.bat", true).is_err());
        for bad in ["", "../start.bat", "sub/start.bat", "a&b.bat", "x%y.bat", "C:start.bat", ".hidden.bat", "a;b.sh", "a$b.sh"] {
            assert!(check_script_name(bad, bad.ends_with(".sh")).is_err(), "{bad}");
        }
    }
}

#[cfg(test)]
mod map_change_tests {
    use super::{changed_regions, tile_touches_region, RegionStamps};

    #[test]
    fn finds_redrawn_added_and_removed_regions() {
        let old: RegionStamps = [((0, 0), (10, 5)), ((1, 0), (10, 5)), ((2, 0), (10, 5))].into();
        let fresh: RegionStamps = [((0, 0), (10, 5)), ((1, 0), (11, 6)), ((3, 0), (12, 7))].into();
        assert_eq!(changed_regions(&old, &fresh), vec![(1, 0), (2, 0), (3, 0)]);
        assert!(changed_regions(&fresh, &fresh).is_empty());
    }

    #[test]
    fn knows_which_tiles_show_a_region() {
        assert!(tile_touches_region(0, 0, 0, 0, 0));
        assert!(tile_touches_region(0, 3, 3, 0, 0));
        assert!(tile_touches_region(0, 4, 0, 0, 0), "the next tile shades against the region edge");
        assert!(!tile_touches_region(0, 5, 0, 0, 0));
        assert!(tile_touches_region(3, 0, 0, 1, 1));
        assert!(!tile_touches_region(0, -2, 0, 0, 0));
    }
}
