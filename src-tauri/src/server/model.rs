use crate::*;

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerInstance {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) core: String,
    pub(crate) version: String,
    #[serde(default = "default_launch_mode")]
    pub(crate) launch_mode: String,
    pub(crate) server_jar: Option<String>,
    pub(crate) java_path: String,
    pub(crate) max_memory_mib: u32,
    #[serde(default)]
    pub(crate) min_memory_mib: u32,
    pub(crate) jvm_args: String,
    pub(crate) port: u16,
    #[serde(default)]
    pub(crate) sort_order: u32,
    #[serde(default)]
    pub(crate) group: String,
    #[serde(default)]
    pub(crate) start_with_app: bool,
    #[serde(default)]
    pub(crate) crash_restart: bool,
    #[serde(default)]
    pub(crate) core_build: String,
    pub(crate) created_at: u64,
    #[serde(default)]
    pub(crate) last_run_at: u64,
    #[serde(default)]
    pub(crate) custom_command: String,
    #[serde(default)]
    pub(crate) start_script: String,
    #[serde(default)]
    pub(crate) start_script_hash: String,
    #[serde(default)]
    pub(crate) remote_host: String,
    #[serde(default)]
    pub(crate) linked: bool,
    #[serde(default)]
    pub(crate) panel_host: String,
    #[serde(default)]
    pub(crate) panel_server: String,
    #[serde(default)]
    pub(crate) panel_daemon: String,
    #[serde(default)]
    pub(crate) named: bool,
    #[serde(default)]
    pub(crate) memory_default: bool,
    #[serde(default)]
    pub(crate) jvm_default: bool,
    #[serde(default)]
    pub(crate) test_of: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateInstanceInput {
    pub(crate) name: String,
    pub(crate) core: String,
    pub(crate) version: String,
    #[serde(default)]
    pub(crate) core_build: String,
    #[serde(default = "default_memory_mib")]
    pub(crate) max_memory_mib: u32,
    #[serde(default)]
    pub(crate) min_memory_mib: u32,
    pub(crate) eula_accepted: bool,
    #[serde(default)]
    pub(crate) operation_id: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LaunchSettingsInput {
    pub(crate) id: String,
    pub(crate) max_memory_mib: u32,
    #[serde(default)]
    pub(crate) min_memory_mib: u32,
    pub(crate) jvm_args: String,
    #[serde(default = "default_java_path")]
    pub(crate) java_path: String,
    #[serde(default)]
    pub(crate) memory_default: bool,
    #[serde(default)]
    pub(crate) jvm_default: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpgradeInput {
    pub(crate) id: String,
    pub(crate) target_version: String,
    #[serde(default)]
    pub(crate) target_build: Option<String>,
    #[serde(default)]
    pub(crate) skip_backup: bool,
    #[serde(default)]
    pub(crate) target_core: Option<String>,
}

pub(crate) const PLUGIN_CORES: &[&str] = &["Paper", "Purpur", "Leaf", "Folia"];

pub(crate) fn core_after(current: &str, wanted: Option<&str>) -> Result<String, String> {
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
pub(crate) struct RenameInstanceInput {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MrpackImportInput {
    pub(crate) id: String,
    pub(crate) path: String,
    pub(crate) include_client_only: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MrpackFileEntry {
    pub(crate) path: String,
    pub(crate) compatibility: String,
    pub(crate) download_count: usize,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerAccessResult {
    pub(crate) via_console: bool,
    pub(crate) added: bool,
    pub(crate) failed: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerAccessInput {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) uuid: String,
    pub(crate) action: String,
    #[serde(default)]
    #[specta(optional)]
    pub(crate) reason: String,
    #[serde(default)]
    #[specta(optional)]
    pub(crate) minutes: u32,
    #[serde(default)]
    #[specta(optional)]
    pub(crate) want: Option<bool>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstanceView {
    #[serde(flatten)]
    pub(crate) instance: ServerInstance,
    pub(crate) status: String,
    pub(crate) uptime_seconds: Option<u64>,
    pub(crate) crash_reason: Option<String>,
    pub(crate) ready: bool,
    #[serde(default)]
    pub(crate) checking: bool,
    #[serde(default)]
    pub(crate) unreachable: bool,
    #[serde(default)]
    pub(crate) missing: bool,
    #[serde(default)]
    pub(crate) applying: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrashEntry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) original_path: String,
    pub(crate) trash_path: String,
    pub(crate) deleted_at: u64,
    #[serde(default)]
    pub(crate) instance: Option<ServerInstance>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerLogEvent {
    pub(crate) server_id: String,
    pub(crate) line: String,
    pub(crate) stream: String,
    #[serde(default)]
    pub(crate) noise: bool,
    #[serde(default)]
    pub(crate) ansi: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[specta(optional)]
    pub(crate) by: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ParsedLogEntry {
    pub(crate) line: String,
    pub(crate) level: String,
    pub(crate) event: String,
    pub(crate) source: String,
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

pub(crate) struct ManagedProcess {
    pub(crate) console: server::keeper::Console,
    pub(crate) pid: u32,
    pub(crate) started_at: SystemTime,
    pub(crate) stop_requested_at: Option<SystemTime>,
    pub(crate) ready: bool,
    pub(crate) stop_when_ready: bool,
    pub(crate) stop_from_log: bool,
    pub(crate) crash_seen: bool,
}

impl ManagedProcess {
    pub(crate) fn send_stop(&mut self) -> Result<(), String> {
        self.console.tell("stopping");
        self.console.send("stop\n").map_err(|error| format!("Could not send the stop command: {error}"))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PropertyEntry {
    pub(crate) key: String,
    pub(crate) value: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceSnapshot {
    pub(crate) cpu_percent: f32,
    pub(crate) memory_mib: u64,
    pub(crate) disk_free_mib: u64,
    pub(crate) disk_total_mib: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TpsSnapshot {
    pub(crate) tps: Option<f32>,
    pub(crate) mspt: Option<f32>,
    pub(crate) updated_at: u64,
    pub(crate) heap_mib: Option<u64>,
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
pub(crate) struct PlayerEntry {
    pub(crate) name: String,
    pub(crate) uuid: String,
    pub(crate) whitelisted: bool,
    pub(crate) operator: bool,
    pub(crate) banned: bool,
    pub(crate) source: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerActivityEntry {
    pub(crate) name: String,
    pub(crate) sessions: u32,
    pub(crate) last_seen_at: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AddonEntry {
    pub(crate) file_name: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) enabled: bool,
    pub(crate) metadata: String,
    pub(crate) compatibility: String,
    pub(crate) version: String,
    pub(crate) icon: Option<String>,
    pub(crate) ids: Vec<String>,
    pub(crate) needs: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorldEntry {
    pub(crate) name: String,
    pub(crate) size_mib: f64,
    pub(crate) modified_at: u64,
    pub(crate) has_level_data: bool,
    pub(crate) realm: String,
    pub(crate) world: String,
    pub(crate) inside_parent: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationHistoryEntry {
    pub(crate) server_id: String,
    pub(crate) action: String,
    pub(crate) detail: String,
    pub(crate) created_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditEntry {
    pub(crate) id: String,
    pub(crate) server_id: String,
    pub(crate) category: String,
    pub(crate) action: String,
    pub(crate) detail: String,
    pub(crate) created_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpgradeHistoryEntry {
    pub(crate) server_id: String,
    pub(crate) from_version: String,
    pub(crate) to_version: String,
    pub(crate) previous_jar: String,
    pub(crate) created_at: u64,
    pub(crate) from_core: Option<String>,
    pub(crate) to_core: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub(crate) from_build: String,
}

pub(crate) type RegionKey = (String, String, i32, i32);

#[derive(Clone, Debug, Default)]
pub(crate) struct ChunkFolder {
    pub(crate) folder: String,
    pub(crate) regions: HashMap<String, (u64, u64)>,
    pub(crate) entities: HashMap<String, (u64, u64)>,
}

pub(crate) type TileKey = (String, String, i32, i32, i32);

pub(crate) type CoarseKey = (String, String, i32, i32, usize, Option<(u64, u64)>);

pub(crate) struct Lru<K, V> {
    pub(crate) map: HashMap<K, (V, u64)>,
    pub(crate) clock: u64,
    pub(crate) cap: usize,
}

impl<K: std::hash::Hash + Eq, V> Lru<K, V> {
    pub(crate) fn new(cap: usize) -> Self {
        Lru { map: HashMap::new(), clock: 0, cap }
    }

    pub(crate) fn get(&mut self, key: &K) -> Option<&V> {
        self.clock += 1;
        let clock = self.clock;
        self.map.get_mut(key).map(|(value, used)| {
            *used = clock;
            &*value
        })
    }

    pub(crate) fn insert(&mut self, key: K, value: V) {
        self.clock += 1;
        self.map.insert(key, (value, self.clock));
        if self.map.len() > self.cap {
            let mut ages: Vec<u64> = self.map.values().map(|(_, used)| *used).collect();
            let gone = self.map.len() - self.cap * 3 / 4;
            let cut = *ages.select_nth_unstable(gone - 1).1;
            self.map.retain(|_, (_, used)| *used > cut);
        }
    }

    pub(crate) fn retain(&mut self, mut keep: impl FnMut(&K, &mut V) -> bool) {
        self.map.retain(|key, (value, _)| keep(key, value));
    }

    pub(crate) fn clear(&mut self) {
        self.map.clear();
    }
}

pub(crate) type RegionStamps = HashMap<(i32, i32), (u64, u64)>;

pub(crate) type MapIndex = HashMap<(String, String), Arc<RegionStamps>>;

pub(crate) struct AppState {
    pub(crate) processes: Arc<Mutex<HashMap<String, ManagedProcess>>>,
    pub(crate) crashed: Arc<Mutex<HashMap<String, String>>>,
    pub(crate) logs: Arc<Mutex<HashMap<String, Vec<ServerLogEvent>>>>,
    pub(crate) tps: Arc<Mutex<HashMap<String, TpsSnapshot>>>,
    pub(crate) cancelled_downloads: Arc<Mutex<HashSet<String>>>,
    pub(crate) remote_tailing: Arc<Mutex<HashSet<String>>>,
    pub(crate) remote_checked: Arc<Mutex<HashSet<String>>>,
    pub(crate) remote_unreachable: Arc<Mutex<HashSet<String>>>,
    pub(crate) remote_failures: Arc<Mutex<HashMap<String, u32>>>,
    pub(crate) remote_running: Arc<Mutex<HashMap<String, remote::Live>>>,
    pub(crate) remote_starting: Arc<Mutex<HashMap<String, std::time::Instant>>>,
    pub(crate) remote_kick: Arc<tokio::sync::Notify>,
    pub(crate) panel_live: Arc<Mutex<HashMap<String, remote::panel_live::PanelLive>>>,
    pub(crate) panel_checked: Arc<Mutex<HashSet<String>>>,
    pub(crate) panel_unreachable: Arc<Mutex<HashSet<String>>>,
    pub(crate) panel_sockets: Arc<Mutex<HashSet<String>>>,
    pub(crate) panel_backlog: Arc<Mutex<HashSet<String>>>,
    pub(crate) panel_kick: Arc<tokio::sync::Notify>,
    pub(crate) system: Arc<Mutex<System>>,
    pub(crate) map_cells: Arc<Mutex<Lru<RegionKey, Arc<world::worldmap::Tile>>>>,
    pub(crate) map_coarse: Arc<Mutex<Lru<CoarseKey, Arc<world::worldmap::Tile>>>>,
    pub(crate) map_tiles: Arc<Mutex<Lru<TileKey, Arc<Vec<u8>>>>>,
    pub(crate) map_palettes: Arc<Mutex<HashMap<String, Arc<world::worldmap::Palette>>>>,
    pub(crate) map_index: Arc<Mutex<MapIndex>>,
    pub(crate) resource_history: Arc<Mutex<HashMap<String, VecDeque<ResourceSample>>>>,
    pub(crate) spark_reports: Arc<Mutex<HashMap<String, server::spark::SparkReport>>>,
    pub(crate) pregen: Arc<Mutex<HashMap<String, world::pregen::PregenProgress>>>,
    pub(crate) chunk_stats: Arc<Mutex<HashMap<RegionKey, Arc<world::chunkstats::RegionStats>>>>,
    pub(crate) chunk_entities: Arc<Mutex<HashMap<RegionKey, Arc<world::chunkstats::Grid>>>>,
    pub(crate) chunk_folders: Arc<Mutex<HashMap<(String, String), ChunkFolder>>>,
}

#[derive(Clone, Copy, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceSample {
    pub(crate) at: u64,
    pub(crate) cpu_percent: f32,
    pub(crate) memory_mib: Option<u64>,
    pub(crate) tps: Option<f32>,
}
