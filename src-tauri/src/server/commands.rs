use crate::app::locks::LockExt;
use crate::*;

pub(crate) use super::block_commands::*;
pub(crate) use super::create_commands::*;
pub(crate) use super::database_commands::*;
pub(crate) use super::log_commands::*;
pub(crate) use super::msmp_commands::*;
pub(crate) use super::player_commands::*;
pub(crate) use super::trash_commands::*;
pub(crate) use super::upgrade_commands::*;

pub(crate) fn peek_next_server_name(app: &AppHandle) -> String {
    let taken: HashSet<String> = load_instances(app).unwrap_or_default().into_iter().map(|instance| instance.name).collect();
    (1_u32..).map(|number| format!("Server {number}")).find(|name| !taken.contains(name)).unwrap_or_else(|| "New server".to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn suggest_server_name(app: AppHandle) -> Result<String, String> {
    Ok(peek_next_server_name(&app))
}

pub(crate) fn normalized_existing_path(value: &str) -> Result<PathBuf, String> {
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

pub(crate) fn memo_image_path(app: &AppHandle, id: &str, name: &str) -> Result<PathBuf, String> {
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

pub(crate) fn picked_build(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub(crate) fn large_icon_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    instance_data_dir(app, id).ok().map(|dir| dir.join("server-icon-large.png"))
}

pub(crate) fn save_large_icon(app: &AppHandle, id: &str, picture: &image::DynamicImage) {
    let Some(path) = large_icon_path(app, id) else { return };
    let side = picture.width().min(picture.height()).clamp(64, 256);
    let large = picture.resize_to_fill(side, side, image::imageops::FilterType::Lanczos3);
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = large.save_with_format(&path, image::ImageFormat::Png);
}

pub(crate) fn large_icon_url(app: &AppHandle, id: &str, local_icon: Option<&Path>) -> Option<String> {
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

pub(crate) static RESNIFFED: AtomicBool = AtomicBool::new(false);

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

pub(crate) fn clean_group(group: &str) -> Result<String, String> {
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

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn start_target(app: AppHandle, id: String) -> Result<String, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(if is_far(&instance) { DEFAULT_TARGET.into() } else { start_target_of(&instance) })
}

pub(crate) const DEFAULT_TARGET: &str = "-jar server.jar nogui";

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

pub(crate) fn no_addon(id: &str) -> bool {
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

pub(crate) static DISK_TOTALS: Mutex<Option<(String, Instant, u64, u64)>> = Mutex::new(None);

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
pub(crate) fn list_automation_history(id: String) -> Result<Vec<AutomationHistoryEntry>, String> {
    app::db::with(|db| db.automation(&id))
}

pub(crate) fn record_far_sample(state: &AppState, id: &str, cpu: f32, memory: u64) {
    let tps = state.tps.locked().get(id).and_then(|snapshot| snapshot.tps);
    record_resource_sample(state, id, cpu, memory, tps);
}

pub(crate) fn record_resource_sample(state: &AppState, id: &str, cpu: f32, memory: u64, tps: Option<f32>) {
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

pub(crate) fn instance_rcon(instance: &ServerInstance) -> Option<(u16, String)> {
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
