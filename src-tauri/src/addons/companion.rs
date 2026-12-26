use crate::app::locks::LockExt;
use crate::*;

pub(crate) fn tell_addon_download(app: &AppHandle, server_id: &str, project_id: &str, file: &str, received: u64, total: Option<u64>) {
    let payload = serde_json::json!({ "serverId": server_id, "projectId": project_id, "file": file, "received": received, "total": total });
    let _ = app.emit("addon-download", &payload);
    remember_for_web(app, "addon-download", &payload);
}

pub(crate) fn sqlite_bytes(addons: &app::updates::Addons) -> Result<Vec<u8>, String> {
    let source = addons.resolve(crate::SQLITE_JAR).ok_or("Add‑on file not found. Try reinstalling the app.")?;
    fs::read(&source).map_err(|error| format!("Could not read the add-on file bundled with the app: {error}"))
}

pub(crate) async fn install_addon_panel(app: &AppHandle, instance: &ServerInstance) -> Result<AddonStatus, String> {
    let Some(kind) = server::events::addon_kind(&instance.core) else {
        return Err(format!("Cannot install on {}. Only Paper, Purpur, Folia, NeoForge, Fabric and Pumpkin are supported.", instance.core));
    };
    if kind == server::events::AddonKind::Fabric {
        return Err("Fabric servers also need fabric-api, so this can't be installed through the panel yet. Install fabric-api from the panel's marketplace, then upload the file in Files.".into());
    }
    let addons = app::updates::current_addon(app);
    let Some((version, jar)) = addons.pick(kind, &instance.version) else {
        return Err(format!(
            "Not available yet for Minecraft {}. If the version says Needs check, let the list detect it first and try again.",
            instance.version
        ));
    };
    ensure_panel_stopped(app, instance).await?;
    let source = addons.resolve(&jar).ok_or("Add‑on file not found. Try reinstalling the app.")?;
    let bytes = fs::read(&source).map_err(|error| format!("Could not read the add-on file bundled with the app: {error}"))?;
    let folder = match kind {
        server::events::AddonKind::Paper | server::events::AddonKind::Pumpkin => "plugins",
        server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric => "mods",
    };
    let (api, target) = panel_of(app, instance)?;
    let old: Vec<String> = api
        .list(&target, folder)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|one| server::events::is_our_addon(&one.name))
        .map(|one| format!("{folder}/{}", one.name))
        .collect();
    if !old.is_empty() {
        api.delete(&target, &old).await?;
    }
    api.upload(&target, folder, &jar, bytes).await?;
    if crate::needs_sqlite(kind) {
        let helper = sqlite_bytes(&addons)?;
        let (at, name) = crate::SQLITE_IN_SERVER.rsplit_once('/').unwrap_or_default();
        api.upload(&target, at, name, helper).await?;
    }
    record_audit(app, &instance.id, "Add-on", "Install add-on (panel)", &jar);
    Ok(remote_addon_status(instance, Some((jar, version)), false))
}

pub(crate) async fn install_addon_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance) -> Result<AddonStatus, String> {
    let Some(kind) = server::events::addon_kind(&instance.core) else {
        return Err(format!("Cannot install on {}. Only Paper, Purpur, Folia, NeoForge, Fabric and Pumpkin are supported.", instance.core));
    };
    let addons = app::updates::current_addon(app);
    let Some((version, jar)) = addons.pick(kind, &instance.version) else {
        return Err(format!("Not available yet for Minecraft {}.", instance.version));
    };
    let running = state.remote_running.locked().contains_key(&instance.id);
    let source = addons.resolve(&jar).ok_or("Add‑on file not found. Try reinstalling the app.")?;
    let bytes = fs::read(&source).map_err(|error| format!("Could not read the add-on file bundled with the app: {error}"))?;
    let folder = match kind {
        server::events::AddonKind::Paper | server::events::AddonKind::Pumpkin => "plugins",
        server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric => "mods",
    };
    let mut brought = Vec::new();
    if folder == "mods" {
        let names: Vec<String> = far_list(app, instance, folder).await.unwrap_or_default().into_iter().map(|one| one.name).collect();
        if kind == server::events::AddonKind::Fabric && !has_mod_file(&names, FABRIC_API_ID) {
            let name = send_market_mod(app, instance, FABRIC_API_ID).await.map_err(|error| {
                format!("The required Fabric API could not be installed, so nothing was changed on the server ({error}).")
            })?;
            brought.push(name);
        }
        if !has_mod_file(&names, "spark") {
            if let Ok(name) = send_market_mod(app, instance, server::spark::MODRINTH_ID).await {
                brought.push(name);
            }
        }
    }
    let ours: Vec<String> = far_list(app, instance, folder)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|one| one.name)
        .filter(|name| server::events::is_our_addon(name))
        .collect();
    if let Some(old) = ours.first().filter(|_| running) {
        let copy = stash_slot(app, &jar)?;
        fs::copy(&source, &copy).map_err(|error| format!("Could not queue the add‑on: {error}"))?;
        let entry = files::pending::Waiting {
            id: files::pending::fresh_id(),
            replaces: old.clone(),
            file_name: jar.clone(),
            display_name: "Monolab add-on".into(),
            to_version: version.to_string(),
            queued_at: unix_now(),
            source: "Monolab add-on".into(),
            ..Default::default()
        };
        files::pending::queue(&pending_dir(app, &instance.id)?, entry, &copy)?;
        record_audit(app, &instance.id, "Add-on", "Waits for the next start", &jar);
        let version = server::events::addon_version_in_name(kind, old).unwrap_or(version);
        return Ok(remote_addon_status(instance, Some((old.clone(), version)), true));
    }
    let conn = remote::connect(app, &instance.remote_host).await?;
    let at = format!("{}/{folder}", instance.path.trim_end_matches('/'));
    conn.run(&format!("mkdir -p {0} && rm -f {0}/Monolab-*.jar {0}/Monolab-*.wasm", remote::quote(&at))).await?.ok()?;
    remote::upload(app, &instance.remote_host, &instance.path, &format!("{folder}/{jar}"), &bytes).await?;
    if crate::needs_sqlite(kind) {
        remote::upload(app, &instance.remote_host, &instance.path, crate::SQLITE_IN_SERVER, &sqlite_bytes(&addons)?).await?;
    }
    let files: Vec<&str> = std::iter::once(jar.as_str()).chain(brought.iter().map(String::as_str)).collect();
    record_audit(app, &instance.id, "Add-on", "Install add-on (SSH)", &files.join(", "));
    Ok(remote_addon_status(instance, Some((jar, version)), false))
}

pub(crate) fn has_mod_file(names: &[String], project: &str) -> bool {
    names.iter().any(|name| {
        let name = name.to_ascii_lowercase();
        name.ends_with(".jar") && name.strip_prefix(project).is_some_and(|rest| rest == ".jar" || rest.starts_with(['-', '_', '+']))
    })
}

pub(crate) async fn send_market_mod(app: &AppHandle, instance: &ServerInstance, project: &str) -> Result<String, String> {
    let (folder, loader) = instance_loader(instance)?;
    let slot = stash_slot(app, "market.jar")?;
    let (project, version, at) = (project.to_string(), instance.version.clone(), slot.clone());
    let fetched = tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let client = addons::client()?;
            let plan = addons::plan_install(&client, &project, loader, &version, &Default::default()).map_err(|error| error.to_string())?;
            download_file(&client, &plan.download_url, &at)?;
            verify_sha512(&at, &plan.sha512)?;
            let bytes = fs::read(&at).map_err(|error| error.to_string())?;
            Ok((plan.file_name, bytes))
        })
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|done| done);
    unstash(&slot);
    let (name, bytes) = fetched?;
    remote::upload(app, &instance.remote_host, &instance.path, &format!("{folder}/{name}"), &bytes).await?;
    Ok(name)
}

pub(crate) fn remote_addon_status(instance: &ServerInstance, installed: Option<(String, u32)>, running: bool) -> AddonStatus {
    let kind = server::events::addon_kind(&instance.core);
    let picked = kind.and_then(|kind| app::updates::current().pick(kind, &instance.version));
    let latest = picked.as_ref().map(|(version, _)| *version).unwrap_or(server::events::ADDON_VERSION);
    let wanted = picked.map(|(_, name)| name);
    AddonStatus {
        supported: wanted.is_some(),
        reason: if wanted.is_some() { String::new() } else { format!("Not available yet for {} {}.", instance.core, instance.version) },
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
        running,
        folder: match kind {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods".into(),
            _ => "plugins".into(),
        },
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn addon_status(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<AddonStatus, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let folder = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            _ => "plugins",
        };
        let (api, target) = panel_of(&app, &instance)?;
        let found =
            api.list(&target, folder).await.unwrap_or_default().into_iter().find(|one| server::events::is_our_addon(&one.name)).and_then(
                |one| {
                    server::events::addon_kind(&instance.core)
                        .and_then(|kind| server::events::addon_version_in_name(kind, &one.name))
                        .map(|version| (one.name, version))
                },
            );
        let running = state.panel_live.locked().get(&id).is_some_and(|one| one.stats.state != "offline");
        return Ok(remote_addon_status(&instance, found, running));
    }
    if !instance.remote_host.is_empty() {
        let folder = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            _ => "plugins",
        };
        let found = far_list(&app, &instance, folder)
            .await
            .unwrap_or_default()
            .into_iter()
            .find(|one| !one.directory && server::events::is_our_addon(&one.name))
            .and_then(|one| {
                server::events::addon_kind(&instance.core)
                    .and_then(|kind| server::events::addon_version_in_name(kind, &one.name))
                    .map(|version| (one.name, version))
            });
        let running = state.remote_running.locked().contains_key(&id);
        return Ok(remote_addon_status(&instance, found, running));
    }
    Ok(addon_status_of(&state, &instance))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_addon(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<AddonStatus, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return install_addon_panel(&app, &instance).await;
    }
    if !instance.remote_host.is_empty() {
        return install_addon_remote(&app, &state, &instance).await;
    }
    let Some(kind) = server::events::addon_kind(&instance.core) else {
        return Err(format!("Cannot install on {}. Only Paper, Purpur, Folia, NeoForge, Fabric and Pumpkin are supported.", instance.core));
    };
    let addons = app::updates::current_addon(&app);
    let Some((version, jar)) = addons.pick(kind, &instance.version) else {
        return Err(if kind == server::events::AddonKind::Pumpkin {
            format!("No plugin is available for Pumpkin {} yet.", instance.version)
        } else {
            format!("No mod is available for Minecraft {} yet.", instance.version)
        });
    };
    let running = state.processes.locked().contains_key(&id);
    let Some(source) = addons.resolve(&jar) else {
        return Err("The bundled add‑on file is missing. Try reinstalling the app.".into());
    };
    let server = Path::new(&instance.path);
    let folder = server::events::addon_folder(server, kind);
    let folder_name = folder.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the folder {folder_name}: {error}"))?;
    let older = if running { old_addon_jars(&folder) } else { Vec::new() };
    if let Some(replaces) = older.first() {
        let resting = pending_dir(&app, &id)?;
        let copy = stash_slot(&app, &jar)?;
        fs::copy(&source, &copy).map_err(|error| format!("Could not queue the add‑on: {error}"))?;
        files::pending::queue(
            &resting,
            files::pending::Waiting {
                id: format!("{}-addon", unix_now()),
                replaces: replaces.clone(),
                file_name: jar.clone(),
                display_name: "Monolab add-on".into(),
                from_version: String::new(),
                to_version: version.to_string(),
                staged: String::new(),
                queued_at: unix_now(),
                source: "Monolab add-on".into(),
                ..Default::default()
            },
            &copy,
        )?;
        record_audit(
            &app,
            &id,
            "Events",
            "Add‑on install",
            &format!("Version {version} is queued and goes in when the server starts next."),
        );
        return Ok(addon_status_of(&state, &instance));
    }
    let brought = if kind == server::events::AddonKind::Fabric { off_runtime(|| ensure_fabric_api(&instance, &folder))? } else { None };
    remove_old_addon_jars(&folder);
    fs::copy(&source, folder.join(&jar)).map_err(|error| format!("Could not install the add‑on: {error}"))?;
    crate::bring_sqlite(&app, &instance)?;
    let spark_note = match kind {
        server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric => match off_runtime(|| ensure_spark(&instance, &folder)) {
            Ok(Some(name)) => format!(" The spark profiler ({name}) was added too."),
            Ok(None) => String::new(),
            Err(error) => format!(" spark could not be added: {error}"),
        },
        _ => String::new(),
    };
    if kind == server::events::AddonKind::Pumpkin {
        server::events::write_timezone(server)?;
    }
    record_audit(
        &app,
        &id,
        "Events",
        "Add‑on install",
        &match &brought {
            Some(name) => {
                format!("Installed version {} into the {folder_name} folder. The required {name} was downloaded too.{spark_note}", version)
            }
            None => format!("Installed version {} into the {folder_name} folder.{spark_note}", version),
        },
    );
    Ok(addon_status_of(&state, &instance))
}

pub(crate) fn ensure_spark(instance: &ServerInstance, folder: &Path) -> Result<Option<String>, String> {
    if server::spark::info(&instance.core, &instance.version, Path::new(&instance.path)).available {
        return Ok(None);
    }
    let (_, loader) = instance_loader(instance)?;
    let client = addons::client()?;
    let plan = addons::plan_install(&client, server::spark::MODRINTH_ID, loader, &instance.version, &Default::default())
        .map_err(|error| format!("No spark build for Minecraft {} was found ({error})", instance.version))?;
    let staging = folder.join(format!(".{}.download", plan.file_name));
    if let Err(error) = download_file(&client, &plan.download_url, &staging).and_then(|()| verify_sha512(&staging, &plan.sha512)) {
        let _ = fs::remove_file(&staging);
        return Err(format!("Download failed: {error}"));
    }
    fs::rename(&staging, folder.join(&plan.file_name)).map_err(|error| error.to_string())?;
    Ok(Some(plan.file_name))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn remove_addon(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<AddonStatus, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        ensure_panel_stopped(&app, &instance).await?;
        let folder = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            _ => "plugins",
        };
        let (api, target) = panel_of(&app, &instance)?;
        let old: Vec<String> = api
            .list(&target, folder)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|one| server::events::is_our_addon(&one.name))
            .map(|one| format!("{folder}/{}", one.name))
            .collect();
        if !old.is_empty() {
            api.delete(&target, &old).await?;
        }
        record_audit(&app, &id, "Add-on", "Remove add-on (panel)", folder);
        return Ok(remote_addon_status(&instance, None, false));
    }
    if !instance.remote_host.is_empty() {
        let folder = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            _ => "plugins",
        };
        if state.remote_running.locked().contains_key(&id) {
            for one in far_list(&app, &instance, folder).await?.iter().filter(|one| server::events::is_our_addon(&one.name)) {
                wait_for_start(&app, &id, files::pending::REMOVE, &one.name, &one.name, "Monolab add-on")?;
            }
            return addon_status(app.clone(), state, id).await;
        }
        let conn = remote::connect(&app, &instance.remote_host).await?;
        let at = format!("{}/{folder}", instance.path.trim_end_matches('/'));
        conn.run(&format!("rm -f {0}/Monolab-*.jar {0}/Monolab-*.wasm", remote::quote(&at))).await?.ok()?;
        record_audit(&app, &id, "Add-on", "Remove add-on (SSH)", folder);
        return Ok(remote_addon_status(&instance, None, false));
    }
    let server = Path::new(&instance.path);
    if is_running(&state, &id) {
        let kind = server::events::addon_kind(&instance.core).unwrap_or(server::events::AddonKind::Paper);
        for name in old_addon_jars(&server::events::addon_folder(server, kind)) {
            wait_for_start(&app, &id, files::pending::REMOVE, &name, &name, "Monolab add-on")?;
        }
        return Ok(addon_status_of(&state, &instance));
    }
    remove_old_addon_jars(&server::events::addon_folder(server, server::events::AddonKind::Paper));
    remove_old_addon_jars(&server::events::addon_folder(server, server::events::AddonKind::NeoForge));
    record_audit(&app, &id, "Events", "Add‑on removal", "Files recorded so far are kept.");
    Ok(addon_status_of(&state, &instance))
}

pub(crate) const FABRIC_API_ID: &str = "fabric-api";

pub(crate) fn ensure_fabric_api(instance: &ServerInstance, folder: &Path) -> Result<Option<String>, String> {
    let installed = addons::scan(Path::new(&instance.path));
    if installed.iter().any(|one| one.mod_id.eq_ignore_ascii_case(FABRIC_API_ID) && one.enabled) {
        return Ok(None);
    }
    let client = addons::client()?;
    let plan = addons::plan_install(&client, FABRIC_API_ID, "fabric", &instance.version, &Default::default()).map_err(|error| {
        format!(
            "The required Fabric API was not found, so nothing was installed ({error}). Fabric API for Minecraft {} may not exist yet.",
            instance.version
        )
    })?;
    let staging = folder.join(format!(".{}.download", plan.file_name));
    if let Err(error) = download_file(&client, &plan.download_url, &staging).and_then(|()| verify_sha512(&staging, &plan.sha512)) {
        let _ = fs::remove_file(&staging);
        return Err(format!("Could not download the required Fabric API: {error}"));
    }
    fs::rename(&staging, folder.join(&plan.file_name)).map_err(|error| format!("Could not install Fabric API: {error}"))?;
    Ok(Some(plan.file_name))
}

pub(crate) fn old_addon_jars(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| {
            server::events::is_our_addon(name)
                && (name.ends_with(".jar") || name.ends_with(".wasm") || name.ends_with(&format!(".wasm{}", addons::pumpkin::DISABLED)))
        })
        .collect()
}

pub(crate) fn remove_old_addon_jars(folder: &Path) {
    for name in old_addon_jars(folder) {
        let _ = fs::remove_file(folder.join(name));
    }
}

pub(crate) async fn server_has_dir(app: &AppHandle, instance: &ServerInstance, relative: &str) -> bool {
    let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
    server_names(app, instance, parent).await.iter().any(|(one, dir, _)| *dir && one == name)
}

pub(crate) const ADDON_SWITCHES: &[(&str, bool)] = &[
    ("map", true),
    ("live-map", false),
    ("web-map", true),
    ("inventories", false),
    ("loaded-chunks", false),
    ("commands", false),
    ("performance-log", false),
    ("block-log", false),
    ("jvm-stats", false),
    ("reports", false),
    ("studio", false),
];

pub(crate) const PUMPKIN_SWITCHES: &[&str] = &["map", "performance-log", "studio"];

pub(crate) const PUMPKIN_ADDON_PERMISSION: &str = "fs.write.data";

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn pumpkin_refused_permissions(app: AppHandle, id: String, plugin: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("This is only for Pumpkin servers.".into());
    }
    let listed = pumpkin_asked().locked().asked.get(&(id.clone(), plugin.clone())).cloned().unwrap_or_default();
    if !listed.is_empty() {
        return Ok(listed);
    }
    let cache = server_text(&app, &instance, "plugins/permission_cache.json").await?.unwrap_or_default();
    Ok(addons::pumpkin::refused_permissions(&cache))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn allow_pumpkin_plugin(app: AppHandle, id: String, plugin: String, permissions: Vec<String>) -> Result<(), String> {
    let plugin = plugin.trim().to_string();
    if plugin.is_empty() || plugin.len() > 64 {
        return Err("Unknown plugin.".into());
    }
    let asked = pumpkin_refused_permissions(app.clone(), id.clone(), plugin.clone()).await?;
    if permissions.is_empty() || permissions.iter().any(|one| !asked.contains(one)) {
        return Err("Only the permissions this plugin asked for can be allowed.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let mut text = server_text(&app, &instance, addons::pumpkin::CONFIG)
        .await?
        .ok_or("pumpkin.toml is missing. Start the server once so Pumpkin makes it.")?;
    let before = text.clone();
    for one in &permissions {
        text = addons::pumpkin::set_plugin_permission(&text, &plugin, one, true)?;
    }
    if text != before {
        server_write_text(&app, &instance, addons::pumpkin::CONFIG, &text).await?;
        record_audit(&app, &id, "Events", "Plugin permission", &format!("Allowed {plugin}: {}", permissions.join(", ")));
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn pumpkin_addon_allowed(app: AppHandle, id: String) -> Result<Option<bool>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Ok(None);
    }
    let text = server_text(&app, &instance, addons::pumpkin::CONFIG).await?.unwrap_or_default();
    Ok(Some(addons::pumpkin::plugin_permission_allowed(&text, server::events::PUMPKIN_PLUGIN_NAME, PUMPKIN_ADDON_PERMISSION)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_pumpkin_addon_allowed(app: AppHandle, id: String, allow: bool) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("This is only for Pumpkin servers.".into());
    }
    let text = server_text(&app, &instance, addons::pumpkin::CONFIG)
        .await?
        .ok_or("pumpkin.toml is missing. Start the server once so Pumpkin makes it.")?;
    let changed = addons::pumpkin::set_plugin_permission(&text, server::events::PUMPKIN_PLUGIN_NAME, PUMPKIN_ADDON_PERMISSION, allow)?;
    if changed != text {
        server_write_text(&app, &instance, addons::pumpkin::CONFIG, &changed).await?;
        let what = if allow {
            "Allowed the Monolab plugin to use its data folder"
        } else {
            "Took back the Monolab plugin's data folder permission"
        };
        record_audit(&app, &id, "Events", "Add‑on permission", what);
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn addon_config(app: AppHandle, id: String) -> Result<Vec<AddonSwitch>, String> {
    let instance = instance_by_id(&app, &id)?;
    let Some(path) = addon_config_path(&instance) else { return Ok(Vec::new()) };
    let text = server_text(&app, &instance, path).await?.unwrap_or_default();
    let read = addons::integrations::parse(&text);
    let pumpkin = addons::pumpkin::is_pumpkin(&instance.core);
    Ok(ADDON_SWITCHES
        .iter()
        .filter(|(key, _)| !pumpkin || PUMPKIN_SWITCHES.contains(key))
        .filter(|(key, _)| *key != "studio" || studio_supported(&instance))
        .filter(|(key, _)| !matches!(*key, "block-log" | "reports") || block_log_supported(&instance))
        .map(|(key, restart)| AddonSwitch { key: key.to_string(), on: read.text(key).as_deref() != Some("false"), restart: *restart })
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_addon_config(app: AppHandle, id: String, key: String, on: bool) -> Result<(), String> {
    let studio_kind = key.strip_prefix("studio-").is_some_and(studio::valid_kind);
    if !studio_kind && !ADDON_SWITCHES.iter().any(|(one, _)| *one == key) {
        return Err("This setting can't be changed here.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let path = addon_config_path(&instance).ok_or("This server has no Monolab add-on.")?;
    let text = server_text(&app, &instance, path).await?.unwrap_or_default();
    let value = if on { "true" } else { "false" };
    let changed = match addons::integrations::set_top_level(&text, &key, value) {
        Some(changed) => changed,
        None => {
            let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
            let gap = if text.is_empty() || text.ends_with(newline) { "" } else { newline };
            format!("{text}{gap}{key}: {value}{newline}")
        }
    };
    server_write_text(&app, &instance, path, &changed).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn plugin_integrations(app: AppHandle, id: String) -> Result<addons::integrations::Integrations, String> {
    let instance = instance_by_id(&app, &id)?;
    let mut found = addons::integrations::Integrations {
        essentials: server_has_dir(&app, &instance, "plugins/Essentials").await,
        ..Default::default()
    };
    for folder in ["plugins/LuckPerms", "plugins/luckperms", "config/luckperms"] {
        if server_has_dir(&app, &instance, folder).await {
            found.luckperms = folder.to_string();
            break;
        }
    }
    found.extensions.extend(api_extensions(&app, &instance).await.into_iter().map(|one| one.folder));
    for base in ["plugins", "config"] {
        let folders: Vec<String> = server_names(&app, &instance, base)
            .await
            .into_iter()
            .filter(|(name, dir, _)| *dir && !name.eq_ignore_ascii_case("monolab") && !name.starts_with('.'))
            .map(|(name, _, _)| name)
            .take(80)
            .collect();
        for name in folders {
            let folder = format!("{base}/{name}");
            if server_names(&app, &instance, &folder).await.iter().any(|(one, dir, _)| !dir && one == "monolab.json") {
                found.extensions.push(folder);
            }
        }
    }
    Ok(found)
}

pub(crate) async fn api_extensions(app: &AppHandle, instance: &ServerInstance) -> Vec<addons::extensions::Extension> {
    let Some(config) = addon_config_path(instance).filter(|_| !addons::pumpkin::is_pumpkin(&instance.core)) else { return Vec::new() };
    let path = config.replace("config.yml", "integrations.json");
    let Ok(Some(text)) = server_text(app, instance, &path).await else { return Vec::new() };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0);
    addons::extensions::from_api(&text, now)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn luckperms_data(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<addons::integrations::LuckPermsData, String> {
    let instance = instance_by_id(&app, &id)?;
    let found = plugin_integrations(app.clone(), id.clone()).await?;
    if found.luckperms.is_empty() {
        return Err("LuckPerms isn't installed on this server.".into());
    }
    let command = if server::kinds::is_proxy(&instance.core) { "lpv" } else { "lp" };
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0);
    let name = format!("monolab-export-{stamp}");
    send_console_command_inner(&app, &state, &id, &format!("{command} export {name}")).await?;
    let file = format!("{}/{name}.json.gz", found.luckperms);
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let bytes = if is_far(&instance) {
            far_read_bytes(&app, &instance, &file, 64 * 1024 * 1024).await.ok()
        } else {
            app::paths::resolve_in_server(Path::new(&instance.path), &file).ok().and_then(|path| fs::read(path).ok())
        };
        let Some(bytes) = bytes else { continue };
        let mut json = String::new();
        if flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut json).is_err() {
            continue;
        }
        let Ok(data) = addons::integrations::luckperms(&json, command) else { continue };
        if !instance.panel_host.is_empty() {
            if let Ok((api, target)) = panel_of(&app, &instance) {
                let _ = api.delete(&target, std::slice::from_ref(&file)).await;
            }
        } else if !instance.remote_host.is_empty() {
            remote::drop_path(&app, &instance.remote_host, &instance.path, &file).await;
        } else if let Ok(path) = app::paths::resolve_in_server(Path::new(&instance.path), &file) {
            let _ = fs::remove_file(path);
        }
        return Ok(data);
    }
    Err("LuckPerms didn't finish exporting in 20 seconds. Check the console.".into())
}
