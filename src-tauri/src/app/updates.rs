use crate::app::data_root::MonolabDirs;
use crate::app::locks::LockExt;
use crate::server::events::{self, AddonKind};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio_tungstenite::tungstenite::Message;

pub const MANIFEST_URLS: [&str; 2] =
    ["https://mnlab.cc/updates/updates.json", "https://github.com/chicodev11/Monolab/releases/download/updates/updates.json"];
const MIRROR: &str = "https://mnlab.cc/updates/";
pub const READY: &str = "app-updates-ready";
const SCHEMA: u32 = 1;
const ADDONS: &str = "addons";
const FORKS: &str = "forks";
const KEEP_ADDONS: usize = 2;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u32,
    #[serde(default)]
    pub addon: Option<AddonEntry>,
    #[serde(default)]
    pub fork: Option<ForkEntry>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AddonEntry {
    pub version: u32,
    pub min_app: String,
    #[serde(default)]
    pub notes: String,
    pub base: String,
    pub files: BTreeMap<String, AddonFile>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AddonFile {
    pub sha256: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_fork: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForkEntry {
    pub build: u32,
    pub min_app: String,
    #[serde(default)]
    pub notes: String,
    pub base: String,
    pub files: BTreeMap<String, ForkFile>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForkFile {
    pub name: String,
    pub sha256: String,
    pub size: u64,
}

pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, String> {
    let manifest: Manifest = serde_json::from_slice(bytes).map_err(|error| format!("The update list is malformed: {error}"))?;
    if manifest.schema != SCHEMA {
        return Err(format!("The update list has schema {}, this app reads {SCHEMA}.", manifest.schema));
    }
    Ok(manifest)
}

pub fn app_fits(min_app: &str, running: &str) -> bool {
    match (semver::Version::parse(min_app.trim()), semver::Version::parse(running.trim())) {
        (Ok(min), Ok(running)) => running >= min,
        _ => false,
    }
}

fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn updater_pubkey() -> Result<String, String> {
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|error| error.to_string())?;
    config["plugins"]["updater"]["pubkey"].as_str().map(str::to_string).ok_or_else(|| "The app has no updater key.".to_string())
}

fn decode_text(text: &str) -> Result<String, String> {
    use base64::Engine;
    let trimmed = text.trim();
    if trimmed.starts_with("untrusted comment:") {
        return Ok(trimmed.to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(trimmed.replace(['\r', '\n'], ""))
        .map_err(|error| format!("Not base64: {error}"))?;
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

pub fn verify_signature(bytes: &[u8], signature: &str, pubkey: &str) -> Result<(), String> {
    let key_text = decode_text(pubkey).map_err(|error| format!("The updater key is malformed: {error}"))?;
    let key = minisign_verify::PublicKey::decode(&key_text)
        .or_else(|_| minisign_verify::PublicKey::from_base64(key_text.lines().last().unwrap_or_default().trim()))
        .map_err(|error| format!("The updater key is malformed: {error}"))?;
    let signature_text = decode_text(signature).map_err(|error| format!("The update list's signature is malformed: {error}"))?;
    let signature = minisign_verify::Signature::decode(&signature_text)
        .map_err(|error| format!("The update list's signature is malformed: {error}"))?;
    key.verify(bytes, &signature, true).map_err(|error| format!("The update list's signature doesn't match: {error}"))
}

static RESOURCES: OnceLock<PathBuf> = OnceLock::new();

fn data_dir() -> Option<PathBuf> {
    crate::app::data_root::current()
}

fn addons_dir() -> Option<PathBuf> {
    data_dir().map(|dir| dir.join(ADDONS))
}

fn forks_dir() -> Option<PathBuf> {
    data_dir().map(|dir| dir.join(FORKS))
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn safe_addon_name(name: &str) -> bool {
    name.starts_with(events::PREFIX)
        && (name.ends_with(".jar") || name.ends_with(".wasm"))
        && name.len() <= 120
        && name.chars().all(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '.' | '-' | '_'))
}

fn safe_url_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 120 && name.chars().all(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '.' | '-' | '_'))
}

fn version_in_file(name: &str) -> Option<u32> {
    [AddonKind::Paper, AddonKind::NeoForge, AddonKind::Fabric, AddonKind::Pumpkin]
        .into_iter()
        .find_map(|kind| events::addon_version_in_name(kind, name))
}

fn record_name(version: u32) -> String {
    format!("addon-{version}.json")
}

fn downloaded_addons(dir: &Path) -> Vec<AddonEntry> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut found: Vec<AddonEntry> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let version: u32 = name.strip_prefix("addon-")?.strip_suffix(".json")?.parse().ok()?;
            let entry: AddonEntry = serde_json::from_slice(&fs::read(entry.path()).ok()?).ok()?;
            (entry.version == version).then_some(entry)
        })
        .collect();
    found.sort_by_key(|entry| std::cmp::Reverse(entry.version));
    found
}

fn read_build(path: &Path) -> Option<u32> {
    let value: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    value["build"].as_u64().and_then(|build| u32::try_from(build).ok())
}

pub fn local_fork_build() -> u32 {
    forks_dir()
        .and_then(|dir| read_build(&dir.join("fork.json")))
        .or_else(|| RESOURCES.get().and_then(|dir| read_build(&dir.join(FORKS).join("fork.json"))))
        .unwrap_or(0)
}

fn pending_fork_build() -> Option<u32> {
    let dir = forks_dir()?;
    dir.join(format!("{}.new", exe("pumpkin"))).is_file().then(|| read_build(&dir.join("fork.json.new"))).flatten()
}

pub struct Addons {
    downloaded: Vec<AddonEntry>,
    addons: Option<PathBuf>,
    resources: Option<PathBuf>,
    fork: u32,
}

pub fn current_addon(app: &AppHandle) -> Addons {
    let _ = app.path().monolab_data_dir();
    current()
}

pub fn current() -> Addons {
    let addons = addons_dir();
    Addons {
        downloaded: addons.as_deref().map(downloaded_addons).unwrap_or_default(),
        addons,
        resources: RESOURCES.get().cloned(),
        fork: local_fork_build(),
    }
}

impl Addons {
    pub fn pick(&self, kind: AddonKind, game: &str) -> Option<(u32, String)> {
        let addons = self.addons.clone();
        choose(kind, game, events::ADDON_VERSION, &self.downloaded, self.fork, |name| {
            addons.as_ref().is_some_and(|dir| dir.join(name).is_file())
        })
    }

    pub fn resolve(&self, name: &str) -> Option<PathBuf> {
        if !safe_addon_name(name) {
            return None;
        }
        let bundled = self.resources.as_ref().map(|dir| dir.join("resources"));
        let found = [self.addons.as_ref(), bundled.as_ref(), self.resources.as_ref()]
            .into_iter()
            .flatten()
            .map(|dir| dir.join(name))
            .find(|path| path.is_file());
        found
    }
}

fn choose(
    kind: AddonKind,
    game: &str,
    bundled: u32,
    downloaded: &[AddonEntry],
    fork: u32,
    present: impl Fn(&str) -> bool,
) -> Option<(u32, String)> {
    for entry in downloaded.iter().filter(|entry| entry.version > bundled) {
        let Some(name) = events::jar_name(kind, game, entry.version) else { continue };
        let Some(file) = entry.files.get(&name) else { continue };
        if kind == AddonKind::Pumpkin && file.min_fork.is_some_and(|needed| needed > fork) {
            continue;
        }
        if present(&name) {
            return Some((entry.version, name));
        }
    }
    events::jar_name(kind, game, bundled).map(|name| (bundled, name))
}

fn have_addon() -> u32 {
    let downloaded = addons_dir().as_deref().map(downloaded_addons).unwrap_or_default();
    downloaded.first().map(|entry| entry.version).unwrap_or(0).max(events::ADDON_VERSION)
}

fn have_fork() -> u32 {
    local_fork_build().max(pending_fork_build().unwrap_or(0))
}

fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).user_agent("Monolab").build().expect("http client")
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn check_digest(got_size: u64, want_size: u64, got_sha256: &str, want_sha256: &str) -> Result<(), String> {
    if got_size != want_size {
        return Err(format!("Expected {want_size} bytes, got {got_size}."));
    }
    if !got_sha256.eq_ignore_ascii_case(want_sha256.trim()) {
        return Err("The file's sha256 doesn't match the update list.".into());
    }
    Ok(())
}

fn file_matches(path: &Path, sha256: &str, size: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else { return false };
    if meta.len() != size {
        return false;
    }
    let Ok(bytes) = fs::read(path) else { return false };
    check_digest(bytes.len() as u64, size, &hex(&Sha256::digest(&bytes)), sha256).is_ok()
}

async fn download(url: &str, dest: &Path, sha256: &str, size: u64) -> Result<(), String> {
    let part = dest.with_file_name(format!("{}.part", dest.file_name().and_then(|name| name.to_str()).unwrap_or("download")));
    let result = async {
        let mut response = http()
            .get(url)
            .timeout(Duration::from_secs(15 * 60))
            .send()
            .await
            .and_then(|reply| reply.error_for_status())
            .map_err(|error| format!("Could not download {url}: {error}"))?;
        let mut file = fs::File::create(&part).map_err(|error| error.to_string())?;
        let mut hasher = Sha256::new();
        let mut got = 0u64;
        while let Some(chunk) = response.chunk().await.map_err(|error| format!("The download stopped: {error}"))? {
            got += chunk.len() as u64;
            if got > size {
                return Err(format!("{url} is bigger than the update list says."));
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|error| error.to_string())?;
        }
        file.flush().map_err(|error| error.to_string())?;
        drop(file);
        check_digest(got, size, &hex(&hasher.finalize()), sha256)?;
        fs::rename(&part, dest).map_err(|error| error.to_string())
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

fn file_url(base: &str, name: &str) -> Result<String, String> {
    if !base.starts_with("https://") || !safe_url_name(name) {
        return Err(format!("The update list points at an unusable address for {name}."));
    }
    Ok(format!("{}/{name}", base.trim_end_matches('/')))
}

fn file_urls(folder: &str, base: &str, name: &str) -> Result<Vec<String>, String> {
    let origin = file_url(base, name)?;
    let mirror = format!("{MIRROR}{folder}/{name}");
    Ok(if mirror == origin { vec![origin] } else { vec![mirror, origin] })
}

async fn download_any(urls: &[String], dest: &Path, sha256: &str, size: u64) -> Result<(), String> {
    let mut problems = Vec::new();
    for url in urls {
        match download(url, dest, sha256, size).await {
            Ok(()) => return Ok(()),
            Err(error) => problems.push(error),
        }
    }
    Err(problems.join(" "))
}

async fn fetch_manifest() -> Result<Manifest, String> {
    let get = |url: String| async move {
        http()
            .get(&url)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .and_then(|reply| reply.error_for_status())
            .map_err(|error| format!("Could not read {url}: {error}"))?
            .bytes()
            .await
            .map_err(|error| error.to_string())
    };
    let key = updater_pubkey()?;
    let mut problems = Vec::new();
    for url in MANIFEST_URLS {
        let (body, signature) = tokio::join!(get(url.to_string()), get(format!("{url}.sig")));
        let read = match (body, signature) {
            (Ok(body), Ok(signature)) => {
                verify_signature(&body, &String::from_utf8_lossy(&signature), &key).and_then(|()| parse_manifest(&body))
            }
            (Err(error), _) | (_, Err(error)) => Err(error),
        };
        match read {
            Ok(manifest) => return Ok(manifest),
            Err(error) => problems.push(error),
        }
    }
    Err(problems.join(" "))
}

async fn download_addon(dir: &Path, entry: &AddonEntry) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    for (name, file) in &entry.files {
        if !safe_addon_name(name) || version_in_file(name) != Some(entry.version) {
            return Err(format!("The update list names an unexpected add-on file: {name}"));
        }
        let dest = dir.join(name);
        if file_matches(&dest, &file.sha256, file.size) {
            continue;
        }
        download_any(&file_urls(&format!("addon-{}", entry.version), &entry.base, name)?, &dest, &file.sha256, file.size).await?;
    }
    let record = serde_json::to_vec_pretty(entry).map_err(|error| error.to_string())?;
    let temp = dir.join(format!("{}.part", record_name(entry.version)));
    fs::write(&temp, record).map_err(|error| error.to_string())?;
    fs::rename(&temp, dir.join(record_name(entry.version))).map_err(|error| error.to_string())?;
    prune_addons(dir);
    Ok(())
}

fn prune_addons(dir: &Path) {
    let all = downloaded_addons(dir);
    let kept: Vec<&AddonEntry> = all.iter().take(KEEP_ADDONS).collect();
    let keep = |name: &str| kept.iter().any(|entry| entry.files.contains_key(name));
    for old in all.iter().skip(KEEP_ADDONS) {
        for name in old.files.keys().filter(|name| safe_addon_name(name) && !keep(name)) {
            let _ = fs::remove_file(dir.join(name));
        }
        let _ = fs::remove_file(dir.join(record_name(old.version)));
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let listed = keep(&name) || kept.iter().any(|one| record_name(one.version) == name);
            if name.ends_with(".part") || (safe_addon_name(&name) && !listed) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

async fn download_fork(dir: &Path, entry: &ForkEntry, file: &ForkFile) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let program = dir.join(format!("{}.new", exe("pumpkin")));
    let record = dir.join("fork.json.new");
    let _ = fs::remove_file(&record);
    download(&file_url(&entry.base, &file.name)?, &program, &file.sha256, file.size).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&program, fs::Permissions::from_mode(0o755));
    }
    fs::write(&record, json!({ "build": entry.build }).to_string()).map_err(|error| error.to_string())
}

static SWAP: Mutex<()> = Mutex::new(());

pub fn swap_fork(app: &AppHandle) -> bool {
    let _guard = SWAP.locked();
    let Some(dir) = forks_dir() else { return false };
    let new = dir.join(format!("{}.new", exe("pumpkin")));
    let new_record = dir.join("fork.json.new");
    if !new.is_file() || read_build(&new_record).is_none() {
        return false;
    }
    let target = dir.join(exe("pumpkin"));
    if target.is_file() && crate::pumpkin_exe_in_use(app, &target) {
        return false;
    }
    let old = dir.join(format!("{}.old", exe("pumpkin")));
    let _ = fs::remove_file(&old);
    if target.is_file() && fs::rename(&target, &old).is_err() {
        return false;
    }
    if let Err(error) = fs::rename(&new, &target) {
        eprintln!("Monolab: could not put the new PumpkinMC fork in place: {error}");
        let _ = fs::rename(&old, &target);
        return false;
    }
    if let Err(error) = fs::rename(&new_record, dir.join("fork.json")) {
        eprintln!("Monolab: could not record the new fork build: {error}");
    }
    let _ = fs::remove_file(&old);
    true
}

pub fn before_pumpkin_start(app: &AppHandle, server: &Path, server_jar: Option<&str>) {
    swap_fork(app);
    let dest = server.join(crate::server::cores::PUMPKIN_EXE);
    if server_jar.is_some_and(|jar| server.join(jar) != dest) {
        return;
    }
    let Some(source) = crate::addons::forks::find("pumpkin") else { return };
    let _guard = SWAP.locked();
    let (Ok(from), to) = (fs::metadata(&source), fs::metadata(&dest).ok()) else { return };
    let behind = match to {
        None => true,
        Some(to) => from.len() != to.len() || matches!((from.modified(), to.modified()), (Ok(new), Ok(old)) if new > old),
    };
    if !behind {
        return;
    }
    let part = server.join(format!("{}.part", crate::server::cores::PUMPKIN_EXE));
    let copied = fs::copy(&source, &part).and_then(|_| fs::rename(&part, &dest));
    if let Err(error) = copied {
        let _ = fs::remove_file(&part);
        eprintln!("Monolab: could not refresh {}: {error}", dest.display());
    }
}

static CHECKING: AtomicBool = AtomicBool::new(false);

pub async fn fetch_fork(app: &AppHandle) -> Result<PathBuf, String> {
    while CHECKING.swap(true, Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    let result = fetch_fork_once(app).await;
    CHECKING.store(false, Ordering::SeqCst);
    result
}

async fn fetch_fork_once(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(found) = crate::addons::forks::find("pumpkin") {
        return Ok(found);
    }
    let unpublished = || "No PumpkinMC fork build has been published yet.".to_string();
    let manifest = fetch_manifest().await.map_err(|error| format!("{} ({error})", unpublished()))?;
    let fork = manifest.fork.as_ref().ok_or_else(unpublished)?;
    if !app_fits(&fork.min_app, app_version()) {
        return Err(format!("The PumpkinMC fork needs Monolab {} or newer. Update the app first.", fork.min_app));
    }
    let file = fork.files.get(&platform()).ok_or_else(|| format!("No PumpkinMC fork build is published for {}.", platform()))?;
    let dir = forks_dir().ok_or("Monolab's data folder isn't ready.")?;
    download_fork(&dir, fork, file).await?;
    let handle = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || swap_fork(&handle)).await;
    crate::addons::forks::find("pumpkin").ok_or_else(|| "The PumpkinMC fork was downloaded but could not be put in place.".to_string())
}

pub async fn check(app: &AppHandle) -> Result<(), String> {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = check_once(app).await;
    CHECKING.store(false, Ordering::SeqCst);
    if let Err(error) = &result {
        eprintln!("Monolab: update check: {error}");
    }
    result
}

async fn check_once(app: &AppHandle) -> Result<(), String> {
    let manifest = fetch_manifest().await?;
    let data = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    if let Some(addon) = manifest.addon.as_ref().filter(|addon| addon.version > have_addon() && app_fits(&addon.min_app, app_version())) {
        download_addon(&data.join(ADDONS), addon).await?;
        let _ = app.emit(READY, json!({ "kind": "addon", "version": addon.version }));
    }
    if let Some(fork) = manifest.fork.as_ref().filter(|fork| fork.build > have_fork() && app_fits(&fork.min_app, app_version())) {
        if let Some(file) = fork.files.get(&platform()) {
            download_fork(&data.join(FORKS), fork, file).await?;
            let handle = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || swap_fork(&handle)).await;
            let _ = app.emit(READY, json!({ "kind": "fork", "version": fork.build }));
        }
    }
    Ok(())
}

static GENERATION: AtomicU64 = AtomicU64::new(0);
static CONNECTED: AtomicBool = AtomicBool::new(false);
static TAB_OPENS: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
static SERVICE: Mutex<Option<String>> = Mutex::new(None);
const SERVICE_EVENT: &str = "service-state";

fn remember_service(app: &AppHandle, value: Option<&Value>) {
    let text = value.map(Value::to_string);
    let changed = {
        let mut held = SERVICE.locked();
        let changed = *held != text;
        held.clone_from(&text);
        changed
    };
    if changed {
        let _ = app.emit(SERVICE_EVENT, text);
    }
}

#[tauri::command]
#[specta::specta]
pub fn service_state() -> Option<String> {
    SERVICE.locked().clone()
}
const TABS_EVERY: Duration = Duration::from_secs(15 * 60);

pub fn count_tab(tab: &str) {
    let ok =
        !tab.is_empty() && tab.len() <= 24 && tab.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if !ok {
        return;
    }
    let mut opens = TAB_OPENS.locked();
    if opens.len() < 40 || opens.contains_key(tab) {
        let count = opens.entry(tab.to_string()).or_insert(0);
        *count = (*count + 1).min(10_000);
    }
}

fn tabs_message(counting: bool) -> Option<String> {
    let mut opens = TAB_OPENS.locked();
    if !counting {
        opens.clear();
        return None;
    }
    if opens.is_empty() {
        return None;
    }
    let counts = std::mem::take(&mut *opens);
    Some(json!({ "type": "tabs", "counts": counts }).to_string())
}

fn live() -> &'static Mutex<Option<tauri::async_runtime::JoinHandle<()>>> {
    static LIVE: OnceLock<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(None))
}

pub fn init(app: &AppHandle) {
    if let Ok(resources) = app.path().resource_dir() {
        let _ = RESOURCES.set(resources);
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        swap_fork(&handle);
    });
    start(app);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        if !CONNECTED.load(Ordering::SeqCst) {
            let _ = check(&handle).await;
        }
    });
}

pub fn start(app: &AppHandle) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        let mut wait = 5u64;
        loop {
            if GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
            let started = std::time::Instant::now();
            let _ = session(&app).await;
            if started.elapsed() > Duration::from_secs(60) {
                wait = 5;
            }
            tokio::time::sleep(Duration::from_secs(wait)).await;
            wait = (wait * 2).min(300);
        }
    });
    if let Some(old) = live().locked().replace(task) {
        old.abort();
    }
}

pub fn reconnect(app: &AppHandle) {
    start(app);
}

pub fn stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Some(task) = live().locked().take() {
        task.abort();
    }
}

fn install_id(app: &AppHandle) -> Option<String> {
    if !crate::read_app_settings(app).anonymous_stats {
        return None;
    }
    let path = app.path().monolab_data_dir().ok()?.join("install-id");
    if let Ok(text) = fs::read_to_string(&path) {
        let text = text.trim().to_string();
        if valid_install_id(&text) {
            return Some(text);
        }
    }
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    let id = hex(&bytes);
    fs::write(&path, &id).ok()?;
    Some(id)
}

fn valid_install_id(text: &str) -> bool {
    text.len() == 32 && text.chars().all(|letter| matches!(letter, '0'..='9' | 'a'..='f'))
}

pub fn hello(app: &AppHandle) -> Value {
    json!({
        "type": "hello",
        "app": app_version(),
        "addon": have_addon(),
        "fork": local_fork_build(),
        "os": platform(),
        "install": install_id(app),
    })
}

async fn session(app: &AppHandle) -> Result<(), String> {
    let base = crate::monolink::account::server();
    let url = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}/v2/app")
    } else {
        format!("ws://{}/v2/app", base.trim_start_matches("http://"))
    };
    let connector = if url.starts_with("wss://") {
        use rustls_platform_verifier::BuilderVerifierExt;
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|error| error.to_string())?
            .with_platform_verifier()
            .map_err(|error| error.to_string())?
            .with_no_client_auth();
        tokio_tungstenite::Connector::Rustls(Arc::new(config))
    } else {
        tokio_tungstenite::Connector::Plain
    };
    let (socket, _) =
        tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async_tls_with_config(url, None, false, Some(connector)))
            .await
            .map_err(|_| "timeout".to_string())?
            .map_err(|error| error.to_string())?;
    let (mut sink, mut source) = socket.split();
    let hello = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || hello(&app)).await.map_err(|error| error.to_string())?
    };
    sink.send(Message::Text(hello.to_string().into())).await.map_err(|error| error.to_string())?;
    CONNECTED.store(true, Ordering::SeqCst);
    let mut fresh = true;
    let counting = hello["install"].is_string();
    let mut ping = tokio::time::interval(Duration::from_secs(60));
    ping.tick().await;
    let mut tabs = tokio::time::interval(TABS_EVERY);
    tabs.tick().await;
    loop {
        tokio::select! {
            incoming = tokio::time::timeout(Duration::from_secs(180), source.next()) => {
                let Ok(Some(Ok(message))) = incoming else { return Err("closed".into()) };
                let Message::Text(text) = message else { continue };
                let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                if value["type"].as_str() == Some("service") {
                    remember_service(app, Some(&value));
                } else if fresh && value["type"].as_str() == Some("updates") {
                    fresh = false;
                    remember_service(app, value.get("service").filter(|one| one.is_object()));
                }
                if value["type"].as_str() == Some("updates") && newer_than_held(&value) {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = check(&app).await;
                    });
                }
            }
            _ = ping.tick() => {
                if sink.send(Message::Text(json!({ "type": "ping" }).to_string().into())).await.is_err() {
                    return Err("closed".into());
                }
            }
            _ = tabs.tick() => {
                if let Some(text) = tabs_message(counting) {
                    if sink.send(Message::Text(text.into())).await.is_err() {
                        return Err("closed".into());
                    }
                }
            }
        }
    }
}

fn newer_than_held(message: &Value) -> bool {
    let addon = message["addon"].as_u64().unwrap_or(0);
    let fork = message["fork"].as_u64().unwrap_or(0);
    addon > u64::from(have_addon()) || fork > u64::from(have_fork())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Signer;

    const SAMPLE: &str = r#"{
      "schema": 1,
      "addon": {
        "version": 42, "minApp": "1.0.2", "notes": "short English line",
        "base": "https://github.com/chicodev11/Monolab/releases/download/addon-42/",
        "files": { "Monolab-42.jar": { "sha256": "ab", "size": 640706 },
                   "Monolab-pumpkin-26.63-42.wasm": { "sha256": "cd", "size": 1, "minFork": 3 } }
      },
      "fork": {
        "build": 3, "minApp": "1.0.2", "notes": "",
        "base": "https://github.com/chicodev11/Monolab/releases/download/fork-3/",
        "files": { "windows-x86_64": { "name": "pumpkin-windows-x86_64.exe", "sha256": "ef", "size": 1 } }
      }
    }"#;

    #[test]
    fn parses_the_manifest_and_compares_min_app() {
        let manifest = parse_manifest(SAMPLE.as_bytes()).unwrap();
        let addon = manifest.addon.as_ref().unwrap();
        assert_eq!(addon.version, 42);
        assert_eq!(addon.files["Monolab-pumpkin-26.63-42.wasm"].min_fork, Some(3));
        assert_eq!(addon.files["Monolab-42.jar"].min_fork, None);
        let fork = manifest.fork.as_ref().unwrap();
        assert_eq!(fork.build, 3);
        assert_eq!(fork.files["windows-x86_64"].name, "pumpkin-windows-x86_64.exe");
        assert!(app_fits("1.0.2", "1.0.2"));
        assert!(app_fits("1.0.2", "1.0.10"));
        assert!(app_fits("1.0.2", "1.1.0"));
        assert!(!app_fits("1.0.2", "1.0.1"));
        assert!(!app_fits("1.0.2", "1.0.2-beta.1"));
        assert!(!app_fits("soon", "1.0.2"));
        assert!(parse_manifest(br#"{"schema":2}"#).is_err());
        assert!(parse_manifest(b"not json").is_err());
    }

    fn keys() -> (ed25519_dalek::SigningKey, String, [u8; 8]) {
        use base64::Engine;
        let secret = ed25519_dalek::SigningKey::from_bytes(&[7u8; 32]);
        let keynum = [1, 2, 3, 4, 5, 6, 7, 8];
        let mut raw = b"Ed".to_vec();
        raw.extend_from_slice(&keynum);
        raw.extend_from_slice(&secret.verifying_key().to_bytes());
        let file = format!("untrusted comment: test key\n{}\n", base64::engine::general_purpose::STANDARD.encode(raw));
        (secret, base64::engine::general_purpose::STANDARD.encode(file), keynum)
    }

    fn sign(secret: &ed25519_dalek::SigningKey, keynum: [u8; 8], data: &[u8]) -> String {
        use base64::Engine;
        let engine = base64::engine::general_purpose::STANDARD;
        let signature = secret.sign(data).to_bytes();
        let mut line = b"Ed".to_vec();
        line.extend_from_slice(&keynum);
        line.extend_from_slice(&signature);
        let comment = "timestamp:1";
        let mut global = signature.to_vec();
        global.extend_from_slice(comment.as_bytes());
        let global = secret.sign(&global).to_bytes();
        let file = format!("untrusted comment: sig\n{}\ntrusted comment: {comment}\n{}\n", engine.encode(line), engine.encode(global));
        engine.encode(file)
    }

    #[test]
    fn rejects_a_bad_signature() {
        let (secret, pubkey, keynum) = keys();
        let good = sign(&secret, keynum, SAMPLE.as_bytes());
        assert!(verify_signature(SAMPLE.as_bytes(), &good, &pubkey).is_ok());
        assert!(verify_signature(b"{\"schema\":1}", &good, &pubkey).is_err());
        let other = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        assert!(verify_signature(SAMPLE.as_bytes(), &sign(&other, keynum, SAMPLE.as_bytes()), &pubkey).is_err());
        assert!(verify_signature(SAMPLE.as_bytes(), "not a signature", &pubkey).is_err());
        assert!(verify_signature(SAMPLE.as_bytes(), "", &pubkey).is_err());
        assert!(verify_signature(SAMPLE.as_bytes(), &good, &updater_pubkey().unwrap()).is_err());
    }

    fn entry(version: u32, files: &[(&str, Option<u32>)]) -> AddonEntry {
        AddonEntry {
            version,
            min_app: "1.0.0".into(),
            notes: String::new(),
            base: "https://example.invalid/".into(),
            files: files
                .iter()
                .map(|(name, min_fork)| (name.to_string(), AddonFile { sha256: "00".into(), size: 1, min_fork: *min_fork }))
                .collect(),
        }
    }

    #[test]
    fn chooses_the_version_per_kind() {
        let fork = crate::addons::forks::PUMPKIN_FORK;
        let downloaded = vec![
            entry(43, &[("Monolab-43.jar", None), ("Monolab-pumpkin-26.63-43.wasm", Some(5))]),
            entry(42, &[("Monolab-42.jar", None), ("Monolab-pumpkin-26.63-42.wasm", Some(3))]),
        ];
        let all = |_: &str| true;
        assert_eq!(choose(AddonKind::Paper, "1.21.1", 41, &downloaded, 0, all), Some((43, "Monolab-43.jar".into())));
        assert_eq!(choose(AddonKind::Pumpkin, fork, 41, &downloaded, 5, all), Some((43, "Monolab-pumpkin-26.63-43.wasm".into())));
        assert_eq!(choose(AddonKind::Pumpkin, fork, 41, &downloaded, 4, all), Some((42, "Monolab-pumpkin-26.63-42.wasm".into())));
        assert_eq!(choose(AddonKind::Pumpkin, fork, 41, &downloaded, 0, all), Some((41, "Monolab-pumpkin-26.63-41.wasm".into())));
        let only_42 = |name: &str| name.contains("-42");
        assert_eq!(choose(AddonKind::Paper, "1.21.1", 41, &downloaded, 0, only_42), Some((42, "Monolab-42.jar".into())));
        assert_eq!(choose(AddonKind::NeoForge, "1.21.1", 41, &downloaded, 0, all), Some((41, "Monolab-mod-mc1_21_1-41.jar".into())));
        assert_eq!(choose(AddonKind::Paper, "1.21.1", 43, &downloaded, 0, all), Some((43, "Monolab-43.jar".into())));
        assert_eq!(choose(AddonKind::Paper, "1.21.1", 44, &downloaded, 0, all), Some((44, "Monolab-44.jar".into())));
        assert_eq!(choose(AddonKind::NeoForge, "1.20.1", 41, &downloaded, 0, all), None);
    }

    #[test]
    fn rejects_a_sha256_or_size_mismatch() {
        let bytes = b"monolab add-on";
        let right = hex(&Sha256::digest(bytes));
        assert!(check_digest(bytes.len() as u64, bytes.len() as u64, &right, &right).is_ok());
        assert!(check_digest(bytes.len() as u64, bytes.len() as u64, &right, &right.to_uppercase()).is_ok());
        let wrong = hex(&Sha256::digest(b"something else"));
        assert!(check_digest(bytes.len() as u64, bytes.len() as u64, &right, &wrong).is_err());
        assert!(check_digest(bytes.len() as u64, 3, &right, &right).is_err());
        let dir = std::env::temp_dir().join(format!("monolab-updates-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Monolab-42.jar");
        fs::write(&path, bytes).unwrap();
        assert!(file_matches(&path, &right, bytes.len() as u64));
        assert!(!file_matches(&path, &wrong, bytes.len() as u64));
        assert!(!file_matches(&path, &right, 1));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_the_newest_two_versions() {
        let dir = std::env::temp_dir().join(format!("monolab-updates-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for version in [42u32, 43, 44] {
            let name = format!("Monolab-{version}.jar");
            fs::write(dir.join(&name), b"x").unwrap();
            fs::write(dir.join(record_name(version)), serde_json::to_vec(&entry(version, &[(&name, None)])).unwrap()).unwrap();
        }
        fs::write(dir.join("Monolab-45.jar.part"), b"x").unwrap();
        prune_addons(&dir);
        assert!(!dir.join("Monolab-42.jar").exists());
        assert!(!dir.join(record_name(42)).exists());
        assert!(dir.join("Monolab-43.jar").is_file());
        assert!(dir.join("Monolab-44.jar").is_file());
        assert!(!dir.join("Monolab-45.jar.part").exists());
        assert_eq!(downloaded_addons(&dir).iter().map(|one| one.version).collect::<Vec<_>>(), vec![44, 43]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_and_ids() {
        assert!(safe_addon_name("Monolab-pumpkin-26.63-42.wasm"));
        assert!(!safe_addon_name("../Monolab-42.jar"));
        assert!(!safe_addon_name("Other-42.jar"));
        assert!(valid_install_id("0123456789abcdef0123456789abcdef"));
        assert!(!valid_install_id("0123456789ABCDEF0123456789abcdef"));
        assert!(file_url("http://x/", "a.jar").is_err());
        assert_eq!(file_url("https://x/r/", "Monolab-42.jar").unwrap(), "https://x/r/Monolab-42.jar");
        assert_eq!(
            file_urls("addon-42", "https://github.com/a/releases/download/addon-42/", "Monolab-42.jar").unwrap(),
            vec![
                "https://mnlab.cc/updates/addon-42/Monolab-42.jar".to_string(),
                "https://github.com/a/releases/download/addon-42/Monolab-42.jar".to_string()
            ]
        );
        assert_eq!(
            file_urls("addon-2", "https://mnlab.cc/updates/addon-2/", "Monolab-2.jar").unwrap(),
            vec!["https://mnlab.cc/updates/addon-2/Monolab-2.jar".to_string()]
        );
        assert!(file_urls("addon-1", "http://x/", "a.jar").is_err());
    }
}
