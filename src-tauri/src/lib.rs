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
use crate::app::locks::LockExt;
use addons::commands::*;
use addons::friendpack::*;
use addons::pending::*;
use agent::commands::*;
use app::api::*;
use app::commands::*;
use app::settings::*;
use backups::commands::*;
use files::browse::*;
use files::commands::*;
use files::folders::*;
use files::proposing::*;
use monolink::commands::*;
use monolink::upload::*;
use network::commands::*;
use remote::commands::*;
use remote::far::*;
use remote::panels::*;
use server::clips::*;
use server::commands::*;
use server::conduct::*;
use server::culprit::*;
use server::detect::*;
use server::drive::*;
use server::model::*;
use server::player_saves::*;
use server::player_times::*;
use server::run::*;
use server::schedule::*;
use server::trial::*;
use server::watch::*;
use studio::commands::*;
use studio::host::*;
use web::commands::*;
use web::invoke::*;
use world::commands::*;
use world::extcode::*;
use world::mappacks::*;
use world::ores::*;
use world::past::*;
use world::surface::*;
use world::terrain::*;
use world::things::*;
use world::tiles::*;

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
    process::{Command, Stdio},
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
    INSTANCE_STORE.locked()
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
    if server::culprit::quiet(server_id) {
        return Ok(());
    }
    static LAST: Mutex<Option<HashMap<(String, String), u64>>> = Mutex::new(None);
    let now = unix_now();
    {
        let mut last = LAST.locked();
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
    let name = instance_by_id(app, server_id).map_or_else(|_| "Monolab".to_string(), |one| one.name);
    app::webhook::send(app, server_id, &name, &kind.to_ascii_lowercase(), message);
    Ok(())
}

fn record_automation(server_id: &str, action: &str, detail: &str) {
    let entry =
        AutomationHistoryEntry { server_id: server_id.into(), action: action.into(), detail: detail.into(), created_at: unix_now() };
    if let Err(error) = app::db::with(|db| db.add_automation(&entry)) {
        eprintln!("Monolab: could not record automation: {error}");
    }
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
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let entry = AuditEntry {
        id: format!("audit-{millis}"),
        server_id: server_id.into(),
        category: category.into(),
        action: action.into(),
        detail: detail.chars().take(500).collect(),
        created_at: unix_now(),
    };
    if let Err(error) = app::db::with(|db| db.add_audit(&entry)) {
        eprintln!("Monolab: could not record activity: {error}");
    }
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

static SYNC_SEEN: std::sync::LazyLock<Mutex<HashMap<String, addons::content_sync::Listing>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

fn sync_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("content-sync.json"))
}

async fn sync_link(app: &AppHandle, id: &str, link_id: &str) -> Result<String, String> {
    let key = format!("{id}/{link_id}");
    if !SYNC_BUSY.locked().insert(key.clone()) {
        return Ok("Already copying.".into());
    }
    let done = sync_link_inner(app, id, link_id).await;
    SYNC_BUSY.locked().remove(&key);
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
                    let mut seen = SYNC_SEEN.locked();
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

fn start_far_rewind_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(45)).await;
            let instances = load_instances(&app).unwrap_or_default();
            for instance in instances.iter().filter(|one| !one.remote_host.is_empty() && one.panel_host.is_empty()) {
                let away = ssh_paused(&app, &instance.remote_host)
                    || app.state::<AppState>().remote_unreachable.locked().contains(&instance.remote_host);
                if away || rewind_off_marker(&app, &instance.id).map(|one| one.exists()).unwrap_or(true) {
                    continue;
                }
                let found = far_rewind_scan(&app, instance).await.unwrap_or(0);
                if found > 0 {
                    let _ = app.emit("rewind-changed", serde_json::json!({ "serverId": instance.id, "count": found }));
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
                let _held = REWIND_LOCK.locked();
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
    summary: String,
    icon_url: Option<String>,
    compatibility: String,
    warn: bool,
    version: String,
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
    !operation_id.is_empty() && app.state::<AppState>().cancelled_downloads.locked().contains(operation_id)
}

const CONSOLE_FLAGS: [&str; 4] = ["-Dstdin.encoding=UTF-8", "-Dterminal.ansi=true", "-Duser.language=en", "-Duser.country=US"];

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
        running: state.processes.locked().contains_key(&instance.id),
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
    let running: HashSet<String> = state.processes.locked().keys().cloned().collect();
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
    state.processes.locked().contains_key(id)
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
struct PregenStatus {
    ready: bool,
    installed: bool,
    available: bool,
    worlds: Vec<String>,
    spawn: Option<[i32; 2]>,
    progress: Option<world::pregen::PregenProgress>,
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
    let listed = state.remote_running.locked().contains_key(&instance.id);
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
    y: f64,
    z: f64,
    saved_at: u64,
    last_death: Option<world::nbt::LastDeath>,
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

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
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

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
struct AddonUpdateResult {
    applied: usize,
    queued: usize,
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
    bookmarks_path(app).map(|path| app::store::read_or_default(&path)).unwrap_or_default()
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

fn shutdown_managed_servers(app: &AppHandle, only: &dyn Fn(&ManagedProcess) -> bool) {
    let state = app.state::<AppState>();
    let pending: HashSet<String> = {
        let mut processes = state.processes.locked();
        for process in processes.values_mut().filter(|one| only(one)) {
            let _ = process.send_stop();
            if process.stop_requested_at.is_none() {
                process.stop_requested_at = Some(SystemTime::now());
            }
        }
        processes.iter().filter(|(_, one)| only(one)).map(|(id, _)| id.clone()).collect()
    };
    if pending.is_empty() {
        return;
    }
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        {
            let mut processes = state.processes.locked();
            processes.retain(|id, process| !pending.contains(id) || !matches!(process.console.try_wait(), Ok(Some(_))));
            if !processes.keys().any(|id| pending.contains(id)) {
                return;
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(250));
    }
    let mut processes = state.processes.locked();
    for (_, process) in processes.iter_mut().filter(|(id, _)| pending.contains(*id)) {
        kill_process_tree(process.pid);
        process.console.kill();
    }
    processes.retain(|id, _| !pending.contains(id));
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
    if first.as_deref() == Some(server::keeper::FLAG) {
        std::process::exit(server::keeper::keep());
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
            pregen: Arc::new(Mutex::new(HashMap::new())),
            chunk_stats: Arc::new(Mutex::new(HashMap::new())),
            chunk_entities: Arc::new(Mutex::new(HashMap::new())),
            chunk_folders: Arc::new(Mutex::new(HashMap::new())),
        })
        .manage(web::Running::default())
        .manage(WebEvents::default())
        .setup(|app| {
            app::data_root::init(app.handle());
            if let Ok(root) = app.path().monolab_data_dir() {
                app::db::open(&root);
                world::artstore::tidy_later();
                world::terrain::watch(app.handle().clone());
            }
            app::tray::build(app.handle())?;
            fit_main_to_screen(app.handle());
            app::revive::watch(app.handle());
            let updated = app.path().monolab_data_dir().is_ok_and(|root| app::tray::just_updated(&root, env!("CARGO_PKG_VERSION")));
            if updated || !std::env::args().any(|one| one == app::tray::HIDDEN_ARG) {
                app::tray::show_main(app.handle());
            }
            addons::forks::init(app.handle());
            app::updates::init(app.handle());
            if let Ok(root) = app.path().monolab_data_dir() {
                let ids: Vec<String> = load_instances(app.handle()).unwrap_or_default().into_iter().map(|one| one.id).collect();
                agent::tidy::tidy(&root, &ids);
            }
            let handle = app.handle().clone();
            app.manage(app::logbatch::Batcher::start(move |batch: Vec<ServerLogEvent>| {
                remember_for_web(&handle, app::logbatch::EVENT, &batch);
                let _ = handle.emit(app::logbatch::EVENT, batch);
            }));
            attach_kept_servers(app.handle());
            server::culprit::clear_left(app.handle().clone());
            start_backup_scheduler(app.handle().clone());
            start_lag_watcher(app.handle().clone());
            network::guard::start_net_watcher(app.handle().clone());
            app::storage::watch_trash(app.handle().clone());
            world::meshstore::keep_at_most(read_app_settings(app.handle()).map_store_mib);
            start_condition_watcher(app.handle().clone());
            server::conduct::start_watcher(app.handle().clone());
            agent::checkup::start_watcher(app.handle().clone());
            start_rewind_watcher(app.handle().clone());
            start_far_rewind_watcher(app.handle().clone());
            server::clips::start(app.handle().clone());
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
            monolink::discord::watch(app.handle());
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
            if let RunEvent::ExitRequested { api, code: None, .. } = &event {
                if app::revive::reviving() {
                    api.prevent_exit();
                }
            }
            if matches!(event, RunEvent::Exit) {
                monolink::account::stop(handle);
                app::updates::stop();
                agent::claude_chat::close_all();
                agent::codex_chat::close_all();
                agent::acp::close_all();
                shutdown_managed_servers(handle, &|_| true);
                app::db::close();
            }
        });
}

pub(crate) fn dev_profile() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let name = std::env::var("MONOLAB_PROFILE").unwrap_or_default().trim().to_ascii_lowercase();
    match name.as_str() {
        "main" => None,
        one if !one.is_empty() && one.len() <= 16 && one.chars().all(|letter| letter.is_ascii_alphanumeric()) => Some(name),
        _ => Some("dev".into()),
    }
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
mod tests;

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
