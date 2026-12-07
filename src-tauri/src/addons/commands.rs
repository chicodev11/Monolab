use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn add_addon_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    files: Vec<UploadFile>,
) -> Result<AddonAddResult, String> {
    let mut paths = Vec::new();
    for one in &files {
        paths.push(stash(&app, &one.name, &one.data)?);
    }
    let done = add_addon_files(app.clone(), state, id, paths.iter().map(|one| one.to_string_lossy().to_string()).collect()).await;
    for one in &paths {
        unstash(one);
    }
    done
}

fn loader_label(loader: &str) -> String {
    match loader {
        "paper" => "Paper".into(),
        "purpur" => "Purpur".into(),
        "leaf" => "Leaf".into(),
        "folia" => "Folia".into(),
        "fabric" => "Fabric".into(),
        "neoforge" => "NeoForge".into(),
        "forge" => "Forge".into(),
        "velocity" => "Velocity".into(),
        "bungeecord" => "BungeeCord".into(),
        "spigot" => "Spigot".into(),
        "bukkit" => "Bukkit".into(),
        "quilt" => "Quilt".into(),
        other => other.to_string(),
    }
}

fn version_span(versions: &[String]) -> String {
    let shown: Vec<&String> = versions.iter().take(3).collect();
    let head = match shown.as_slice() {
        [] => String::new(),
        [one] => (*one).clone(),
        [first, .., last] => format!("{first} ~ {last}"),
    };
    let more = versions.len().saturating_sub(3);
    if more > 0 {
        format!("{head} and {more} more")
    } else {
        head
    }
}

fn addon_fit(addon: &addons::InstalledAddon, card: &addons::ProjectCard, instance: &ServerInstance) -> (String, bool) {
    if card.server_side == "unsupported" {
        return ("Client only".into(), true);
    }
    let wanted = modrinth_loader(instance, "mod")
        .or_else(|_| modrinth_loader(instance, "plugin"))
        .map(|(_, loader)| loader.to_string())
        .unwrap_or_default();
    if !wanted.is_empty() && !addon.loaders.is_empty() && !addon.loaders.iter().any(|one| one == &wanted) {
        return (
            format!(
                "{} only · {} not supported",
                addon.loaders.iter().map(|one| loader_label(one)).collect::<Vec<_>>().join("·"),
                loader_label(&wanted)
            ),
            true,
        );
    }
    if !addon.game_versions.is_empty() && !addon.game_versions.iter().any(|one| one == &instance.version) {
        return (format!("Supports {} · {} not supported", version_span(&addon.game_versions), instance.version), true);
    }
    (String::new(), false)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn enrich_addons(app: AppHandle, id: String) -> Result<Vec<AddonCard>, String> {
    let remote_found = {
        let instance = instance_by_id(&app, &id)?;
        if !is_far(&instance) {
            None
        } else {
            Some(remote_addon_list(&app, &instance).await)
        }
    };
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let mut found = match remote_found {
            Some(list) => list,
            None => addons::scan(Path::new(&instance.path)),
        };
        if found.is_empty() {
            return Ok(Vec::new());
        }
        let client = addons::client()?;
        if addons::identify(&client, &mut found).is_err() {
            return Ok(Vec::new());
        }
        let ids: std::collections::HashSet<&str> = found.iter().filter_map(|addon| addon.project_id.as_deref()).collect();
        let cards = addons::fetch_project_cards(&client, &ids).unwrap_or_default();
        Ok(found
            .iter()
            .filter_map(|addon| {
                let project = addon.project_id.as_deref()?;
                let card = cards.get(project)?;
                let (compatibility, warn) = addon_fit(addon, card, &instance);
                Some(AddonCard {
                    file_name: addon.file_name.clone(),
                    project_id: project.to_string(),
                    title: card.title.clone(),
                    icon_url: card.icon.clone(),
                    compatibility,
                    warn,
                })
            })
            .collect())
    })
}

fn tell_addon_download(app: &AppHandle, server_id: &str, project_id: &str, file: &str, received: u64, total: Option<u64>) {
    let payload = serde_json::json!({ "serverId": server_id, "projectId": project_id, "file": file, "received": received, "total": total });
    let _ = app.emit("addon-download", &payload);
    remember_for_web(app, "addon-download", &payload);
}

async fn install_addon_panel(app: &AppHandle, instance: &ServerInstance) -> Result<AddonStatus, String> {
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
    record_audit(app, &instance.id, "Add-on", "Install add-on (panel)", &jar);
    Ok(remote_addon_status(instance, Some((jar, version)), false))
}

async fn install_addon_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance) -> Result<AddonStatus, String> {
    let Some(kind) = server::events::addon_kind(&instance.core) else {
        return Err(format!("Cannot install on {}. Only Paper, Purpur, Folia, NeoForge, Fabric and Pumpkin are supported.", instance.core));
    };
    if kind == server::events::AddonKind::Fabric {
        return Err(
            "Fabric servers also need fabric-api, so this can't be installed over SSH yet. Install it on that machine directly.".into()
        );
    }
    let addons = app::updates::current_addon(app);
    let Some((version, jar)) = addons.pick(kind, &instance.version) else {
        return Err(format!("Not available yet for Minecraft {}.", instance.version));
    };
    if state.remote_running.lock().expect("remote state poisoned").contains_key(&instance.id) {
        return Err("Stop the server first. Nothing can be installed while it is running.".into());
    }
    let source = addons.resolve(&jar).ok_or("Add‑on file not found. Try reinstalling the app.")?;
    let bytes = fs::read(&source).map_err(|error| format!("Could not read the add-on file bundled with the app: {error}"))?;
    let folder = match kind {
        server::events::AddonKind::Paper | server::events::AddonKind::Pumpkin => "plugins",
        server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric => "mods",
    };
    let conn = remote::connect(app, &instance.remote_host).await?;
    let at = format!("{}/{folder}", instance.path.trim_end_matches('/'));
    conn.run(&format!("mkdir -p {0} && rm -f {0}/Monolab-*.jar {0}/Monolab-*.wasm", remote::quote(&at))).await?.ok()?;
    remote::upload(app, &instance.remote_host, &instance.path, &format!("{folder}/{jar}"), &bytes).await?;
    record_audit(app, &instance.id, "Add-on", "Install add-on (SSH)", &jar);
    Ok(remote_addon_status(instance, Some((jar, version)), false))
}

fn remote_addon_status(instance: &ServerInstance, installed: Option<(String, u32)>, running: bool) -> AddonStatus {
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
        let running = state.panel_live.lock().expect("panel state poisoned").get(&id).is_some_and(|one| one.stats.state != "offline");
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
        let running = state.remote_running.lock().expect("remote state poisoned").contains_key(&id);
        return Ok(remote_addon_status(&instance, found, running));
    }
    Ok(addon_status_of(&state, &instance))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn add_addon_files(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    paths: Vec<String>,
) -> Result<AddonAddResult, String> {
    let instance = instance_by_id(&app, &id)?;
    let running = is_running(&state, &id);
    let native = addons::pumpkin::is_pumpkin(&instance.core);
    if is_far(&instance) {
        if running {
            return Err("Can't add files over SSH while the server is running. Please stop it first.".into());
        }
        let sub = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            Some(_) => "plugins",
            None => {
                if matches!(instance.core.as_str(), "Fabric" | "Forge") {
                    "mods"
                } else {
                    "plugins"
                }
            }
        };
        let mut result = AddonAddResult::default();
        for one in &paths {
            let source = Path::new(one);
            let name = source.file_name().and_then(|name| name.to_str()).ok_or("Could not read the file name.")?.to_string();
            if native {
                if addons::pumpkin::plugin_state(&name) != Some(true) {
                    return Err(format!("{name} is not a Pumpkin plugin (.wasm) file."));
                }
            } else if !name.to_ascii_lowercase().ends_with(".jar") {
                return Err(format!("{name} is not a .jar file."));
            }
            let bytes = fs::read(source).map_err(|error| format!("Could not read {name}: {error}"))?;
            far_upload(&app, &instance, &format!("{sub}/{name}"), &bytes, &name).await?;
            result.added.push(name);
        }
        if result.added.is_empty() {
            return Err("No .jar files to add.".into());
        }
        record_audit(&app, &id, "Mods & plugins", "Add manually (SSH)", &format!("Added {}.", result.added.join(", ")));
        return Ok(result);
    }
    let folder = match server::events::addon_kind(&instance.core) {
        Some(kind) => server::events::addon_folder(Path::new(&instance.path), kind),
        None => Path::new(&instance.path).join(if matches!(instance.core.as_str(), "Fabric" | "Forge") { "mods" } else { "plugins" }),
    };
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the target folder: {error}"))?;

    let installed = addons::scan(Path::new(&instance.path));
    let keep = addon_restore_dir(&app, &id)?;
    let resting = pending_dir(&app, &id)?;

    let mut result = AddonAddResult::default();
    for one in paths {
        let source = Path::new(&one);
        let name = source.file_name().and_then(|name| name.to_str()).ok_or("Could not read the file name.")?.to_string();
        if native {
            if addons::pumpkin::plugin_state(&name) != Some(true) {
                return Err(format!("{name} is not a Pumpkin plugin (.wasm) file."));
            }
        } else if !name.to_ascii_lowercase().ends_with(".jar") {
            return Err(format!("{name} is not a .jar file."));
        }
        if !source.is_file() {
            return Err(format!("{name} was not found."));
        }

        let (mod_id, display_name, version) = addons::jar_identity(source);
        let older = installed.iter().find(|one| !mod_id.is_empty() && one.mod_id == mod_id && one.file_name != name);

        if running && (older.is_some() || folder.join(&name).exists()) {
            files::pending::queue(
                &resting,
                files::pending::Waiting {
                    id: format!("{}-{}", unix_now(), result.queued.len()),
                    replaces: older.map(|one| one.file_name.clone()).unwrap_or_default(),
                    file_name: name.clone(),
                    display_name: if display_name.is_empty() { name.clone() } else { display_name },
                    from_version: older.map(|one| one.version.clone()).unwrap_or_default(),
                    to_version: version,
                    staged: String::new(),
                    queued_at: unix_now(),
                    source: "Added manually".into(),
                },
                &{
                    let copy = stash_slot(&app, &name)?;
                    fs::copy(source, &copy).map_err(|error| format!("Could not queue {name}: {error}"))?;
                    copy
                },
            )?;
            result.queued.push(name);
            continue;
        }

        if let Some(older) = older {
            let old = folder.join(&older.file_name);
            if old.is_file() {
                move_file(&old, &keep.join(format!("{}-{}", unix_now(), older.file_name)))
                    .map_err(|error| format!("Could not keep the previous file: {error}"))?;
            }
            result.replaced.push(older.file_name.clone());
        }
        let folder_name = folder.file_name().and_then(|one| one.to_str()).unwrap_or("plugins");
        let destination = app::paths::resolve_new_in_server(Path::new(&instance.path), &format!("{folder_name}/{name}"))?;
        fs::copy(source, destination).map_err(|error| format!("Could not install {name}: {error}"))?;
        result.added.push(name);
    }
    if result.added.is_empty() && result.queued.is_empty() {
        return Err("No .jar files to add.".into());
    }
    record_audit(
        &app,
        &id,
        "Mods & plugins",
        if result.queued.is_empty() { "Added manually" } else { "Added manually (queued for restart)" },
        &format!("Added {}.", result.added.iter().chain(result.queued.iter()).cloned().collect::<Vec<_>>().join(", ")),
    );
    Ok(result)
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
    let running = state.processes.lock().expect("process state poisoned").contains_key(&id);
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
            },
            &copy,
        )?;
        record_audit(&app, &id, "Events", "Add‑on install", &format!("Version {version} is queued and goes in when the server starts next."));
        return Ok(addon_status_of(&state, &instance));
    }
    let brought = if kind == server::events::AddonKind::Fabric { ensure_fabric_api(&instance, &folder)? } else { None };
    remove_old_addon_jars(&folder);
    fs::copy(&source, folder.join(&jar)).map_err(|error| format!("Could not install the add‑on: {error}"))?;
    let spark_note = match kind {
        server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric => match ensure_spark(&instance, &folder) {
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

fn ensure_spark(instance: &ServerInstance, folder: &Path) -> Result<Option<String>, String> {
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
        if state.remote_running.lock().expect("remote state poisoned").contains_key(&id) {
            return Err("Stop the server first.".into());
        }
        let folder = match server::events::addon_kind(&instance.core) {
            Some(server::events::AddonKind::NeoForge) | Some(server::events::AddonKind::Fabric) => "mods",
            _ => "plugins",
        };
        let conn = remote::connect(&app, &instance.remote_host).await?;
        let at = format!("{}/{folder}", instance.path.trim_end_matches('/'));
        conn.run(&format!("rm -f {0}/Monolab-*.jar {0}/Monolab-*.wasm", remote::quote(&at))).await?.ok()?;
        record_audit(&app, &id, "Add-on", "Remove add-on (SSH)", folder);
        return Ok(remote_addon_status(&instance, None, false));
    }
    if state.processes.lock().expect("process state poisoned").contains_key(&id) {
        return Err("Stop the server first.".into());
    }
    let server = Path::new(&instance.path);
    remove_old_addon_jars(&server::events::addon_folder(server, server::events::AddonKind::Paper));
    remove_old_addon_jars(&server::events::addon_folder(server, server::events::AddonKind::NeoForge));
    record_audit(&app, &id, "Events", "Add‑on removal", "Files recorded so far are kept.");
    Ok(addon_status_of(&state, &instance))
}

const FABRIC_API_ID: &str = "fabric-api";

fn ensure_fabric_api(instance: &ServerInstance, folder: &Path) -> Result<Option<String>, String> {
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

fn old_addon_jars(folder: &Path) -> Vec<String> {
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

fn remove_old_addon_jars(folder: &Path) {
    for name in old_addon_jars(folder) {
        let _ = fs::remove_file(folder.join(name));
    }
}

async fn server_has_dir(app: &AppHandle, instance: &ServerInstance, relative: &str) -> bool {
    let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
    server_names(app, instance, parent).await.iter().any(|(one, dir, _)| *dir && one == name)
}

const ADDON_SWITCHES: &[(&str, bool)] = &[
    ("map", true),
    ("live-map", false),
    ("web-map", true),
    ("inventories", false),
    ("loaded-chunks", false),
    ("commands", false),
    ("performance-log", false),
    ("jvm-stats", false),
    ("studio", false),
];

const PUMPKIN_SWITCHES: &[&str] = &["map", "performance-log", "studio"];

const PUMPKIN_ADDON_PERMISSION: &str = "fs.write.data";

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn pumpkin_refused_permissions(app: AppHandle, id: String, plugin: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("This is only for Pumpkin servers.".into());
    }
    let listed = pumpkin_asked()
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .asked
        .get(&(id.clone(), plugin.clone()))
        .cloned()
        .unwrap_or_default();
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

async fn api_extensions(app: &AppHandle, instance: &ServerInstance) -> Vec<addons::extensions::Extension> {
    let Some(config) = addon_config_path(instance).filter(|_| !addons::pumpkin::is_pumpkin(&instance.core)) else { return Vec::new() };
    let path = config.replace("config.yml", "integrations.json");
    let Ok(Some(text)) = server_text(app, instance, &path).await else { return Vec::new() };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0);
    addons::extensions::from_api(&text, now)
}

async fn read_extension(app: &AppHandle, instance: &ServerInstance, folder: &str) -> Result<addons::extensions::Extension, String> {
    let json = server_text(app, instance, &format!("{folder}/monolab.json")).await?.unwrap_or_default();
    let mut texts = HashMap::new();
    for file in addons::extensions::declared_files(&json) {
        texts.insert(file.clone(), server_text(app, instance, &format!("{folder}/{file}")).await.ok().flatten());
    }
    Ok(addons::extensions::build(folder, &json, |file| texts.get(file).cloned().flatten()))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn run_extension_action(
    app: AppHandle,
    id: String,
    folder: String,
    label: String,
    args_json: String,
) -> Result<String, String> {
    let owner = folder.strip_prefix("api:").ok_or("This button isn't from a plugin.")?.to_string();
    let args: HashMap<String, String> = serde_json::from_str(&args_json).map_err(|_| "The button values are malformed.".to_string())?;
    let instance = instance_by_id(&app, &id)?;
    let config = addon_config_path(&instance)
        .filter(|_| !addons::pumpkin::is_pumpkin(&instance.core))
        .ok_or("This server has no Monolab add-on.")?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0);
    let request = config.replace("config.yml", &format!("actions/req-{stamp}.json"));
    let result = config.replace("config.yml", &format!("actions/req-{stamp}.result.json"));
    let body = serde_json::json!({ "owner": owner, "label": label, "args": args }).to_string();
    server_write_text(&app, &instance, &request, &body).await?;
    record_audit(&app, &id, "Server", "Plugin button", &format!("{owner} · {label}"));
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let Ok(Some(text)) = server_text(&app, &instance, &result).await else { continue };
        let answer: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        drop_server_file(&app, &instance, &result).await;
        let message = answer.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
        return if answer.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { Ok(message) } else { Err(message) };
    }
    drop_server_file(&app, &instance, &request).await;
    Err("The plugin didn't answer in 15 seconds. Check that the server is running with add-on 37 or later.".into())
}

async fn drop_server_file(app: &AppHandle, instance: &ServerInstance, relative: &str) {
    if !instance.panel_host.is_empty() {
        if let Ok((api, target)) = panel_of(app, instance) {
            let _ = api.delete(&target, &[relative.to_string()]).await;
        }
    } else if !instance.remote_host.is_empty() {
        remote::drop_path(app, &instance.remote_host, &instance.path, relative).await;
    } else if let Ok(path) = app::paths::resolve_in_server(Path::new(&instance.path), relative) {
        let _ = fs::remove_file(path);
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn extension_data(app: AppHandle, id: String) -> Result<Vec<addons::extensions::Extension>, String> {
    let instance = instance_by_id(&app, &id)?;
    let found = plugin_integrations(app.clone(), id).await?;
    let mut all = api_extensions(&app, &instance).await;
    for folder in found.extensions.iter().filter(|folder| !folder.starts_with("api:")) {
        all.push(read_extension(&app, &instance, folder).await?);
    }
    Ok(all)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn extension_set(app: AppHandle, id: String, folder: String, index: u32, value: String) -> Result<(), String> {
    if !addons::extensions::usable_folder(&folder) {
        return Err("This folder can't hold app controls.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let built = read_extension(&app, &instance, &folder).await?;
    let setting = built.settings.get(index as usize).ok_or("This setting is no longer in monolab.json.")?;
    let value = addons::extensions::check(setting, &value)?;
    let path = format!("{folder}/{}", setting.file);
    let text = server_text(&app, &instance, &path).await?.ok_or_else(|| format!("{} was not found.", setting.file))?;
    let changed = addons::extensions::set_at(&setting.file, &text, &setting.key, &setting.kind, &value)?;
    server_write_text(&app, &instance, &path, &changed).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn essentials_data(app: AppHandle, id: String) -> Result<addons::integrations::EssentialsData, String> {
    let instance = instance_by_id(&app, &id)?;
    let config = server_text(&app, &instance, "plugins/Essentials/config.yml").await?.unwrap_or_default();
    let kits = match server_text(&app, &instance, "plugins/Essentials/kits.yml").await? {
        Some(text) => addons::integrations::kits(&text),
        None => addons::integrations::kits(&config),
    };
    let mut warps = Vec::new();
    for (name, dir, _) in server_names(&app, &instance, "plugins/Essentials/warps").await {
        let Some(stem) = name.strip_suffix(".yml").filter(|_| !dir) else { continue };
        if let Some(text) = server_text(&app, &instance, &format!("plugins/Essentials/warps/{name}")).await? {
            warps.extend(addons::integrations::warp(stem, &text));
        }
    }
    warps.sort_by_key(|one| one.name.to_lowercase());
    let files: Vec<(String, u64)> = server_names(&app, &instance, "plugins/Essentials/userdata")
        .await
        .into_iter()
        .filter(|(name, dir, _)| !dir && name.ends_with(".yml"))
        .map(|(name, _, modified)| (name, modified))
        .collect();
    let users_total = files.len() as u32;
    let limit = if is_far(&instance) { 80 } else { 500 };
    let mut users = Vec::new();
    for name in addons::integrations::newest_first(files).into_iter().take(limit) {
        if let Some(text) = server_text(&app, &instance, &format!("plugins/Essentials/userdata/{name}")).await? {
            users.push(addons::integrations::user(name.trim_end_matches(".yml"), &text));
        }
    }
    Ok(addons::integrations::EssentialsData { warps, kits, users, users_total, settings: addons::integrations::settings(&config) })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn essentials_set_setting(app: AppHandle, id: String, key: String, value: String) -> Result<(), String> {
    if !addons::integrations::ESS_SETTINGS.contains(&key.as_str()) {
        return Err("This setting can't be changed here.".into());
    }
    let value = value.trim();
    if value.is_empty() || value.len() > 200 || value.contains(['\r', '\n']) {
        return Err("Enter a value on one line.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let config = server_text(&app, &instance, "plugins/Essentials/config.yml").await?.ok_or("EssentialsX config.yml was not found.")?;
    let changed = addons::integrations::set_top_level(&config, &key, value).ok_or("EssentialsX config.yml was not found.")?;
    server_write_text(&app, &instance, "plugins/Essentials/config.yml", &changed).await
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

fn market_record_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("market");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join(format!("{id}.json")))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn market_installed(app: AppHandle, id: String) -> Result<Vec<MarketInstall>, String> {
    let mut all: Vec<MarketInstall> = addons::market::read_installed(&market_record_path(&app, &id)?)
        .into_iter()
        .map(|(file_name, one)| MarketInstall { file_name, project_id: addons::market::project_id(one.plugin), version: one.version })
        .collect();
    all.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(all)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_market_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    project: String,
) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if !addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("Pumpkin Market plugins only run on Pumpkin servers.".into());
    }
    if instance.version == addons::forks::PUMPKIN_FORK {
        return Err("Servers on the PumpkinMC fork don't use Pumpkin Market.".into());
    }
    let plugin = addons::market::plugin_of(&project).ok_or("This isn't a Pumpkin Market plugin.")?;
    if is_far(&instance) && is_running(&state, &id) {
        return Err("Can't add files over SSH while the server is running. Please stop it first.".into());
    }
    let (about, version, bytes) = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(60)).build().map_err(|error| error.to_string())?;
        let about = addons::market::detail(&client, plugin)?;
        if !addons::market::is_free(&about) {
            return Err("This plugin isn't free, so it can only be bought on its page.".to_string());
        }
        let version = addons::market::latest_version(&client, plugin)?;
        let bytes = client
            .get(addons::market::download_url(plugin))
            .send()
            .and_then(reqwest::blocking::Response::error_for_status)
            .and_then(reqwest::blocking::Response::bytes)
            .map_err(|error| format!("Could not download the plugin: {error}"))?;
        Ok((about, version, bytes.to_vec()))
    })
    .await
    .map_err(|error| error.to_string())??;
    let title = addons::market::text(&about, "name");
    let name = addons::market::file_name(&title);
    let staged = app.path().app_cache_dir().map_err(|error| error.to_string())?.join(format!("market-{plugin}.wasm"));
    if let Some(dir) = staged.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    fs::write(&staged, &bytes).map_err(|error| format!("Could not save the download: {error}"))?;
    let wasm = addons::market::is_wasm(&staged);
    let _ = fs::remove_file(&staged);
    if !wasm {
        return Err("The download isn't a Pumpkin plugin (.wasm) file.".into());
    }
    if is_far(&instance) {
        far_upload(&app, &instance, &format!("plugins/{name}"), &bytes, &name).await?;
    } else {
        let dir = Path::new(&instance.path).join("plugins");
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        fs::write(dir.join(&name), &bytes).map_err(|error| format!("Could not save {name}: {error}"))?;
    }
    let record = market_record_path(&app, &id)?;
    let mut all = addons::market::read_installed(&record);
    all.retain(|_, one| one.plugin != plugin);
    all.insert(
        name.clone(),
        addons::market::Installed { plugin, version: version.clone(), title: title.clone(), icon: addons::market::icon_of(&about) },
    );
    addons::market::write_installed(&record, &all)?;
    record_audit(&app, &id, "Mods & plugins", "Install from Pumpkin Market", &format!("{title} {version}"));
    Ok(name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn market_project_detail(project: String) -> Result<ProjectDetail, String> {
    let plugin = addons::market::plugin_of(&project).ok_or("This isn't a Pumpkin Market plugin.")?;
    let about = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(30)).build().map_err(|error| error.to_string())?;
        addons::market::detail(&client, plugin)
    })
    .await
    .map_err(|error| error.to_string())??;
    let gallery = about
        .get("screenshots")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|one| one.as_str().or_else(|| ["url", "path"].iter().find_map(|key| one.get(*key).and_then(serde_json::Value::as_str))))
        .filter(|url| url.starts_with("https://"))
        .map(|url| GalleryItem { url: url.to_string(), title: None, description: None, featured: false })
        .collect();
    Ok(ProjectDetail {
        project_id: project,
        title: addons::market::title_of(&about),
        description: addons::market::short_of(&about),
        body_html: app::markdown::render(&addons::market::body_of(&about)),
        icon_url: addons::market::icon_of(&about),
        gallery,
        categories: Some(addons::market::text(&about, "category")).filter(|one| !one.is_empty()).into_iter().collect(),
        loaders: vec!["pumpkin".into()],
        game_versions: Vec::new(),
        downloads: about.get("downloads").and_then(serde_json::Value::as_u64).unwrap_or(0),
        followers: 0,
        published: addons::market::text(&about, "created_at"),
        updated: addons::market::text(&about, "updated_at"),
        license: None,
        source_url: addons::market::source_of(&about),
        issues_url: None,
        wiki_url: None,
        discord_url: None,
        page_url: addons::market::page_url(plugin),
        team: Some(addons::market::text(&about, "dev_name")).filter(|one| !one.is_empty()).into_iter().collect(),
        client_side: String::new(),
        server_side: String::new(),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn market_updates(app: AppHandle, id: String) -> Result<Vec<MarketUpdate>, String> {
    if instance_by_id(&app, &id)?.version == addons::forks::PUMPKIN_FORK {
        return Ok(Vec::new());
    }
    let installed = addons::market::read_installed(&market_record_path(&app, &id)?);
    if installed.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::app::net::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
        let mut found: Vec<MarketUpdate> = installed
            .into_iter()
            .filter_map(|(file_name, one)| {
                let latest = addons::market::latest_version(&client, one.plugin).ok()?;
                addons::market::needs_update(&one.version, &latest).then(|| MarketUpdate {
                    file_name,
                    project_id: addons::market::project_id(one.plugin),
                    title: one.title,
                    version: one.version,
                    latest,
                })
            })
            .collect();
        found.sort_by_key(|one| one.title.to_lowercase());
        Ok(found)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn addon_compatibility(file_name: &str, kind: &str, client_only: bool) -> String {
    if kind == "plugin" {
        return String::new();
    }
    let lowered = file_name.to_lowercase();
    let known_client_only = ["optifine", "sodium", "iris", "xaero", "journeymap", "minimap", "litematica", "replaymod", "entityculling"];
    if known_client_only.iter().any(|needle| lowered.contains(needle)) {
        return "May be client only".into();
    }
    if client_only {
        return "Client only".into();
    }
    String::new()
}

fn modrinth_loader(instance: &ServerInstance, _project_type: &str) -> Result<(&'static str, &'static str), String> {
    match instance.core.as_str() {
        "Quilt" => Ok(("mods", "quilt")),
        _ => instance_loader(instance),
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn modrinth_project_detail(project_id: String) -> Result<ProjectDetail, String> {
    off_runtime(move || {
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.to_string())?;
        let project: serde_json::Value = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}"))
            .send()
            .map_err(|error| format!("Could not fetch the project details: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let text = |key: &str| project.get(key).and_then(|value| value.as_str()).map(str::to_owned);
        let list = |key: &str| -> Vec<String> {
            project
                .get(key)
                .and_then(|value| value.as_array())
                .into_iter()
                .flatten()
                .filter_map(|one| one.as_str().map(str::to_owned))
                .collect()
        };
        let count = |key: &str| project.get(key).and_then(serde_json::Value::as_u64).unwrap_or(0);
        let slug = text("slug").unwrap_or_else(|| project_id.clone());
        let kind = text("project_type").unwrap_or_else(|| "mod".into());
        let team = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}/members"))
            .send()
            .ok()
            .and_then(|response| response.error_for_status().ok())
            .and_then(|response| response.json::<serde_json::Value>().ok())
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|member| member.pointer("/user/username").and_then(|value| value.as_str()).map(str::to_owned))
            .collect();
        Ok(ProjectDetail {
            title: text("title").unwrap_or_else(|| "Unnamed".into()),
            description: text("description").unwrap_or_default(),
            body_html: app::markdown::render(&text("body").unwrap_or_default()),
            icon_url: text("icon_url").filter(|value| !value.is_empty()),
            gallery: project
                .get("gallery")
                .and_then(|value| value.as_array())
                .into_iter()
                .flatten()
                .filter_map(|item| {
                    Some(GalleryItem {
                        url: item.get("url")?.as_str()?.to_string(),
                        title: item.get("title").and_then(|value| value.as_str()).map(str::to_owned),
                        description: item.get("description").and_then(|value| value.as_str()).map(str::to_owned),
                        featured: item.get("featured").and_then(|value| value.as_bool()).unwrap_or(false),
                    })
                })
                .collect(),
            categories: list("categories"),
            loaders: list("loaders"),
            game_versions: list("game_versions"),
            downloads: count("downloads"),
            followers: count("followers"),
            published: text("published").unwrap_or_default(),
            updated: text("updated").unwrap_or_default(),
            license: project.pointer("/license/id").and_then(|value| value.as_str()).map(str::to_owned),
            source_url: text("source_url"),
            issues_url: text("issues_url"),
            client_side: text("client_side").unwrap_or_default(),
            server_side: text("server_side").unwrap_or_default(),
            wiki_url: text("wiki_url"),
            discord_url: text("discord_url"),
            page_url: format!("https://modrinth.com/{kind}/{slug}"),
            team,
            project_id,
        })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_addon_versions(
    app: AppHandle,
    id: String,
    project_id: String,
    project_type: String,
) -> Result<Vec<AddonVersion>, String> {
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = modrinth_loader(&instance, &project_type)?;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.to_string())?;
        let releases: serde_json::Value = client
            .get(format!("https://api.modrinth.com/v2/project/{project_id}/version"))
            .send()
            .map_err(|error| format!("Could not fetch the version list: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let list = |item: &serde_json::Value, key: &str| -> Vec<String> {
            item.get(key)
                .and_then(|value| value.as_array())
                .map(|items| items.iter().filter_map(|one| one.as_str()).map(str::to_owned).collect())
                .unwrap_or_default()
        };
        Ok(releases
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let game_versions = list(item, "game_versions");
                let loaders = list(item, "loaders");
                Some(AddonVersion {
                    id: item.get("id")?.as_str()?.to_string(),
                    name: item.get("version_number").and_then(|value| value.as_str()).unwrap_or("Unnamed").to_string(),
                    channel: item.get("version_type").and_then(|value| value.as_str()).unwrap_or("release").to_string(),
                    fits: game_versions.iter().any(|one| one == &instance.version) && loaders.iter().any(|one| one == loader),
                    changelog: item
                        .get("changelog")
                        .and_then(|value| value.as_str())
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_owned),
                    changelog_html: item
                        .get("changelog")
                        .and_then(|value| value.as_str())
                        .map(app::markdown::render)
                        .filter(|value| !value.is_empty()),
                    published: item.get("date_published").and_then(|value| value.as_str()).unwrap_or_default().to_string(),
                    downloads: item.get("downloads").and_then(serde_json::Value::as_u64).unwrap_or(0),
                    game_versions,
                    loaders,
                })
            })
            .collect())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn install_geyser(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let done = || {
        format!(
            "Geyser and Floodgate are installed. Restart the server, then Bedrock players join on port {} (UDP).",
            addons::geyser::BEDROCK_PORT
        )
    };
    if addons::geyser::modded(&instance.core) {
        install_modrinth(app.clone(), state.clone(), id.clone(), addons::geyser::GEYSER_MODRINTH.into(), "mod".into(), None)?;
        install_modrinth(app, state, id, addons::geyser::FLOODGATE_MODRINTH.into(), "mod".into(), None)?;
        return Ok(done());
    }
    let Some((geyser_on, floodgate_on)) = addons::geyser::platforms(&instance.core) else {
        return Err("Geyser runs on Paper, Purpur, Folia, Velocity, BungeeCord, Fabric and NeoForge servers.".into());
    };
    let proxy = addons::geyser::proxy(&instance.core);
    if !proxy && addons::geyser::older(&instance.version, addons::geyser::OLDEST) {
        return Err(format!("Geyser needs Minecraft {} or newer. Upgrade the server first.", addons::geyser::OLDEST));
    }
    let latest = if proxy { None } else { off_runtime(latest_release).ok() };
    let needs_via = latest.as_deref().is_some_and(|newest| addons::geyser::older(&instance.version, newest));
    let installed = off_runtime(|| {
        let running = is_running(&state, &id);
        let client = crate::app::net::builder()
            .user_agent(app::net::USER_AGENT)
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| error.to_string())?;
        for (project, platform) in [("geyser", geyser_on), ("floodgate", floodgate_on)] {
            let build: serde_json::Value = client
                .get(format!("{}/{project}/versions/latest/builds/latest", addons::geyser::API))
                .send()
                .and_then(|answer| answer.error_for_status())
                .and_then(|answer| answer.json())
                .map_err(|error| format!("Could not reach GeyserMC: {error}"))?;
            let (url, file_name, sha256) = addons::geyser::pick(project, &build, platform)?;
            let staging = std::env::temp_dir().join(format!("monolab-{file_name}"));
            download_file_watched(&client, &url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, project, &file_name, received, total);
            })?;
            let checked = app::hashes::verify_sha256(&staging, &sha256).and_then(|()| app::hashes::verify_java_archive(&staging));
            let bytes = checked.and_then(|()| fs::read(&staging).map_err(|error| error.to_string()));
            let _ = fs::remove_file(&staging);
            put_plugin(&app, &instance, running, &file_name, bytes?)?;
            record_audit(&app, &id, "Mod", "Geyser install", &format!("Installed {file_name}."));
        }
        Ok::<String, String>(done())
    })?;
    if needs_via {
        install_modrinth(app, state, id, addons::geyser::VIAVERSION_MODRINTH.into(), "plugin".into(), None)
            .map_err(|error| format!("{installed} ViaVersion could not be added ({error}); Geyser needs it on this older version."))?;
        return Ok(format!(
            "{installed} ViaVersion was added too: Geyser speaks Minecraft {}, and ViaVersion lets it into this {} server.",
            latest.unwrap_or_default(),
            instance.version
        ));
    }
    if proxy {
        return Ok(format!("{installed} Servers behind this proxy that run an older Minecraft version need ViaVersion."));
    }
    Ok(installed)
}

fn latest_release() -> Result<String, String> {
    let client = crate::app::net::builder()
        .user_agent(app::net::USER_AGENT)
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error.to_string())?;
    let manifest: serde_json::Value = client
        .get("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
        .send()
        .and_then(|answer| answer.error_for_status())
        .and_then(|answer| answer.json())
        .map_err(|error| format!("Could not fetch the Minecraft version list: {error}"))?;
    manifest
        .pointer("/latest/release")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "The Minecraft version list has no latest release.".into())
}

fn put_plugin(app: &AppHandle, instance: &ServerInstance, running: bool, file_name: &str, bytes: Vec<u8>) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        tell_upload(app, file_name, "uploading", 0, bytes.len() as u64);
        let sent = tauri::async_runtime::block_on(api.upload(&target, "plugins", file_name, bytes));
        tell_upload(app, file_name, "done", 0, 0);
        return sent;
    }
    if !instance.remote_host.is_empty() {
        if running {
            return Err("Can't install over SSH while the server is running. Please stop it first.".into());
        }
        return tauri::async_runtime::block_on(watched_upload(
            app,
            &instance.remote_host,
            &instance.path,
            &format!("plugins/{file_name}"),
            &bytes,
            file_name,
        ));
    }
    let folder = Path::new(&instance.path).join("plugins");
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let destination = folder.join(file_name);
    if running && destination.exists() {
        return Err(format!("{file_name} already exists. A running server may be using it — stop the server before replacing it."));
    }
    let staging = folder.join(format!(".{file_name}.download"));
    fs::write(&staging, &bytes).map_err(|error| error.to_string())?;
    fs::rename(&staging, &destination).map_err(|error| format!("Could not install {file_name}: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn install_modrinth(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    project_id: String,
    project_type: String,
    version_id: Option<String>,
) -> Result<(), String> {
    off_runtime(|| {
        let running = is_running(&state, &id);
        let instance = instance_by_id(&app, &id)?;
        let (folder_name, loader) = modrinth_loader(&instance, &project_type)?;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| error.to_string())?;
        let url = format!("https://api.modrinth.com/v2/project/{project_id}/version");
        let releases: serde_json::Value = client
            .get(url)
            .send()
            .map_err(|error| format!("Could not fetch Modrinth download info: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let picked = version_id.as_deref().unwrap_or_default();
        let release = releases
            .as_array()
            .and_then(|items| {
                if !picked.is_empty() {
                    return items.iter().find(|item| item.get("id").and_then(|v| v.as_str()) == Some(picked));
                }
                items.iter().find(|item| {
                    item.get("game_versions")
                        .and_then(|value| value.as_array())
                        .is_some_and(|versions| versions.iter().any(|version| version.as_str() == Some(&instance.version)))
                        && item
                            .get("loaders")
                            .and_then(|value| value.as_array())
                            .is_some_and(|loaders| loaders.iter().any(|item| item.as_str() == Some(loader)))
                })
            })
            .ok_or(if picked.is_empty() {
                "No Modrinth file matches this server's version and core."
            } else {
                "The chosen version was not found."
            })?;
        let file = release
            .get("files")
            .and_then(|value| value.as_array())
            .and_then(|files| {
                files.iter().find(|file| file.get("primary").and_then(|value| value.as_bool()).unwrap_or(false)).or_else(|| files.first())
            })
            .ok_or("No Modrinth release file was found.")?;
        let file_url = file.get("url").and_then(|value| value.as_str()).ok_or("The Modrinth file URL is malformed.")?;
        let file_name = file
            .get("filename")
            .and_then(|value| value.as_str())
            .and_then(|value| Path::new(value).file_name())
            .and_then(|value| value.to_str())
            .ok_or("The Modrinth file name is malformed.")?;
        let checksum = file.pointer("/hashes/sha512").and_then(|value| value.as_str()).ok_or("The Modrinth file has no SHA‑512.")?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(&app, &instance)?;
            if tauri::async_runtime::block_on(api.exists(&target, &format!("{folder_name}/{file_name}")))?.is_some() {
                return Err(format!("{file_name} already exists. Delete it first or use Change version."));
            }
            let staging = std::env::temp_dir().join(format!("monolab-{file_name}"));
            download_file_watched(&client, file_url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, &project_id, file_name, received, total);
            })?;
            if let Err(error) = verify_sha512(&staging, checksum) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            let bytes = fs::read(&staging).map_err(|error| error.to_string())?;
            let _ = fs::remove_file(&staging);
            tell_upload(&app, file_name, "uploading", 0, bytes.len() as u64);
            let sent = tauri::async_runtime::block_on(api.upload(&target, folder_name, file_name, bytes));
            tell_upload(&app, file_name, "done", 0, 0);
            sent?;
            let title = client
                .get(format!("https://api.modrinth.com/v2/project/{project_id}"))
                .send()
                .ok()
                .and_then(|answer| answer.json::<serde_json::Value>().ok())
                .and_then(|one| one.get("title").and_then(|title| title.as_str()).map(str::to_string))
                .unwrap_or_else(|| file_name.trim_end_matches(".jar").to_string());
            let record = remote::panel::MarketInstall {
                kind: if folder_name == "plugins" { "plugin".into() } else { "mod".into() },
                source: "modrinth".into(),
                project_id: project_id.clone(),
                project_title: Some(title),
                version_id: release.get("id").and_then(|one| one.as_str()).map(str::to_string),
                version_name: release.get("version_number").and_then(|one| one.as_str()).map(str::to_string),
                filename: Some(file_name.to_string()),
            };
            if let Err(error) = tauri::async_runtime::block_on(api.market_record(&target.ident, &record)) {
                eprintln!("[panel] Could not record the marketplace entry: {error}");
            }
            record_audit(&app, &id, "Mod", "Modrinth install (panel)", &format!("Installed {file_name}."));
            return Ok(());
        }
        if !instance.remote_host.is_empty() {
            if running {
                return Err("Can't install over SSH while the server is running. Please stop it first.".into());
            }
            let staging = std::env::temp_dir().join(format!("monolab-{file_name}"));
            download_file_watched(&client, file_url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, &project_id, file_name, received, total);
            })?;
            if let Err(error) = verify_sha512(&staging, checksum) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            let bytes = fs::read(&staging).map_err(|error| error.to_string())?;
            let _ = fs::remove_file(&staging);
            tauri::async_runtime::block_on(watched_upload(
                &app,
                &instance.remote_host,
                &instance.path,
                &format!("{folder_name}/{file_name}"),
                &bytes,
                file_name,
            ))?;
            record_audit(&app, &id, "Mod", "Modrinth install (SSH)", &format!("Installed {file_name}."));
            return Ok(());
        }
        let folder = Path::new(&instance.path).join(folder_name);
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let destination = folder.join(file_name);
        if running && destination.exists() {
            return Err(format!("{file_name} already exists. A running server may be using it — stop the server before replacing it."));
        }
        let staging = folder.join(format!(".{file_name}.download"));
        download_file_watched(&client, file_url, &staging, &mut |received, total| {
            tell_addon_download(&app, &id, &project_id, file_name, received, total);
        })?;
        if let Err(error) = verify_sha512(&staging, checksum) {
            let _ = fs::remove_file(&staging);
            return Err(error);
        }
        fs::rename(&staging, &destination).map_err(|error| format!("Could not install the Modrinth file: {error}"))?;
        record_audit(&app, &id, "Mod", "Modrinth install", &format!("Installed {file_name}."));
        Ok(())
    })
}

fn mrpack_index(path: &Path) -> Result<serde_json::Value, String> {
    let file = fs::File::open(path).map_err(|error| format!("Could not open the modpack file: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("The .mrpack is malformed: {error}"))?;
    let mut entry = archive.by_name("modrinth.index.json").map_err(|_| "modrinth.index.json was not found.".to_string())?;
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| format!("modrinth.index.json is malformed: {error}"))
}

fn mrpack_file_compatibility(file: &serde_json::Value) -> String {
    let Some(server) = file.pointer("/env/server").and_then(|value| value.as_str()) else {
        return "Needs review".into();
    };
    let client = file.pointer("/env/client").and_then(|value| value.as_str()).unwrap_or("required");
    if server == "unsupported" {
        "Client only".into()
    } else if client == "unsupported" {
        "Server only".into()
    } else {
        "Server".into()
    }
}

fn safe_pack_relative_path(relative: &str) -> Result<PathBuf, String> {
    app::paths::check_relative(relative).map_err(|error| match error {
        app::paths::PathError::Escape => {
            format!("The modpack has a path pointing outside the server folder: {relative}")
        }
        _ => format!("A modpack file path is malformed: {relative}"),
    })
}

fn extract_mrpack_overrides(pack: &Path, destination: &Path) -> Result<usize, String> {
    let file = fs::File::open(pack).map_err(|error| error.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    app::zips::check_budget(&mut archive, app::zips::MAX_UNPACKED, app::zips::MAX_ENTRIES)?;
    let mut written = 0_usize;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        let relative = ["overrides", "server-overrides"].into_iter().find_map(|prefix| name.strip_prefix(prefix).ok());
        let Some(relative) = relative else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            continue;
        }
        let output = destination.join(relative);
        if !output.starts_with(destination) {
            return Err("A modpack override path is malformed.".into());
        }
        if entry.is_dir() {
            fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            continue;
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut target = fs::File::create(&output).map_err(|error| error.to_string())?;
        std::io::copy(&mut entry, &mut target).map_err(|error| error.to_string())?;
        written += 1;
    }
    Ok(written)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn curseforge_key_set(app: AppHandle) -> bool {
    addons::curseforge::has_key(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_curseforge_key(app: AppHandle, key: String) -> Result<bool, String> {
    addons::curseforge::set_key(&app, &key)?;
    Ok(addons::curseforge::has_key(&app))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn search_ftb_packs(app: AppHandle, query: String) -> Result<Vec<addons::catalog::CatalogHit>, String> {
    off_runtime(|| addons::curseforge::search(&app, &query))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn download_curseforge_pack(app: AppHandle, project: String) -> Result<String, String> {
    let project: u64 = project.trim().parse().map_err(|_| "Unknown CurseForge project.".to_string())?;
    off_runtime(|| addons::curseforge::download_pack(&app, project)).map(|path| path.to_string_lossy().to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn fetch_curseforge_mods(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
) -> Result<addons::curseforge::FetchedMods, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() || !instance.panel_host.is_empty() {
        return Err("Mods are downloaded for servers on this PC only. Use the download list for this one.".into());
    }
    ensure_stopped(&state, &id)?;
    let pack = addons::cfpack::read(Path::new(path.trim()))?;
    let files: Vec<u64> = pack.mods.iter().filter(|one| one.required).map(|one| one.file).collect();
    let done = off_runtime(|| addons::curseforge::fetch_mods(&app, &files, Path::new(&instance.path)))?;
    record_audit(
        &app,
        &id,
        "Mod",
        "CurseForge mods",
        &format!("Downloaded {} mods · {} left to download yourself", done.fetched, done.left),
    );
    Ok(done)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn preview_cfpack(path: String) -> Result<addons::cfpack::Pack, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_file() {
        return Err("Modpack file not found.".into());
    }
    addons::cfpack::read(&path)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn import_cfpack(app: AppHandle, state: State<'_, AppState>, id: String, path: String) -> Result<CfImportResult, String> {
    let Some(instance) = remote_instance(&app, &id)? else {
        only_local(&app, &id, "CurseForge modpack import")?;
        ensure_stopped(&state, &id)?;
        let worker = app.clone();
        return tauri::async_runtime::spawn_blocking(move || import_cfpack_local(worker, id, path))
            .await
            .map_err(|error| error.to_string())?;
    };
    ensure_remote_stopped(&app, &state, &instance).await?;
    let pack_path = PathBuf::from(path.trim()).canonicalize().map(plain_path).map_err(|_| "Modpack file not found.".to_string())?;
    let pack = addons::cfpack::read(&pack_path)?;
    let data = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    let staging = data.join("cfpack-remote").join(format!("{}-{}", instance.id, unix_now()));
    fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
    let staged = (|| -> Result<(usize, PathBuf), String> {
        let overrides = addons::cfpack::extract_overrides(&pack_path, &staging)?;
        let list = addons::cfpack::write_list(&pack, &staging)?;
        let keep = data.join("cfpack-lists").join(&instance.id);
        fs::create_dir_all(&keep).map_err(|error| error.to_string())?;
        let kept = keep.join(list.file_name().unwrap_or_default());
        fs::copy(&list, &kept).map_err(|error| error.to_string())?;
        Ok((overrides, kept))
    })();
    let result = match staged {
        Ok(done) => remote::make_backup(&app, &instance.remote_host, &instance.path, "Before modpack import", &[])
            .await
            .map(|_| ())
            .or(Ok::<(), String>(()))
            .and(remote::upload_tree(&app, &instance.remote_host, &instance.path, &staging).await)
            .map(|_| done),
        Err(error) => Err(error),
    };
    let _ = fs::remove_dir_all(&staging);
    let (overrides, list) = result?;
    record_audit(
        &app,
        &id,
        "Mod",
        "Imported CurseForge modpack (SSH)",
        &format!("{} {} · {overrides} config files · {} mods to download yourself", pack.name, pack.version, pack.mods.len()),
    );
    Ok(CfImportResult { overrides, left: pack.mods.len(), list_path: list.to_string_lossy().to_string() })
}

fn import_cfpack_local(app: AppHandle, id: String, path: String) -> Result<CfImportResult, String> {
    let instance = instance_by_id(&app, &id)?;
    let pack_path = PathBuf::from(path.trim()).canonicalize().map(plain_path).map_err(|_| "Modpack file not found.".to_string())?;
    let pack = addons::cfpack::read(&pack_path)?;
    let folder = PathBuf::from(&instance.path);

    if let Ok(vault) = backup_folder(&app, &instance) {
        let _ = backups::create(Path::new(&instance.path), "Before modpack import", &vault, false);
    }

    let overrides = addons::cfpack::extract_overrides(&pack_path, &folder)?;
    let list = addons::cfpack::write_list(&pack, &folder)?;
    record_audit(
        &app,
        &id,
        "Mod",
        "CurseForge modpack import",
        &format!("{} {} · {overrides} config files · {} mods to download yourself", pack.name, pack.version, pack.mods.len()),
    );
    Ok(CfImportResult { overrides, left: pack.mods.len(), list_path: list.to_string_lossy().to_string() })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn search_modpacks(query: String, page: Option<u32>) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|error| error.to_string())?;
        let facets = serde_json::to_string(&vec![vec!["project_type:modpack"]]).map_err(|error| error.to_string())?;
        let offset = (page * per_page).to_string();
        let limit = per_page.to_string();
        let response: serde_json::Value = client
            .get("https://api.modrinth.com/v2/search")
            .query(&[
                ("query", query.trim()),
                ("limit", limit.as_str()),
                ("offset", offset.as_str()),
                ("facets", facets.as_str()),
                ("index", "downloads"),
            ])
            .send()
            .map_err(|error| format!("Modpack search failed: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let hits: Vec<addons::catalog::CatalogHit> = response
            .get("hits")
            .and_then(|value| value.as_array())
            .into_iter()
            .flatten()
            .filter_map(|hit| {
                let project_id: String = hit.get("project_id")?.as_str()?.into();
                Some(addons::catalog::CatalogHit {
                    page_url: format!("https://modrinth.com/modpack/{project_id}"),
                    source: "Modrinth".into(),
                    project_id,
                    title: hit.get("title")?.as_str()?.into(),
                    description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                    project_type: "modpack".into(),
                    installable: true,
                    icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_string),
                    author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                    downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                    follows: hit.get("follows").and_then(|value| value.as_u64()),
                    updated_at: None,
                    loaders: Vec::new(),
                    versions: Vec::new(),
                })
            })
            .collect();
        Ok(CatalogPage { has_more: hits.len() as u32 >= per_page, hits, page })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn datapack_folder(app: AppHandle, id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    if addons::pumpkin::is_pumpkin(&instance.core) || matches!(instance.core.as_str(), "Velocity" | "BungeeCord") {
        return Err("This kind of server has no worlds, so it has no datapacks.".into());
    }
    Ok(format!("{}/datapacks", level_name_any(&app, &instance).await))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn search_datapacks(app: AppHandle, id: String, query: String, page: Option<u32>) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let instance = instance_by_id(&app, &id)?;
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|error| error.to_string())?;
        let mut facets = vec![vec!["project_type:datapack".to_string()]];
        if looks_like_version(&instance.version) {
            facets.push(vec![format!("versions:{}", instance.version.trim())]);
        }
        let facets = serde_json::to_string(&facets).map_err(|error| error.to_string())?;
        let offset = (page * per_page).to_string();
        let limit = per_page.to_string();
        let response: serde_json::Value = client
            .get("https://api.modrinth.com/v2/search")
            .query(&[
                ("query", query.trim()),
                ("limit", limit.as_str()),
                ("offset", offset.as_str()),
                ("facets", facets.as_str()),
                ("index", "downloads"),
            ])
            .send()
            .map_err(|error| format!("Datapack search failed: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let hits: Vec<addons::catalog::CatalogHit> = response
            .get("hits")
            .and_then(|value| value.as_array())
            .into_iter()
            .flatten()
            .filter_map(|hit| {
                let project_id: String = hit.get("project_id")?.as_str()?.into();
                Some(addons::catalog::CatalogHit {
                    page_url: format!("https://modrinth.com/datapack/{project_id}"),
                    source: "Modrinth".into(),
                    project_id,
                    title: hit.get("title")?.as_str()?.into(),
                    description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                    project_type: "datapack".into(),
                    installable: true,
                    icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_string),
                    author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                    downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                    follows: hit.get("follows").and_then(|value| value.as_u64()),
                    updated_at: None,
                    loaders: Vec::new(),
                    versions: Vec::new(),
                })
            })
            .collect();
        Ok(CatalogPage { has_more: hits.len() as u32 >= per_page, hits, page })
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn install_datapack(app: AppHandle, id: String, project_id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let folder = datapack_folder(app.clone(), id.clone()).await?;
    let version = instance.version.trim().to_string();
    let downloaded = {
        let (app, project_id) = (app.clone(), project_id.clone());
        tauri::async_runtime::spawn_blocking(move || {
            off_runtime(|| -> Result<(String, Vec<u8>), String> {
                let client = crate::app::net::builder()
                    .user_agent("Monolab/0.1.0 (local Windows desktop app)")
                    .timeout(Duration::from_secs(90))
                    .build()
                    .map_err(|error| error.to_string())?;
                let games = serde_json::to_string(&[version.as_str()]).map_err(|error| error.to_string())?;
                let releases: serde_json::Value = client
                    .get(format!("https://api.modrinth.com/v2/project/{project_id}/version"))
                    .query(&[("game_versions", games.as_str()), ("loaders", "[\"datapack\"]")])
                    .send()
                    .map_err(|error| format!("Could not fetch Modrinth download info: {error}"))?
                    .error_for_status()
                    .map_err(|error| error.to_string())?
                    .json()
                    .map_err(|error| error.to_string())?;
                let release = releases
                    .as_array()
                    .and_then(|items| items.first())
                    .ok_or_else(|| format!("No datapack file is made for Minecraft {version}."))?;
                let file = release
                    .get("files")
                    .and_then(|value| value.as_array())
                    .and_then(|files| {
                        files
                            .iter()
                            .find(|file| file.get("primary").and_then(|one| one.as_bool()).unwrap_or(false))
                            .or_else(|| files.first())
                    })
                    .ok_or("No Modrinth release file was found.")?;
                let url = file.get("url").and_then(|value| value.as_str()).ok_or("The Modrinth file URL is malformed.")?;
                let name = file
                    .get("filename")
                    .and_then(|value| value.as_str())
                    .and_then(|value| Path::new(value).file_name())
                    .and_then(|value| value.to_str())
                    .ok_or("The Modrinth file name is malformed.")?
                    .to_string();
                if !name.to_ascii_lowercase().ends_with(".zip") {
                    return Err(format!("{name} is not a datapack zip."));
                }
                let checksum =
                    file.pointer("/hashes/sha512").and_then(|value| value.as_str()).ok_or("The Modrinth file has no SHA‑512.")?;
                let staging = std::env::temp_dir().join(format!("monolab-datapack-{}", unix_now()));
                download_file_watched(&client, url, &staging, &mut |received, total| {
                    tell_addon_download(&app, "", &project_id, &name, received, total);
                })?;
                if let Err(error) = verify_sha512(&staging, checksum) {
                    let _ = fs::remove_file(&staging);
                    return Err(error);
                }
                let bytes = fs::read(&staging).map_err(|error| error.to_string());
                let _ = fs::remove_file(&staging);
                Ok((name, bytes?))
            })
        })
        .await
        .map_err(|error| error.to_string())??
    };
    let (name, bytes) = downloaded;
    let relative = format!("{folder}/{name}");
    if is_far(&instance) {
        far_upload(&app, &instance, &relative, &bytes, &name).await?;
    } else {
        let dir = Path::new(&instance.path).join(&folder);
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let target = dir.join(&name);
        if target.exists() {
            return Err(format!("{name} is already installed."));
        }
        fs::write(&target, &bytes).map_err(|error| format!("Could not save the datapack: {error}"))?;
    }
    record_audit(&app, &id, "Datapack", "Datapack install", &format!("Installed {name}."));
    Ok(name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn download_modpack(app: AppHandle, project_id: String) -> Result<String, String> {
    off_runtime(move || {
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|error| error.to_string())?;
        let versions: serde_json::Value = client
            .get(format!("https://api.modrinth.com/v2/project/{}/version", project_id.trim()))
            .send()
            .map_err(|error| format!("Could not fetch modpack versions: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        let (url, name) = versions
            .as_array()
            .into_iter()
            .flatten()
            .find_map(|version| {
                let files = version.get("files")?.as_array()?;
                let file = files.iter().find(|one| one.get("primary").and_then(|v| v.as_bool()) == Some(true)).or_else(|| files.first())?;
                Some((file.get("url")?.as_str()?.to_string(), file.get("filename")?.as_str()?.to_string()))
            })
            .ok_or("No downloadable file was found in this modpack.")?;
        let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("uploads");
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let safe: String = Path::new(&name)
            .file_name()
            .map(|one| one.to_string_lossy().to_string())
            .unwrap_or_else(|| "modpack.mrpack".into())
            .chars()
            .filter(|one| !matches!(one, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
            .collect();
        let path = dir.join(format!("{}-{}", unix_now(), safe));
        download_file(&client, &url, &path)?;
        Ok(path.to_string_lossy().to_string())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn preview_mrpack(path: String) -> Result<Vec<MrpackFileEntry>, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_file() {
        return Err("The .mrpack file could not be found.".into());
    }
    let index = mrpack_index(&path)?;
    Ok(index
        .get("files")
        .and_then(|value| value.as_array())
        .into_iter()
        .flatten()
        .filter_map(|file| {
            Some(MrpackFileEntry {
                path: file.get("path")?.as_str()?.into(),
                compatibility: mrpack_file_compatibility(file),
                download_count: file.get("downloads").and_then(|value| value.as_array()).map_or(0, Vec::len),
            })
        })
        .collect())
}

fn stage_mrpack(app: &AppHandle, instance: &ServerInstance, input: &MrpackImportInput, root: &Path) -> Result<(usize, usize), String> {
    let app = app.clone();
    let root = root.to_path_buf();
    off_runtime(|| {
        let pack = PathBuf::from(input.path.trim())
            .canonicalize()
            .map(plain_path)
            .map_err(|_| "The .mrpack file could not be found.".to_string())?;
        let index = mrpack_index(&pack)?;
        let files = index.get("files").and_then(|value| value.as_array()).ok_or("The modpack has no file list.")?;
        let client = crate::app::net::builder()
            .user_agent("Monolab/0.1.0 (local Windows desktop app)")
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| error.to_string())?;
        let mut downloads = Vec::new();
        let mut paths = HashSet::new();
        for file in files {
            let relative = file.get("path").and_then(|value| value.as_str()).ok_or("The modpack file path is malformed.")?;
            let path = safe_pack_relative_path(relative)?;
            if mrpack_file_compatibility(file) == "Client only" && !input.include_client_only {
                continue;
            }
            let url = file
                .get("downloads")
                .and_then(|value| value.as_array())
                .and_then(|items| items.first())
                .and_then(|value| value.as_str())
                .ok_or("The modpack file has no download URL.")?;
            let checksum = file.pointer("/hashes/sha512").and_then(|value| value.as_str()).ok_or("The modpack file has no SHA‑512.")?;
            let destination = root.join(&path);
            if !destination.starts_with(&root) {
                return Err("The modpack file path is malformed.".into());
            }
            if !paths.insert(path.clone()) {
                return Err("The modpack contains duplicate file paths.".into());
            }
            downloads.push((path, url.to_string(), checksum.to_string()));
        }
        let has_overrides = mrpack_has_overrides(&pack)?;
        if downloads.is_empty() && !has_overrides {
            return Err("No server‑side mods to install. Check whether client‑only mods are included.".into());
        }
        let staging_root = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("mrpack-staging").join(format!(
            "{}-{}",
            instance.id,
            unix_now()
        ));
        fs::create_dir_all(&staging_root).map_err(|error| error.to_string())?;
        let stage_result = (|| -> Result<(), String> {
            for (done, (relative, url, checksum)) in downloads.iter().enumerate() {
                let _ = app.emit(
                    "server-download",
                    serde_json::json!({
                        "stage": "mods", "core": instance.core, "version": instance.version,
                        "received": done, "total": downloads.len(),
                    }),
                );
                let staging = staging_root.join(relative);
                if let Some(parent) = staging.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                download_file(&client, url, &staging)?;
                verify_sha512(&staging, checksum)?;
            }
            Ok(())
        })();
        if let Err(error) = stage_result {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(error);
        }
        for (relative, _, _) in &downloads {
            let source = staging_root.join(relative);
            let destination = root.join(relative);
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::copy(&source, &destination).map_err(|error| format!("Could not install the modpack file: {error}"))?;
        }
        let _ = fs::remove_dir_all(&staging_root);
        let overrides = extract_mrpack_overrides(&pack, &root)?;
        Ok((downloads.len(), overrides))
    })
}

fn import_mrpack_local(app: AppHandle, state: State<'_, AppState>, input: MrpackImportInput) -> Result<usize, String> {
    ensure_stopped(&state, &input.id)?;
    let instance = instance_by_id(&app, &input.id)?;
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    let (mods, overrides) = stage_mrpack(&app, &instance, &input, &root)?;
    record_audit(&app, &input.id, "Modpack", "Modpack import", &format!("Installed {mods} mods and {overrides} config files."));
    Ok(mods)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn import_mrpack(app: AppHandle, state: State<'_, AppState>, input: MrpackImportInput) -> Result<usize, String> {
    let Some(instance) = remote_instance(&app, &input.id)? else {
        return import_mrpack_local(app, state, input);
    };
    ensure_remote_stopped(&app, &state, &instance).await?;
    let staging = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("mrpack-remote").join(format!(
        "{}-{}",
        instance.id,
        unix_now()
    ));
    fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
    let staged = stage_mrpack(&app, &instance, &input, &staging);
    let result = match staged {
        Ok((mods, overrides)) => {
            remote::upload_tree(&app, &instance.remote_host, &instance.path, &staging).await.map(|_| (mods, overrides))
        }
        Err(error) => Err(error),
    };
    let _ = fs::remove_dir_all(&staging);
    let (mods, overrides) = result?;
    record_audit(&app, &input.id, "Modpack", "Import modpack (SSH)", &format!("Installed {mods} mods and {overrides} config files."));
    Ok(mods)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_from_modpack(app: AppHandle, state: State<'_, AppState>, input: ModpackCreateInput) -> Result<InstanceView, String> {
    let _ = app.emit("server-download", serde_json::json!({ "stage": "pack", "core": "", "version": "" }));
    let path = match input.path {
        Some(path) if !path.trim().is_empty() => path,
        _ => download_modpack(app.clone(), input.project_id.clone())?,
    };
    let index = mrpack_index(Path::new(&path))?;
    let target = modpack_target(&index)?;
    let make = |build: String| {
        create_instance(
            app.clone(),
            app.state(),
            CreateInstanceInput {
                name: target.name.clone(),
                core: target.core.clone(),
                version: target.version.clone(),
                core_build: build,
                max_memory_mib: input.max_memory_mib,
                min_memory_mib: input.max_memory_mib,
                eula_accepted: true,
                operation_id: input.operation_id.clone(),
            },
        )
    };
    let view = match make(target.build.clone()) {
        Ok(view) => view,
        Err(error) if !target.build.is_empty() && error.contains("not found") => make(String::new())?,
        Err(error) => return Err(error),
    };
    let put = import_mrpack_local(app.clone(), state, MrpackImportInput { id: view.instance.id.clone(), path, include_client_only: false });
    if let Err(error) = put {
        let _store = lock_instance_store();
        if let Ok(mut instances) = load_instances(&app) {
            instances.retain(|one| one.id != view.instance.id);
            let _ = save_instances(&app, &instances);
        }
        let _ = fs::remove_dir_all(&view.instance.path);
        return Err(format!("The mods could not be installed, so the server was not created: {error}"));
    }
    Ok(view)
}

fn mrpack_has_overrides(pack: &Path) -> Result<bool, String> {
    let file = fs::File::open(pack).map_err(|error| error.to_string())?;
    let archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let found =
        archive.file_names().any(|name| name.is_ok_and(|name| name.starts_with("overrides/") || name.starts_with("server-overrides/")));
    Ok(found)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn scan_addons(app: AppHandle, id: String) -> Result<Vec<AddonEntry>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        let mut out = Vec::new();
        for sub in ["plugins", "mods"] {
            out.extend(files::pfs::addon_files(&api, &target, sub).await.into_iter().map(|one| AddonEntry {
                enabled: !one.name.ends_with(".disabled"),
                name: one.name.trim_end_matches(".disabled").trim_end_matches(".jar").to_string(),
                file_name: one.name,
                kind: sub.trim_end_matches('s').into(),
                metadata: String::new(),
                compatibility: String::new(),
                version: String::new(),
                icon: None,
            }));
        }
        return Ok(out);
    }
    if !instance.remote_host.is_empty() {
        let mut out = Vec::new();
        for sub in ["plugins", "mods"] {
            out.extend(remote::addon_files(&app, &instance.remote_host, &instance.path, sub).await.unwrap_or_default().into_iter().map(
                |one| {
                    let enabled = !one.name.ends_with(".disabled");
                    AddonEntry {
                        name: one.name.trim_end_matches(".disabled").trim_end_matches(".jar").to_string(),
                        file_name: one.name,
                        kind: sub.trim_end_matches('s').into(),
                        enabled,
                        metadata: String::new(),
                        compatibility: String::new(),
                        version: String::new(),
                        icon: None,
                    }
                },
            ));
        }
        return Ok(out);
    }
    let root = Path::new(&instance.path);
    let mut addons = Vec::new();
    if addons::pumpkin::is_pumpkin(&instance.core) {
        if let Ok(entries) = fs::read_dir(root.join("plugins")) {
            for entry in entries.flatten() {
                let file_name = entry.file_name().to_string_lossy().to_string();
                let Some(enabled) = addons::pumpkin::plugin_state(&file_name) else {
                    continue;
                };
                addons.push(AddonEntry {
                    name: addons::pumpkin::plugin_display_name(&file_name),
                    file_name,
                    kind: "plugin".into(),
                    enabled,
                    metadata: String::new(),
                    compatibility: String::new(),
                    version: String::new(),
                    icon: None,
                });
            }
        }
        addons.sort_by_key(|a| a.name.to_lowercase());
        return Ok(addons);
    }
    for (folder, kind) in [("plugins", "plugin"), ("mods", "mod")] {
        let directory = root.join(folder);
        if !directory.is_dir() {
            continue;
        }
        let mut jars: Vec<(PathBuf, String, bool)> = Vec::new();
        for entry in fs::read_dir(directory).map_err(|error| error.to_string())?.flatten() {
            let path = entry.path();
            let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_string();
            let enabled = file_name.ends_with(".jar");
            if !enabled && !file_name.ends_with(".jar.disabled") {
                continue;
            }
            jars.push((path, file_name, enabled));
        }
        addons.extend(in_parallel(jars, |(path, file_name, enabled)| {
            let facts = addons::read_jar(&path, kind);
            AddonEntry {
                name: if facts.listed_name.trim().is_empty() { facts.display_name } else { facts.listed_name },
                compatibility: addon_compatibility(&file_name, kind, facts.client_only),
                file_name,
                kind: kind.into(),
                enabled,
                metadata: facts.metadata,
                version: facts.version,
                icon: facts.icon,
            }
        }));
    }
    addons.sort_by_key(|a| a.name.to_lowercase());
    Ok(addons)
}

fn addon_file_in(instance: &ServerInstance, folder: &str, file_name: &str) -> Result<(PathBuf, PathBuf), String> {
    if file_name.contains(['/', '\\']) {
        return Err(app::paths::PathError::Invalid.into());
    }
    let root = Path::new(&instance.path);
    let allowed = app::paths::resolve_in_server(root, folder).map_err(|_| "Add‑on folder not found.".to_string())?;
    let normalized = app::paths::resolve_in_server(root, &format!("{folder}/{file_name}")).map_err(|error| match error {
        app::paths::PathError::Missing => "Target not found.".to_string(),
        other => other.to_string(),
    })?;
    if normalized.parent() != Some(allowed.as_path()) {
        return Err("Files outside the allowed add‑on folder cannot be changed.".into());
    }
    Ok((normalized, allowed))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_addon(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_name: String,
    kind: String,
) -> Result<(), String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            let folder = if kind == "plugin" { "plugins" } else { "mods" };
            let name = plain_name(&file_name)?;
            let (api, target) = panel_of(&app, &instance)?;
            files::pfs::trash_path(&api, &target, &format!("{folder}/{name}")).await?;
            let plain = name.trim_end_matches(".disabled");
            if let Some(record) = api.market_installed(&target.ident).await.into_iter().find(|one| one.filename.as_deref() == Some(plain)) {
                let _ = api.market_forget(&target.ident, &record).await;
            }
            record_audit(&app, &id, "Mod", "Delete (panel)", name);
            return Ok(());
        }
        if !instance.remote_host.is_empty() {
            let folder = if kind == "plugin" { "plugins" } else { "mods" };
            let name = plain_name(&file_name)?;
            remote::trash_path(&app, &instance.remote_host, &instance.path, &format!("{folder}/{name}")).await?;
            record_audit(&app, &id, "Mod", "Delete (SSH)", name);
            return Ok(());
        }
    }
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    let folder = if kind == "plugin" { "plugins" } else { "mods" };
    let (normalized, _allowed) = addon_file_in(&instance, folder, &file_name)?;
    let bin = addon_trash_dir(&app, &id)?;
    move_file(&normalized, &bin.join(format!("{}-{file_name}", unix_now())))
        .map_err(|error| format!("Could not move the file: {error}"))?;
    record_audit(&app, &id, "Mod", "Add‑on deleted", &file_name);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn toggle_addon(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_name: String,
    kind: String,
) -> Result<String, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if !instance.panel_host.is_empty() {
            ensure_panel_stopped(&app, &instance).await?;
            let folder = if kind == "plugin" { "plugins" } else { "mods" };
            let name = plain_name(&file_name)?;
            let to = if name.ends_with(".disabled") { name.trim_end_matches(".disabled").to_string() } else { format!("{name}.disabled") };
            let (api, target) = panel_of(&app, &instance)?;
            files::pfs::move_path(&api, &target, &format!("{folder}/{name}"), &format!("{folder}/{to}")).await?;
            record_audit(&app, &id, "Mod", "Enable/disable (panel)", &to);
            return Ok(to);
        }
        if !instance.remote_host.is_empty() {
            if state.remote_running.lock().expect("remote state poisoned").contains_key(&id) {
                return Err("Stop the server first.".into());
            }
            let folder = if kind == "plugin" { "plugins" } else { "mods" };
            let name = plain_name(&file_name)?;
            let to = if name.ends_with(".disabled") { name.trim_end_matches(".disabled").to_string() } else { format!("{name}.disabled") };
            remote::move_path(&app, &instance.remote_host, &instance.path, &format!("{folder}/{name}"), &format!("{folder}/{to}")).await?;
            record_audit(&app, &id, "Mod", "Enable/disable (SSH)", &to);
            return Ok(to);
        }
    }
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    let folder = if kind == "plugin" { "plugins" } else { "mods" };
    let (normalized, allowed) = addon_file_in(&instance, folder, &file_name)?;
    let new_name = if addons::pumpkin::is_pumpkin(&instance.core) {
        addons::pumpkin::toggled_name(&file_name)
    } else if file_name.ends_with(".jar.disabled") {
        file_name.trim_end_matches(".disabled").to_string()
    } else {
        format!("{file_name}.disabled")
    };
    fs::rename(normalized, allowed.join(&new_name)).map_err(|error| format!("Could not toggle the add‑on: {error}"))?;
    record_audit(&app, &id, "Mod", "Add‑on toggled", &format!("{file_name} -> {new_name}"));
    Ok(new_name)
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_addon_catalog(
    app: AppHandle,
    id: String,
    query: String,
    page: Option<u32>,
    categories: Option<Vec<String>>,
    environment: Option<String>,
    versions: Option<Vec<String>>,
    loader: Option<String>,
) -> Result<CatalogPage, String> {
    off_runtime(|| {
        let query = query.trim();
        let page = page.unwrap_or(0);
        let per_page = 20_u32;
        let categories = categories.unwrap_or_default();
        let environment = environment.unwrap_or_default();
        let instance = instance_by_id(&app, &id)?;
        if addons::pumpkin::is_pumpkin(&instance.core) && instance.version == addons::forks::PUMPKIN_FORK {
            return Ok(CatalogPage { hits: Vec::new(), has_more: false, page });
        }
        if addons::pumpkin::is_pumpkin(&instance.core) {
            let client = crate::app::net::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
            let hits = addons::market::search(&client, query, page, categories.first().map_or("", String::as_str))?;
            let has_more = hits.len() as u32 >= addons::market::PAGE;
            return Ok(CatalogPage { hits, has_more, page });
        }
        let versions = versions.unwrap_or_else(|| vec![instance.version.clone()]);
        let hits = search_modrinth_page(
            query,
            page,
            per_page,
            &categories,
            &environment,
            &instance,
            &versions,
            loader.as_deref().unwrap_or_default(),
        )?;
        let has_more = hits.len() as u32 >= per_page;
        Ok(CatalogPage { hits, has_more, page })
    })
}

fn is_hybrid(core: &str) -> bool {
    matches!(core, "Mohist" | "Arclight" | "Magma" | "Banner" | "Ketting" | "CatServer" | "Cardboard")
}

#[allow(clippy::too_many_arguments)]
fn search_modrinth_page(
    query: &str,
    page: u32,
    per_page: u32,
    categories: &[String],
    environment: &str,
    instance: &ServerInstance,
    versions: &[String],
    loader: &str,
) -> Result<Vec<addons::catalog::CatalogHit>, String> {
    let client = crate::app::net::builder()
        .user_agent("Monolab/0.1.0 (local Windows desktop app)")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error.to_string())?;
    let mut facets: Vec<Vec<String>> = Vec::new();
    let kind = if matches!(instance.core.as_str(), "Paper" | "Purpur" | "Folia" | "Leaf" | "Spigot" | "Bukkit") { "plugin" } else { "mod" };
    if is_hybrid(&instance.core) {
        facets.push(vec!["project_type:mod".to_string(), "project_type:plugin".to_string()]);
    } else {
        facets.push(vec![format!("project_type:{kind}")]);
    }
    let picked = loader.trim();
    if picked == "all" {
    } else if !picked.is_empty() {
        facets.push(vec![format!("categories:{picked}")]);
    } else if let Ok((_, found)) = modrinth_loader(instance, kind) {
        facets.push(vec![format!("categories:{found}")]);
    }
    let versions: Vec<&String> = versions.iter().filter(|one| looks_like_version(one)).collect();
    if !versions.is_empty() {
        facets.push(versions.iter().map(|one| format!("versions:{one}")).collect());
    }
    if !environment.is_empty() {
        facets.push(vec![format!("{environment}_side:required"), format!("{environment}_side:optional")]);
    }
    if !categories.is_empty() {
        facets.push(categories.iter().map(|item| format!("categories:{item}")).collect());
    }
    let facets = serde_json::to_string(&facets).map_err(|error| error.to_string())?;
    let offset = (page * per_page).to_string();
    let limit = per_page.to_string();
    let response: serde_json::Value = client
        .get("https://api.modrinth.com/v2/search")
        .query(&[
            ("query", query),
            ("limit", limit.as_str()),
            ("offset", offset.as_str()),
            ("facets", facets.as_str()),
            ("index", "downloads"),
        ])
        .send()
        .map_err(|error| format!("Modrinth search failed: {error}"))?
        .error_for_status()
        .map_err(|error| error.to_string())?
        .json()
        .map_err(|error| error.to_string())?;
    Ok(response
        .get("hits")
        .and_then(|value| value.as_array())
        .into_iter()
        .flatten()
        .filter_map(|hit| {
            let project_id: String = hit.get("project_id")?.as_str()?.into();
            Some(addons::catalog::CatalogHit {
                page_url: format!("https://modrinth.com/project/{project_id}"),
                source: "Modrinth".into(),
                project_id,
                title: hit.get("title")?.as_str()?.into(),
                description: hit.get("description").and_then(|value| value.as_str()).unwrap_or_default().into(),
                project_type: hit.get("project_type").and_then(|value| value.as_str()).unwrap_or("mod").into(),
                installable: true,
                icon_url: hit.get("icon_url").and_then(|value| value.as_str()).filter(|value| !value.is_empty()).map(str::to_owned),
                author: hit.get("author").and_then(|value| value.as_str()).map(str::to_owned),
                downloads: hit.get("downloads").and_then(|value| value.as_u64()),
                follows: hit.get("follows").and_then(|value| value.as_u64()),
                updated_at: hit
                    .get("date_modified")
                    .and_then(|value| value.as_str())
                    .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                    .map(|value| value.timestamp()),
                loaders: hit
                    .get("categories")
                    .and_then(|value| value.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|value| value.as_str())
                    .filter(|name| addons::catalog::is_loader(name))
                    .map(str::to_owned)
                    .collect(),
                versions: hit
                    .get("versions")
                    .and_then(|value| value.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|value| value.as_str().map(str::to_owned))
                    .collect(),
            })
        })
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn inspect_addons(app: AppHandle, id: String) -> Result<AddonReport, String> {
    let remote_found = {
        let instance = instance_by_id(&app, &id)?;
        if !is_far(&instance) {
            None
        } else {
            Some(remote_addon_list(&app, &instance).await)
        }
    };
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let mut found = match remote_found {
            Some(list) => list,
            None => addons::scan(Path::new(&instance.path)),
        };
        let mut offline = false;
        if !found.is_empty() {
            match addons::client() {
                Ok(client) => {
                    if addons::identify(&client, &mut found).is_err() {
                        offline = true;
                    }
                }
                Err(_) => offline = true,
            }
        }
        let unknown = found.iter().filter(|addon| addon.project_id.is_none()).count();
        let conflicts = addons::find_conflicts(&found);
        Ok(AddonReport { addons: found, conflicts, unknown, offline })
    })
}

async fn remote_addon_list(app: &AppHandle, instance: &ServerInstance) -> Vec<addons::InstalledAddon> {
    if !instance.panel_host.is_empty() {
        let Ok((api, target)) = panel_of(app, instance) else { return Vec::new() };
        panel_backfill_market(&api, &target).await;
        let installs = api.market_installed(&target.ident).await;
        let mut list = Vec::new();
        for folder in ["mods", "plugins"] {
            for one in files::pfs::addon_files(&api, &target, folder).await {
                let plain = one.name.trim_end_matches(".disabled").to_string();
                let record = installs.iter().find(|each| each.filename.as_deref() == Some(plain.as_str()) && each.source == "modrinth");
                let facts = panel_jar_facts()
                    .lock()
                    .expect("jar facts poisoned")
                    .get(&format!("{}/{folder}/{plain}", target.ident))
                    .filter(|(size, modified, _)| *size == one.size_bytes && *modified == one.modified_at)
                    .map(|(_, _, facts)| facts.clone());
                list.push(addons::InstalledAddon {
                    display_name: record
                        .and_then(|each| each.project_title.clone())
                        .or_else(|| facts.as_ref().map(|(_, name, _)| name.clone()))
                        .unwrap_or_else(|| plain.trim_end_matches(".jar").to_string()),
                    mod_id: facts.as_ref().map(|(id, _, _)| id.clone()).unwrap_or_default(),
                    version: record
                        .and_then(|each| each.version_name.clone())
                        .or_else(|| facts.as_ref().map(|(_, _, version)| version.clone()))
                        .unwrap_or_default(),
                    enabled: one.name.ends_with(".jar"),
                    file_name: one.name,
                    sha512: String::new(),
                    project_id: record.map(|each| each.project_id.clone()),
                    project_title: record.and_then(|each| each.project_title.clone()),
                    loaders: Vec::new(),
                    game_versions: Vec::new(),
                });
            }
        }
        return list;
    }
    let mut list = Vec::new();
    for folder in ["mods", "plugins"] {
        for one in remote::addon_files(app, &instance.remote_host, &instance.path, folder).await.unwrap_or_default() {
            let enabled = one.name.ends_with(".jar");
            list.push(addons::InstalledAddon {
                display_name: one.name.trim_end_matches(".disabled").trim_end_matches(".jar").to_string(),
                mod_id: String::new(),
                version: String::new(),
                file_name: one.name,
                enabled,
                sha512: one.hash,
                project_id: None,
                project_title: None,
                loaders: Vec::new(),
                game_versions: Vec::new(),
            });
        }
    }
    list
}

fn panel_jar_facts() -> &'static JarFactsCache {
    static FACTS: std::sync::OnceLock<JarFactsCache> = std::sync::OnceLock::new();
    FACTS.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn panel_backfill_market(api: &remote::panel::Api, target: &remote::panel::Target) {
    use sha2::{Digest, Sha512};
    static UNKNOWN: std::sync::OnceLock<Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    let unknown = UNKNOWN.get_or_init(|| Mutex::new(HashSet::new()));
    let installs = api.market_installed(&target.ident).await;
    let mut pending: Vec<(String, String, String)> = Vec::new();
    for (folder, kind) in [("mods", "mod"), ("plugins", "plugin")] {
        for one in files::pfs::addon_files(api, target, folder).await {
            let plain = one.name.trim_end_matches(".disabled").to_string();
            if !plain.ends_with(".jar") || installs.iter().any(|each| each.filename.as_deref() == Some(plain.as_str())) {
                continue;
            }
            let key = format!("{}/{folder}/{}/{}/{}", target.ident, one.name, one.size_bytes, one.modified_at);
            if unknown.lock().expect("market poisoned").contains(&key) || one.size_bytes > 100 * 1024 * 1024 || pending.len() >= 30 {
                continue;
            }
            let Ok(bytes) = api.read_bytes(target, &format!("{folder}/{}", one.name), 100 * 1024 * 1024).await else { continue };
            let hash: String = Sha512::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
            unknown.lock().expect("market poisoned").insert(key);
            if let Some(facts) = addons::identity_of_bytes(&bytes, plain.trim_end_matches(".jar")) {
                panel_jar_facts()
                    .lock()
                    .expect("jar facts poisoned")
                    .insert(format!("{}/{folder}/{plain}", target.ident), (one.size_bytes, one.modified_at, facts));
            }
            pending.push((kind.to_string(), plain, hash));
        }
    }
    if pending.is_empty() {
        return;
    }
    let hashes: Vec<String> = pending.iter().map(|one| one.2.clone()).collect();
    let found = tauri::async_runtime::spawn_blocking(move || -> Option<(serde_json::Value, serde_json::Value)> {
        let client = addons::client().ok()?;
        let versions: serde_json::Value = client
            .post("https://api.modrinth.com/v2/version_files")
            .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha512" }))
            .send()
            .ok()?
            .json()
            .ok()?;
        let ids: Vec<String> =
            versions.as_object()?.values().filter_map(|one| one.get("project_id").and_then(|id| id.as_str()).map(str::to_string)).collect();
        let projects: serde_json::Value = client
            .get("https://api.modrinth.com/v2/projects")
            .query(&[("ids", serde_json::to_string(&ids).ok()?)])
            .send()
            .ok()?
            .json()
            .ok()?;
        Some((versions, projects))
    })
    .await
    .ok()
    .flatten();
    let Some((versions, projects)) = found else { return };
    let title_of = |project: &str| {
        projects.as_array().and_then(|list| {
            list.iter()
                .find(|one| one.get("id").and_then(|id| id.as_str()) == Some(project))
                .and_then(|one| one.get("title").and_then(|title| title.as_str()).map(str::to_string))
        })
    };
    for (kind, file, hash) in pending {
        let Some(version) = versions.get(&hash) else { continue };
        let Some(project) = version.get("project_id").and_then(|id| id.as_str()) else { continue };
        let record = remote::panel::MarketInstall {
            kind,
            source: "modrinth".into(),
            project_id: project.to_string(),
            project_title: Some(title_of(project).unwrap_or_else(|| file.trim_end_matches(".jar").to_string())),
            version_id: version.get("id").and_then(|id| id.as_str()).map(str::to_string),
            version_name: version.get("version_number").and_then(|id| id.as_str()).map(str::to_string),
            filename: Some(file),
        };
        let _ = api.market_record(&target.ident, &record).await;
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn check_addon_updates(app: AppHandle, id: String) -> Result<Vec<addons::AddonUpdate>, String> {
    let remote_found = {
        let instance = instance_by_id(&app, &id)?;
        if !is_far(&instance) {
            None
        } else {
            Some(remote_addon_list(&app, &instance).await)
        }
    };
    off_runtime(move || {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = instance_loader(&instance)?;
        let mut found = match remote_found {
            Some(list) => list,
            None => addons::scan(Path::new(&instance.path)),
        };
        if found.is_empty() {
            return Ok(Vec::new());
        }
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        addons::find_updates(&client, &found, loader, &instance.version)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn apply_addon_updates(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    file_names: Vec<String>,
) -> Result<AddonUpdateResult, String> {
    if let Some(instance) = remote_instance(&app, &id)? {
        return apply_addon_updates_remote(&app, &state, &instance, &file_names).await;
    }
    off_runtime(|| {
        let running = is_running(&state, &id);
        let instance = instance_by_id(&app, &id)?;
        let (folder_name, loader) = instance_loader(&instance)?;
        let folder = Path::new(&instance.path).join(folder_name);
        let keep = addon_restore_dir(&app, &id)?;
        let resting = pending_dir(&app, &id)?;
        let mut found = addons::scan(Path::new(&instance.path));
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        let updates = addons::find_updates(&client, &found, loader, &instance.version)?;

        let mut result = AddonUpdateResult::default();
        for update in updates.into_iter().filter(|update| file_names.contains(&update.file_name)) {
            let current = folder.join(&update.file_name);
            if !current.is_file() {
                continue;
            }
            let staging = folder.join(format!(".{}.download", update.new_file_name));
            download_file(&client, &update.download_url, &staging)?;
            if let Err(error) = verify_sha512(&staging, &update.sha512) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }

            if running {
                files::pending::queue(
                    &resting,
                    files::pending::Waiting {
                        id: format!("{}-{}", unix_now(), result.queued),
                        replaces: update.file_name.clone(),
                        file_name: update.new_file_name.clone(),
                        display_name: update.display_name.clone(),
                        from_version: update.current_version.clone(),
                        to_version: update.new_version.clone(),
                        staged: String::new(),
                        queued_at: unix_now(),
                        source: "Repository".into(),
                    },
                    &staging,
                )?;
                record_audit(
                    &app,
                    &id,
                    "Mod",
                    "Update queued",
                    &format!("{} {} -> {} (applied on restart)", update.display_name, update.current_version, update.new_version),
                );
                result.queued += 1;
                continue;
            }

            let stamp = unix_now();
            move_file(&current, &keep.join(format!("{stamp}-{}", update.file_name)))
                .map_err(|error| format!("Could not keep the previous file: {error}"))?;
            fs::rename(&staging, folder.join(&update.new_file_name)).map_err(|error| format!("Could not install the new file: {error}"))?;
            record_audit(
                &app,
                &id,
                "Mod",
                "Update applied",
                &format!("{} {} -> {}", update.display_name, update.current_version, update.new_version),
            );
            result.applied += 1;
        }
        Ok(result)
    })
}

async fn apply_addon_updates_remote(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    file_names: &[String],
) -> Result<AddonUpdateResult, String> {
    let running = state.remote_running.lock().expect("remote state poisoned").contains_key(&instance.id);
    let (folder_name, loader) = instance_loader(instance)?;
    let mut found = remote_addon_list(app, instance).await;
    if found.is_empty() {
        return Ok(AddonUpdateResult::default());
    }
    let version = instance.version.clone();
    let updates = tokio::task::spawn_blocking(move || -> Result<Vec<addons::AddonUpdate>, String> {
        let client = addons::client()?;
        addons::identify(&client, &mut found)?;
        addons::find_updates(&client, &found, loader, &version)
    })
    .await
    .map_err(|error| error.to_string())??;
    let mut result = AddonUpdateResult::default();
    for update in updates.into_iter().filter(|update| file_names.contains(&update.file_name)) {
        let staging = std::env::temp_dir().join(format!("monolab-{}", update.new_file_name));
        let (url, sha512, place) = (update.download_url.clone(), update.sha512.clone(), staging.clone());
        let got = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let client = addons::client()?;
            download_file(&client, &url, &place)
                .and_then(|()| verify_sha512(&place, &sha512))
                .and_then(|()| fs::read(&place).map_err(|error| error.to_string()))
        })
        .await
        .map_err(|error| error.to_string())?;
        if running {
            let queued = got.and_then(|_| {
                files::pending::queue(
                    &pending_dir(app, &instance.id)?,
                    files::pending::Waiting {
                        id: format!("{}-{}", unix_now(), result.queued),
                        replaces: update.file_name.clone(),
                        file_name: update.new_file_name.clone(),
                        display_name: update.display_name.clone(),
                        from_version: update.current_version.clone(),
                        to_version: update.new_version.clone(),
                        staged: String::new(),
                        queued_at: unix_now(),
                        source: "Repository".into(),
                    },
                    &staging,
                )
            });
            let _ = fs::remove_file(&staging);
            queued?;
            result.queued += 1;
            continue;
        }
        let _ = fs::remove_file(&staging);
        let bytes = got?;
        if update.file_name != update.new_file_name {
            remote::drop_path(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", update.file_name)).await;
        }
        watched_upload(
            app,
            &instance.remote_host,
            &instance.path,
            &format!("{folder_name}/{}", update.new_file_name),
            &bytes,
            &update.new_file_name,
        )
        .await?;
        record_audit(
            app,
            &instance.id,
            "Mod",
            "Apply updates (SSH)",
            &format!("{} {} -> {}", update.display_name, update.current_version, update.new_version),
        );
        result.applied += 1;
    }
    Ok(result)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_pending_addons(app: AppHandle, id: String) -> Result<Vec<files::pending::Waiting>, String> {
    let _ = instance_by_id(&app, &id)?;
    Ok(files::pending::list(&pending_dir(&app, &id)?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn cancel_pending_addon(app: AppHandle, id: String, entry_id: String) -> Result<(), String> {
    let _ = instance_by_id(&app, &id)?;
    files::pending::cancel(&pending_dir(&app, &id)?, &entry_id)?;
    record_audit(&app, &id, "Mods & plugins", "Queue cancelled", &entry_id);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_addon_rollbacks(app: AppHandle, id: String) -> Result<Vec<AddonRollbackEntry>, String> {
    let _ = instance_by_id(&app, &id)?;
    let keep = addon_restore_dir(&app, &id)?;
    let mut entries = fs::read_dir(keep)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter_map(|entry| {
            let stored_name = entry.file_name().to_string_lossy().to_string();
            let (stamp, original) = stored_name.split_once('-')?;
            Some(AddonRollbackEntry {
                file_name: original.to_string(),
                stored_name: stored_name.clone(),
                created_at: stamp.parse().unwrap_or(0),
            })
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.created_at));
    entries.truncate(40);
    Ok(entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rollback_addon_update(app: AppHandle, state: State<'_, AppState>, id: String, stored_name: String) -> Result<String, String> {
    only_local(&app, &id, "Revert to previous version")?;
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    let (folder_name, _) = instance_loader(&instance)?;
    let keep = addon_restore_dir(&app, &id)?;
    if stored_name.contains(['/', '\\']) {
        return Err("The kept file name is malformed.".into());
    }
    let source = keep.join(&stored_name);
    if !source.is_file() {
        return Err("The kept previous file was not found.".into());
    }
    let original = stored_name.split_once('-').map(|(_, rest)| rest.to_string()).unwrap_or_else(|| stored_name.clone());
    let folder = Path::new(&instance.path).join(folder_name);
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    move_file(&source, &folder.join(&original)).map_err(|error| format!("Could not restore the previous file: {error}"))?;
    record_audit(&app, &id, "Mod", "Update rolled back", &original);
    Ok(original)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn plan_addon_install(
    app: AppHandle,
    id: String,
    project_id: String,
    installed: Option<Vec<String>>,
) -> Result<addons::InstallPlan, String> {
    off_runtime(|| {
        let instance = instance_by_id(&app, &id)?;
        let (_, loader) = instance_loader(&instance)?;
        let client = addons::client()?;
        let installed = known_installed(&client, &instance, installed);
        addons::plan_install(&client, &project_id, loader, &instance.version, &installed)
    })
}

fn known_installed(
    client: &reqwest::blocking::Client,
    instance: &ServerInstance,
    given: Option<Vec<String>>,
) -> std::collections::HashSet<String> {
    if let Some(ids) = given {
        return ids.into_iter().collect();
    }
    if !instance.remote_host.is_empty() {
        return std::collections::HashSet::new();
    }
    let mut installed = addons::scan(Path::new(&instance.path));
    let _ = addons::identify(client, &mut installed);
    installed.into_iter().filter_map(|one| one.project_id).collect()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn install_addon_with_dependencies(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    project_id: String,
    dependencies: Vec<String>,
    installed: Option<Vec<String>>,
) -> Result<usize, String> {
    off_runtime(|| {
        let running = is_running(&state, &id);
        let instance = instance_by_id(&app, &id)?;
        let (folder_name, loader) = instance_loader(&instance)?;
        let client = addons::client()?;
        let installed = known_installed(&client, &instance, installed);
        let plan = addons::plan_install(&client, &project_id, loader, &instance.version, &installed)?;

        let mut queue = vec![(plan.file_name.clone(), plan.download_url.clone(), plan.sha512.clone())];
        for dependency in &plan.dependencies {
            if dependency.already_installed {
                continue;
            }
            if !dependencies.contains(&dependency.project_id) {
                continue;
            }
            queue.push((dependency.file_name.clone(), dependency.download_url.clone(), dependency.sha512.clone()));
        }

        if !instance.remote_host.is_empty() {
            if running {
                return Err("Can't install over SSH while the server is running. Please stop it first.".into());
            }
            let here = std::env::temp_dir();
            let mut bodies = Vec::new();
            for (name, url, hash) in &queue {
                let staging = here.join(format!("monolab-{name}"));
                let got = download_file_watched(&client, url, &staging, &mut |received, total| {
                    tell_addon_download(&app, &id, &project_id, name, received, total);
                })
                .and_then(|()| verify_sha512(&staging, hash))
                .and_then(|()| fs::read(&staging).map_err(|error| error.to_string()));
                let _ = fs::remove_file(&staging);
                match got {
                    Ok(bytes) => bodies.push((name.clone(), bytes)),
                    Err(error) => return Err(error),
                }
            }
            for (name, bytes) in &bodies {
                tauri::async_runtime::block_on(watched_upload(
                    &app,
                    &instance.remote_host,
                    &instance.path,
                    &format!("{folder_name}/{name}"),
                    bytes,
                    name,
                ))?;
            }
            record_audit(
                &app,
                &id,
                "Mod",
                "Install with dependencies (SSH)",
                &format!("{} and {} more", plan.title, queue.len().saturating_sub(1)),
            );
            return Ok(queue.len());
        }

        let folder = Path::new(&instance.path).join(folder_name);
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;

        if running {
            if let Some((name, _, _)) = queue.iter().find(|(name, _, _)| folder.join(name).exists()) {
                return Err(format!("{name} already exists. A running server may be using it — stop the server before replacing it."));
            }
        }
        let mut staged = Vec::new();
        for (name, url, hash) in &queue {
            let staging = folder.join(format!(".{name}.download"));
            if let Err(error) = download_file_watched(&client, url, &staging, &mut |received, total| {
                tell_addon_download(&app, &id, &project_id, name, received, total);
            })
            .and_then(|()| verify_sha512(&staging, hash))
            {
                for path in &staged {
                    let _ = fs::remove_file(path);
                }
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            staged.push(staging);
        }
        for ((name, _, _), staging) in queue.iter().zip(staged) {
            fs::rename(&staging, folder.join(name)).map_err(|error| format!("Could not install the file: {error}"))?;
        }
        record_audit(
            &app,
            &id,
            "Mod",
            "Installed with dependencies",
            &format!("{} and {} more", plan.title, queue.len().saturating_sub(1)),
        );
        Ok(queue.len())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn export_mrpack_download(app: AppHandle, id: String) -> Result<Handed, String> {
    use base64::Engine;
    let instance = instance_by_id(&app, &id)?;
    let name = format!("{}.mrpack", ascii_folder_name(&instance.name));
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("uploads");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let path = dir.join(format!("{}-{name}", unix_now()));
    let made = export_mrpack(app.clone(), id, path.to_string_lossy().to_string()).await;
    let bytes = made.and_then(|_| fs::read(&path).map_err(|error| format!("Could not read the created modpack: {error}")));
    let _ = fs::remove_file(&path);
    Ok(Handed { name, data: base64::engine::general_purpose::STANDARD.encode(bytes?) })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn export_mrpack(app: AppHandle, id: String, target: String) -> Result<usize, String> {
    let instance = instance_by_id(&app, &id)?;
    let destination = PathBuf::from(target.trim());
    if destination.extension().is_none_or(|ext| ext != "mrpack") {
        return Err("The export file name must end with .mrpack.".into());
    }
    if !instance.remote_host.is_empty() {
        return export_mrpack_remote(&app, &instance, &destination).await;
    }
    only_local(&app, &id, "Modpack export")?;
    let worker = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(|| {
            let (folder_name, _) = instance_loader(&instance)?;
            let mut installed = addons::scan(Path::new(&instance.path));
            installed.retain(|addon| addon.enabled);
            if let Ok(client) = addons::client() {
                let _ = addons::identify(&client, &mut installed);
            }
            let source_folder = Path::new(&instance.path).join(folder_name);
            let files: Vec<PackFile> = installed
                .iter()
                .filter_map(|addon| {
                    let path = source_folder.join(&addon.file_name);
                    let size = fs::metadata(&path).ok()?.len();
                    Some(PackFile {
                        relative: format!("{folder_name}/{}", addon.file_name),
                        sha512: addon.sha512.clone(),
                        size,
                        local: Some(path),
                    })
                })
                .collect();
            write_mrpack(&worker, &instance, &destination, &files)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn export_mrpack_remote(app: &AppHandle, instance: &ServerInstance, destination: &Path) -> Result<usize, String> {
    let (folder_name, _) = instance_loader(instance)?;
    let listed = remote::addon_files(app, &instance.remote_host, &instance.path, folder_name).await?;
    let temp = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("mrpack-export").join(format!(
        "{}-{}",
        instance.id,
        unix_now()
    ));
    fs::create_dir_all(&temp).map_err(|error| error.to_string())?;
    let mut files = Vec::new();
    let mut failure = None;
    for one in listed.into_iter().filter(|one| one.name.ends_with(".jar")) {
        let relative = format!("{folder_name}/{}", one.name);
        let local = if addons::download_url_for(&one.hash).is_some() {
            None
        } else {
            let to = temp.join(&one.name);
            match remote::download_to(app, &instance.remote_host, &instance.path, &relative, &to, |_, _| {}).await {
                Ok(_) => Some(to),
                Err(error) => {
                    failure = Some(error);
                    break;
                }
            }
        };
        files.push(PackFile { relative, sha512: one.hash, size: one.size, local });
    }
    let result = match failure {
        Some(error) => Err(error),
        None => {
            let (worker, instance, destination) = (app.clone(), instance.clone(), destination.to_path_buf());
            tauri::async_runtime::spawn_blocking(move || write_mrpack(&worker, &instance, &destination, &files))
                .await
                .map_err(|error| error.to_string())?
        }
    };
    let _ = fs::remove_dir_all(&temp);
    result
}

fn write_mrpack(app: &AppHandle, instance: &ServerInstance, destination: &Path, files: &[PackFile]) -> Result<usize, String> {
    let mut listed = Vec::new();
    let mut embedded = Vec::new();
    for one in files {
        match addons::download_url_for(&one.sha512) {
            Some(url) => listed.push(serde_json::json!({
                "path": one.relative,
                "hashes": { "sha512": one.sha512 },
                "env": { "client": "optional", "server": "required" },
                "downloads": [url],
                "fileSize": one.size,
            })),
            None => {
                if let Some(path) = &one.local {
                    embedded.push((one.relative.clone(), path.clone()));
                }
            }
        }
    }
    let index = serde_json::json!({
        "formatVersion": 1,
        "game": "minecraft",
        "versionId": instance.version,
        "name": instance.name,
        "summary": "Exported from Monolab.",
        "files": listed,
        "dependencies": { "minecraft": instance.version },
    });
    let file = fs::File::create(destination).map_err(|error| format!("Could not create the export file: {error}"))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    writer.start_file("modrinth.index.json", options).map_err(|error| error.to_string())?;
    writer.write_all(serde_json::to_string_pretty(&index).unwrap_or_default().as_bytes()).map_err(|error| error.to_string())?;
    for (relative, path) in &embedded {
        writer.start_file(format!("overrides/{relative}"), options).map_err(|error| error.to_string())?;
        let mut source = fs::File::open(path).map_err(|error| error.to_string())?;
        std::io::copy(&mut source, &mut writer).map_err(|error| error.to_string())?;
    }
    writer.finish().map_err(|error| error.to_string())?;
    record_audit(app, &instance.id, "Mod", "Modpack export", &format!("{} items", files.len()));
    Ok(files.len())
}
