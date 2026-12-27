use crate::app::locks::LockExt;
use crate::*;

pub(crate) use super::companion::*;
pub(crate) use super::market_commands::*;
pub(crate) use super::modpack_commands::*;
pub(crate) use super::search_commands::*;
pub(crate) use super::update_commands::*;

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

pub(crate) fn loader_label(loader: &str) -> String {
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

pub(crate) fn version_span(versions: &[String]) -> String {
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

pub(crate) fn addon_fit(addon: &addons::InstalledAddon, card: &addons::ProjectCard, instance: &ServerInstance) -> (String, bool) {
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

fn takes_paper_plugins(instance: &ServerInstance) -> bool {
    matches!(modrinth_loader(instance, "plugin"), Ok((_, "paper" | "purpur")))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn enrich_addons(app: AppHandle, id: String) -> Result<Vec<AddonCard>, String> {
    let (remote_found, far_plugins) = {
        let instance = instance_by_id(&app, &id)?;
        if !is_far(&instance) {
            (None, HashSet::new())
        } else {
            let plugins = if instance.remote_host.is_empty() || !takes_paper_plugins(&instance) {
                HashSet::new()
            } else {
                remote::plugin_jars(&app, &instance.remote_host, &instance.path).await.unwrap_or_default()
            };
            (Some(remote_addon_list(&app, &instance).await), plugins)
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
        if takes_paper_plugins(&instance) {
            let folder = Path::new(&instance.path).join("plugins");
            let far = is_far(&instance);
            for addon in found.iter_mut().filter(|addon| !addon.loaders.is_empty()) {
                let fits = if far {
                    far_plugins.contains(&addon.file_name)
                } else {
                    addons::read_jar(&folder.join(&addon.file_name), "plugin").metadata.ends_with("plugin.yml")
                };
                if fits {
                    addon.loaders.extend(["paper".to_string(), "purpur".to_string()]);
                }
            }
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
                    summary: card.summary.clone(),
                    icon_url: card.icon.clone(),
                    compatibility,
                    warn,
                    version: addon.version.clone(),
                })
            })
            .collect())
    })
}

#[cfg(test)]
mod ssh_mod_tests {
    use super::has_mod_file;

    #[test]
    fn finds_a_mod_by_its_file_name() {
        let names = vec!["fabric-api-0.170.0+26.3.jar".to_string(), "spark-1.10.170-fabric.jar.disabled".to_string()];
        assert!(has_mod_file(&names, "fabric-api"));
        assert!(!has_mod_file(&names, "spark"));
        assert!(!has_mod_file(&["fabric-apis.jar".to_string()], "fabric-api"));
        assert!(!has_mod_file(&[], "fabric-api"));
    }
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
    let running = serving(&state, &id);
    let native = addons::pumpkin::is_pumpkin(&instance.core);
    if is_far(&instance) {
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
            if running {
                let copy = stash_slot(&app, &name)?;
                fs::copy(source, &copy).map_err(|error| format!("Could not queue {name}: {error}"))?;
                queue_file(&app, &id, &copy, &name, None)?;
                result.queued.push(name);
                continue;
            }
            let bytes = fs::read(source).map_err(|error| format!("Could not read {name}: {error}"))?;
            far_upload(&app, &instance, &format!("{sub}/{name}"), &bytes, &name).await?;
            result.added.push(name);
        }
        if result.added.is_empty() && result.queued.is_empty() {
            return Err("No .jar files to add.".into());
        }
        let names: Vec<&str> = result.added.iter().chain(&result.queued).map(String::as_str).collect();
        record_audit(&app, &id, "Mods & plugins", "Add manually (SSH)", &format!("Added {}.", names.join(", ")));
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
                    ..Default::default()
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

pub(crate) fn far_entry(kind: &str, file_name: String, copy: Option<&Path>) -> AddonEntry {
    let enabled = !file_name.ends_with(".disabled");
    let plain = file_name.trim_end_matches(".disabled").trim_end_matches(".jar").to_string();
    if let Some(copy) = copy {
        let mut facts = addons::read_jar(copy, kind);
        if !facts.ids.is_empty() || !facts.version.is_empty() {
            if copy.file_stem().is_some_and(|stem| stem.to_string_lossy() == facts.listed_name.as_str()) {
                facts.listed_name = plain;
            }
            return jar_entry(kind, file_name, enabled, facts);
        }
    }
    AddonEntry {
        name: plain,
        file_name,
        kind: kind.into(),
        enabled,
        metadata: String::new(),
        compatibility: String::new(),
        version: String::new(),
        icon: None,
        ids: Vec::new(),
        needs: Vec::new(),
    }
}

#[cfg(test)]
mod far_tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_a_remote_mod_from_its_copy() {
        let folder = std::env::temp_dir().join(format!("monolab-far-mods-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("1-abc.jar");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, bytes) in [
            ("fabric.mod.json", br#"{"schemaVersion":1,"id":"gear","version":"2.1","name":"Gear Mod","icon":"icon.png"}"#.as_slice()),
            ("icon.png", b"png".as_slice()),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        let one = far_entry("mod", "gear-2.1.jar.disabled".into(), Some(&path));
        assert_eq!((one.name.as_str(), one.version.as_str(), one.enabled), ("Gear Mod", "2.1", false));
        assert!(one.icon.is_some());
        assert_eq!(one.file_name, "gear-2.1.jar.disabled");
        fs::write(&path, b"broken").unwrap();
        assert_eq!(far_entry("mod", "gear-2.1.jar".into(), Some(&path)).name, "gear-2.1");
        assert_eq!(far_entry("plugin", "Shop.jar".into(), None).name, "Shop");
        fs::remove_dir_all(&folder).unwrap();
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn scan_addons(app: AppHandle, id: String) -> Result<Vec<AddonEntry>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let mut rows: Vec<(&str, String, Option<PathBuf>)> = Vec::new();
        for (sub, kind) in [("plugins", "plugin"), ("mods", "mod")] {
            let files: Vec<(String, u64, u64)> = if instance.panel_host.is_empty() {
                let found = remote::addon_files(&app, &instance.remote_host, &instance.path, sub).await.unwrap_or_default();
                found.into_iter().map(|one| (one.name, one.size, one.at)).collect()
            } else {
                let (api, target) = panel_of(&app, &instance)?;
                let found = files::pfs::addon_files(&api, &target, sub).await;
                found.into_iter().map(|one| (one.name, one.size_bytes, one.modified_at)).collect()
            };
            rows.extend(files.into_iter().map(|(name, size, at)| {
                let copy = (kind == "mod").then(|| world::modjars::kept_copy(&app, &instance.id, &name, size, at)).flatten();
                (kind, name, copy)
            }));
        }
        return Ok(off_runtime(move || in_parallel(rows, |(kind, name, copy)| far_entry(kind, name, copy.as_deref()))));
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
                    ids: Vec::new(),
                    needs: Vec::new(),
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
        addons.extend(in_parallel(jars, |(path, file_name, enabled)| jar_entry(kind, file_name, enabled, addons::read_jar(&path, kind))));
    }
    addons.sort_by_key(|a| a.name.to_lowercase());
    Ok(addons)
}

pub(crate) fn addon_file_in(instance: &ServerInstance, folder: &str, file_name: &str) -> Result<(PathBuf, PathBuf), String> {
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
            if serving(&state, &id) {
                return wait_for_start(&app, &id, files::pending::REMOVE, name, name, &plain_title(name));
            }
            remote::trash_path(&app, &instance.remote_host, &instance.path, &format!("{folder}/{name}")).await?;
            record_audit(&app, &id, "Mod", "Delete (SSH)", name);
            return Ok(());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let folder = if kind == "plugin" { "plugins" } else { "mods" };
    let (normalized, _allowed) = addon_file_in(&instance, folder, &file_name)?;
    if is_running(&state, &id) {
        return wait_for_start(&app, &id, files::pending::REMOVE, &file_name, &file_name, &title_of(&normalized, &file_name));
    }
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
            let folder = if kind == "plugin" { "plugins" } else { "mods" };
            let name = plain_name(&file_name)?;
            let to = if name.ends_with(".disabled") { name.trim_end_matches(".disabled").to_string() } else { format!("{name}.disabled") };
            if serving(&state, &id) {
                wait_for_start(&app, &id, files::pending::TOGGLE, name, &to, &plain_title(name))?;
                return Ok(file_name);
            }
            remote::move_path(&app, &instance.remote_host, &instance.path, &format!("{folder}/{name}"), &format!("{folder}/{to}")).await?;
            record_audit(&app, &id, "Mod", "Enable/disable (SSH)", &to);
            return Ok(to);
        }
    }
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
    if is_running(&state, &id) {
        wait_for_start(&app, &id, files::pending::TOGGLE, &file_name, &new_name, &title_of(&normalized, &file_name))?;
        return Ok(file_name);
    }
    fs::rename(normalized, allowed.join(&new_name)).map_err(|error| format!("Could not toggle the add‑on: {error}"))?;
    record_audit(&app, &id, "Mod", "Add‑on toggled", &format!("{file_name} -> {new_name}"));
    Ok(new_name)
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

pub(crate) async fn remote_addon_list(app: &AppHandle, instance: &ServerInstance) -> Vec<addons::InstalledAddon> {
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
                    .locked()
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

pub(crate) fn panel_jar_facts() -> &'static JarFactsCache {
    static FACTS: std::sync::OnceLock<JarFactsCache> = std::sync::OnceLock::new();
    FACTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) async fn panel_backfill_market(api: &remote::panel::Api, target: &remote::panel::Target) {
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
            if unknown.locked().contains(&key) || one.size_bytes > 100 * 1024 * 1024 || pending.len() >= 30 {
                continue;
            }
            let Ok(bytes) = api.read_bytes(target, &format!("{folder}/{}", one.name), 100 * 1024 * 1024).await else { continue };
            let hash: String = Sha512::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
            unknown.locked().insert(key);
            if let Some(facts) = addons::identity_of_bytes(&bytes, plain.trim_end_matches(".jar")) {
                panel_jar_facts().locked().insert(format!("{}/{folder}/{plain}", target.ident), (one.size_bytes, one.modified_at, facts));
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

pub(crate) fn known_installed(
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
        let running = serving(&state, &id);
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
            let here = std::env::temp_dir();
            let mut bodies = Vec::new();
            for (name, url, hash) in &queue {
                let staging = here.join(format!("monolab-{name}"));
                let got = download_file_watched(&client, url, &staging, &mut |received, total| {
                    tell_addon_download(&app, &id, &project_id, name, received, total);
                })
                .and_then(|()| verify_sha512(&staging, hash));
                if running {
                    let queued = got.and_then(|()| queue_file(&app, &id, &staging, name, None));
                    let _ = fs::remove_file(&staging);
                    queued?;
                    continue;
                }
                let got = got.and_then(|()| fs::read(&staging).map_err(|error| error.to_string()));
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
            settle_file(&app, &instance, &folder, &staging, name, running)?;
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
