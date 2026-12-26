use crate::app::locks::LockExt;
use crate::*;
use base64::Engine;

const HISTORY_LIMIT: u64 = 64 * 1024 * 1024;

fn save_trash_entries(app: &AppHandle, entries: &[TrashEntry]) -> Result<(), String> {
    app::store::write(&trash_entries_path(app)?, &serde_json::to_string_pretty(entries).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save the trash record: {error}"))
}

fn upgrade_history_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("upgrade-history.json"))
}

fn read_upgrade_history(app: &AppHandle) -> Vec<UpgradeHistoryEntry> {
    upgrade_history_path(app).map(|path| app::store::read_or_default(&path)).unwrap_or_default()
}

fn write_upgrade_history(app: &AppHandle, mut entries: Vec<UpgradeHistoryEntry>) {
    if entries.len() > 100 {
        entries.drain(..entries.len() - 100);
    }
    let Some(path) = upgrade_history_path(app).ok() else {
        return;
    };
    let _ = serde_json::to_string_pretty(&entries)
        .map_err(|error| error.to_string())
        .and_then(|text| app::store::write(&path, &text).map_err(|error| error.to_string()));
}

fn peek_next_server_name(app: &AppHandle) -> String {
    let taken: HashSet<String> = load_instances(app).unwrap_or_default().into_iter().map(|instance| instance.name).collect();
    (1_u32..).map(|number| format!("Server {number}")).find(|name| !taken.contains(name)).unwrap_or_else(|| "New server".to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn suggest_server_name(app: AppHandle) -> Result<String, String> {
    Ok(peek_next_server_name(&app))
}

fn normalized_existing_path(value: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(value.trim());
    if !path.is_dir() {
        return Err("Server folder not found. Check the path.".into());
    }
    path.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_tasks(app: AppHandle) -> Result<Vec<server::tasks::Task>, String> {
    Ok(read_tasks(&app))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_task(app: AppHandle, task: server::tasks::Task) -> Result<Vec<server::tasks::Task>, String> {
    let mut task = server::tasks::tidy(task)?;
    if task.schedule == "when" && is_far(&instance_by_id(&app, &task.server_id)?) {
        return Err("Conditions only work for servers that run on this PC.".into());
    }
    let _held = TASKS.locked();
    let mut list = read_tasks(&app);
    match list.iter_mut().find(|item| item.id == task.id) {
        Some(existing) => {
            task.last_run_at = existing.last_run_at;
            task.last_result = std::mem::take(&mut existing.last_result);
            task.last_ok = existing.last_ok;
            *existing = task;
        }
        None => list.push(task),
    }
    write_tasks(&app, &list)?;
    Ok(list)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_task(app: AppHandle, id: String) -> Result<Vec<server::tasks::Task>, String> {
    let _held = TASKS.locked();
    let mut list = read_tasks(&app);
    list.retain(|item| item.id != id);
    write_tasks(&app, &list)?;
    Ok(list)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn run_task_now(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<String, String> {
    let task = read_tasks(&app).into_iter().find(|item| item.id == id).ok_or("Task not found.")?;
    let marks = server::tasks::warn_marks(&task);
    if !marks.is_empty() && matches!(task.kind.as_str(), "restart" | "stop") {
        let worker = app.clone();
        let minutes = marks[0].div_ceil(60);
        thread::spawn(move || {
            let state = worker.state::<AppState>();
            let result = do_steps(&worker, &state, &task);
            finish_task(&worker, &task, &result);
        });
        return Ok(format!("Warning players, then doing it in {minutes} min."));
    }
    if !task.then.is_empty() {
        let worker = app.clone();
        thread::spawn(move || {
            let state = worker.state::<AppState>();
            let result = do_steps(&worker, &state, &task);
            finish_task(&worker, &task, &result);
        });
        return Ok("Started. The result shows up here when every step is done.".into());
    }
    let result = do_steps(&app, &state, &task);
    finish_task(&app, &task, &result);
    result
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_runs(app: AppHandle, id: String) -> Result<Vec<server::runlog::RunEntry>, String> {
    Ok(server::runlog::list(&instance_data_dir(&app, &id)?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_memo(app: AppHandle, id: String) -> Result<String, String> {
    instance_by_id(&app, &id)?;
    let file = instance_data_dir(&app, &id)?.join("memo.json");
    Ok(app::store::read::<serde_json::Value>(&file)?.map(|one| one.to_string()).unwrap_or_default())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_server_memo(app: AppHandle, id: String, memo: String, expect_hash: Option<String>) -> Result<String, String> {
    instance_by_id(&app, &id)?;
    if memo.len() > 2 * 1024 * 1024 || serde_json::from_str::<serde_json::Value>(&memo).map(|one| !one.is_object()).unwrap_or(true) {
        return Err("Could not save the memo. It is too large or damaged.".into());
    }
    let file = instance_data_dir(&app, &id)?.join("memo.json");
    if let Some(want) = expect_hash.as_deref().filter(|one| !one.is_empty()) {
        let now = app::store::read::<serde_json::Value>(&file)?.map(|one| one.to_string()).unwrap_or_default();
        if saved_since(Some(&now), Some(want)) {
            return Err("Someone else saved this memo after you opened it.".into());
        }
    }
    let before: serde_json::Value = app::store::read(&file)?.unwrap_or_default();
    app::store::write(&file, &memo).map_err(|error| format!("Could not save the memo: {error}"))?;
    memo_changed(&app, &id);
    if let Ok(after) = serde_json::from_str::<serde_json::Value>(&memo) {
        for (who, text) in monolink::team_notice::newly_assigned(&before, &after) {
            monolink::team_notice::send(&app, &id, monolink::team_notice::NoticeKind::Assigned, Some(&who), &text);
        }
    }
    Ok(app::store::read::<serde_json::Value>(&file)?.map(|one| studio::hash(&one.to_string())).unwrap_or_default())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn copy_between_servers(app: AppHandle, from: String, to: String, paths: Vec<String>) -> Result<u32, String> {
    if from == to {
        return Err("Pick another server to bring things from.".into());
    }
    let source = instance_by_id(&app, &from)?;
    let target = instance_by_id(&app, &to)?;
    let mut copied = 0u32;
    for path in &paths {
        let relative = path.replace('\\', "/");
        let relative = relative.trim_start_matches('/');
        app::paths::check_relative(relative).map_err(|_| format!("{relative} isn't inside the server."))?;
        let bytes = server_bytes(&app, &source, relative, 256 * 1024 * 1024).await?;
        server_write_bytes(&app, &target, relative, &bytes).await?;
        copied += 1;
    }
    if copied > 0 {
        let names = paths.iter().map(|one| one.rsplit(['/', '\\']).next().unwrap_or(one).to_string()).collect::<Vec<_>>().join(", ");
        record_audit(&app, &to, "Files", &format!("Brought from {}", source.name), &names);
    }
    Ok(copied)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn memo_people(app: AppHandle, id: String) -> Vec<String> {
    monolink::team::team_people(&app, &id).await
}

fn memo_image_path(app: &AppHandle, id: &str, name: &str) -> Result<PathBuf, String> {
    instance_by_id(app, id)?;
    let fine = !name.is_empty()
        && name.len() < 80
        && !name.starts_with('.')
        && name.chars().all(|one| one.is_ascii_alphanumeric() || one == '-' || one == '.');
    if !fine || !matches!(image_kind(name), Some("image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp")) {
        return Err("This isn't a memo picture.".into());
    }
    Ok(instance_data_dir(app, id)?.join("memo-images").join(name))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn add_memo_image(app: AppHandle, id: String, extension: String, data: String) -> Result<String, String> {
    use base64::Engine;
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|one| one.as_millis()).unwrap_or(0);
    let mut name = format!("{stamp}.{extension}");
    let mut path = memo_image_path(&app, &id, &name)?;
    let mut n = 2;
    while path.exists() {
        name = format!("{stamp}-{n}.{extension}");
        path = memo_image_path(&app, &id, &name)?;
        n += 1;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "Could not read the picture.".to_string())?;
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("This picture is too large (20 MB max).".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not save the picture: {error}"))?;
    }
    fs::write(&path, bytes).map_err(|error| format!("Could not save the picture: {error}"))?;
    Ok(name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn memo_image(app: AppHandle, id: String, name: String) -> Result<String, String> {
    use base64::Engine;
    let path = memo_image_path(&app, &id, &name)?;
    let bytes = fs::read(&path).map_err(|error| format!("Could not read the picture: {error}"))?;
    Ok(format!("data:{};base64,{}", image_kind(&name).unwrap_or("image/png"), base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_memo_image(app: AppHandle, id: String, name: String) -> Result<(), String> {
    let path = memo_image_path(&app, &id, &name)?;
    match fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not delete the picture: {error}")),
        _ => Ok(()),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_task(kind: String, server_id: String) -> bool {
    app::progress::cancel(&kind, &server_id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_remote_javas(app: AppHandle, id: String) -> Result<Vec<server::java::JavaRuntime>, String> {
    let instance = remote_instance(&app, &id)?.ok_or("This isn't an SSH server.")?;
    remote::javas(&app, &instance.remote_host).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn precheck_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<server::doctor::Finding>, String> {
    if panel_instance(&app, &id)?.is_some() {
        return Ok(Vec::new());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        if addons::pumpkin::is_pumpkin(&instance.core) {
            return Ok(Vec::new());
        }
        let jar = if instance.custom_command.trim().is_empty() && instance.start_script.trim().is_empty() {
            remote_jar(&app, &instance).await?.jar
        } else {
            String::new()
        };
        let needs = server::java::required_java_major_for(&instance.core, &instance.version);
        return remote::precheck(&app, &instance.remote_host, &instance.path, &jar, &instance.java_path, needs, instance.port).await;
    }
    let instance = instance_by_id(&app, &id)?;
    let root = Path::new(&instance.path);
    let native = addons::pumpkin::is_pumpkin(&instance.core);
    let jar =
        instance.server_jar.as_ref().map(|name| root.join(name)).filter(|_| {
            !native && instance.launch_mode != "script" && instance.start_script.trim().is_empty() && !needs_args_file(&instance)
        });
    let port = port_from_properties(&instance);
    let needs = server::java::required_java_major_for(&instance.core, &instance.version);
    let java_major = if native {
        None
    } else {
        server::java::resolve_java_runtime(&app, &instance.core, &instance.version, &instance.java_path)
            .ok()
            .and_then(|path| server::java::ask_java_major(&path))
    };
    let machine = {
        let mut system = sysinfo::System::new();
        system.refresh_memory();
        system.total_memory() / 1024 / 1024
    };
    let holder = {
        let running: Vec<String> = state.processes.locked().keys().cloned().collect();
        load_instances(&app)?
            .into_iter()
            .find(|one| one.id != id && running.contains(&one.id) && port_from_properties(one) == port)
            .map(|one| one.name)
    };
    let max_memory = if native { 0 } else { instance.max_memory_mib };
    let exe_missing = native
        && !instance.server_jar.as_ref().map(|name| root.join(name)).unwrap_or_else(|| root.join(server::cores::PUMPKIN_EXE)).is_file();
    Ok(off_runtime(move || {
        let mut findings = Vec::new();
        if exe_missing {
            findings.push(server::doctor::Finding::stop(
                "The Pumpkin executable is missing",
                "There is no pumpkin.exe in the server folder. Create the server again, or download the release again from the Upgrade tab.",
            ));
        }
        findings.extend(server::doctor::precheck(root, jar.as_deref(), (port, holder.as_deref()), max_memory, machine, java_major, needs));
        findings
    }))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn server_commands(app: AppHandle, id: String) -> Result<server::events::CommandBook, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let path = format!("{}/commands.json", remote_addon_data_dir(&instance));
        return Ok(far_read(&app, &instance, &path).await.map(|text| server::events::command_book_from_text(&text)).unwrap_or_default());
    }
    Ok(server::events::read_command_book(Path::new(&instance.path)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn required_java(app: AppHandle, id: String) -> Result<u32, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(server::java::required_java_major_for(&instance.core, &instance.version))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn download_java(app: AppHandle, major: u32) -> Result<server::java::JavaRuntime, String> {
    server::java::fetch_runtime(&app, major)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn remove_java_runtime(app: AppHandle, path: String) -> Result<String, String> {
    let major = server::java::remove_runtime(&app, path.trim())?;
    {
        let _guard = lock_instance_store();
        let mut instances = load_instances(&app)?;
        let mut touched = false;
        for instance in &mut instances {
            if instance.java_path.eq_ignore_ascii_case(path.trim()) {
                instance.java_path = "java".into();
                touched = true;
            }
        }
        if touched {
            save_instances(&app, &instances)?;
        }
    }
    Ok(if major > 0 { format!("Removed Java {major}.") } else { "Java removed.".into() })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn check_core_build(app: AppHandle, id: String) -> Result<CoreBuildNews, String> {
    let instance = instance_by_id(&app, &id)?;
    let core = instance.core.clone();
    let version = instance.version.clone();
    let builds = off_runtime(move || server::cores::list_core_builds(&core, &version))?;
    let Some(newest) = builds.iter().find(|one| one.stable).or_else(|| builds.first()) else {
        return Ok(CoreBuildNews {
            current: instance.core_build.clone(),
            newest: String::new(),
            channel: String::new(),
            behind: false,
            unknown: false,
        });
    };
    let current = instance.core_build.clone();
    Ok(CoreBuildNews {
        behind: !current.is_empty() && current != newest.id,
        unknown: current.is_empty(),
        newest: newest.id.clone(),
        channel: newest.channel.clone(),
        current,
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_core_versions(core: String, snapshots: Option<bool>) -> Result<Vec<String>, String> {
    off_runtime(|| server::cores::list_core_versions(&core, snapshots.unwrap_or(false)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_server_icon_upload(app: AppHandle, id: String, name: String, data: String) -> Result<String, String> {
    let path = stash(&app, &name, &data)?;
    let done = set_server_icon(app.clone(), id, path.to_string_lossy().to_string()).await;
    unstash(&path);
    done
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_core_builds(core: String, version: String) -> Result<Vec<server::cores::CoreBuild>, String> {
    off_runtime(|| server::cores::list_core_builds(&core, &version))
}

fn picked_build(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn large_icon_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    instance_data_dir(app, id).ok().map(|dir| dir.join("server-icon-large.png"))
}

fn save_large_icon(app: &AppHandle, id: &str, picture: &image::DynamicImage) {
    let Some(path) = large_icon_path(app, id) else { return };
    let side = picture.width().min(picture.height()).clamp(64, 256);
    let large = picture.resize_to_fill(side, side, image::imageops::FilterType::Lanczos3);
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = large.save_with_format(&path, image::ImageFormat::Png);
}

fn large_icon_url(app: &AppHandle, id: &str, local_icon: Option<&Path>) -> Option<String> {
    let path = large_icon_path(app, id)?;
    if let Some(icon) = local_icon {
        let icon_time = fs::metadata(icon).and_then(|meta| meta.modified()).ok()?;
        let large_time = fs::metadata(&path).and_then(|meta| meta.modified()).ok()?;
        if large_time < icon_time {
            return None;
        }
    }
    let bytes = fs::read(&path).ok()?;
    use base64::Engine;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn get_server_icon(app: AppHandle, id: String) -> Result<Option<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    let bytes = if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        match api.exists(&target, "server-icon.png").await {
            Ok(Some(false)) => match api.read_bytes(&target, "server-icon.png", 2 * 1024 * 1024).await {
                Ok(bytes) => bytes,
                Err(_) => return Ok(None),
            },
            _ => return Ok(None),
        }
    } else if instance.remote_host.is_empty() {
        let path = Path::new(&instance.path).join("server-icon.png");
        if !path.is_file() {
            return Ok(None);
        }
        if let Some(large) = large_icon_url(&app, &id, Some(&path)) {
            return Ok(Some(large));
        }
        fs::read(&path).map_err(|error| error.to_string())?
    } else {
        match remote::read_bytes(&app, &instance.remote_host, &instance.path, "server-icon.png", 2 * 1024 * 1024).await {
            Ok(bytes) => bytes,
            Err(_) => return Ok(None),
        }
    };
    if bytes.len() > 2 * 1024 * 1024 {
        return Ok(None);
    }
    if let Some(large) = large_icon_url(&app, &id, None) {
        return Ok(Some(large));
    }
    use base64::Engine;
    Ok(Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_server_icon(app: AppHandle, id: String, source: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    let source = PathBuf::from(source.trim());
    if !source.is_file() {
        return Err("The image file was not found.".into());
    }
    let bytes = fs::read(&source).map_err(|error| format!("Could not read the image: {error}"))?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err("Images larger than 10 MB cannot be used.".into());
    }
    let picture = image::load_from_memory(&bytes).map_err(|_| "Not an image, or an unsupported format.".to_string())?;
    let square = picture.resize_to_fill(64, 64, image::imageops::FilterType::Lanczos3);
    save_large_icon(&app, &id, &picture);
    if !instance.panel_host.is_empty() {
        let mut png = std::io::Cursor::new(Vec::new());
        square.write_to(&mut png, image::ImageFormat::Png).map_err(|error| format!("Could not create the icon: {error}"))?;
        let png = png.into_inner();
        let (api, target) = panel_of(&app, &instance)?;
        api.upload(&target, "", "server-icon.png", png.clone()).await?;
        record_audit(&app, &id, "Server", "Change icon (panel)", "Saved server-icon.png at 64×64.");
        if let Some(large) = large_icon_url(&app, &id, None) {
            return Ok(large);
        }
        use base64::Engine;
        return Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)));
    }
    if !instance.remote_host.is_empty() {
        let mut png = std::io::Cursor::new(Vec::new());
        square.write_to(&mut png, image::ImageFormat::Png).map_err(|error| format!("Could not create the icon: {error}"))?;
        let png = png.into_inner();
        remote::upload(&app, &instance.remote_host, &instance.path, "server-icon.png", &png).await?;
        record_audit(&app, &id, "Server", "Change icon (SSH)", "Saved server-icon.png at 64×64.");
        if let Some(large) = large_icon_url(&app, &id, None) {
            return Ok(large);
        }
        use base64::Engine;
        return Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)));
    }
    let target = Path::new(&instance.path).join("server-icon.png");
    square.save_with_format(&target, image::ImageFormat::Png).map_err(|error| format!("Could not save the icon: {error}"))?;
    if addons::pumpkin::is_pumpkin(&instance.core) {
        addons::pumpkin::set_favicon(Path::new(&instance.path), Some("server-icon.png"))?;
    }
    record_audit(&app, &id, "Server", "Icon changed", "Saved server-icon.png at 64×64.");
    save_large_icon(&app, &id, &picture);
    if let Some(large) = large_icon_url(&app, &id, Some(&target)) {
        return Ok(large);
    }
    let saved = fs::read(&target).map_err(|error| error.to_string())?;
    use base64::Engine;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(saved)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn clear_server_icon(app: AppHandle, id: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if let Some(large) = large_icon_path(&app, &id) {
        let _ = fs::remove_file(large);
    }
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(&app, &instance)?;
        if api.exists(&target, "server-icon.png").await?.is_some() {
            files::pfs::trash_path(&api, &target, "server-icon.png").await?;
        }
        return Ok(());
    }
    if !instance.remote_host.is_empty() {
        remote::drop_path(&app, &instance.remote_host, &instance.path, "server-icon.png").await;
        return Ok(());
    }
    let path = Path::new(&instance.path).join("server-icon.png");
    if path.is_file() {
        fs::remove_file(&path).map_err(|error| format!("Could not delete the icon: {error}"))?;
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        addons::pumpkin::set_favicon(Path::new(&instance.path), None)?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_java_processes(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<JavaProcess>, String> {
    let instances = load_instances(&app).unwrap_or_default();
    let managed: HashMap<u32, String> = {
        let processes = state.processes.locked();
        processes.iter().map(|(id, process)| (process.pid, id.clone())).collect()
    };
    let rows = off_runtime(server::java::running_javas);
    let mut found = Vec::new();
    {
        for (pid, raw, memory) in rows {
            let command = raw.replace('\\', "/").to_lowercase();
            let owner = instances.iter().find(|instance| {
                let path = instance.path.replace('\\', "/").to_lowercase();
                !path.is_empty() && command.contains(&path)
            });
            let server_id = managed.get(&pid).cloned();
            let (label, detail) = match owner {
                Some(instance) => (instance.name.clone(), Some(format!("{} {}", instance.core, instance.version))),
                None => guess_java(&raw),
            };
            found.push(JavaProcess {
                pid,
                label,
                detail,
                orphan: owner.is_some() && server_id.is_none(),
                server_id,
                memory_mib: memory / (1024 * 1024),
            });
        }
    }
    found.sort_by(|a, b| b.orphan.cmp(&a.orphan).then(b.memory_mib.cmp(&a.memory_mib)));
    Ok(found)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn kill_java_process(app: AppHandle, pid: u32) -> Result<(), String> {
    kill_process_tree(pid);
    record_audit(&app, "", "Server", "Leftover process terminated", &format!("Terminated process {pid}."));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_java_runtimes(app: AppHandle) -> Result<Vec<server::java::JavaRuntime>, String> {
    Ok(off_runtime(|| server::java::scan_installed_javas(&app)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_instances(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<InstanceView>, String> {
    let mut instances = if RESNIFFED.swap(true, Ordering::SeqCst) {
        load_instances(&app)?
    } else {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        if resniff_unknown_cores(&mut instances) {
            save_instances(&app, &instances)?;
        }
        instances
    };
    instances.sort_by(|left, right| left.sort_order.cmp(&right.sort_order).then_with(|| left.created_at.cmp(&right.created_at)));
    Ok(instances.into_iter().map(|instance| instance_view(instance, &state)).collect())
}

static RESNIFFED: AtomicBool = AtomicBool::new(false);

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn reorder_instances(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    if ids.len() != instances.len() || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err("The server order is malformed.".into());
    }
    for (order, id) in ids.iter().enumerate() {
        let instance = instances.iter_mut().find(|instance| instance.id == *id).ok_or("The server order contains an unknown server.")?;
        instance.sort_order = order as u32;
    }
    save_instances(&app, &instances)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn import_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    copy: Option<bool>,
) -> Result<InstanceView, String> {
    let folder = normalized_existing_path(&folder)?;
    let folder = if copy.unwrap_or(false) { copy_into_managed_root(&app, &folder)? } else { folder };
    let pumpkin = folder.join(server::cores::PUMPKIN_EXE);
    let jar = if pumpkin.is_file() { Some(pumpkin) } else { find_jar(&folder) };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    if instances.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    let name = folder.file_name().and_then(|name| name.to_str()).unwrap_or("Unnamed server").to_string();
    let server::sniff::Sniffed { core, version } = server::sniff::sniff(&folder, jar.as_deref());
    let version = version.unwrap_or_else(|| "Needs review".into());
    let probe = ServerInstance {
        id: String::new(),
        name: String::new(),
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version: version.clone(),
        launch_mode: default_launch_mode(),
        server_jar: None,
        java_path: "java".into(),
        max_memory_mib: 4096,
        min_memory_mib: 4096,
        jvm_args: String::new(),
        port: if server::kinds::is_proxy(&core) { 25577 } else { 25565 },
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
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    };
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version,
        launch_mode: detect_launch_mode(&core, &folder),
        server_jar: jar.map(|path| path.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: 4096,
        min_memory_mib: 4096,
        jvm_args: String::new(),
        port: port_from_properties(&probe),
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
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    };
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    Ok(instance_view(instance, &state))
}

fn copy_into_managed_root(app: &AppHandle, source: &Path) -> Result<PathBuf, String> {
    let root = managed_servers_root(app)?;
    let root_real = root.canonicalize().map(plain_path).unwrap_or(root.clone());
    if source.starts_with(&root_real) || source.starts_with(&root) {
        return Ok(source.to_path_buf());
    }
    if root_real.starts_with(source) || root.starts_with(source) || source.parent().is_none() {
        return Err("This folder holds the app's own server folder (or is a whole drive), so it can't be copied into it. Choose the server's own folder.".into());
    }
    let destination = free_folder(&root);
    let total = count_files(source);
    let mut done = 0usize;
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "copying", "done": 0, "total": total }));
    let copied = copy_instance_folder(source, &destination, &mut || {
        done += 1;
        if done.is_multiple_of(50) || done == total {
            let _ = app.emit("archive-import", serde_json::json!({ "stage": "copying", "done": done, "total": total }));
        }
    });
    if let Err(error) = copied {
        let _ = fs::remove_dir_all(&destination);
        return Err(error);
    }
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "complete" }));
    destination.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn import_instance_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    archive_path: String,
    into: Option<String>,
) -> Result<InstanceView, String> {
    let archive_path = PathBuf::from(archive_path.trim());
    if !archive_path.is_file() {
        return Err("The chosen archive was not found.".into());
    }
    let file = fs::File::open(&archive_path).map_err(|error| format!("Could not open the archive: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "Only zip archives can be imported.".to_string())?;
    let names = archive.file_names().filter_map(|name| name.ok().map(|name| name.into_owned())).collect::<Vec<String>>();
    if names.is_empty() {
        return Err("The archive is empty.".into());
    }
    let prefix = archive_root_prefix(&names);
    let root = match chosen_root(into.as_deref())? {
        Some(picked) => picked,
        None => managed_servers_root(&app)?,
    };
    let folder = free_folder(&root);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;
    let extract = (|| -> Result<(), String> {
        let total = archive.len();
        for index in 0..total {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            let Some(name) = entry.enclosed_name() else {
                continue;
            };
            let relative = match &prefix {
                Some(prefix) => match name.strip_prefix(prefix.trim_end_matches('/')) {
                    Ok(rest) => rest.to_path_buf(),
                    Err(_) => continue,
                },
                None => name,
            };
            if relative.as_os_str().is_empty() {
                continue;
            }
            let output = folder.join(&relative);
            if !output.starts_with(&folder) {
                return Err("The archive has a path pointing outside the server folder.".into());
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
            let _ = app.emit("archive-import", serde_json::json!({ "stage": "extracting", "done": index + 1, "total": total }));
        }
        Ok(())
    })();
    if let Err(error) = extract {
        let _ = fs::remove_dir_all(&folder);
        return Err(error);
    }
    let _ = app.emit("archive-import", serde_json::json!({ "stage": "complete" }));
    import_instance(app, state, folder.to_string_lossy().to_string(), None)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn rename_instance(app: AppHandle, state: State<'_, AppState>, input: RenameInstanceInput) -> Result<InstanceView, String> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > 80 || name.contains(['\\', '/', ':']) {
        return Err("Server names are 1–80 characters and cannot contain \\ / :".into());
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let instance = instances.iter_mut().find(|instance| instance.id == input.id).ok_or("Server not found.")?;
    instance.name = name.into();
    instance.named = true;
    let saved = instance.clone();
    save_instances(&app, &instances)?;
    Ok(instance_view(saved, &state))
}

fn clean_group(group: &str) -> Result<String, String> {
    let group = group.trim();
    if group.chars().count() > 40 || group.contains(['\r', '\n']) {
        return Err("Group names are up to 40 characters on one line.".into());
    }
    Ok(group.to_string())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn set_server_group(app: AppHandle, state: State<'_, AppState>, id: String, group: String) -> Result<InstanceView, String> {
    let group = clean_group(&group)?;
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let instance = instances.iter_mut().find(|instance| instance.id == id).ok_or("Server not found.")?;
    instance.group = group;
    let saved = instance.clone();
    save_instances(&app, &instances)?;
    Ok(instance_view(saved, &state))
}

#[tauri::command]
#[specta::specta]
pub(crate) fn rename_server_group(app: AppHandle, from: String, to: String) -> Result<u32, String> {
    let to = clean_group(&to)?;
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let mut moved = 0;
    for instance in instances.iter_mut().filter(|instance| instance.group == from) {
        instance.group = to.clone();
        moved += 1;
    }
    save_instances(&app, &instances)?;
    Ok(moved)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn duplicate_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<InstanceView, String> {
    let source = instance_by_id(&app, &id)?;
    if !source.remote_host.is_empty() {
        return duplicate_remote(&app, &state, source).await;
    }
    only_local(&app, &id, "Duplicate server")?;
    ensure_stopped(&state, &id)?;
    let worker = app.clone();
    let made =
        tauri::async_runtime::spawn_blocking(move || duplicate_local(&worker, source)).await.map_err(|error| error.to_string())??;
    Ok(instance_view(made, &state))
}

async fn duplicate_remote(app: &AppHandle, state: &AppState, source: ServerInstance) -> Result<InstanceView, String> {
    ensure_remote_stopped(app, state, &source).await?;
    let made = remote::copy_folder(app, &source.remote_host, &source.path).await?;
    let mut duplicate = source.clone();
    duplicate.id = instance_id();
    duplicate.name = format!("{} copy", source.name);
    duplicate.path = made.clone();
    duplicate.created_at = unix_now();
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    duplicate.sort_order = instances.iter().map(|instance| instance.sort_order).max().unwrap_or(0).saturating_add(1);
    instances.push(duplicate.clone());
    save_instances(app, &instances)?;
    record_audit(app, &duplicate.id, "Server", "Duplicated (SSH)", &made);
    Ok(instance_view(duplicate, state))
}

fn duplicate_local(app: &AppHandle, source: ServerInstance) -> Result<ServerInstance, String> {
    let source_path = PathBuf::from(&source.path);
    let parent = source_path.parent().ok_or("Could not find the parent of the server folder.")?;
    let stem = source_path.file_name().and_then(|name| name.to_str()).ok_or("Could not read the server folder name.")?;
    let mut destination = parent.join(format!("{stem} - copy"));
    for number in 2..1000 {
        if !destination.exists() {
            break;
        }
        destination = parent.join(format!("{stem} - copy {number}"));
    }
    if destination.exists() {
        return Err("Could not create a folder name for the copy.".into());
    }
    copy_instance_folder(&source_path, &destination, &mut || {})?;
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let mut duplicate = source.clone();
    duplicate.id = instance_id();
    duplicate.name = format!("{} copy", source.name);
    duplicate.path = destination.to_string_lossy().to_string();
    duplicate.created_at = unix_now();
    duplicate.sort_order = instances.iter().map(|instance| instance.sort_order).max().unwrap_or(0).saturating_add(1);
    if let Some(jar) = &source.server_jar {
        if let Ok(relative) = Path::new(jar).strip_prefix(&source_path) {
            duplicate.server_jar = Some(destination.join(relative).to_string_lossy().to_string());
        }
    }
    instances.push(duplicate.clone());
    save_instances(app, &instances)?;
    Ok(duplicate)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn trash_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    ensure_stopped(&state, &id)?;
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        if state.remote_running.locked().contains_key(&id) {
            return Err("Stop the server first.".into());
        }
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (SSH)", &instance.path);
        return Ok(());
    }
    if !instance.panel_host.is_empty() {
        remote::panel::hide_server(&app, &instance.panel_host, &instance.panel_server)?;
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Removed from list (panel)", "The server on the panel is untouched.");
        return Ok(());
    }
    if instance.linked {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (folder kept)", &instance.path);
        return Ok(());
    }
    let source = PathBuf::from(&instance.path);
    if !source.exists() {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        instances.retain(|saved| saved.id != id);
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Server", "Remove from list (folder was already gone)", &instance.path);
        return Ok(());
    }
    if !source.is_dir() {
        return Err("Server folder not found.".into());
    }
    let parent = source.parent().ok_or("Could not find the parent of the server folder.")?;
    let inside = app
        .path()
        .monolab_data_dir()
        .map(|data| data.join("trash"))
        .ok()
        .filter(|home| fs::create_dir_all(home).is_ok())
        .map(|home| home.join(format!("{}-{}", instance.id, unix_now())))
        .filter(|target| fs::rename(&source, target).is_ok());
    let target = match inside {
        Some(target) => target,
        None => {
            let trash = parent.join(".monolab-trash");
            fs::create_dir_all(&trash).map_err(|error| error.to_string())?;
            let beside = trash.join(format!("{}-{}", instance.id, unix_now()));
            fs::rename(&source, &beside).map_err(|error| format!("Could not move the server folder to the trash: {error}"))?;
            beside
        }
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.retain(|saved| saved.id != id);
    save_instances(&app, &instances)?;
    let mut entries = load_trash_entries(&app)?;
    entries.push(TrashEntry {
        id: instance.id.clone(),
        name: instance.name.clone(),
        original_path: source.to_string_lossy().to_string(),
        trash_path: target.to_string_lossy().to_string(),
        deleted_at: unix_now(),
        instance: Some(instance),
    });
    save_trash_entries(&app, &entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_trash_instances(app: AppHandle) -> Result<Vec<TrashEntry>, String> {
    let mut entries = load_trash_entries(&app)?;
    entries.sort_by_key(|left| std::cmp::Reverse(left.deleted_at));
    Ok(entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn purge_trash_instance(app: AppHandle, id: String) -> Result<Vec<TrashEntry>, String> {
    let mut entries = load_trash_entries(&app)?;
    let Some(at) = entries.iter().position(|entry| entry.id == id) else {
        return Ok(entries);
    };
    let entry = entries.remove(at);
    let path = PathBuf::from(&entry.trash_path);
    if path.is_dir() {
        fs::remove_dir_all(&path).map_err(|error| format!("Could not delete {}: {error}", entry.name))?;
    }
    save_trash_entries(&app, &entries)?;
    record_audit(&app, &entry.id, "Server", "Deleted from trash", &format!("Permanently deleted the files of {}.", entry.name));
    Ok(entries)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn empty_trash(app: AppHandle) -> Result<usize, String> {
    let entries = load_trash_entries(&app)?;
    let mut failed = Vec::new();
    for entry in &entries {
        let path = PathBuf::from(&entry.trash_path);
        if path.is_dir() {
            if let Err(error) = fs::remove_dir_all(&path) {
                failed.push(format!("{}({error})", entry.name));
            }
        }
    }
    if !failed.is_empty() {
        let left: Vec<TrashEntry> = entries.into_iter().filter(|entry| PathBuf::from(&entry.trash_path).is_dir()).collect();
        save_trash_entries(&app, &left)?;
        return Err(format!("Some items could not be deleted: {}", failed.join(", ")));
    }
    let count = entries.len();
    save_trash_entries(&app, &[])?;
    record_audit(&app, "", "Server", "Trash emptied", &format!("Permanently deleted {count} server files."));
    Ok(count)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn restore_trash_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<InstanceView, String> {
    let mut entries = load_trash_entries(&app)?;
    let index = entries.iter().position(|entry| entry.id == id).ok_or("Trashed server not found.")?;
    let entry = entries[index].clone();
    let source = PathBuf::from(&entry.trash_path);
    let target = PathBuf::from(&entry.original_path);
    if !source.is_dir() {
        return Err("The trashed server folder was not found.".into());
    }
    if target.exists() {
        return Err("A folder with the same name already exists at the original location.".into());
    }
    fs::rename(&source, &target).map_err(|error| format!("Could not restore the server folder: {error}"))?;
    let result = match entry.instance.clone() {
        Some(saved) => restore_saved_instance(&app, saved, &target),
        None => import_instance(app.clone(), state, target.to_string_lossy().to_string(), None).map(|view| view.instance),
    };
    let restored = match result {
        Ok(instance) => instance,
        Err(error) => {
            let _ = fs::rename(&target, &source);
            return Err(error);
        }
    };
    entries.remove(index);
    save_trash_entries(&app, &entries)?;
    let state = app.state::<AppState>();
    Ok(instance_view(restored, &state))
}

fn restore_saved_instance(app: &AppHandle, mut saved: ServerInstance, folder: &Path) -> Result<ServerInstance, String> {
    saved.path = folder.to_string_lossy().to_string();
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    if instances.iter().any(|instance| instance.id == saved.id) {
        return Err("This server is already in the list.".into());
    }
    if instances.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    instances.push(saved.clone());
    save_instances(app, &instances)?;
    Ok(saved)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_instance(app: AppHandle, state: State<'_, AppState>, input: CreateInstanceInput) -> Result<InstanceView, String> {
    let name = if input.name.trim().is_empty() { peek_next_server_name(&app) } else { input.name.trim().to_string() };
    if !input.eula_accepted {
        return Err("Creating a server requires accepting the Minecraft EULA.".into());
    }
    let defaults = read_app_settings(&app);
    let folder = free_folder(&managed_servers_root(&app)?);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;
    if load_instances(&app)?.iter().any(|instance| Path::new(&instance.path) == folder) {
        return Err("This folder is already registered.".into());
    }
    fs::write(folder.join("eula.txt"), "eula=true\n").map_err(|error| format!("Could not create the EULA file: {error}"))?;
    if !input.operation_id.is_empty() {
        state.cancelled_downloads.locked().remove(&input.operation_id);
    }
    let jar = match download_server_jar(&app, &input.core, &input.version, picked_build(&input.core_build), &folder, &input.operation_id) {
        Ok(path) => path,
        Err(error) => {
            let _ = fs::remove_dir_all(&folder);
            return Err(error);
        }
    };
    fs::write(folder.join("eula.txt"), "eula=true\n").map_err(|error| format!("Could not create the EULA file: {error}"))?;
    let default_port = if server::kinds::is_proxy(&input.core) { 25577 } else { 25565 };
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: input.core,
        version: input.version,
        launch_mode: if jar.is_some() { "jar".into() } else { "script".into() },
        server_jar: jar.map(|path| path.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: input.max_memory_mib.clamp(512, 65536),
        min_memory_mib: sane_min_memory(input.min_memory_mib, input.max_memory_mib.clamp(512, 65536)),
        jvm_args: defaults.default_jvm_args.clone(),
        port: default_port,
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: input.core_build.trim().to_string(),
        created_at: unix_now(),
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
        memory_default: input.max_memory_mib == defaults.default_memory_mib,
        jvm_default: true,
        test_of: String::new(),
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    drop(_store);
    Ok(instance_view(instance, &state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_instance_from_jar(app: AppHandle, state: State<'_, AppState>, jar_path: String) -> Result<InstanceView, String> {
    let source = PathBuf::from(jar_path.trim());
    if !source.is_file() || source.extension().is_none_or(|extension| !extension.eq_ignore_ascii_case("jar")) {
        return Err("Choose a jar file.".into());
    }
    verify_java_archive(&source)?;

    let defaults = read_app_settings(&app);
    let name = peek_next_server_name(&app);
    let folder = free_folder(&managed_servers_root(&app)?);
    fs::create_dir_all(&folder).map_err(|error| format!("Could not create the server folder: {error}"))?;
    let folder = folder.canonicalize().map(plain_path).map_err(|error| format!("Could not verify the server folder: {error}"))?;

    let destination = folder.join("server.jar");
    if let Err(error) = fs::copy(&source, &destination) {
        let _ = fs::remove_dir_all(&folder);
        return Err(format!("Could not copy the core file: {error}"));
    }
    fs::write(
        folder.join("eula.txt"),
        "eula=true
",
    )
    .map_err(|error| format!("Could not create the EULA file: {error}"))?;

    let server::sniff::Sniffed { core, version } = server::sniff::sniff(&folder, Some(&destination));
    let version = version.unwrap_or_else(|| "Needs review".into());
    let instance = ServerInstance {
        id: instance_id(),
        name,
        path: folder.to_string_lossy().to_string(),
        core: core.clone(),
        version,
        launch_mode: default_launch_mode(),
        server_jar: Some(destination.to_string_lossy().to_string()),
        java_path: "java".into(),
        max_memory_mib: defaults.default_memory_mib,
        min_memory_mib: defaults.default_memory_mib,
        jvm_args: defaults.default_jvm_args.clone(),
        port: if core == "Velocity" { 25577 } else { 25565 },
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
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: true,
        jvm_default: true,
        test_of: String::new(),
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    instances.push(instance.clone());
    save_instances(&app, &instances)?;
    drop(_store);
    record_audit(&app, &instance.id, "Server", "Created from a core file", &source.to_string_lossy());
    Ok(instance_view(instance, &state))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn cancel_create_download(state: State<'_, AppState>, operation_id: String) -> Result<(), String> {
    if operation_id.trim().is_empty() {
        return Err("No download to cancel.".into());
    }
    state.cancelled_downloads.locked().insert(operation_id);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn start_target(app: AppHandle, id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(if is_far(&instance) { DEFAULT_TARGET.into() } else { start_target_of(&instance) })
}

const DEFAULT_TARGET: &str = "-jar server.jar nogui";

pub(crate) fn start_target_of(instance: &ServerInstance) -> String {
    let root = Path::new(&instance.path);
    if instance.launch_mode == "script" || needs_args_file(instance) {
        if let Ok(file) = script_args_file(root) {
            return format!("@{file} nogui");
        }
    }
    let jar = instance.server_jar.clone().map(PathBuf::from).or_else(|| find_jar(root));
    let Some(name) = jar.and_then(|jar| Some(jar.file_name()?.to_string_lossy().into_owned())) else {
        return DEFAULT_TARGET.into();
    };
    let name = if name.contains(' ') { format!("\"{name}\"") } else { name };
    if server::kinds::is_proxy(&instance.core) {
        format!("-jar {name}")
    } else {
        format!("-jar {name} nogui")
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_start_scripts(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Ok(Vec::new());
    }
    let remote = !instance.remote_host.is_empty();
    let names: Vec<String> = if remote {
        remote::list_dir(&app, &instance.remote_host, &instance.path, "")
            .await?
            .into_iter()
            .filter(|row| !row.directory)
            .map(|row| row.name)
            .collect()
    } else {
        std::fs::read_dir(&instance.path)
            .map_err(|error| format!("Could not open the server folder: {error}"))?
            .flatten()
            .filter(|entry| entry.path().is_file())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect()
    };
    let mut found: Vec<String> = names.into_iter().filter(|name| check_script_name(name, remote).is_ok()).collect();
    found.sort_by_key(|name| name.to_lowercase());
    Ok(found)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn set_start_script(app: AppHandle, id: String, script: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Panel servers start the way the panel decides.".into());
    }
    let (name, digest) = if script.trim().is_empty() {
        (String::new(), String::new())
    } else {
        let name = check_script_name(&script, !instance.remote_host.is_empty())?;
        let digest = script_digest(&app, &instance, &name).await?;
        (name, digest)
    };
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        let found = instances.iter_mut().find(|one| one.id == id).ok_or("Server not found.")?;
        found.start_script = name.clone();
        found.start_script_hash = digest;
        if !name.is_empty() {
            found.custom_command = String::new();
        }
        save_instances(&app, &instances)?;
    }
    record_audit(&app, &id, "Server", if name.is_empty() { "Not using a start file" } else { "Start with start file" }, &name);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_custom_command(app: AppHandle, id: String, command: String) -> Result<(), String> {
    let text = command.trim();
    if !text.is_empty() {
        let (program, _) = server::launch::custom_command(text)?;
        if program != "java" {
            server::launch::verify_java(Path::new(&program), server::java::ask_java_major)?;
        }
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let found = instances.iter_mut().find(|instance| instance.id == id).ok_or("Server not found.")?;
    found.custom_command = text.to_string();
    if !text.is_empty() {
        found.start_script = String::new();
        found.start_script_hash = String::new();
    }
    save_instances(&app, &instances)?;
    record_audit(&app, &id, "Server", if text.is_empty() { "Start command set to automatic" } else { "Custom start command" }, text);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_crash_restart(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let found = instances.iter_mut().find(|instance| instance.id == id).ok_or("Server not found.")?;
    found.crash_restart = on;
    save_instances(&app, &instances)?;
    record_audit(
        &app,
        &id,
        "Server",
        if on { "Auto-restart on crash on" } else { "Auto-restart on crash off" },
        "Changed whether to restart after a crash.",
    );
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_start_with_app(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let found = instances.iter_mut().find(|instance| instance.id == id).ok_or("Server not found.")?;
    found.start_with_app = on;
    save_instances(&app, &instances)?;
    record_audit(
        &app,
        &id,
        "Server",
        if on { "Start with app: on" } else { "Start with app: off" },
        "Changed whether this server starts with the app.",
    );
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn restart_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    restart_instance_as(app, state.inner(), id, true).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn start_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    start_instance_as(app, state.inner(), id, true).await
}

async fn far_log_files(app: &AppHandle, instance: &ServerInstance) -> Vec<remote::FileRow> {
    if !instance.panel_host.is_empty() {
        return match panel_of(app, instance) {
            Ok((api, target)) => files::pfs::log_files(&api, &target).await,
            Err(_) => Vec::new(),
        };
    }
    remote::log_files(app, &instance.remote_host, &instance.path).await
}

async fn far_read_log(app: &AppHandle, instance: &ServerInstance, name: &str, lines: u32) -> Result<String, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return files::pfs::read_log(&api, &target, name, lines).await;
    }
    remote::read_log(app, &instance.remote_host, &instance.path, name, lines).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn stop_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    stop_instance_as(app, state.inner(), id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn force_stop_instance(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if panel_power(&app, &state, &id, "kill").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        let live = state.remote_running.locked().get(&id).cloned();
        let session = live.as_ref().map(|one| one.session.clone()).filter(|name| !name.is_empty());
        let pid = live.as_ref().map(|one| one.pid).unwrap_or(0);
        remote::force_stop(&app, &instance.remote_host, &id, session, pid).await?;
        server::runlog::asked_to_stop(&id);
        state.remote_running.locked().remove(&id);
        state.remote_starting.locked().remove(&id);
        record_audit(&app, &id, "Server", "End task (SSH)", "Closed the session and killed the process without a stop command.");
        return Ok(());
    }
    {
        let mut processes = state.processes.locked();
        let process = processes.get_mut(&id).ok_or("The server is not running.")?;
        kill_process_tree(process.pid);
        process.console.tell("stopping");
        process.console.kill();
        process.stop_requested_at = Some(SystemTime::now());
    }
    record_audit(&app, &id, "Server", "End task", "Killed the process without a stop command.");
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn send_console_command(app: AppHandle, state: State<'_, AppState>, id: String, command: String) -> Result<(), String> {
    send_console_command_inner(&app, &state, &id, &command).await?;
    remember_sent_command(&app, &state, &id, &command);
    Ok(())
}

fn remember_sent_command(app: &AppHandle, state: &AppState, id: &str, command: &str) {
    let event = ServerLogEvent {
        server_id: id.to_string(),
        line: command.trim().to_string(),
        stream: "input".to_string(),
        noise: false,
        ansi: String::new(),
        by: monolink::team::console_by(),
    };
    {
        let mut stored = state.logs.locked();
        let entries = stored.entry(id.to_string()).or_default();
        entries.push(event.clone());
        let limit = read_app_settings(app).console_line_limit as usize;
        if entries.len() > limit {
            entries.drain(..entries.len() - limit);
        }
    }
    app.state::<app::logbatch::Batcher<ServerLogEvent>>().push(event);
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_console_logs(state: State<'_, AppState>, id: String) -> Vec<ServerLogEvent> {
    state.logs.locked().get(&id).cloned().unwrap_or_default()
}

fn parse_log_entry(line: String, source: &str) -> ParsedLogEntry {
    let upper = line.to_ascii_uppercase();
    let level = if upper.contains("ERROR") || upper.contains("EXCEPTION") || upper.contains("FATAL") {
        "Error"
    } else if upper.contains("WARN") {
        "Warning"
    } else if upper.contains("DEBUG") {
        "Debug"
    } else {
        "Info"
    };
    let lower = line.to_ascii_lowercase();
    let event = if lower.contains(" joined the game") || lower.contains(" joined") {
        "Join"
    } else if lower.contains(" left the game") || lower.contains(" lost connection") {
        "Leave"
    } else if lower.contains(" was slain") || lower.contains(" fell from") || lower.contains(" died") {
        "Death"
    } else if lower.contains(" issued server command") || lower.contains(" ran command") {
        "Command"
    } else if level == "Error" {
        "Error"
    } else {
        "Log"
    };
    ParsedLogEntry { line, level: level.into(), event: event.into(), source: source.into() }
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn list_log_entries(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    query: String,
    level: String,
    file_name: String,
) -> Result<Vec<ParsedLogEntry>, String> {
    let instance = instance_by_id(&app, &id)?;
    let wanted = if file_name.trim().is_empty() { "latest.log".to_string() } else { file_name.trim().to_string() };
    let mut lines = VecDeque::new();
    if !is_far(&instance) {
        if let Ok(path) = server::logs::safe_log_path(Path::new(&instance.path), &wanted) {
            for line in server::logs::read_lines(&path, 1_500).unwrap_or_default() {
                lines.push_back((line, "File".to_string()));
            }
        }
    } else {
        for line in far_read_log(&app, &instance, &wanted, 1_500).await.unwrap_or_default().lines() {
            lines.push_back((line.to_string(), "File".to_string()));
        }
    }
    if wanted == "latest.log" && lines.is_empty() {
        for event in state.logs.locked().get(&id).cloned().unwrap_or_default() {
            lines.push_back((event.line, "Live".to_string()));
            if lines.len() > 2_000 {
                lines.pop_front();
            }
        }
    }
    let needle = query.trim().to_lowercase();
    let selected_level = level.trim();
    Ok(lines
        .into_iter()
        .map(|(line, source)| parse_log_entry(line, &source))
        .filter(|entry| {
            (selected_level.is_empty() || selected_level == "All" || entry.level == selected_level)
                && (needle.is_empty() || entry.line.to_lowercase().contains(&needle) || entry.event.contains(&needle))
        })
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_audit_entries(app: AppHandle, id: String) -> Result<Vec<AuditEntry>, String> {
    instance_by_id(&app, &id)?;
    app::db::with(|db| db.audit(&id))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_event_days(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(Vec::new());
    }
    Ok(server::events::event_days(Path::new(&instance.path)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn perf_history(app: AppHandle, id: String, day: String) -> Result<Vec<server::events::GameEvent>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(Vec::new());
    }
    let server = instance.path;
    let server = Path::new(&server);
    let day = if day.trim().is_empty() {
        match server::events::event_days(server).into_iter().next() {
            Some(newest) => newest,
            None => return Ok(Vec::new()),
        }
    } else {
        day
    };
    let mut found =
        server::events::read_day(server, &day, &server::events::Filter { kinds: vec!["perf".into()], player: String::new(), limit: 2000 });
    found.reverse();
    Ok(found)
}

fn no_addon(id: &str) -> bool {
    NO_ADDON.locked().as_ref().is_some_and(|set| set.contains(id))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn diagnose_lag(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<server::lag::LagDiagnosis, String> {
    lag_report(&app, &state, &id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_server_properties(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    properties: Vec<PropertyEntry>,
) -> Result<(), String> {
    let _ = &state;
    let instance = instance_by_id(&app, &id)?;
    if addons::pumpkin::is_pumpkin(&instance.core) {
        let entries: Vec<(String, String)> = properties.into_iter().map(|entry| (entry.key, entry.value)).collect();
        addons::pumpkin::save(Path::new(&instance.path), &entries)?;
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        if let Some(saved) = instances.iter_mut().find(|saved| saved.id == id) {
            saved.port = port_from_properties(saved);
        }
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Settings", "Saved pumpkin.toml", "Settings saved!");
        return Ok(());
    }
    if is_far(&instance) {
        let before = server::properties::parse(&far_read(&app, &instance, "server.properties").await.unwrap_or_default());
        let mut lines = Vec::new();
        for entry in &properties {
            let (key, value) = (entry.key.trim(), entry.value.trim());
            if key.is_empty() {
                continue;
            }
            if server::properties::needs_check(&before, key, value) {
                server::properties::validate(key, value)?;
            }
            lines.push(format!("{key}={}", server::properties::escape(value)));
        }
        lines.sort();
        far_write(&app, &instance, "server.properties", &format!("{}\n", lines.join("\n"))).await?;
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        if let Some(saved) = instances.iter_mut().find(|saved| saved.id == id) {
            if let Some(port) = properties.iter().find(|one| one.key == "server-port").and_then(|one| one.value.trim().parse().ok()) {
                saved.port = port;
            }
        }
        save_instances(&app, &instances)?;
        record_audit(&app, &id, "Settings", "Save server.properties (SSH)", "Settings saved!");
        return Ok(());
    }
    let _target = Path::new(&instance.path).join("server.properties");
    let before = server::properties::parse(&fs::read_to_string(Path::new(&instance.path).join("server.properties")).unwrap_or_default());
    for entry in &properties {
        let (key, value) = (entry.key.trim(), entry.value.trim());
        if key.is_empty() || !server::properties::needs_check(&before, key, value) {
            continue;
        }
        server::properties::validate(key, value)?;
    }
    let text = properties
        .into_iter()
        .filter(|entry| !entry.key.trim().is_empty())
        .map(|entry| format!("{}={}", entry.key.trim(), server::properties::escape(entry.value.trim())))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(Path::new(&instance.path).join("server.properties"), text)
        .map_err(|error| format!("Could not save server.properties: {error}"))?;
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    if let Some(saved) = instances.iter_mut().find(|saved| saved.id == id) {
        saved.port = port_from_properties(saved);
    }
    save_instances(&app, &instances)?;
    record_audit(&app, &id, "Settings", "server.properties save", "Settings saved!");
    Ok(())
}

fn msmp_reachable(instance: &ServerInstance) -> bool {
    instance.panel_host.is_empty()
}

async fn msmp_target(app: &AppHandle, id: &str) -> Result<(server::msmp::Link, String), String> {
    let instance = instance_by_id(app, id)?;
    if !msmp_reachable(&instance) {
        return Err("Live settings don't work on panel servers.".into());
    }
    let text = server_text(app, &instance, "server.properties").await?.unwrap_or_default();
    let config = server::msmp::read_config(&text);
    if !config.ready() {
        return Err("Live settings aren't set up for this server yet.".into());
    }
    let link = if instance.remote_host.is_empty() {
        server::msmp::Link::Local(config.port)
    } else {
        server::msmp::Link::Ssh(remote::connect(app, &instance.remote_host).await?, config.port)
    };
    Ok((link, config.secret))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_state(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<MsmpState, String> {
    let instance = instance_by_id(&app, &id)?;
    let running = is_running(&state, &id);
    let mut out = MsmpState {
        supported: false,
        reason: String::new(),
        ready: false,
        running,
        connected: false,
        api_version: String::new(),
        error: String::new(),
    };
    if server::kinds::is_proxy(&instance.core) || addons::pumpkin::is_pumpkin(&instance.core) {
        out.reason = "This server type has no live settings.".into();
        return Ok(out);
    }
    if !server::msmp::version_has_msmp(&instance.version) {
        out.reason = "Live settings need Minecraft 1.21.9 or newer.".into();
        return Ok(out);
    }
    if !msmp_reachable(&instance) {
        out.reason = "Live settings don't work on panel servers.".into();
        return Ok(out);
    }
    out.supported = true;
    let text = server_text(&app, &instance, "server.properties").await?.unwrap_or_default();
    let config = server::msmp::read_config(&text);
    out.ready = config.ready();
    if out.ready && running {
        let reached = match msmp_target(&app, &id).await {
            Ok((link, secret)) => server::msmp::api_version(&link, &secret).await,
            Err(error) => Err(error),
        };
        match reached {
            Ok(version) => {
                out.connected = true;
                out.api_version = version;
            }
            Err(error) => out.error = error,
        }
    }
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_setup(app: AppHandle, id: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !msmp_reachable(&instance) || !server::msmp::version_has_msmp(&instance.version) {
        return Err("Live settings can't be set up for this server.".into());
    }
    let text = server_text(&app, &instance, "server.properties").await?.ok_or("Start the server once so it makes server.properties.")?;
    let port = if instance.remote_host.is_empty() {
        std::net::TcpListener::bind(("127.0.0.1", 0))
            .and_then(|listener| listener.local_addr())
            .map(|address| address.port())
            .map_err(|error| format!("Could not find a free port: {error}"))?
    } else {
        let mut random = [0u8; 2];
        getrandom::fill(&mut random).map_err(|error| error.to_string())?;
        40_000 + u16::from_le_bytes(random) % 20_000
    };
    let changed = server::msmp::setup_properties(&text, port, &server::msmp::new_secret());
    if changed != text {
        server_write_text(&app, &instance, "server.properties", &changed).await?;
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_settings(app: AppHandle, id: String) -> Result<Vec<server::msmp::MsmpSetting>, String> {
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::settings(&link, &secret).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_set_setting(app: AppHandle, id: String, key: String, value: String) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| "That value can't be read.".to_string())?;
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::set_setting(&link, &secret, &key, value).await.map(|now| now.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_rules(app: AppHandle, id: String) -> Result<Vec<server::msmp::MsmpRule>, String> {
    let (link, secret) = msmp_target(&app, &id).await?;
    server::msmp::rules(&link, &secret).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn msmp_set_rule(app: AppHandle, id: String, key: String, value: String) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| "That value can't be read.".to_string())?;
    let (link, secret) = msmp_target(&app, &id).await?;
    let api = server::msmp::api_version(&link, &secret).await?;
    server::msmp::set_rule(&link, &secret, &api, &key, value).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn view_trash_file(app: AppHandle, id: String, path: String) -> Result<files::viewer::FileView, String> {
    let (outer, inner) = match path.split_once(files::viewer::SPLIT) {
        Some((outer, inner)) => (outer.to_string(), Some(inner.to_string())),
        None => (path.clone(), None),
    };
    let at = in_trash(&trash_root(&app, &id)?, &outer)?;
    if fs::metadata(&at).map_err(|error| error.to_string())?.len() > files::viewer::FILE_LIMIT {
        return Err("This file is too large to open in the app.".into());
    }
    let bytes = fs::read(&at).map_err(|error| format!("Could not read the file: {error}"))?;
    let name = outer.rsplit(['/', '\\']).next().unwrap_or(&outer).to_string();
    tauri::async_runtime::spawn_blocking(move || off_runtime(|| files::viewer::view_bytes(&app, &name, bytes, inner.as_deref())))
        .await
        .map_err(|error| error.to_string())?
}

fn known_server_ids(app: &AppHandle) -> Result<Vec<String>, String> {
    let mut known: Vec<String> = load_instances(app)?.into_iter().map(|one| one.id).collect();
    known.extend(load_trash_entries(app)?.into_iter().map(|one| one.id));
    Ok(known)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_databases(app: AppHandle, id: String) -> Result<Vec<server::databases::ServerDb>, String> {
    instance_by_id(&app, &id)?;
    server::databases::of_server(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn db_hosts(app: AppHandle) -> Result<Vec<server::databases::DbHostView>, String> {
    server::databases::list_hosts(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_db_host(app: AppHandle, input: server::databases::DbHostInput) -> Result<String, String> {
    server::databases::save_host(&app, input).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn check_db_host(app: AppHandle, id: String) -> Result<String, String> {
    server::databases::check_host(&app, &id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_db_host(app: AppHandle, id: String) -> Result<(), String> {
    server::databases::delete_host(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn create_server_database(
    app: AppHandle,
    id: String,
    host: String,
    name: String,
) -> Result<server::databases::ServerDb, String> {
    instance_by_id(&app, &id)?;
    let made = server::databases::create(&app, &id, &host, &name).await?;
    record_audit(&app, &id, "Databases", "Create database", &made.database);
    Ok(made)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn link_server_database(
    app: AppHandle,
    id: String,
    input: server::databases::DbLinkInput,
) -> Result<server::databases::ServerDb, String> {
    instance_by_id(&app, &id)?;
    let made = server::databases::link_existing(&app, &id, input).await?;
    record_audit(&app, &id, "Databases", "Add existing database", &made.database);
    Ok(made)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_database_password(app: AppHandle, id: String, db: String) -> Result<String, String> {
    server::databases::password_of(&app, &id, &db)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn rotate_server_database_password(app: AppHandle, id: String, db: String) -> Result<(), String> {
    server::databases::rotate_password(&app, &id, &db).await?;
    record_audit(&app, &id, "Databases", "Change database password", "");
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_server_database(app: AppHandle, id: String, db: String) -> Result<(), String> {
    let name = server::databases::record(&app, &id, &db)?.database;
    server::databases::delete(&app, &id, &db).await?;
    record_audit(&app, &id, "Databases", "Delete database", &name);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn orphan_databases(app: AppHandle) -> Result<Vec<server::databases::ServerDb>, String> {
    server::databases::orphans(&app, &known_server_ids(&app)?)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_orphan_database(app: AppHandle, db: String) -> Result<(), String> {
    let known = known_server_ids(&app)?;
    server::databases::delete_orphan(&app, &known, &db).await
}

async fn db_plugin_files(app: &AppHandle, instance: &ServerInstance) -> Vec<(&'static str, &'static str)> {
    let mut found: Vec<(&'static str, &'static str)> = Vec::new();
    for (plugin, file) in server::databases::PLUGIN_FILES {
        if found.iter().any(|(seen, _)| *seen == plugin) {
            continue;
        }
        let there = if is_far(instance) {
            far_read(app, instance, file).await.is_ok()
        } else {
            app::paths::resolve_in_server(Path::new(&instance.path), file).is_ok_and(|path| path.is_file())
        };
        if there {
            found.push((plugin, file));
        }
    }
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn db_plugin_targets(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(db_plugin_files(&app, &instance).await.into_iter().map(|(plugin, _)| plugin.to_string()).collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn fill_plugin_database(app: AppHandle, id: String, db: String, plugin: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    let one = server::databases::record(&app, &id, &db)?;
    let password = server::databases::password_of(&app, &id, &db)?;
    let (_, file) = db_plugin_files(&app, &instance)
        .await
        .into_iter()
        .find(|(name, _)| *name == plugin)
        .ok_or(format!("Could not find the settings file of {plugin}."))?;
    if is_far(&instance) {
        let text = far_read(&app, &instance, file).await?;
        far_write(&app, &instance, file, &server::databases::fill_plugin(&plugin, file, &text, &one, &password)?).await?;
    } else {
        let path = app::paths::resolve_in_server(Path::new(&instance.path), file).map_err(|error| error.to_string())?;
        let text = fs::read_to_string(&path).map_err(|error| format!("Could not read {file}: {error}"))?;
        fs::write(&path, server::databases::fill_plugin(&plugin, file, &text, &one, &password)?)
            .map_err(|error| format!("Could not save {file}: {error}"))?;
    }
    record_audit(&app, &id, "Databases", "Fill plugin settings", &format!("{plugin} · {}", one.database));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn database_tables(app: AppHandle, id: String, db: String) -> Result<Vec<String>, String> {
    let reach = server::databases::reach_of(&app, &id, &db)?;
    server::databases::tables(&app, &reach).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn database_rows(
    app: AppHandle,
    id: String,
    db: String,
    table: String,
    offset: u32,
) -> Result<server::databases::TablePage, String> {
    let reach = server::databases::reach_of(&app, &id, &db)?;
    server::databases::rows(&app, &reach, &table, offset).await
}

const SQLITE_DIRS: [&str; 3] = ["plugins", "mods", "config"];

const SQLITE_DEPTH: usize = 4;

const SQLITE_VISITS: usize = 4000;

const SQLITE_COPY_LIMIT: u64 = 256 * 1024 * 1024;

fn scan_sqlite_local(root: &Path) -> SqliteScan {
    let mut scan = SqliteScan::default();
    let mut stack: Vec<(PathBuf, usize)> = SQLITE_DIRS.iter().map(|dir| (root.join(dir), 0)).filter(|(dir, _)| dir.is_dir()).collect();
    let mut visits = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(list) = fs::read_dir(&dir) else {
            scan.incomplete = true;
            continue;
        };
        for entry in list.flatten() {
            visits += 1;
            if visits > SQLITE_VISITS {
                scan.incomplete = true;
                break;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                if depth < SQLITE_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !server::databases::is_sqlite_name(&name) || !server::databases::has_sqlite_header(&path) {
                continue;
            }
            scan.files.push(SqliteFile {
                path: path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/"),
                size_bytes: meta.len(),
                modified_at: meta.modified().ok().and_then(|when| when.duration_since(UNIX_EPOCH).ok()).map_or(0, |gap| gap.as_secs()),
            });
        }
    }
    scan.files.sort_by(|a, b| a.path.cmp(&b.path));
    scan
}

async fn scan_sqlite_far(app: &AppHandle, instance: &ServerInstance) -> SqliteScan {
    let mut scan = SqliteScan::default();
    let Ok(top) = far_list(app, instance, "").await else {
        return SqliteScan { files: Vec::new(), incomplete: true };
    };
    let mut stack: Vec<(String, usize)> =
        top.into_iter().filter(|one| one.directory && SQLITE_DIRS.contains(&one.name.as_str())).map(|one| (one.name, 0)).collect();
    let mut visits = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rows) = far_list(app, instance, &dir).await else {
            scan.incomplete = true;
            continue;
        };
        for one in rows {
            visits += 1;
            if visits > SQLITE_VISITS {
                scan.incomplete = true;
                break;
            }
            let path = format!("{dir}/{}", one.name);
            if one.directory {
                if depth < SQLITE_DEPTH {
                    stack.push((path, depth + 1));
                }
            } else if server::databases::is_sqlite_name(&one.name) {
                scan.files.push(SqliteFile { path, size_bytes: one.size_bytes, modified_at: one.modified_at });
            }
        }
    }
    scan.files.sort_by(|a, b| a.path.cmp(&b.path));
    scan
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn server_sqlite_files(app: AppHandle, id: String) -> Result<SqliteScan, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(scan_sqlite_far(&app, &instance).await);
    }
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| format!("Server folder not found: {error}"))?;
    tauri::async_runtime::spawn_blocking(move || scan_sqlite_local(&root)).await.map_err(|error| error.to_string())
}

async fn sqlite_at(app: &AppHandle, id: &str, path: &str, fresh: bool) -> Result<PathBuf, String> {
    let instance = instance_by_id(app, id)?;
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    if !server::databases::is_sqlite_name(name) {
        return Err("This file isn't a SQLite database.".into());
    }
    if !is_far(&instance) {
        return app::paths::resolve_in_server(Path::new(&instance.path), path).map_err(|error| match error {
            app::paths::PathError::Missing => "File not found.".to_string(),
            other => other.to_string(),
        });
    }
    let dir = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("sqlite");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let key: String = <sha2::Sha256 as sha2::Digest>::digest(format!("{id}\n{path}").as_bytes())
        .iter()
        .take(12)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let copy = dir.join(format!("{key}.db"));
    if fresh || !copy.is_file() {
        let bytes = far_read_bytes(app, &instance, path, SQLITE_COPY_LIMIT).await?;
        fs::write(&copy, bytes).map_err(|error| format!("Could not keep a copy of the file: {error}"))?;
    }
    Ok(copy)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sqlite_tables(app: AppHandle, id: String, path: String) -> Result<Vec<String>, String> {
    let at = sqlite_at(&app, &id, &path, true).await?;
    tauri::async_runtime::spawn_blocking(move || server::databases::sqlite_tables(&at)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sqlite_rows(
    app: AppHandle,
    id: String,
    path: String,
    table: String,
    offset: u32,
) -> Result<server::databases::TablePage, String> {
    let at = sqlite_at(&app, &id, &path, false).await?;
    tauri::async_runtime::spawn_blocking(move || server::databases::sqlite_rows(&at, &table, offset))
        .await
        .map_err(|error| error.to_string())?
}

static DISK_TOTALS: Mutex<Option<(String, Instant, u64, u64)>> = Mutex::new(None);

#[tauri::command]
#[specta::specta]
pub(crate) fn process_details(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Option<ProcessDetails>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() || !instance.remote_host.is_empty() {
        return Ok(None);
    }
    let Some(pid) = state.processes.locked().get(&id).map(|process| process.pid) else {
        return Ok(None);
    };
    let mut system = state.system.locked();
    system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing().with_disk_usage());
    system.refresh_cpu_usage();
    system.refresh_memory();
    let root = Pid::from_u32(pid);
    let tree = process_tree(&system, root);
    let (mut read, mut written) = (0_u64, 0_u64);
    for one in &tree {
        if let Some(process) = system.process(*one) {
            let usage = process.disk_usage();
            read = read.saturating_add(usage.total_read_bytes);
            written = written.saturating_add(usage.total_written_bytes);
        }
    }
    let now = Instant::now();
    let (disk_read_kib, disk_write_kib) = {
        let mut kept = DISK_TOTALS.locked();
        let rate = match kept.as_ref() {
            Some((was, at, before_read, before_written)) if *was == id => {
                let seconds = now.duration_since(*at).as_secs_f64().max(0.5);
                (
                    read.saturating_sub(*before_read) as f64 / 1024.0 / seconds,
                    written.saturating_sub(*before_written) as f64 / 1024.0 / seconds,
                )
            }
            _ => (0.0, 0.0),
        };
        *kept = Some((id.clone(), now, read, written));
        rate
    };
    Ok(Some(ProcessDetails {
        cores: system.cpus().iter().map(|cpu| cpu.cpu_usage()).collect(),
        disk_read_kib,
        disk_write_kib,
        processes: tree.len() as u32,
        run_seconds: system.process(root).map(|process| process.run_time()).unwrap_or(0),
        system_memory_used_mib: system.used_memory() / 1_048_576,
        system_memory_total_mib: system.total_memory() / 1_048_576,
        swap_used_mib: system.used_swap() / 1_048_576,
        swap_total_mib: system.total_swap() / 1_048_576,
    }))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn get_resource_snapshot(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<ResourceSnapshot, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        let live = state.panel_live.locked().get(&id).cloned();
        let stats = live.map(|one| one.stats).unwrap_or_default();
        let on = stats.state != "offline" && !stats.state.is_empty();
        if on {
            record_far_sample(&state, &id, stats.cpu as f32, (stats.memory_bytes / 1_048_576.0) as u64);
        }
        return Ok(ResourceSnapshot {
            cpu_percent: if on { stats.cpu as f32 } else { 0.0 },
            memory_mib: if on { (stats.memory_bytes / 1_048_576.0) as u64 } else { 0 },
            disk_free_mib: 0,
            disk_total_mib: (stats.disk_bytes / 1_048_576.0) as u64,
        });
    }
    if !instance.remote_host.is_empty() {
        let pid = state.remote_running.locked().get(&id).map(|live| live.pid).unwrap_or(0);
        let (cpu, memory) = if pid == 0 { (0.0, 0) } else { remote::resource(&app, &instance.remote_host, pid).await.unwrap_or((0.0, 0)) };
        if pid != 0 {
            record_far_sample(&state, &id, cpu as f32, memory);
        }
        let (disk_free_mib, disk_total_mib) = remote::disk_free_mib(&app, &instance.remote_host, &instance.path).await;
        return Ok(ResourceSnapshot { cpu_percent: cpu as f32, memory_mib: memory, disk_free_mib, disk_total_mib });
    }
    let pid = state.processes.locked().get(&id).map(|process| process.pid);
    let (cpu_percent, memory_mib) = {
        let mut system = state.system.locked();
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::All,
            true,
            sysinfo::ProcessRefreshKind::nothing().with_cpu().with_memory(),
        );
        pid.map(|pid| process_tree_usage(&system, Pid::from_u32(pid))).map(|(cpu, memory)| (cpu, memory / 1024 / 1024)).unwrap_or((0.0, 0))
    };
    let instance_path = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    let disks = Disks::new_with_refreshed_list();
    let disk = disks
        .list()
        .iter()
        .filter(|disk| instance_path.starts_with(disk.mount_point()))
        .max_by_key(|disk| disk.mount_point().as_os_str().len());
    let (disk_free_mib, disk_total_mib) =
        disk.map(|disk| (disk.available_space() / 1024 / 1024, disk.total_space() / 1024 / 1024)).unwrap_or((0, 0));
    if pid.is_some() {
        let tps = state.tps.locked().get(&id).and_then(|snapshot| snapshot.tps);
        record_resource_sample(&state, &id, cpu_percent, memory_mib, tps);
    }
    Ok(ResourceSnapshot { cpu_percent, memory_mib, disk_free_mib, disk_total_mib })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_tps_snapshot(_app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Option<TpsSnapshot>, String> {
    const FRESH_SECS: u64 = 60;
    Ok(state.tps.locked().get(&id).filter(|snapshot| unix_now().saturating_sub(snapshot.updated_at) <= FRESH_SECS).cloned())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_server_ping(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<PingSnapshot, String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.remote_host.is_empty() {
        let running = state.remote_running.locked().contains_key(&id);
        if !running {
            return Err("Player counts are only available for running servers.".into());
        }
        let host = remote::load_hosts(&app)?.into_iter().find(|one| one.id == instance.remote_host).ok_or("SSH connection not found.")?;
        return server::ping::query_at(&host.address, port_from_properties(&instance));
    }
    if !state.processes.locked().contains_key(&id) {
        return Err("Player counts are only available for servers started by the app.".into());
    }
    query_server_ping(port_from_properties(&instance))
}

fn read_player_file(path: PathBuf, source: &str) -> Vec<PlayerEntry> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    players_from_json(&text, source)
}

fn players_from_json(text: &str, source: &str) -> Vec<PlayerEntry> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let object = item.as_object()?;
            let name = object.get("name").or_else(|| object.get("Name"))?.as_str()?.to_string();
            let uuid = object.get("uuid").or_else(|| object.get("UUID")).and_then(|value| value.as_str()).unwrap_or("—").to_string();
            Some(PlayerEntry {
                name,
                uuid,
                whitelisted: source == "whitelist",
                operator: source == "ops",
                banned: source == "banned",
                source: source.into(),
            })
        })
        .collect()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_lists_dir(instance: &ServerInstance) -> PathBuf {
    let folder = Path::new(&instance.path);
    if addons::pumpkin::is_pumpkin(&instance.core) {
        addons::pumpkin::player_lists_dir(folder)
    } else {
        folder.to_path_buf()
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_players(app: AppHandle, id: String) -> Result<Vec<PlayerEntry>, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if is_far(&instance) {
            let base = if addons::pumpkin::is_pumpkin(&instance.core) { "data/" } else { "" };
            let mut by_uuid: HashMap<String, PlayerEntry> = HashMap::new();
            for (file, source) in
                [("usercache.json", "known"), ("whitelist.json", "whitelist"), ("ops.json", "ops"), ("banned-players.json", "banned")]
            {
                let text = far_read(&app, &instance, &format!("{base}{file}")).await.unwrap_or_default();
                for player in players_from_json(&text, source) {
                    let entry = by_uuid.entry(player.uuid.clone()).or_insert(player.clone());
                    entry.whitelisted |= player.whitelisted;
                    entry.operator |= player.operator;
                    entry.banned |= player.banned;
                    if entry.name.is_empty() {
                        entry.name = player.name;
                    }
                }
            }
            let mut players: Vec<_> = by_uuid.into_values().collect();
            players.sort_by_key(|one| one.name.to_lowercase());
            return Ok(players);
        }
    }
    let instance = instance_by_id(&app, &id)?;
    let folder = player_lists_dir(&instance);
    let folder = folder.as_path();
    let mut by_uuid: HashMap<String, PlayerEntry> = HashMap::new();
    for (file, source) in
        [("usercache.json", "known"), ("whitelist.json", "whitelist"), ("ops.json", "ops"), ("banned-players.json", "banned")]
    {
        for player in read_player_file(folder.join(file), source) {
            let entry = by_uuid.entry(player.uuid.clone()).or_insert(player.clone());
            entry.whitelisted |= player.whitelisted;
            entry.operator |= player.operator;
            entry.banned |= player.banned;
            if entry.name.is_empty() {
                entry.name = player.name;
            }
        }
    }
    let mut players: Vec<_> = by_uuid.into_values().collect();
    players.sort_by_key(|a| a.name.to_lowercase());
    Ok(players)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_player_activity(app: AppHandle, id: String) -> Result<Vec<PlayerActivityEntry>, String> {
    let instance = instance_by_id(&app, &id)?;
    let (text, last_seen_at) = if is_far(&instance) {
        let seen =
            far_log_files(&app, &instance).await.into_iter().find(|one| one.name == "latest.log").map(|one| one.modified_at).unwrap_or(0);
        (far_read_log(&app, &instance, "latest.log", 20_000).await.unwrap_or_default(), seen)
    } else {
        let log = Path::new(&instance.path).join("logs").join("latest.log");
        let seen = fs::metadata(&log)
            .ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|time| time.as_secs())
            .unwrap_or(0);
        (fs::read_to_string(log).unwrap_or_default(), seen)
    };
    let mut sessions: HashMap<String, u32> = HashMap::new();
    {
        for line in text.lines() {
            let Some(prefix) = line.split(" joined the game").next() else {
                continue;
            };
            if !line.contains(" joined the game") {
                continue;
            }
            let name = prefix.rsplit("]: ").next().unwrap_or_default().trim();
            if !name.is_empty() && !name.contains(' ') {
                *sessions.entry(name.into()).or_default() += 1;
            }
        }
    }
    let mut activity =
        sessions.into_iter().map(|(name, sessions)| PlayerActivityEntry { name, sessions, last_seen_at }).collect::<Vec<_>>();
    activity.sort_by(|left, right| right.sessions.cmp(&left.sessions).then_with(|| left.name.cmp(&right.name)));
    Ok(activity)
}

fn update_player_list(
    folder: &Path,
    file_name: &str,
    name: &str,
    uuid: &str,
    action: &str,
    ban: &server::conduct::Ban,
) -> Result<bool, String> {
    if uuid == "—" || uuid.trim().is_empty() {
        return Err("This player's UUID was not found, so offline permissions cannot be changed.".into());
    }
    let path = folder.join(file_name);
    let before = fs::read_to_string(&path).unwrap_or_default();
    let (text, added) = player_list_edit(&before, name, uuid, action, ban)?;
    fs::write(path, text).map_err(|error| error.to_string())?;
    Ok(added)
}

async fn toggle_player_access_remote(
    app: &AppHandle,
    state: &AppState,
    instance: &ServerInstance,
    input: &PlayerAccessInput,
) -> Result<PlayerAccessResult, String> {
    let name = input.name.trim();
    let running = if instance.panel_host.is_empty() {
        state.remote_running.locked().contains_key(&input.id)
    } else {
        state.panel_live.locked().get(&input.id).is_some_and(|one| one.stats.state == "running")
    };
    let send = async |line: String, what: &str| -> Result<(), String> {
        let line = server::launch::console_line(&line)?;
        if !instance.panel_host.is_empty() {
            let (api, target) = panel_of(app, instance)?;
            api.command(&target, &line).await?;
        } else {
            remote::send_line(app, &instance.remote_host, &input.id, &line, session_of(state, &input.id)).await?;
        }
        record_audit(app, &input.id, "Player", what, &line);
        Ok(())
    };
    if input.action == "kick" {
        if name.is_empty() {
            return Err("A player name is required to kick.".into());
        }
        if !running {
            return Err("Players can only be kicked while the server is running.".into());
        }
        send(format!("kick {name}"), "Kick (SSH)").await?;
        return Ok(PlayerAccessResult { via_console: true, added: false, failed: Vec::new() });
    }
    let (file_name, add_command, remove_command) = match input.action.as_str() {
        "whitelist" => ("whitelist.json", "whitelist add", "whitelist remove"),
        "operator" => ("ops.json", "op", "deop"),
        "ban" => ("banned-players.json", "ban", "pardon"),
        _ => return Err("Unsupported player permission action.".into()),
    };
    let relative = if addons::pumpkin::is_pumpkin(&instance.core) { format!("data/{file_name}") } else { file_name.to_string() };
    let text = far_read(app, instance, &relative).await.unwrap_or_default();
    let entries = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let present = entries.iter().any(|entry| {
        let uuid = entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str());
        (!input.uuid.trim().is_empty() && uuid == Some(input.uuid.as_str()))
            || (input.uuid.trim().is_empty()
                && !name.is_empty()
                && entry.get("name").and_then(|value| value.as_str()).is_some_and(|found| found.eq_ignore_ascii_case(name)))
    });
    if input.want == Some(present) {
        return Ok(PlayerAccessResult { via_console: running, added: present, failed: Vec::new() });
    }
    if running {
        if name.is_empty() {
            return Err("A player name is required while the server is running.".into());
        }
        let verb = if present { remove_command } else { add_command };
        let why = if verb == "ban" { server::conduct::reason_after(&input.reason) } else { String::new() };
        send(format!("{verb} {name}{why}"), "Change permissions (SSH)").await?;
        return Ok(PlayerAccessResult { via_console: true, added: !present, failed: Vec::new() });
    }
    let mut uuid = input.uuid.clone();
    if uuid.trim().is_empty() || uuid == "—" {
        if name.is_empty() {
            return Err("A player name is required.".into());
        }
        let cache = mojang_cache_dir(app)?;
        let looked = off_runtime(|| server::mojang::lookup_by_name(&cache, name))
            .map_err(|error| format!("No UUID found for {name}. Make sure it is a real account name. ({error})"))?;
        uuid = looked.uuid;
    }
    let (next, added) = player_list_edit(&text, name, &uuid, &input.action, &server::conduct::Ban::of(input))?;
    far_write(app, instance, &relative, &next).await?;
    record_audit(app, &input.id, "Player", "Change permissions (SSH)", &format!("{file_name} — {name}"));
    Ok(PlayerAccessResult { via_console: false, added, failed: Vec::new() })
}

fn player_list_edit(before: &str, name: &str, uuid: &str, action: &str, ban: &server::conduct::Ban) -> Result<(String, bool), String> {
    let mut entries =
        serde_json::from_str::<serde_json::Value>(before).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
    let position =
        entries.iter().position(|entry| entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str()) == Some(uuid));
    if let Some(index) = position {
        entries.remove(index);
    } else {
        let entry = match action {
            "operator" => {
                serde_json::json!({ "uuid": uuid, "name": name, "level": 4, "bypassesPlayerLimit": false })
            }
            "ban" => {
                let reason = if ban.reason.is_empty() { "Banned by Monolab" } else { &ban.reason };
                let created = server::conduct::list_time(unix_now());
                serde_json::json!({ "uuid": uuid, "name": name, "created": created, "source": "Monolab", "expires": server::conduct::until_text(ban.until), "reason": reason })
            }
            _ => serde_json::json!({ "uuid": uuid, "name": name }),
        };
        entries.push(entry);
    }
    let text = serde_json::to_string_pretty(&entries).map_err(|error| error.to_string())?;
    Ok((format!("{text}\n"), position.is_none()))
}

fn player_named_in_list(folder: &Path, file_name: &str, name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    fs::read_to_string(folder.join(file_name))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .any(|entry| entry.get("name").and_then(|value| value.as_str()).is_some_and(|found| found.eq_ignore_ascii_case(name)))
}

fn player_in_list(folder: &Path, file_name: &str, uuid: &str) -> bool {
    fs::read_to_string(folder.join(file_name))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .any(|entry| entry.get("uuid").or_else(|| entry.get("UUID")).and_then(|value| value.as_str()) == Some(uuid))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn toggle_player_access(
    app: AppHandle,
    state: State<'_, AppState>,
    input: PlayerAccessInput,
) -> Result<PlayerAccessResult, String> {
    let mut result = toggle_one(&app, &state, &input).await?;
    if input.action == "ban" {
        server::conduct::note_ban(&app, &input, result.added);
    }
    let Some(file_name) = server::shared_lists::file_of(&input.action) else { return Ok(result) };
    let lists = server::shared_lists::load(&app);
    let group = lists.group(&input.action);
    if !group.contains(&input.id) {
        return Ok(result);
    }
    let name = input.name.trim();
    for other in group.iter().filter(|one| **one != input.id) {
        let Ok(target) = instance_by_id(&app, other) else { continue };
        let text = if is_far(&target) {
            let relative = if addons::pumpkin::is_pumpkin(&target.core) { format!("data/{file_name}") } else { file_name.to_string() };
            far_read(&app, &target, &relative).await.unwrap_or_default()
        } else {
            fs::read_to_string(player_lists_dir(&target).join(file_name)).unwrap_or_default()
        };
        if server::shared_lists::has_player(&text, name, &input.uuid) == result.added {
            continue;
        }
        let one = PlayerAccessInput { id: other.clone(), ..input.clone() };
        match toggle_one(&app, &state, &one).await {
            Ok(done) if input.action == "ban" => server::conduct::note_ban(&app, &one, done.added),
            Ok(_) => {}
            Err(_) => result.failed.push(target.name.clone()),
        }
    }
    Ok(result)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn shared_lists(app: AppHandle) -> server::shared_lists::SharedLists {
    server::shared_lists::load(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_shared_list(app: AppHandle, kind: String, ids: Vec<String>) -> Result<server::shared_lists::SharedLists, String> {
    server::shared_lists::set(&app, &kind, ids)
}

async fn toggle_one(app: &AppHandle, state: &AppState, input: &PlayerAccessInput) -> Result<PlayerAccessResult, String> {
    let app = app.clone();
    let instance = instance_by_id(&app, &input.id)?;
    if is_far(&instance) {
        return toggle_player_access_remote(&app, state, &instance, input).await;
    }
    let folder = player_lists_dir(&instance);
    let folder = folder.as_path();
    let name = input.name.trim();

    if input.action == "kick" {
        if name.is_empty() {
            return Err("A player name is required to kick.".into());
        }
        if !send_process_command(state, &input.id, &format!("kick {name}"))? {
            return Err("Players can only be kicked while the server is running.".into());
        }
        record_audit(&app, &input.id, "Player", "Export", name);
        return Ok(PlayerAccessResult { via_console: true, added: false, failed: Vec::new() });
    }

    let (file_name, add_command, remove_command) = match input.action.as_str() {
        "whitelist" => ("whitelist.json", "whitelist add", "whitelist remove"),
        "operator" => ("ops.json", "op", "deop"),
        "ban" => ("banned-players.json", "ban", "pardon"),
        _ => return Err("Unsupported player permission action.".into()),
    };
    let present =
        player_in_list(folder, file_name, &input.uuid) || (input.uuid.trim().is_empty() && player_named_in_list(folder, file_name, name));
    let running = state.processes.locked().contains_key(&input.id);

    if input.want == Some(present) {
        return Ok(PlayerAccessResult { via_console: running, added: present, failed: Vec::new() });
    }
    if running {
        if name.is_empty() {
            return Err("A player name is required while the server is running.".into());
        }
        let verb = if present { remove_command } else { add_command };
        let why = if verb == "ban" { server::conduct::reason_after(&input.reason) } else { String::new() };
        if !send_process_command(state, &input.id, &format!("{verb} {name}{why}"))? {
            return Err("Could not send the command to the server console.".into());
        }
        record_audit(&app, &input.id, "Player", "Role change", &format!("{verb} {name}"));
        return Ok(PlayerAccessResult { via_console: true, added: !present, failed: Vec::new() });
    }

    let mut uuid = input.uuid.clone();
    if uuid.trim().is_empty() || uuid == "—" {
        if name.is_empty() {
            return Err("A player name is required.".into());
        }
        let cache = mojang_cache_dir(&app)?;
        let looked = off_runtime(|| server::mojang::lookup_by_name(&cache, name))
            .map_err(|error| format!("No UUID found for {name}. Make sure it is a real account name. ({error})"))?;
        uuid = looked.uuid;
    }
    let added = update_player_list(folder, file_name, name, &uuid, &input.action, &server::conduct::Ban::of(input))?;
    record_audit(&app, &input.id, "Player", "Role change", &format!("{file_name} · {}", if added { "Add" } else { "Remove" }));
    Ok(PlayerAccessResult { via_console: false, added, failed: Vec::new() })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn upgrade_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpgradeInput,
) -> Result<UpgradeHistoryEntry, String> {
    if let Some(instance) = remote_instance(&app, &input.id)? {
        ensure_remote_stopped(&app, &state, &instance).await?;
        return upgrade_remote(&app, instance, &input).await;
    }
    let _hold = app::locks::hold_server(&input.id)?;
    ensure_stopped(&state, &input.id)?;
    let target = input.target_version.trim();
    if target.is_empty() {
        return Err("Choose the Minecraft version to upgrade to.".into());
    }
    let instance = instance_by_id(&app, &input.id)?;
    if matches!(instance.core.as_str(), "Forge" | "NeoForge") {
        return Err("Forge and NeoForge use an installer layout that automatic upgrades don't support yet. Back up, create a new server and move your settings over.".into());
    }
    let core = core_after(&instance.core, input.target_core.as_deref())?;
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    let current = instance
        .server_jar
        .as_ref()
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .or_else(|| find_jar(&root))
        .ok_or("The server jar to replace was not found.")?
        .canonicalize()
        .map(plain_path)
        .map_err(|error| error.to_string())?;
    if !current.starts_with(&root) {
        return Err("A jar outside the server folder cannot be upgraded automatically.".into());
    }
    if !input.skip_backup {
        backups::create(&root, "Before upgrade", &backup_folder(&app, &instance)?, false)?;
    }
    let stamp = unix_now();
    let stash = upgrade_dir(&app, &instance.id)?;
    let staging = stash.join(format!("upgrade-{stamp}"));
    fs::create_dir_all(&staging).map_err(|error| format!("Could not create the upgrade staging folder: {error}"))?;
    let wanted = input.target_build.as_deref().map(str::trim).filter(|one| !one.is_empty());
    let downloaded = match download_server_jar(&app, &core, target, wanted, &staging, "") {
        Ok(Some(path)) => path,
        Ok(None) => {
            let _ = fs::remove_dir_all(&staging);
            return Err("Automatic upgrades are not supported for this core yet.".into());
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };
    let current_name = current.file_name().and_then(|name| name.to_str()).ok_or("The current jar file name is malformed.")?.to_string();
    let previous = stash.join(format!("previous-{stamp}-{current_name}"));
    move_file(&current, &previous).map_err(|error| format!("Could not keep the existing jar: {error}"))?;
    let destination = root.join(core_file_name(&core));
    if let Err(error) = move_file(&downloaded, &destination) {
        let _ = move_file(&previous, &current);
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("Could not swap in the new jar, so the old one was restored: {error}"));
    }
    let _ = fs::remove_dir_all(&staging);
    let switched = core != instance.core;
    let entry = UpgradeHistoryEntry {
        server_id: instance.id.clone(),
        from_version: instance.version.clone(),
        to_version: target.into(),
        previous_jar: previous.to_string_lossy().to_string(),
        created_at: stamp,
        from_core: switched.then(|| instance.core.clone()),
        to_core: switched.then(|| core.clone()),
    };
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let saved = instances.iter_mut().find(|saved| saved.id == instance.id).ok_or("Server not found.")?;
    saved.version = target.into();
    saved.core = core.clone();
    saved.core_build = wanted.unwrap_or("").to_string();
    saved.server_jar = Some(destination.to_string_lossy().to_string());
    save_instances(&app, &instances)?;
    let mut history = read_upgrade_history(&app);
    history.push(entry.clone());
    write_upgrade_history(&app, history);
    record_audit(&app, &entry.server_id, "Upgrade", "Server upgrade", &format!("{} → {}", entry.from_version, entry.to_version));
    Ok(entry)
}

async fn upgrade_remote(app: &AppHandle, instance: ServerInstance, input: &UpgradeInput) -> Result<UpgradeHistoryEntry, String> {
    let target = input.target_version.trim();
    if target.is_empty() {
        return Err("Choose the Minecraft version to upgrade to.".into());
    }
    if matches!(instance.core.as_str(), "Forge" | "NeoForge") {
        return Err("Forge and NeoForge use an installer layout that automatic upgrades don't support yet. Back up, create a new server and move your settings over.".into());
    }
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return Err("Automatic upgrades aren't supported yet for Pumpkin on SSH servers.".into());
    }
    let core = core_after(&instance.core, input.target_core.as_deref())?;
    let jar = instance
        .server_jar
        .as_deref()
        .map(str::trim)
        .filter(|one| !one.is_empty())
        .ok_or("The server jar to replace was not found.")?
        .to_string();
    if !input.skip_backup {
        tell_job(app, "upgrade", &instance.name, "taring", 0, 0);
        remote::make_backup(app, &instance.remote_host, &instance.path, "before-upgrade", &[]).await?;
    }
    let stamp = unix_now();
    let stash = upgrade_dir(app, &instance.id)?;
    let staging = stash.join(format!("upgrade-{stamp}"));
    fs::create_dir_all(&staging).map_err(|error| format!("Could not create the upgrade staging folder: {error}"))?;
    let wanted = input.target_build.as_deref().map(str::trim).filter(|one| !one.is_empty());
    tell_job(app, "upgrade", &instance.name, "fetching", 0, 0);
    let downloaded = download_server_jar(app, &core, target, wanted, &staging, "");
    let bytes = match downloaded {
        Ok(Some(path)) => fs::read(&path).map_err(|error| error.to_string()),
        Ok(None) => Err("Automatic upgrades are not supported for this core yet.".into()),
        Err(error) => Err(error),
    };
    let _ = fs::remove_dir_all(&staging);
    let bytes = match bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            tell_job(app, "upgrade", &instance.name, "done", 0, 0);
            return Err(error);
        }
    };
    tell_job(app, "upgrade", &instance.name, "swapping", 0, 0);
    let previous = remote::swap_core(app, &instance.remote_host, &instance.path, &jar, &bytes, stamp).await;
    tell_job(app, "upgrade", &instance.name, "done", 0, 0);
    let previous = previous?;
    let switched = core != instance.core;
    let entry = UpgradeHistoryEntry {
        server_id: instance.id.clone(),
        from_version: instance.version.clone(),
        to_version: target.into(),
        previous_jar: previous,
        created_at: stamp,
        from_core: switched.then(|| instance.core.clone()),
        to_core: switched.then(|| core.clone()),
    };
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(app)?;
        let saved = instances.iter_mut().find(|saved| saved.id == instance.id).ok_or("Server not found.")?;
        saved.version = target.into();
        saved.core = core.clone();
        saved.core_build = wanted.unwrap_or("").to_string();
        save_instances(app, &instances)?;
    }
    let mut history = read_upgrade_history(app);
    history.push(entry.clone());
    write_upgrade_history(app, history);
    record_audit(app, &entry.server_id, "Upgrade", "Upgrade server (SSH)", &format!("{} → {}", entry.from_version, entry.to_version));
    Ok(entry)
}

async fn rollback_remote(app: &AppHandle, instance: ServerInstance) -> Result<UpgradeHistoryEntry, String> {
    let entry = list_upgrade_history(app.clone(), instance.id.clone()).into_iter().next().ok_or("No upgrade to roll back.")?;
    let jar = instance.server_jar.as_deref().map(str::trim).filter(|one| !one.is_empty()).ok_or("Server jar file not found.")?.to_string();
    remote::restore_core(app, &instance.remote_host, &instance.path, &jar, &entry.previous_jar, unix_now()).await?;
    {
        let _store = lock_instance_store();
        let mut instances = load_instances(app)?;
        let saved = instances.iter_mut().find(|saved| saved.id == instance.id).ok_or("Server not found.")?;
        saved.version = entry.from_version.clone();
        if let Some(core) = &entry.from_core {
            saved.core = core.clone();
        }
        saved.core_build = String::new();
        save_instances(app, &instances)?;
    }
    record_audit(app, &instance.id, "Upgrade", "Revert upgrade (SSH)", &format!("Rolled back to version {}", entry.from_version));
    Ok(entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_upgrade_history(app: AppHandle, id: String) -> Vec<UpgradeHistoryEntry> {
    let mut history = read_upgrade_history(&app).into_iter().filter(|entry| entry.server_id == id).collect::<Vec<_>>();
    history.sort_by_key(|a| std::cmp::Reverse(a.created_at));
    history
}

fn core_file_name(core: &str) -> &'static str {
    if addons::pumpkin::is_pumpkin(core) {
        server::cores::PUMPKIN_EXE
    } else {
        "server.jar"
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn rollback_last_upgrade(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<UpgradeHistoryEntry, String> {
    if let Some(instance) = remote_instance(&app, &id)? {
        ensure_remote_stopped(&app, &state, &instance).await?;
        return rollback_remote(&app, instance).await;
    }
    ensure_stopped(&state, &id)?;
    let entry = list_upgrade_history(app.clone(), id.clone()).into_iter().next().ok_or("No upgrade to roll back.")?;
    let instance = instance_by_id(&app, &id)?;
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| error.to_string())?;
    let previous = PathBuf::from(&entry.previous_jar).canonicalize().map(plain_path).map_err(|_| "The previous jar was not found.")?;
    let stash = upgrade_dir(&app, &id)?;
    let stash_real = stash.canonicalize().map(plain_path).unwrap_or(stash);
    if !previous.starts_with(&root) && !previous.starts_with(&stash_real) {
        return Err("The previous jar path is malformed.".into());
    }
    let file_name = core_file_name(&instance.core);
    let current = root.join(file_name);
    let preserved = stash_real.join(format!("rollback-{}-{file_name}", unix_now()));
    if current.is_file() {
        move_file(&current, &preserved).map_err(|error| format!("Could not keep the current jar: {error}"))?;
    }
    if let Err(error) = move_file(&previous, &current) {
        if preserved.is_file() {
            let _ = move_file(&preserved, &current);
        }
        return Err(format!("Could not restore the previous jar: {error}"));
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(&app)?;
    let saved = instances.iter_mut().find(|saved| saved.id == id).ok_or("Server not found.")?;
    saved.version = entry.from_version.clone();
    if let Some(core) = &entry.from_core {
        saved.core = core.clone();
    }
    saved.server_jar = Some(current.to_string_lossy().to_string());
    save_instances(&app, &instances)?;
    record_audit(&app, &id, "Upgrade", "Upgrade rolled back", &format!("Rolled back to version {}", entry.from_version));
    Ok(entry)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_automation_history(id: String) -> Result<Vec<AutomationHistoryEntry>, String> {
    app::db::with(|db| db.automation(&id))
}

fn record_far_sample(state: &AppState, id: &str, cpu: f32, memory: u64) {
    let tps = state.tps.locked().get(id).and_then(|snapshot| snapshot.tps);
    record_resource_sample(state, id, cpu, memory, tps);
}

fn record_resource_sample(state: &AppState, id: &str, cpu: f32, memory: u64, tps: Option<f32>) {
    let heap = state.tps.locked().get(id).and_then(|snapshot| snapshot.heap_mib);
    let memory = heap.or_else(|| no_addon(id).then_some(memory));
    let mut history = state.resource_history.locked();
    let samples = history.entry(id.to_string()).or_default();
    samples.push_back(ResourceSample { at: unix_now(), cpu_percent: cpu, memory_mib: memory, tps });
    while samples.len() > 600 {
        samples.pop_front();
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_resource_history(state: State<'_, AppState>, id: String) -> Vec<ResourceSample> {
    state.resource_history.locked().get(&id).map(|samples| samples.iter().copied().collect()).unwrap_or_default()
}

fn instance_rcon(instance: &ServerInstance) -> Option<(u16, String)> {
    if addons::pumpkin::is_pumpkin(&instance.core) {
        return addons::pumpkin::rcon(Path::new(&instance.path));
    }
    let properties = fs::read_to_string(Path::new(&instance.path).join("server.properties")).ok()?;
    server::rcon::rcon_settings(&properties)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn send_rcon_command(app: AppHandle, id: String, command: String) -> Result<String, String> {
    only_local(&app, &id, "RCON command")?;
    let command = command.trim();
    if command.is_empty() || command.len() > 500 || command.contains(['\r', '\n']) {
        return Err("Commands must be a single line of up to 500 characters.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let (port, password) =
        instance_rcon(&instance).ok_or("RCON is disabled on this server. Set enable-rcon=true in server.properties and restart.")?;
    let mut client = server::rcon::RconClient::connect("127.0.0.1", port, &password)?;
    let output = client.command(command)?;
    record_audit(&app, &id, "Console", "RCON command", "Command contents are not stored in the audit log for security.");
    Ok(output)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_log(
    app: AppHandle,
    id: String,
    day: String,
    player: String,
    world: String,
) -> Result<server::block_log::BlockLogPage, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(server::block_log::BlockLogPage::default());
    }
    let mut want = server::history::Want::new(false, &day);
    want.player = player.trim().to_string();
    want.world = world.trim().to_string();
    want.limit = server::block_log::MOST;
    Ok(server::block_log::page(&read_history(&app, &instance, &want).await?))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_film(
    app: AppHandle,
    id: String,
    world: String,
    area: [i32; 6],
    days: Vec<String>,
) -> Result<server::block_log::BlockLogPage, String> {
    const MOST_CHANGES: usize = 40_000;
    let instance = instance_by_id(&app, &id)?;
    let mut out = server::block_log::BlockLogPage::default();
    if !block_log_supported(&instance) {
        return Ok(out);
    }
    for day in days.iter().take(32) {
        let left = MOST_CHANGES - out.changes.len();
        if left == 0 {
            out.more = true;
            break;
        }
        let mut want = server::history::Want::new(false, day);
        want.world = world.trim().to_string();
        want.area = Some(area);
        want.limit = left;
        let found = read_history(&app, &instance, &want).await?;
        let (_, read, _) = found.day_names();
        if read != *day {
            continue;
        }
        let mut changes = found.blocks();
        out.more |= changes.len() > left;
        changes.truncate(left);
        out.changes.append(&mut changes);
        out.days.push(read);
    }
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn mining_report(app: AppHandle, id: String, days: u32) -> Result<server::mining::MiningReport, String> {
    use server::mining::{miners, MiningReport, MOST_DAYS, MOST_ROWS};
    let instance = instance_by_id(&app, &id)?;
    let mut out = MiningReport::default();
    if !block_log_supported(&instance) {
        return Ok(out);
    }
    let mut want = server::history::Want::new(false, "");
    want.limit = 1;
    let (all, _, _) = read_history(&app, &instance, &want).await?.day_names();
    let mut changes = Vec::new();
    for day in all.into_iter().take((days as usize).clamp(1, MOST_DAYS)) {
        let mut want = server::history::Want::new(false, &day);
        want.limit = MOST_ROWS;
        let mut found = read_history(&app, &instance, &want).await?.blocks();
        out.more |= found.len() > MOST_ROWS;
        changes.append(&mut found);
        out.days.push(day);
    }
    out.miners = off_runtime(|| miners(changes));
    Ok(out)
}

pub(crate) async fn read_history(
    app: &AppHandle,
    instance: &ServerInstance,
    want: &server::history::Want,
) -> Result<server::history::Found, String> {
    let folder = remote_addon_data_dir(instance);
    let kept = format!("{folder}/{}", server::history::FILE);
    if !is_far(instance) {
        let path = Path::new(&instance.path).join(&kept);
        return off_runtime(|| server::history::read(&path, want));
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    server_write_text(app, instance, &format!("{folder}/history/ask-{nonce}.json"), &serde_json::to_string(want).unwrap_or_default())
        .await?;
    let answer = format!("{folder}/history/answer-{nonce}.json");
    for _ in 0..16 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if let Ok(bytes) = far_read_bytes(app, instance, &answer, HISTORY_LIMIT).await {
            if let Ok(found) = serde_json::from_slice(&bytes) {
                return Ok(found);
            }
        }
    }
    let bytes = match far_read_bytes(app, instance, &kept, HISTORY_LIMIT).await {
        Ok(bytes) => bytes,
        Err(error) if remote::is_missing(&error) => return Ok(server::history::Found::default()),
        Err(error) => return Err(error),
    };
    let copy = std::env::temp_dir().join(format!("monolab-history-{nonce}.db"));
    let found = off_runtime(|| {
        fs::write(&copy, bytes).map_err(|error| format!("Could not read the block log: {error}"))?;
        server::history::read(&copy, want)
    });
    for end in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{end}", copy.display()));
    }
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn item_log(app: AppHandle, id: String, day: String, player: String) -> Result<server::block_log::ItemLogPage, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(server::block_log::ItemLogPage::default());
    }
    let mut want = server::history::Want::new(true, &day);
    want.player = player.trim().to_string();
    want.limit = server::block_log::MOST;
    Ok(server::block_log::item_page(&read_history(&app, &instance, &want).await?))
}

async fn ask_rollback(app: &AppHandle, instance: &ServerInstance, request: impl FnOnce(u64) -> serde_json::Value) -> Result<u64, String> {
    if !block_log_supported(instance) {
        return Err("Rolling back blocks needs a Paper, Purpur, Leaf, Folia, Fabric or NeoForge server.".into());
    }
    if !is_far(instance) && !is_running(&app.state::<AppState>(), &instance.id) {
        return Err("Start the server first. Blocks are put back while it runs.".into());
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let path = format!("{}/rollback/ask.json", remote_addon_data_dir(instance));
    server_write_text(app, instance, &path, &request(nonce).to_string()).await?;
    Ok(nonce)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn start_block_rollback(
    app: AppHandle,
    id: String,
    ask: server::block_log::RollbackAsk,
    preview: bool,
) -> Result<u64, String> {
    ask.checked()?;
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| ask.request(nonce, if preview { "preview" } else { "apply" }, "Monolab")).await?;
    if !preview {
        let who = if ask.player.is_empty() { "everyone" } else { &ask.player };
        record_audit(&app, &id, "World", "Block rollback", &format!("{} · {who}", ask.world));
    }
    Ok(nonce)
}

fn record_edit(app: &AppHandle, id: &str, ask: &server::block_log::BlockEditAsk, who: &str) {
    let blocks: std::collections::BTreeSet<&str> = ask.edits.iter().map(|one| one.block.split('[').next().unwrap_or_default()).collect();
    let names: Vec<&str> = blocks.into_iter().take(5).collect();
    let [x, y, z, ..] = ask.edits[0].area;
    record_audit(app, id, "World", "Blocks placed", &format!("{} · {} · {x} {y} {z} · {who}", ask.world, names.join(", ")));
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn start_block_edit(app: AppHandle, id: String, ask: server::block_log::BlockEditAsk) -> Result<u64, String> {
    ask.checked()?;
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| ask.request(nonce, "edit", "Monolab")).await?;
    record_edit(&app, &id, &ask, "Monolab");
    Ok(nonce)
}

pub(crate) async fn run_block_edit(
    app: &AppHandle,
    id: &str,
    ask: &server::block_log::BlockEditAsk,
    preview: bool,
) -> Result<server::block_log::RollbackResult, String> {
    const SILENT: std::time::Duration = std::time::Duration::from_secs(20);
    const LOST: std::time::Duration = std::time::Duration::from_secs(60);
    ask.checked()?;
    let instance = instance_by_id(app, id)?;
    let nonce = ask_rollback(app, &instance, |nonce| ask.request(nonce, if preview { "edit-preview" } else { "edit" }, "agent")).await?;
    if !preview {
        record_edit(app, id, ask, "agent");
    }
    let mut moved = std::time::Instant::now();
    let mut last = None;
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if let Ok(Some(state)) = block_rollback_state(app.clone(), id.to_string(), nonce).await {
            match state.step.as_str() {
                "done" => return Ok(state.result.unwrap_or_default()),
                "error" => return Err(state.error),
                _ => {}
            }
            if last != Some(state.done) {
                moved = std::time::Instant::now();
                last = Some(state.done);
            }
        }
        if last.is_none() && moved.elapsed() > SILENT {
            return Err("The add-on didn't answer. Update the Monolab add-on and restart the server.".into());
        }
        if moved.elapsed() > LOST {
            return Err("Placing the blocks stopped moving. Check the server console.".into());
        }
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn undo_block_rollback(app: AppHandle, id: String, job: String) -> Result<u64, String> {
    if job.is_empty() || !job.chars().all(|one| one.is_ascii_digit()) {
        return Err("That rollback isn't on the server anymore.".into());
    }
    let instance = instance_by_id(&app, &id)?;
    let nonce = ask_rollback(&app, &instance, |nonce| serde_json::json!({ "nonce": nonce, "action": "undo", "id": job })).await?;
    record_audit(&app, &id, "World", "Block rollback undone", &job);
    Ok(nonce)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_rollback_state(
    app: AppHandle,
    id: String,
    nonce: u64,
) -> Result<Option<server::block_log::RollbackState>, String> {
    let instance = instance_by_id(&app, &id)?;
    let path = format!("{}/rollback/state.json", remote_addon_data_dir(&instance));
    Ok(server_text(&app, &instance, &path).await?.and_then(|text| server::block_log::rollback_state(&text, nonce)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_rollbacks(app: AppHandle, id: String) -> Result<Vec<server::block_log::RollbackJob>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(Vec::new());
    }
    let path = format!("{}/rollback/jobs.json", remote_addon_data_dir(&instance));
    Ok(server_text(&app, &instance, &path).await?.map(|text| server::block_log::rollback_jobs(&text)).unwrap_or_default())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_moves(
    app: AppHandle,
    id: String,
    world: String,
    days: Vec<String>,
    window: server::block_log::MoveWindow,
) -> Result<Vec<server::block_log::PlayerMove>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !block_log_supported(&instance) {
        return Ok(Vec::new());
    }
    let folder = format!("{}/moves", remote_addon_data_dir(&instance));
    let mut out = Vec::new();
    for day in days.iter().take(4).filter_map(|one| server::block_log::is_day(&format!("{one}.jsonl"))) {
        let path = format!("{folder}/{day}.jsonl");
        let text = if is_far(&instance) {
            match far_read_bytes(&app, &instance, &path, 256 * 1024 * 1024).await {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => continue,
            }
        } else {
            let full = Path::new(&instance.path).join(&path);
            match off_runtime(move || fs::read_to_string(full).map_err(|error| error.to_string())) {
                Ok(text) => text,
                Err(_) => continue,
            }
        };
        server::block_log::moves_in(&text, world.trim(), window, &mut out);
    }
    out.sort_by_key(|one| one.at);
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn block_skins(app: AppHandle, id: String, names: Vec<String>) -> Result<world::textures::BlockSkins, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| skins_of(&app, &instance, &names))
}

fn skins_of(app: &AppHandle, instance: &ServerInstance, names: &[String]) -> Result<world::textures::BlockSkins, String> {
    let cache = mojang_cache_dir(app)?;
    let version = world::textures::art_version(app, &instance.version)?;
    let packs = world::mappacks::picked_packs(app, instance);
    world::textures::block_skins(app, &version, &packs, &world::modjars::mod_jars(app, instance), names, |key| {
        match key.split_once('.')? {
            ("skin", hash) => server::mojang::skin_by_hash(&cache, hash),
            (_, name) => server::mojang::skin_by_name(&cache, name).map(|found| found.0),
        }
    })
}

const TILE_EDGE: usize = 1;

pub(crate) async fn drawn_tile(app: AppHandle, id: &str, area: world::blockview::BlockArea, joined: bool) -> Result<Vec<u8>, String> {
    let instance = instance_by_id(&app, id)?;
    read_raw(&app, &instance, area, Vec::new(), move |app, instance, raw| {
        let world::blockview::Raw { view, cells, light, columns } = raw;
        let skins = skins_of(app, instance, &world::mesher::looks_wanted(&view.names)).unwrap_or_default();
        let ground = world::mesher::Ground {
            width: view.width as usize,
            height: view.height as usize,
            depth: view.depth as usize,
            edge: TILE_EDGE,
            names: &view.names,
            colors: &view.colors,
            tints: &view.tints,
            columns: &columns,
            cells: &cells,
            light: &light,
        };
        let drawn = world::mesher::build(&ground, &world::mesher::Looks { looks: &skins.looks, files: &skins.files, joined });
        let top = world::mesher::ground_of(&ground);
        let mut told = view.clone();
        if !columns.is_empty() {
            told.biomes = base64::engine::general_purpose::STANDARD.encode(&columns);
        }
        world::mesher::pack(told, &drawn, top, &cells, &light)
    })
    .await
}

#[derive(serde::Deserialize)]
struct Redraw {
    joined: bool,
    width: usize,
    height: usize,
    depth: usize,
    names: Vec<String>,
    colors: Vec<u32>,
    tints: Vec<u32>,
    biomes: String,
}

pub(crate) async fn redrawn_tile(app: AppHandle, id: &str, body: Vec<u8>) -> Result<Vec<u8>, String> {
    let instance = instance_by_id(&app, id)?;
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let broken = || "The map tile could not be read.".to_string();
            let long = body.first_chunk::<4>().map(|one| u32::from_le_bytes(*one) as usize).ok_or_else(broken)?;
            let ask: Redraw = serde_json::from_slice(body.get(4..4 + long).ok_or_else(broken)?).map_err(|_| broken())?;
            let size = ask.width.checked_mul(ask.depth).and_then(|one| one.checked_mul(ask.height)).ok_or_else(broken)?;
            let rest = &body[4 + long..];
            let cells: Vec<u16> =
                rest.get(..size * 2).ok_or_else(broken)?.as_chunks::<2>().0.iter().map(|one| u16::from_le_bytes(*one)).collect();
            let light = rest.get(size * 2..size * 3).unwrap_or_default();
            let columns = base64::engine::general_purpose::STANDARD.decode(&ask.biomes).unwrap_or_default();
            let skins = skins_of(&app, &instance, &world::mesher::looks_wanted(&ask.names))?;
            let ground = world::mesher::Ground {
                width: ask.width,
                height: ask.height,
                depth: ask.depth,
                edge: TILE_EDGE,
                names: &ask.names,
                colors: &ask.colors,
                tints: &ask.tints,
                columns: &columns,
                cells: &cells,
                light,
            };
            let drawn =
                world::mesher::build(&ground, &world::mesher::Looks { looks: &skins.looks, files: &skins.files, joined: ask.joined });
            Ok(world::mesher::pack((), &drawn, None, &[], &[]))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn armor_skins(app: AppHandle, id: String, keys: Vec<String>) -> Result<HashMap<String, String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let packs = world::mappacks::picked_packs(&app, &instance);
        world::textures::armor_skins(&app, &version, &packs, &world::modjars::mod_jars(&app, &instance), &keys)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_skins(app: AppHandle, id: String, names: Vec<String>) -> Result<Vec<server::mojang::PlayerSkin>, String> {
    let instance = instance_by_id(&app, &id)?;
    let cache = mojang_cache_dir(&app)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version).ok();
        let mut out = Vec::new();
        for name in names.iter().take(64) {
            if let Some((bytes, slim)) = server::mojang::skin_by_name(&cache, name) {
                out.push(server::mojang::PlayerSkin { name: name.clone(), skin: server::mojang::skin_url(&bytes), slim, real: true });
                continue;
            }
            let slim = name.bytes().fold(0u32, |sum, one| sum.wrapping_mul(31).wrapping_add(u32::from(one))) % 2 == 1;
            if let Some(skin) = version.as_deref().and_then(|version| world::textures::skin_file(&app, version, slim)) {
                out.push(server::mojang::PlayerSkin { name: name.clone(), skin, slim, real: false });
            }
        }
        Ok(out)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn mob_skins(app: AppHandle, id: String, kinds: Vec<String>) -> Result<HashMap<String, String>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        let wanted = world::mobs::wanted(&kinds);
        let paths: Vec<String> = wanted.iter().flat_map(|(_, paths)| paths.clone()).collect();
        if paths.is_empty() {
            return Ok(HashMap::new());
        }
        let files = world::mappacks::mob_files(&app, &instance, &version, &paths)?;
        Ok(wanted.into_iter().filter_map(|(key, paths)| Some((key, paths.iter().find_map(|path| files.get(path))?.clone()))).collect())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn mod_mobs(app: AppHandle, id: String, kinds: Vec<String>) -> Result<HashMap<String, world::modmobs::ModMob>, String> {
    let instance = instance_by_id(&app, &id)?;
    off_runtime(|| Ok(world::modmobs::mod_mobs(&world::modjars::mod_jars(&app, &instance), &kinds)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn watch_world(
    app: AppHandle,
    id: String,
    eyes: String,
    since: f64,
) -> Result<Option<server::events::WatchState>, String> {
    let instance = instance_by_id(&app, &id)?;
    if !is_far(&instance) {
        return remote::feed::watch(&app, &id, remote::feed::Place::Here(instance.path.into()), &eyes, since).await;
    }
    if instance.remote_host.is_empty() {
        return Ok(None);
    }
    let place = remote::feed::Place::There { host: &instance.remote_host, folder: &instance.path, data: remote_addon_data_dir(&instance) };
    remote::feed::watch(&app, &id, place, &eyes, since).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn block_box(
    app: AppHandle,
    id: String,
    area: world::blockview::BlockArea,
    extra: Vec<String>,
) -> Result<world::blockview::BlockBox, String> {
    let instance = instance_by_id(&app, &id)?;
    read_area(&app, &instance, area, extra).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn filled_gaps(app: AppHandle, id: String, world: String, gaps: Vec<(i32, i32, u32)>) -> Result<Vec<(i32, i32)>, String> {
    let instance = instance_by_id(&app, &id)?;
    let spots: Vec<(i32, i32)> = gaps.iter().map(|one| (one.0, one.1)).collect();
    let mut out = remote::feed::ground_ask(&id, &world, &spots).await;
    if !is_far(&instance) {
        let level = level_name_any(&app, &instance).await;
        let folders = world::blockview::region_candidates(&level, &world);
        let (folder, _) = world::keep::regions(&app, &instance, &folders).await;
        if !folder.is_empty() {
            let root = Path::new(&instance.path).join(folder);
            out.extend(off_runtime(move || saved_gaps(&root, &gaps)));
        }
    }
    Ok(out.into_iter().collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn changed_chunks(
    app: AppHandle,
    id: String,
    world: String,
    chunks: Vec<(i32, i32)>,
) -> Result<Option<Vec<(i32, i32)>>, String> {
    instance_by_id(&app, &id)?;
    Ok(remote::feed::ground_changed(&id, &world, &chunks).await)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn watch_sight(app: AppHandle, id: String, world: String, from: (i32, i32), to: (i32, i32)) -> Result<(), String> {
    instance_by_id(&app, &id)?;
    remote::feed::ground_sight(&id, &world, from, to);
    Ok(())
}

fn saved_gaps(root: &Path, gaps: &[(i32, i32, u32)]) -> Vec<(i32, i32)> {
    use std::io::Read;
    let mut heads: HashMap<(i32, i32), Option<Vec<u8>>> = HashMap::new();
    let mut out = Vec::new();
    for (cx, cz, was) in gaps {
        let (rx, rz) = (cx >> 5, cz >> 5);
        let head = heads.entry((rx, rz)).or_insert_with(|| {
            let mut head = vec![0u8; 8192];
            fs::File::open(root.join(format!("r.{rx}.{rz}.mca"))).ok()?.read_exact(&mut head).ok()?;
            Some(head)
        });
        if head.as_ref().is_some_and(|head| world::blockview::saved_at(head, *cx, *cz) != *was) {
            out.push((*cx, *cz));
        }
    }
    out
}

pub(crate) async fn read_area(
    app: &AppHandle,
    instance: &ServerInstance,
    area: world::blockview::BlockArea,
    extra: Vec<String>,
) -> Result<world::blockview::BlockBox, String> {
    read_with(app, instance, area, move |_, _, reader, palette| reader.finish(palette, &extra)).await
}

async fn read_raw(
    app: &AppHandle,
    instance: &ServerInstance,
    area: world::blockview::BlockArea,
    extra: Vec<String>,
    then: impl FnOnce(&AppHandle, &ServerInstance, world::blockview::Raw) -> Vec<u8> + Send + 'static,
) -> Result<Vec<u8>, String> {
    read_with(app, instance, area, move |app, instance, reader, palette| then(app, instance, reader.raw(palette, &extra))).await
}

async fn read_with<T: Send + 'static>(
    app: &AppHandle,
    instance: &ServerInstance,
    area: world::blockview::BlockArea,
    then: impl FnOnce(&AppHandle, &ServerInstance, world::blockview::Reader, &world::worldmap::Palette) -> T + Send + 'static,
) -> Result<T, String> {
    let bounds = world::blockview::Bounds::fit(area.x0, area.y0, area.z0, area.x1, area.y1, area.z1);
    let regions = area_regions(app, instance, bounds, &area.world, &area.past).await?;
    let (app, instance) = (app.clone(), instance.clone());
    let palettes = app.state::<AppState>().map_palettes.clone();
    let live = if area.past.is_empty() { remote::feed::ground_held(&instance.id, &area.world) } else { HashMap::new() };
    tauri::async_runtime::spawn_blocking(move || {
        off_runtime(move || {
            let (palette, _) = world::tiles::instance_palette(&app, &instance, &palettes);
            let (palette, _) = world::mappacks::packed_palette(&app, &instance, palette, &world::modjars::mod_jars(&app, &instance));
            then(&app, &instance, world::blockview::read_live_box(bounds, &regions, area.deep, &live).packed(area.packed), &palette)
        })
    })
    .await
    .map_err(|error| error.to_string())
}

pub(crate) async fn area_regions(
    app: &AppHandle,
    instance: &ServerInstance,
    bounds: world::blockview::Bounds,
    world: &str,
    past: &str,
) -> Result<Vec<world::blockview::RegionBytes>, String> {
    let level = level_name_any(app, instance).await;
    let folders = world::blockview::region_candidates(&level, world);
    if folders.is_empty() {
        return Err("This world name can't be read.".into());
    }
    let past = world::past::find(app, instance, world, past).await?;
    let mut regions: Vec<world::blockview::RegionBytes> = Vec::new();
    let (folder, stamps) = world::keep::regions(app, instance, &folders).await;
    for (rx, rz) in bounds.regions() {
        let mut found = None;
        if let Some(past) = &past {
            found = past.region(app, instance, rx, rz).await?;
        } else if folder.is_empty() {
            for folder in &folders {
                found = world::keep::region_file(app, instance, folder, rx, rz, None).await?;
                if found.is_some() {
                    break;
                }
            }
        } else {
            let stamp = stamps.get(&(rx, rz)).copied();
            if stamp.is_some() || !is_far(instance) {
                found = world::keep::region_file(app, instance, &folder, rx, rz, stamp).await?;
            }
        }
        regions.push(((rx, rz), found));
    }
    Ok(regions)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_info(app: AppHandle, id: String, uuid: String, name: String) -> Result<server::player_info::PlayerInfo, String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = uuid.trim().to_ascii_lowercase();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    let name = name.trim().to_string();
    let name = if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') { name } else { String::new() };
    let mut info = if is_far(&instance) {
        far_player_info(&app, &instance, &uuid).await
    } else {
        let root = PathBuf::from(&instance.path);
        let level = level_name_of(&instance);
        let (uuid, name) = (uuid.clone(), name.clone());
        off_runtime(move || local_player_info(&root, &level, &uuid, &name))
    };
    let log = if is_far(&instance) {
        far_read_log(&app, &instance, "latest.log", 20_000).await.unwrap_or_default()
    } else {
        fs::read_to_string(Path::new(&instance.path).join("logs").join("latest.log")).unwrap_or_default()
    };
    let history_path = format!("{}/players/{uuid}.json", remote_addon_data_dir(&instance));
    info.history = if is_far(&instance) {
        far_read_bytes(&app, &instance, &history_path, 4 * 1024 * 1024)
            .await
            .ok()
            .and_then(|bytes| server::player_info::read_history(&String::from_utf8_lossy(&bytes)))
    } else {
        fs::read_to_string(Path::new(&instance.path).join(&history_path)).ok().and_then(|text| server::player_info::read_history(&text))
    };
    if !name.is_empty() {
        let (sessions, chats, commands) = server::player_info::read_log(&log, &name);
        info.sessions = sessions;
        info.chats = chats;
        info.commands = commands;
    }
    info.uuid = uuid;
    Ok(info)
}

fn local_player_info(root: &Path, level: &str, uuid: &str, name: &str) -> server::player_info::PlayerInfo {
    let mut info = server::player_info::PlayerInfo::default();
    let mut add = |path: &Path, kind: &str| {
        let Ok(meta) = fs::metadata(path) else { return };
        let modified_at = meta.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |time| time.as_secs());
        let relative = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        info.last_saved_at = info.last_saved_at.max(modified_at);
        info.files.push(server::player_info::PlayerDataFile { path: relative, kind: kind.into(), size: meta.len(), modified_at });
    };
    for file in [format!("{uuid}.dat"), format!("{uuid}.dat_old")] {
        if let Some(path) = player_file(root, level, "data", &file) {
            add(&path, "data");
        }
    }
    if let Some(path) = player_file(root, level, "stats", &format!("{uuid}.json")) {
        add(&path, "stats");
        let (play, stats) = server::player_info::read_stats(&fs::read_to_string(&path).unwrap_or_default());
        info.play_seconds = play;
        info.stats = stats;
    }
    if let Some(path) = player_file(root, level, "advancements", &format!("{uuid}.json")) {
        add(&path, "advancements");
        info.advancements = server::player_info::read_advancements(&fs::read_to_string(&path).unwrap_or_default());
    }
    let mut seen = 0;
    let mut found = Vec::new();
    fn look(dir: &Path, depth: u32, uuid: &str, name: &str, seen: &mut u32, found: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            *seen += 1;
            if *seen > 20_000 || found.len() >= 50 {
                return;
            }
            let path = entry.path();
            if path.is_dir() {
                if depth < 3 {
                    look(&path, depth + 1, uuid, name, seen, found);
                }
            } else if server::player_info::names_player(&entry.file_name().to_string_lossy(), uuid, name) {
                found.push(path);
            }
        }
    }
    look(&root.join("plugins"), 0, uuid, name, &mut seen, &mut found);
    for path in found {
        let plugin = path
            .strip_prefix(root.join("plugins"))
            .ok()
            .and_then(|rest| rest.components().next())
            .map(|one| one.as_os_str().to_string_lossy().to_string())
            .unwrap_or_default();
        add(&path, &plugin);
    }
    info
}

async fn far_player_info(app: &AppHandle, instance: &ServerInstance, uuid: &str) -> server::player_info::PlayerInfo {
    let mut info = server::player_info::PlayerInfo::default();
    let level = far_level_name(app, instance).await;
    for (modern, old, kind) in [
        ("players/data", "playerdata", "data"),
        ("players/stats", "stats", "stats"),
        ("players/advancements", "advancements", "advancements"),
    ] {
        let file = if kind == "data" { format!("{uuid}.dat") } else { format!("{uuid}.json") };
        for folder in [modern, old] {
            let path = format!("{level}/{folder}/{file}");
            let Ok(bytes) = far_read_bytes(app, instance, &path, 8 * 1024 * 1024).await else { continue };
            let text = String::from_utf8_lossy(&bytes);
            match kind {
                "stats" => {
                    let (play, stats) = server::player_info::read_stats(&text);
                    info.play_seconds = play;
                    info.stats = stats;
                }
                "advancements" => info.advancements = server::player_info::read_advancements(&text),
                _ => {}
            }
            info.files.push(server::player_info::PlayerDataFile { path, kind: kind.into(), size: bytes.len() as u64, modified_at: 0 });
            break;
        }
    }
    info
}

pub(crate) async fn far_level_name(app: &AppHandle, instance: &ServerInstance) -> String {
    far_read(app, instance, "server.properties")
        .await
        .ok()
        .and_then(|text| text.lines().find_map(|line| line.trim().strip_prefix("level-name=")).map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty() && !value.contains(['/', '\\', ':']))
        .unwrap_or_else(|| "world".into())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn player_advancements(app: AppHandle, id: String) -> Result<Vec<world::advancements::GameAdvancement>, String> {
    let instance = instance_by_id(&app, &id)?;
    let world = (!is_far(&instance)).then(|| Path::new(&instance.path).join(level_name_of(&instance)));
    off_runtime(|| {
        let version = world::textures::art_version(&app, &instance.version)?;
        world::advancements::list(&app, &version, world.as_deref())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn player_ranks(app: AppHandle, id: String) -> Result<Vec<server::player_info::PlayerRank>, String> {
    const MOST_HERE: usize = 2_000;
    const MOST_FAR: usize = 60;
    let instance = instance_by_id(&app, &id)?;
    let mut ranks: HashMap<String, server::player_info::PlayerRank> = HashMap::new();
    if is_far(&instance) {
        let level = far_level_name(&app, &instance).await;
        for folder in ["players/stats", "stats"] {
            let dir = format!("{level}/{folder}");
            let mut files = far_list(&app, &instance, &dir).await.unwrap_or_default();
            files.sort_by_key(|one| std::cmp::Reverse(one.modified_at));
            for one in files.into_iter().take(MOST_FAR) {
                let Some(uuid) = server::player_info::uuid_of_file(&one.name).filter(|uuid| !ranks.contains_key(uuid)) else { continue };
                let Ok(bytes) = far_read_bytes(&app, &instance, &format!("{dir}/{}", one.name), 8 * 1024 * 1024).await else { continue };
                if let Some(rank) = server::player_info::rank_of(&uuid, &String::from_utf8_lossy(&bytes)) {
                    ranks.insert(uuid, rank);
                }
            }
        }
    } else {
        let world = Path::new(&instance.path).join(level_name_of(&instance));
        ranks = off_runtime(move || {
            let mut ranks = HashMap::new();
            for folder in ["players/stats", "stats"] {
                for entry in fs::read_dir(world.join(folder)).into_iter().flatten().flatten().take(MOST_HERE) {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let Some(uuid) = server::player_info::uuid_of_file(&name).filter(|uuid| !ranks.contains_key(uuid)) else { continue };
                    let text = fs::read_to_string(entry.path()).unwrap_or_default();
                    if let Some(rank) = server::player_info::rank_of(&uuid, &text) {
                        ranks.insert(uuid, rank);
                    }
                }
            }
            ranks
        });
    }
    Ok(ranks.into_values().collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn edit_player_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    uuid: String,
    ender: bool,
    slot: i32,
    count: i32,
) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    let uuid = uuid.trim().to_string();
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("The UUID is malformed.".into());
    }
    change_player_file(&app, &state, &instance, &uuid, server::player_saves::PlayerFile::Data, |raw| {
        world::nbt::edit_player_item(raw, ender, slot as i64, count as i64)
    })
    .await?;
    record_audit(&app, &id, "Player", "Edit saved item", &format!("{uuid} slot {slot} count {count}"));
    Ok(())
}

fn mojang_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("mojang-cache");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn lookup_mojang_profile(app: AppHandle, name: String) -> Result<server::mojang::MojangProfile, String> {
    off_runtime(|| server::mojang::lookup_by_name(&mojang_cache_dir(&app)?, &name))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_player_heads(app: AppHandle, uuids: Vec<String>) -> Result<HashMap<String, String>, String> {
    off_runtime(|| {
        let cache = mojang_cache_dir(&app)?;
        let mut heads = HashMap::new();
        for uuid in uuids.into_iter().take(60) {
            if let Some(profile) = server::mojang::head_for_uuid(&cache, &uuid) {
                if !profile.head.is_empty() {
                    heads.insert(uuid, profile.head);
                }
            }
        }
        Ok(heads)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn get_heads_by_name(app: AppHandle, names: Vec<String>) -> Result<HashMap<String, String>, String> {
    off_runtime(|| {
        let cache = mojang_cache_dir(&app)?;
        let mut heads = HashMap::new();
        for name in names.into_iter().take(40) {
            if let Ok(profile) = server::mojang::lookup_by_name(&cache, &name) {
                if !profile.head.is_empty() {
                    heads.insert(name, profile.head);
                }
            }
        }
        Ok(heads)
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_crash_reports(app: AppHandle, id: String) -> Result<Vec<server::crash::CrashReport>, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        let mut files: Vec<remote::FileRow> = far_list(&app, &instance, "crash-reports")
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|one| !one.directory && one.name.to_ascii_lowercase().ends_with(".txt"))
            .collect();
        files.sort_by_key(|one| std::cmp::Reverse(one.modified_at));
        files.truncate(10);
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let mut addons = Vec::new();
        for folder in ["mods", "plugins"] {
            for one in far_list(&app, &instance, folder).await.unwrap_or_default() {
                if one.name.to_ascii_lowercase().ends_with(".jar") {
                    addons.push(one.name);
                }
            }
        }
        let mut reports = Vec::new();
        for one in files {
            if let Ok(raw) = far_read_bytes(&app, &instance, &format!("crash-reports/{}", one.name), 4 * 1024 * 1024).await {
                let text = String::from_utf8_lossy(&raw);
                reports.push(server::crash::parse_text(&text, one.name, one.modified_at, &addons));
            }
        }
        return Ok(reports);
    }
    Ok(server::crash::list_reports(Path::new(&instance.path)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn list_log_files(app: AppHandle, id: String) -> Result<Vec<server::logs::LogFile>, String> {
    {
        let instance = instance_by_id(&app, &id)?;
        if is_far(&instance) {
            return Ok(far_log_files(&app, &instance)
                .await
                .into_iter()
                .map(|one| server::logs::LogFile {
                    compressed: one.name.ends_with(".gz"),
                    file_name: one.name,
                    size_bytes: one.size_bytes,
                    modified_at: one.modified_at,
                })
                .collect());
        }
    }
    let instance = instance_by_id(&app, &id)?;
    Ok(server::logs::list_files(Path::new(&instance.path)))
}

async fn shared_lines(app: &AppHandle, id: &str, file_name: &str, only: Option<Vec<String>>) -> Result<Vec<String>, String> {
    match only {
        Some(lines) if lines.is_empty() => Err("There are no lines to share.".into()),
        Some(lines) => Ok(lines),
        None => log_lines_of(app, id, file_name, 200_000).await,
    }
}

async fn log_lines_of(app: &AppHandle, id: &str, file_name: &str, limit: u32) -> Result<Vec<String>, String> {
    let instance = instance_by_id(app, id)?;
    if is_far(&instance) {
        let text = far_read_log(app, &instance, file_name, limit).await?;
        return Ok(text.lines().map(str::to_string).collect());
    }
    let path = server::logs::safe_log_path(Path::new(&instance.path), file_name)?;
    server::logs::read_lines(&path, limit as usize)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_log_timeline(
    app: AppHandle,
    id: String,
    file_name: String,
    kind: String,
) -> Result<Vec<server::logs::TimelineEvent>, String> {
    let lines = log_lines_of(&app, &id, &file_name, 20_000).await?;
    let wanted = kind.trim();
    Ok(server::logs::timeline(&lines)
        .into_iter()
        .filter(|event| wanted.is_empty() || wanted == "All" || event.kind == wanted)
        .rev()
        .take(800)
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn preview_share_log(
    app: AppHandle,
    id: String,
    file_name: String,
    only: Option<Vec<String>>,
) -> Result<SharePreview, String> {
    let lines = shared_lines(&app, &id, &file_name, only).await?;
    let (text, masked) = server::logs::mask(&lines.join("\n"));
    let sample = text
        .lines()
        .filter(|line| line.contains("[IP]") || line.contains("[USER]") || line.contains("[REDACTED]"))
        .take(4)
        .map(|line| line.chars().take(160).collect())
        .collect();
    Ok(SharePreview { lines: lines.len() as u32, masked, sample })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn share_log(app: AppHandle, id: String, file_name: String, only: Option<Vec<String>>) -> Result<String, String> {
    let lines = shared_lines(&app, &id, &file_name, only).await?;
    let (mut text, _) = server::logs::mask(&lines.join("\n"));
    const LIMIT: usize = 9_000_000;
    if text.len() > LIMIT {
        let cut = text.len() - LIMIT;
        text = text.split_off(cut);
        text.insert_str(0, "(the beginning was too long and was cut)\n");
    }
    off_runtime(move || {
        let client = crate::app::net::builder()
            .user_agent("Monolab (local Windows desktop app)")
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        let body = format!("content={}", percent_encode(&text));
        let answer: serde_json::Value = client
            .post("https://api.mclo.gs/1/log")
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .map_err(|error| format!("Upload to mclo.gs failed: {error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .map_err(|error| error.to_string())?;
        if answer.get("success").and_then(|one| one.as_bool()) != Some(true) {
            return Err(format!("mclo.gs rejected it: {}", answer.get("error").and_then(|one| one.as_str()).unwrap_or("Unknown reason")));
        }
        answer.get("url").and_then(|one| one.as_str()).map(str::to_owned).ok_or_else(|| "mclo.gs did not return a URL.".into())
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn summarize_logs(app: AppHandle, id: String) -> Result<Vec<server::logs::DailySummary>, String> {
    let instance = instance_by_id(&app, &id)?;
    let mut summaries = Vec::new();
    if is_far(&instance) {
        for file in far_log_files(&app, &instance).await.into_iter().take(5) {
            let Ok(text) = far_read_log(&app, &instance, &file.name, 20_000).await else {
                continue;
            };
            let lines: Vec<String> = text.lines().map(str::to_string).collect();
            summaries.push(server::logs::summarize(&file.name, &lines));
        }
        return Ok(summaries);
    }
    let root = Path::new(&instance.path);
    for file in server::logs::list_files(root).into_iter().take(14) {
        let path = root.join("logs").join(&file.file_name);
        let Ok(lines) = server::logs::read_lines(&path, 20_000) else {
            continue;
        };
        summaries.push(server::logs::summarize(&file.file_name, &lines));
    }
    Ok(summaries)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn pending_crash() -> Option<app::app_crash::PendingCrash> {
    app::app_crash::pending()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn answer_crash(send: bool) -> Result<(), String> {
    if !send {
        app::app_crash::forget();
        return Ok(());
    }
    app::app_crash::send(&monolink::account::server()).await
}
