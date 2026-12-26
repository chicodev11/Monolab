use crate::app::locks::LockExt;
use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_app_settings(app: AppHandle) -> Result<AppSettings, String> {
    Ok(read_app_settings(&app).without_secrets())
}

fn take_launch_defaults(instance: &mut ServerInstance, defaults: &AppSettings) -> bool {
    let before = (instance.max_memory_mib, instance.min_memory_mib, instance.jvm_args.clone());
    if instance.memory_default {
        instance.max_memory_mib = defaults.default_memory_mib.clamp(512, 65536);
        instance.min_memory_mib = instance.max_memory_mib;
    }
    if instance.jvm_default {
        instance.jvm_args = defaults.default_jvm_args.trim().into();
    }
    before != (instance.max_memory_mib, instance.min_memory_mib, instance.jvm_args.clone())
}

fn write_script_memory(instance: &ServerInstance, previous_jvm_args: &str) -> Result<(), String> {
    if instance.launch_mode != "script" {
        return Ok(());
    }
    update_script_memory(
        &Path::new(&instance.path).join("user_jvm_args.txt"),
        instance.max_memory_mib,
        instance.min_memory_mib,
        &instance.jvm_args,
        previous_jvm_args,
    )
}

fn apply_launch_defaults(app: &AppHandle, defaults: &AppSettings) -> Result<(), String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let mut changed = false;
    for instance in instances.iter_mut().filter(|one| one.panel_host.is_empty()) {
        let previous_jvm_args = instance.jvm_args.clone();
        if take_launch_defaults(instance, defaults) {
            changed = true;
            let _ = write_script_memory(instance, &previous_jvm_args);
        }
    }
    if changed {
        save_instances(app, &instances)?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_app_settings(app: AppHandle, settings: AppSettings) -> Result<AppSettings, String> {
    let saved = read_app_settings(&app);
    server::launch::jvm_arguments(&settings.default_jvm_args)?;
    let settings = AppSettings {
        default_memory_mib: settings.default_memory_mib.clamp(512, 64 * 1024),
        default_jvm_args: settings.default_jvm_args.trim().into(),
        keep_backup_days: settings.keep_backup_days.min(3650),
        keep_auto_backups: settings.keep_auto_backups.min(1000),
        console_line_limit: settings.console_line_limit.clamp(200, 20_000),
        lag_tps: settings.lag_tps.min(19),
        lag_minutes: settings.lag_minutes.clamp(1, 60),
        trash_days: settings.trash_days.min(3650),
        map_store_mib: settings.map_store_mib.clamp(128, 16 * 1024),
        update_channel: if settings.update_channel == "beta" { "beta".into() } else { default_update_channel() },
        keep_awake: if matches!(settings.keep_awake.as_str(), "players" | "running") {
            settings.keep_awake.clone()
        } else {
            default_keep_awake()
        },
        agent_morning: if server::tasks::parse_daily(&settings.agent_morning).is_some() {
            settings.agent_morning.clone()
        } else {
            String::new()
        },
        web_accounts: saved.web_accounts,
        web_invites: saved.web_invites,
        custom_roles: saved.custom_roles,
        relay_name: saved.relay_name,
        monolink_teams: saved.monolink_teams,
        tray_hint_shown: saved.tray_hint_shown,
        web_https: saved.web_https,
        web_bind: saved.web_bind,
        ..settings
    };
    app::store::write(&app_settings_path(&app)?, &serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    crate::world::meshstore::keep_at_most(settings.map_store_mib);
    if settings.default_memory_mib != saved.default_memory_mib || settings.default_jvm_args != saved.default_jvm_args {
        apply_launch_defaults(&app, &settings)?;
    }
    if !settings.discord_presence {
        app::discord::set(None);
    }
    if settings.anonymous_stats != saved.anonymous_stats {
        app::updates::reconnect(&app);
    }
    Ok(settings.without_secrets())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn discord_presence_available() -> bool {
    app::discord::available()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_discord_presence(app: AppHandle, presence: Option<app::discord::DiscordPresence>) {
    app::discord::set(presence.filter(|_| read_app_settings(&app).discord_presence));
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn shell_open(app: AppHandle, id: String, cols: u16, rows: u16) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Panel servers have no shell here. Use the panel's own console.".into());
    }
    app::shell::open(app, instance.remote_host.clone(), instance.path.clone(), cols, rows).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn shell_input(session: String, data: String) -> Result<(), String> {
    app::shell::input(&session, &data)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn shell_resize(session: String, cols: u16, rows: u16) -> Result<(), String> {
    app::shell::resize(&session, cols, rows)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn shell_close(session: String) {
    app::shell::close(&session);
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_servers_root(app: AppHandle) -> Result<String, String> {
    Ok(managed_servers_root(&app)?.to_string_lossy().to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_servers_root(app: AppHandle, folder: String) -> Result<String, String> {
    let path = PathBuf::from(folder.trim());
    if !path.is_dir() {
        return Err("That folder was not found.".into());
    }
    let path = path.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the folder: {error}"))?;
    let probe = path.join(".monolab-write-test");
    fs::write(&probe, b"ok").map_err(|error| format!("Cannot write to that folder: {error}"))?;
    let _ = fs::remove_file(&probe);
    app::store::write(&servers_root_setting_path(&app)?, &path.to_string_lossy())
        .map_err(|error| format!("Could not remember the storage location: {error}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn reset_servers_root(app: AppHandle) -> Result<String, String> {
    app::store::remove(&servers_root_setting_path(&app)?).map_err(|error| format!("Could not reset the storage location: {error}"))?;
    Ok(managed_servers_root(&app)?.to_string_lossy().to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn servers_root_free_bytes(app: AppHandle) -> Result<u64, String> {
    Ok(local_free_bytes(&managed_servers_root(&app)?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn open_notices(app: AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .resolve("resources/THIRD-PARTY-NOTICES.txt", BaseDirectory::Resource)
        .map_err(|error| format!("The notices file could not be found: {error}"))?;
    if !path.is_file() {
        return Err("The notices file bundled with the app is missing. Try reinstalling the app.".into());
    }
    #[cfg(windows)]
    {
        hidden_command("explorer").arg(&path).spawn().map_err(|error| format!("Could not open the file: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        hidden_command("xdg-open").arg(&path).spawn().map_err(|error| format!("Could not open the file: {error}"))?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn update_launch_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    input: LaunchSettingsInput,
) -> Result<InstanceView, String> {
    if instance_by_id(&app, &input.id).is_ok_and(|one| !one.panel_host.is_empty()) {
        return Err(
            "Memory and Java for panel servers are set by the panel. Change them in the startup variables in the Startup tab.".into()
        );
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let instance = instances.iter_mut().find(|instance| instance.id == input.id).ok_or("Server not found.")?;
    let previous_jvm_args = instance.jvm_args.clone();
    let defaults = read_app_settings(&app);
    instance.max_memory_mib = input.max_memory_mib.clamp(512, 65536);
    instance.min_memory_mib = sane_min_memory(input.min_memory_mib, instance.max_memory_mib);
    server::launch::jvm_arguments(&input.jvm_args)?;
    instance.jvm_args = input.jvm_args.trim().into();
    instance.memory_default = input.memory_default;
    instance.jvm_default = input.jvm_default;
    take_launch_defaults(instance, &defaults);
    let java = input.java_path.trim();
    if !java.is_empty() && java != "java" {
        if instance.remote_host.is_empty() {
            server::launch::verify_java(Path::new(java), server::java::ask_java_major)?;
        } else {
            remote::check_java_path(java)?;
        }
    }
    instance.java_path = if java.is_empty() { "java".into() } else { java.into() };
    write_script_memory(instance, &previous_jvm_args)?;
    let view = instance.clone();
    save_instances(&app, &instances)?;
    record_audit(
        &app,
        &view.id,
        "Settings",
        "Launch settings saved",
        &format!("Memory {}–{} MB, {} JVM flags", view.min_memory_mib, view.max_memory_mib, view.jvm_args.split_whitespace().count()),
    );
    Ok(instance_view(view, &state))
}

#[tauri::command]
#[specta::specta]
pub(crate) fn count_tab(tab: String) {
    app::updates::count_tab(&tab);
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn system_memory_mib(state: State<'_, AppState>) -> u64 {
    let mut system = state.system.locked();
    system.refresh_memory();
    system.total_memory() / 1024 / 1024
}

#[tauri::command]
#[specta::specta]
pub(crate) fn webhook_info(app: AppHandle) -> app::webhook::WebhookInfo {
    app::webhook::info(&app)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn set_webhook(
    app: AppHandle,
    url: Option<String>,
    events: Vec<String>,
    servers: Vec<String>,
) -> Result<app::webhook::WebhookInfo, String> {
    app::webhook::save(&app, url, events, servers)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn test_webhook(app: AppHandle) -> Result<(), String> {
    app::webhook::test(&app)
}

fn read_settings_bundle(source: &str) -> Result<serde_json::Value, String> {
    let text = fs::read_to_string(source.trim()).map_err(|error| format!("Could not read the settings file: {error}"))?;
    let bundle: serde_json::Value = serde_json::from_str(&text).map_err(|error| format!("The settings file is malformed: {error}"))?;
    if !matches!(bundle.get("kind").and_then(|value| value.as_str()), Some("monolab-settings")) {
        return Err("Not a settings file exported from Monolab.".into());
    }
    Ok(bundle)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn preview_settings_import(app: AppHandle, source: String) -> Result<SettingsImportPreview, String> {
    let bundle = read_settings_bundle(&source)?;
    let changes = match bundle.get("app") {
        Some(incoming) => setting_changes(&read_app_settings(&app), incoming)?,
        None => Vec::new(),
    };
    let incoming: Vec<ServerInstance> = serde_json::from_value(bundle.get("instances").cloned().unwrap_or_default())
        .map_err(|error| format!("Could not read the server list: {error}"))?;
    let current = load_instances(&app)?;
    let mut new_servers = Vec::new();
    let mut skipped_servers = 0;
    for instance in incoming {
        let known = current.iter().any(|saved| saved.id == instance.id || saved.path == instance.path);
        if known || !Path::new(&instance.path).is_dir() {
            skipped_servers += 1;
        } else {
            new_servers.push(instance.name);
        }
    }
    let marks = load_bookmarks(&app);
    let incoming_marks: Vec<Bookmark> = serde_json::from_value(bundle.get("bookmarks").cloned().unwrap_or_default()).unwrap_or_default();
    let new_bookmarks = incoming_marks.iter().filter(|mark| !marks.iter().any(|saved| saved.id == mark.id)).count();
    let display = bundle.get("display").filter(|value| value.is_object()).map(|value| value.to_string()).unwrap_or_default();
    Ok(SettingsImportPreview { changes, new_servers, skipped_servers, new_bookmarks, display })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn export_settings(app: AppHandle, target: String, display: Option<String>) -> Result<usize, String> {
    let destination = PathBuf::from(target.trim());
    if destination.extension().is_none_or(|ext| ext != "json") {
        return Err("The export file name must end with .json.".into());
    }
    let instances = load_instances(&app)?;
    let display = display
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .filter(|value| value.is_object())
        .unwrap_or_default();
    let bundle = serde_json::json!({
        "kind": "monolab-settings",
        "version": 2,
        "exportedAt": unix_now(),
        "instances": instances,
        "bookmarks": load_bookmarks(&app),
        "databases": server::databases::export(&app).unwrap_or_default(),
        "app": portable_settings(&read_app_settings(&app)),
        "display": display,
    });
    fs::write(&destination, serde_json::to_string_pretty(&bundle).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not export settings: {error}"))?;
    Ok(instances.len())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn import_settings(app: AppHandle, source: String) -> Result<ImportSummary, String> {
    let bundle = read_settings_bundle(&source)?;
    if let Some(incoming) = bundle.get("app") {
        let merged = merged_settings(&read_app_settings(&app), incoming)?;
        set_app_settings(app.clone(), merged)?;
    }
    let incoming: Vec<ServerInstance> = serde_json::from_value(bundle.get("instances").cloned().unwrap_or_default())
        .map_err(|error| format!("Could not read the server list: {error}"))?;

    let _store = lock_instance_store();
    let mut current = load_instances(&app)?;
    let mut added = 0;
    let mut skipped = 0;
    for instance in incoming {
        if !Path::new(&instance.path).is_dir() {
            skipped += 1;
            continue;
        }
        if current.iter().any(|saved| saved.id == instance.id || saved.path == instance.path) {
            skipped += 1;
            continue;
        }
        current.push(instance);
        added += 1;
    }
    save_instances(&app, &current)?;
    drop(_store);

    if let Some(found) = bundle.get("databases").filter(|value| value.is_object()) {
        let _ = server::databases::import(&app, found.clone());
    }

    let mut marks = load_bookmarks(&app);
    let incoming_marks: Vec<Bookmark> = serde_json::from_value(bundle.get("bookmarks").cloned().unwrap_or_default()).unwrap_or_default();
    let mut mark_count = 0;
    for mark in incoming_marks {
        if !marks.iter().any(|saved| saved.id == mark.id) {
            marks.push(mark);
            mark_count += 1;
        }
    }
    if let Ok(path) = bookmarks_path(&app) {
        let _ = serde_json::to_string_pretty(&marks)
            .map_err(|error| error.to_string())
            .and_then(|text| app::store::write(&path, &text).map_err(|error| error.to_string()));
    }

    Ok(ImportSummary { instances: added, bookmarks: mark_count, skipped })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn servers_stopped_by_update(state: State<'_, AppState>, version: String) -> Vec<String> {
    let knows = keeps_servers(&version);
    state.processes.locked().iter().filter(|(_, one)| !knows || !one.console.is_kept()).map(|(id, _)| id.clone()).collect()
}

fn keeps_servers(version: &str) -> bool {
    !newer_version(server::keeper::SINCE, version)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn stop_servers_for_update(app: AppHandle, state: State<'_, AppState>, version: String) -> Result<usize, String> {
    let stopping = servers_stopped_by_update(state, version.clone()).len();
    if stopping == 0 {
        return Ok(0);
    }
    let handle = app.clone();
    off_runtime(move || {
        let knows = keeps_servers(&version);
        shutdown_managed_servers(&handle, &|one| !knows || !one.console.is_kept());
    });
    record_audit(
        &app,
        "",
        "App",
        "Servers stopped before update",
        "Servers that can't run without the app were stopped before installing.",
    );
    Ok(stopping)
}

const APP_RELEASES: &str = "https://api.github.com/repos/chicodev11/Monolab/releases?per_page=60";

fn fetch_app_releases() -> Result<Vec<AppRelease>, String> {
    let client = app::net::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
    let releases: serde_json::Value = client
        .get(APP_RELEASES)
        .send()
        .map_err(|error| format!("Could not fetch the version list: {error}"))?
        .error_for_status()
        .map_err(|error| format!("Could not fetch the version list: {error}"))?
        .json()
        .map_err(|error| error.to_string())?;
    let list = releases
        .as_array()
        .ok_or("The version list is malformed.")?
        .iter()
        .filter(|one| {
            !one.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
                && !one.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false)
                && one
                    .get("assets")
                    .and_then(|v| v.as_array())
                    .is_some_and(|assets| assets.iter().any(|asset| asset.get("name").and_then(|v| v.as_str()) == Some("latest.json")))
        })
        .filter_map(|one| {
            let version = one.get("tag_name")?.as_str()?.strip_prefix('v')?.to_string();
            if !valid_app_version(&version) {
                return None;
            }
            let published =
                one.get("published_at").and_then(|v| v.as_str()).map(|date| date.chars().take(10).collect()).unwrap_or_default();
            Some(AppRelease { version, published })
        })
        .collect();
    Ok(list)
}

fn valid_app_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3 && parts.iter().all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn app_releases() -> Result<Vec<AppRelease>, String> {
    tauri::async_runtime::spawn_blocking(|| off_runtime(fetch_app_releases)).await.map_err(|error| error.to_string())?
}

const STABLE_UPDATES: &str = "https://github.com/chicodev11/Monolab/releases/latest/download/latest.json";

const BETA_UPDATES: &str = "https://github.com/chicodev11/Monolab/releases/download/beta/latest.json";

async fn beta_update(app: &AppHandle) -> Result<Option<tauri_plugin_updater::Update>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let check = |url: &str| {
        let url = url.parse::<tauri::Url>().map_err(|error| error.to_string());
        let app = app.clone();
        async move {
            app.updater_builder()
                .endpoints(vec![url?])
                .map_err(|error| error.to_string())?
                .build()
                .map_err(|error| error.to_string())?
                .check()
                .await
                .map_err(|error| error.to_string())
        }
    };
    let beta = check(BETA_UPDATES).await;
    let stable = check(STABLE_UPDATES).await;
    Ok(match (beta, stable) {
        (Ok(Some(beta)), Ok(Some(stable))) => Some(if newer_version(&stable.version, &beta.version) { stable } else { beta }),
        (Ok(Some(one)), _) | (_, Ok(Some(one))) => Some(one),
        (Err(error), Err(_)) => return Err(format!("Could not check for updates: {error}")),
        _ => None,
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn check_beta_update(app: AppHandle) -> Result<Option<String>, String> {
    Ok(beta_update(&app).await?.map(|update| update.version))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_beta_update(app: AppHandle) -> Result<(), String> {
    let update = beta_update(&app).await?.ok_or("You're on the latest version.")?;
    let version = update.version.clone();
    install_update(app, update, &version).await
}

async fn install_update(app: AppHandle, update: tauri_plugin_updater::Update, version: &str) -> Result<(), String> {
    let mut received = 0u64;
    let progress = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                received += chunk as u64;
                let _ = progress.emit("app-version-download", serde_json::json!({ "received": received, "total": total }));
            },
            || {},
        )
        .await
        .map_err(|error| format!("Could not download version {version}: {error}"))?;
    let handle = app.clone();
    let wanted = version.to_string();
    tauri::async_runtime::spawn_blocking(move || stop_servers_for_update(handle.clone(), handle.state::<AppState>(), wanted))
        .await
        .map_err(|error| error.to_string())??;
    update.install(bytes).map_err(|error| format!("Could not install version {version}: {error}"))?;
    app.restart();
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_app_version(app: AppHandle, version: String) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    if !valid_app_version(&version) {
        return Err("Unknown version.".into());
    }
    let endpoint: tauri::Url = format!("https://github.com/chicodev11/Monolab/releases/download/v{version}/latest.json")
        .parse::<tauri::Url>()
        .map_err(|error| error.to_string())?;
    let wanted = version.clone();
    let update = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .version_comparator(move |_, release| release.version.to_string() == wanted)
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| format!("Could not fetch version {version}: {error}"))?
        .ok_or_else(|| format!("Version {version} is already installed."))?;
    install_update(app, update, &version).await
}

#[tauri::command]
#[specta::specta]
pub(crate) fn save_ui_crash(message: String, detail: String) {
    app::app_crash::keep(&app::app_crash::make("ui", &message, &detail, unix_now()));
}
