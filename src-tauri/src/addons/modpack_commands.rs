use crate::*;

pub(crate) fn mrpack_index(path: &Path) -> Result<serde_json::Value, String> {
    let file = fs::File::open(path).map_err(|error| format!("Could not open the modpack file: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("The .mrpack is malformed: {error}"))?;
    let mut entry = archive.by_name("modrinth.index.json").map_err(|_| "modrinth.index.json was not found.".to_string())?;
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| format!("modrinth.index.json is malformed: {error}"))
}

pub(crate) fn mrpack_file_compatibility(file: &serde_json::Value) -> String {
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

pub(crate) fn safe_pack_relative_path(relative: &str) -> Result<PathBuf, String> {
    app::paths::check_relative(relative).map_err(|error| match error {
        app::paths::PathError::Escape => {
            format!("The modpack has a path pointing outside the server folder: {relative}")
        }
        _ => format!("A modpack file path is malformed: {relative}"),
    })
}

pub(crate) fn extract_mrpack_overrides(pack: &Path, destination: &Path) -> Result<usize, String> {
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
    let folder = if serving(&state, &id) {
        waiting_pack(&app, &id).ok_or("The modpack is no longer waiting. Add it again.")?
    } else {
        PathBuf::from(&instance.path)
    };
    let pack = addons::cfpack::read(Path::new(path.trim()))?;
    let files: Vec<u64> = pack.mods.iter().filter(|one| one.required).map(|one| one.file).collect();
    let done = off_runtime(|| addons::curseforge::fetch_mods(&app, &files, &folder))?;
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
    let remote = remote_instance(&app, &id)?;
    if serving(&state, &id) {
        let worker = app.clone();
        return tauri::async_runtime::spawn_blocking(move || wait_cfpack(&worker, &id, &path)).await.map_err(|error| error.to_string())?;
    }
    let Some(instance) = remote else {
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
    let staged = stage_cfpack(&app, &instance.id, &pack_path, &pack, &staging);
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

fn stage_cfpack(
    app: &AppHandle,
    id: &str,
    pack_path: &Path,
    pack: &addons::cfpack::Pack,
    staging: &Path,
) -> Result<(usize, PathBuf), String> {
    let overrides = addons::cfpack::extract_overrides(pack_path, staging)?;
    let list = addons::cfpack::write_list(pack, staging)?;
    let keep = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("cfpack-lists").join(id);
    fs::create_dir_all(&keep).map_err(|error| error.to_string())?;
    let kept = keep.join(list.file_name().unwrap_or_default());
    fs::copy(&list, &kept).map_err(|error| error.to_string())?;
    Ok((overrides, kept))
}

fn wait_cfpack(app: &AppHandle, id: &str, path: &str) -> Result<CfImportResult, String> {
    let pack_path = PathBuf::from(path.trim()).canonicalize().map(plain_path).map_err(|_| "Modpack file not found.".to_string())?;
    let pack = addons::cfpack::read(&pack_path)?;
    let (name, bed) = pack_bed(app, id)?;
    let staged = stage_cfpack(app, id, &pack_path, &pack, &bed)
        .and_then(|done| wait_pack(app, id, format!("{} {}", pack.name, pack.version).trim(), name, true).map(|()| done));
    match staged {
        Ok((overrides, list)) => Ok(CfImportResult { overrides, left: pack.mods.len(), list_path: list.to_string_lossy().to_string() }),
        Err(error) => {
            let _ = fs::remove_dir_all(&bed);
            Err(error)
        }
    }
}

fn wait_mrpack(app: &AppHandle, input: &MrpackImportInput) -> Result<usize, String> {
    let instance = instance_by_id(app, &input.id)?;
    let index = mrpack_index(Path::new(input.path.trim()))?;
    let part = |key: &str| index.get(key).and_then(|value| value.as_str()).unwrap_or_default().trim().to_string();
    let title = format!("{} {}", part("name"), part("versionId"));
    let title = if title.trim().is_empty() { "Modpack" } else { title.trim() };
    let (name, bed) = pack_bed(app, &input.id)?;
    let staged =
        stage_mrpack(app, &instance, input, &bed).and_then(|(mods, _)| wait_pack(app, &input.id, title, name, false).map(|()| mods));
    if staged.is_err() {
        let _ = fs::remove_dir_all(&bed);
    }
    staged
}

pub(crate) fn import_cfpack_local(app: AppHandle, id: String, path: String) -> Result<CfImportResult, String> {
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

pub(crate) fn stage_mrpack(
    app: &AppHandle,
    instance: &ServerInstance,
    input: &MrpackImportInput,
    root: &Path,
) -> Result<(usize, usize), String> {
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

pub(crate) fn import_mrpack_local(app: AppHandle, state: State<'_, AppState>, input: MrpackImportInput) -> Result<usize, String> {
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
    let remote = remote_instance(&app, &input.id)?;
    if serving(&state, &input.id) {
        return wait_mrpack(&app, &input);
    }
    let Some(instance) = remote else {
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

pub(crate) fn create_for_target(app: &AppHandle, target: &ModpackTarget, memory: u32, operation_id: &str) -> Result<InstanceView, String> {
    let make = |build: String| {
        create_instance(
            app.clone(),
            app.state(),
            CreateInstanceInput {
                name: target.name.clone(),
                core: target.core.clone(),
                version: target.version.clone(),
                core_build: build,
                max_memory_mib: memory,
                min_memory_mib: memory,
                eula_accepted: true,
                operation_id: operation_id.to_string(),
            },
        )
    };
    match make(target.build.clone()) {
        Err(error) if !target.build.is_empty() && error.contains("not found") => make(String::new()),
        made => made,
    }
}

pub(crate) fn drop_created(app: &AppHandle, view: &InstanceView) {
    let _store = lock_instance_store();
    if let Ok(mut instances) = load_instances(app) {
        instances.retain(|one| one.id != view.instance.id);
        let _ = save_instances(app, &instances);
    }
    let _ = fs::remove_dir_all(&view.instance.path);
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
    let view = create_for_target(&app, &target, input.max_memory_mib, &input.operation_id)?;
    let put = import_mrpack_local(app.clone(), state, MrpackImportInput { id: view.instance.id.clone(), path, include_client_only: false });
    if let Err(error) = put {
        drop_created(&app, &view);
        return Err(format!("The mods could not be installed, so the server was not created: {error}"));
    }
    Ok(view)
}

pub(crate) fn mrpack_has_overrides(pack: &Path) -> Result<bool, String> {
    let file = fs::File::open(pack).map_err(|error| error.to_string())?;
    let archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let found =
        archive.file_names().any(|name| name.is_ok_and(|name| name.starts_with("overrides/") || name.starts_with("server-overrides/")));
    Ok(found)
}

pub(crate) fn jar_entry(kind: &str, file_name: String, enabled: bool, facts: addons::JarFacts) -> AddonEntry {
    AddonEntry {
        name: if facts.listed_name.trim().is_empty() { facts.display_name } else { facts.listed_name },
        compatibility: addon_compatibility(&file_name, kind, facts.client_only),
        file_name,
        kind: kind.into(),
        enabled,
        metadata: facts.metadata,
        version: facts.version,
        icon: facts.icon,
        ids: facts.ids,
        needs: facts.needs,
    }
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

pub(crate) async fn export_mrpack_remote(app: &AppHandle, instance: &ServerInstance, destination: &Path) -> Result<usize, String> {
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

pub(crate) fn write_mrpack(app: &AppHandle, instance: &ServerInstance, destination: &Path, files: &[PackFile]) -> Result<usize, String> {
    let mut listed = Vec::new();
    let mut embedded = Vec::new();
    let hashes: Vec<String> = files.iter().map(|one| one.sha512.clone()).collect();
    let known = addons::client().and_then(|client| addons::friendpack::known_files(&client, &hashes)).unwrap_or_default();
    let mut needs = serde_json::Map::new();
    needs.insert("minecraft".into(), instance.version.clone().into());
    if let (Some(loader), Some(version)) = (addons::friendpack::pack_loader(&instance.core), addons::friendpack::loader_version(instance)) {
        needs.insert(loader.into(), version.into());
    }
    for one in files {
        match addons::download_url_for(&one.sha512) {
            Some(url) => listed.push(serde_json::json!({
                "path": one.relative,
                "hashes": { "sha512": one.sha512 },
                "env": {
                    "client": match known.get(&one.sha512).map(|found| found.client_side.as_str()) {
                        Some("unsupported") => "unsupported",
                        Some("optional") => "optional",
                        _ => "required",
                    },
                    "server": "required",
                },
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
        "dependencies": needs,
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
