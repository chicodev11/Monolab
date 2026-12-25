use crate::*;

pub(crate) static TASKS: Mutex<()> = Mutex::new(());

pub(crate) fn run_due_tasks(app: &AppHandle) {
    let held = TASKS.locked();
    let mut list = read_tasks(app);
    if list.is_empty() {
        return;
    }
    let now = unix_now();
    let minutes_today = local_minutes_of_day();
    let weekday = {
        use chrono::Datelike;
        chrono::Local::now().weekday().num_days_from_monday() as u8
    };
    let mut due = Vec::new();
    for task in &mut list {
        if server::tasks::is_due(task, now, minutes_today, weekday) {
            task.last_run_at = now;
            due.push(task.clone());
        }
    }
    if due.is_empty() {
        return;
    }
    let _ = write_tasks(app, &list);
    drop(held);
    for task in due {
        let app = app.clone();
        thread::spawn(move || {
            let state = app.state::<AppState>();
            let result = do_steps(&app, &state, &task);
            finish_task(&app, &task, &result);
        });
    }
}

static WAITING: Mutex<Vec<server::tasks::Task>> = Mutex::new(Vec::new());

fn remember_waiting(list: &[server::tasks::Task]) {
    *WAITING.locked() = list.iter().filter(|one| one.enabled && one.schedule == "when").cloned().collect();
}

pub(crate) fn reading_of(instance: &ServerInstance) -> server::tasks::Reading {
    let live = server::events::read_live(Path::new(&instance.path));
    let players = match &live {
        Some(live) => Some(live.players.len() as u32),
        None => query_server_ping(port_from_properties(instance)).ok().map(|one| one.online),
    };
    server::tasks::Reading { players, tps: live.and_then(|one| one.tps) }
}

fn fire(app: &AppHandle, id: &str) {
    let now = unix_now();
    let held = TASKS.locked();
    let mut list = read_tasks(app);
    let Some(found) = list.iter_mut().find(|one| one.id == id && one.enabled) else { return };
    if !server::tasks::rested(found, now) {
        return;
    }
    found.last_run_at = now;
    let task = found.clone();
    if write_tasks(app, &list).is_err() {
        return;
    }
    drop(held);
    let app = app.clone();
    thread::spawn(move || {
        let state = app.state::<AppState>();
        let result = do_steps(&app, &state, &task);
        finish_task(&app, &task, &result);
    });
}

fn fire_waiting(app: &AppHandle, server_id: &str, wants: impl Fn(&server::tasks::Task) -> bool) {
    let now = unix_now();
    let ids: Vec<String> = WAITING
        .locked()
        .iter_mut()
        .filter(|one| one.server_id == server_id && server::tasks::rested(one, now) && wants(one))
        .map(|one| {
            one.last_run_at = now;
            one.id.clone()
        })
        .collect();
    if ids.is_empty() {
        return;
    }
    let app = app.clone();
    thread::spawn(move || ids.iter().for_each(|id| fire(&app, id)));
}

pub(crate) fn heard_line(app: &AppHandle, server_id: &str, line: &str) {
    fire_waiting(app, server_id, |one| server::tasks::says(one, line));
}

pub(crate) fn heard_crash(app: &AppHandle, server_id: &str) {
    fire_waiting(app, server_id, |one| server::tasks::waits_for(one, "crash"));
}

pub(crate) fn start_condition_watcher(app: AppHandle) {
    remember_waiting(&read_tasks(&app));
    thread::spawn(move || {
        let mut gates: HashMap<String, server::tasks::Gate> = HashMap::new();
        let mut awake = app::awake::Awake::default();
        loop {
            thread::sleep(Duration::from_secs(10));
            let mode = read_app_settings(&app).keep_awake;
            let tasks: Vec<server::tasks::Task> = WAITING.locked().clone();
            gates.retain(|id, _| tasks.iter().any(|one| one.id == *id));
            let ready: Vec<String> =
                app.state::<AppState>().processes.locked().iter().filter(|(_, one)| one.ready).map(|(id, _)| id.clone()).collect();
            let on = app.state::<AppState>().processes.locked().len();
            let mut readings: HashMap<String, server::tasks::Reading> = HashMap::new();
            for id in &ready {
                if mode == "players" || tasks.iter().any(|one| one.server_id == *id) {
                    if let Ok(instance) = instance_by_id(&app, id) {
                        readings.insert(id.clone(), reading_of(&instance));
                    }
                }
            }
            let now = unix_now();
            for task in &tasks {
                let reading = readings.get(&task.server_id).copied().unwrap_or_default();
                if gates.entry(task.id.clone()).or_default().met(task, now, reading) {
                    fire(&app, &task.id);
                }
            }
            let busy = on > ready.len() || readings.values().any(|one| one.players != Some(0));
            let hold = app::awake::wanted(&mode, on > 0, busy, &mut awake.busy_at, now);
            awake.hold(hold);
        }
    });
}

fn wait_until(limit: Duration, done: impl Fn() -> bool) -> bool {
    let began = std::time::Instant::now();
    while began.elapsed() < limit {
        if done() {
            return true;
        }
        thread::sleep(Duration::from_secs(1));
    }
    done()
}

fn settle(app: &AppHandle, state: &AppState, step: &server::tasks::Task) -> Result<(), String> {
    const LONGEST: Duration = Duration::from_secs(300);
    let view = || instance_by_id(app, &step.server_id).map(|one| instance_view(one, state));
    match step.kind.as_str() {
        "stop" => {
            if !wait_until(LONGEST, || view().is_ok_and(|one| matches!(one.status.as_str(), "stopped" | "crashed"))) {
                return Err("The server didn't stop within 5 minutes.".into());
            }
        }
        "start" | "restart" => {
            thread::sleep(Duration::from_secs(2));
            let ended = || view().map_or(true, |one| one.ready || one.status == "crashed");
            if !wait_until(LONGEST, ended) || !view()?.ready {
                return Err("The server didn't finish starting.".into());
            }
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn do_steps(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    let steps = server::tasks::steps(task);
    let steps = steps.into_iter().map(|mut step| {
        if step.kind == "restart" && server::tasks::after_crash(task) && !server_on(app, state, &step.server_id)? {
            step.kind = "start".into();
        }
        Ok(step)
    });
    let steps = steps.collect::<Result<Vec<_>, String>>()?;
    if steps.len() == 1 {
        return do_task(app, state, &steps[0]);
    }
    let count = steps.len();
    let mut said = Vec::new();
    let mut was_off = false;
    for (index, step) in steps.iter().enumerate() {
        if was_off && step.kind == "start" {
            said.push("Left off, because it was off before this task.".to_string());
            continue;
        }
        let done = do_task(app, state, step).and_then(|text| {
            if index + 1 < count && !server::tasks::was_off(task, &step.kind, &text) {
                settle(app, state, step)?;
            }
            Ok(text)
        });
        match done {
            Ok(text) if step.only_when_running && step.kind == "backup" && text.starts_with("Skipped") => return Ok(text),
            Ok(text) => {
                was_off |= server::tasks::was_off(task, &step.kind, &text);
                said.push(text);
            }
            Err(error) => {
                let text = format!("Step {} of {count} failed, so the rest was not done: {error}", index + 1);
                let _ = announce(app, &task.server_id, "Task", &format!("{}: {text}", task.name));
                return Err(text);
            }
        }
    }
    Ok(said.join(" → "))
}

pub(crate) fn finish_task(app: &AppHandle, task: &server::tasks::Task, result: &Result<String, String>) {
    let (ok, detail) = match result {
        Ok(message) => (true, message.clone()),
        Err(error) => (false, format!("Failed: {error}")),
    };
    record_automation(&task.server_id, &task.name, &detail);
    let _held = TASKS.locked();
    let mut list = read_tasks(app);
    if let Some(saved) = list.iter_mut().find(|one| one.id == task.id) {
        saved.last_ok = ok;
        saved.last_result = detail;
        let _ = write_tasks(app, &list);
    }
}

pub(crate) fn local_minutes_of_day() -> u32 {
    let now = chrono::Local::now();
    use chrono::Timelike;
    now.hour() * 60 + now.minute()
}

pub(crate) fn tasks_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("tasks.json"))
}

pub(crate) fn read_tasks(app: &AppHandle) -> Vec<server::tasks::Task> {
    tasks_path(app).map(|path| app::store::read_or_default(&path)).unwrap_or_default()
}

pub(crate) fn write_tasks(app: &AppHandle, list: &[server::tasks::Task]) -> Result<(), String> {
    remember_waiting(list);
    app::store::write(&tasks_path(app)?, &serde_json::to_string_pretty(list).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save the task: {error}"))
}

pub(crate) fn server_on(app: &AppHandle, state: &AppState, id: &str) -> Result<bool, String> {
    let instance = instance_by_id(app, id)?;
    Ok(instance_view(instance, state).status == "running")
}

pub(crate) fn say_to(app: &AppHandle, state: &AppState, id: &str, line: &str) {
    let Ok(instance) = instance_by_id(app, id) else { return };
    if is_far(&instance) {
        let app = app.clone();
        let line = line.to_string();
        let _ = off_runtime(move || {
            tauri::async_runtime::block_on(async {
                if !instance.panel_host.is_empty() {
                    if let Ok((api, target)) = panel_of(&app, &instance) {
                        let _ = api.command(&target, &line).await;
                    }
                } else {
                    let session = session_of(&app.state::<AppState>(), &instance.id);
                    let _ = remote::send_line(&app, &instance.remote_host, &instance.id, &line, session).await;
                }
            });
            Ok::<(), String>(())
        });
    } else {
        let _ = send_process_command(state, id, line);
    }
}

pub(crate) fn warn_players(app: &AppHandle, state: &AppState, task: &server::tasks::Task) {
    let marks = server::tasks::warn_marks(task);
    for (index, seconds) in marks.iter().enumerate() {
        let line = server::tasks::announce_line(&task.warn_style, &server::tasks::warn_text(task, *seconds));
        say_to(app, state, &task.server_id, &line);
        let next = marks.get(index + 1).copied().unwrap_or(0);
        thread::sleep(Duration::from_secs(u64::from(seconds - next)));
    }
    if !task.final_message.is_empty() {
        say_to(app, state, &task.server_id, &server::tasks::announce_line(&task.warn_style, &task.final_message));
        thread::sleep(Duration::from_secs(1));
    }
}

pub(crate) fn power_task(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    let on = server_on(app, state, &task.server_id)?;
    match task.kind.as_str() {
        "start" if on => return Ok("Already running, skipped.".into()),
        "restart" | "stop" if !on => return Ok("Skipped because the server is off.".into()),
        _ => {}
    }
    if task.kind != "start" {
        warn_players(app, state, task);
        if !server_on(app, state, &task.server_id)? {
            return Ok("Skipped because the server stopped during the warning.".into());
        }
    }
    let (app_for, id, kind) = (app.clone(), task.server_id.clone(), task.kind.clone());
    off_runtime(move || {
        tauri::async_runtime::block_on(async {
            let state = app_for.state::<AppState>();
            match kind.as_str() {
                "start" => start_instance_as(app_for.clone(), &state, id, false).await,
                "restart" => restart_instance_as(app_for.clone(), &state, id, false).await,
                _ => stop_instance_as(app_for.clone(), &state, id).await,
            }
        })
    })?;
    Ok(match task.kind.as_str() {
        "start" => "Started the server.".to_string(),
        "restart" => "Restarted the server.".to_string(),
        _ => "Stopped the server.".to_string(),
    })
}

pub(crate) fn do_task(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    if matches!(task.kind.as_str(), "restart" | "start" | "stop") {
        return power_task(app, state, task);
    }
    if task.kind == "update" {
        let (app, id) = (app.clone(), task.server_id.clone());
        return off_runtime(move || tauri::async_runtime::block_on(update_task(&app, &id)));
    }
    if task.kind == "backup" && task.only_when_running && !server_on(app, state, &task.server_id)? {
        return Ok("Skipped because the server is off.".into());
    }
    if task.kind != "notify" {
        if let Ok(instance) = instance_by_id(app, &task.server_id) {
            if is_far(&instance) {
                let (app, task) = (app.clone(), task.clone());
                return off_runtime(move || tauri::async_runtime::block_on(far_task(&app, &instance, &task)));
            }
        }
    }
    match task.kind.as_str() {
        "command" => {
            let done = send_process_command(state, &task.server_id, &task.command)?;
            if done {
                Ok(format!("Command sent: {}", task.command))
            } else {
                Ok("Skipped because the server is off.".into())
            }
        }
        "notify" => {
            announce(app, &task.server_id, "Task", &task.message)?;
            Ok(format!("Notified: {}", task.message))
        }
        "backup" => backup_for_task(app, state, task),
        _ => Err("Unknown task type.".into()),
    }
}

pub(crate) fn backup_for_task(app: &AppHandle, state: &AppState, task: &server::tasks::Task) -> Result<String, String> {
    let id = task.server_id.as_str();
    let instance = instance_by_id(app, id)?;
    let running = send_process_command(state, id, "save-off").unwrap_or(false);
    if running {
        let _ = send_process_command(state, id, "save-all flush");
        thread::sleep(Duration::from_secs(5));
    }

    let folder = instance.path.clone();
    let set = read_app_settings(app);
    let vault = backup_folder(app, &instance)?;
    let (worlds, picks) = task_target(task, set.backup_worlds_only);
    let note = backups::task_note(&task.name);
    let made = {
        let (vault, note) = (vault.clone(), note.clone());
        off_runtime(move || {
            if picks.is_empty() {
                backups::create(Path::new(&folder), &note, &vault, worlds)
            } else {
                backups::create_picked(Path::new(&folder), &note, &vault, &picks, &crate::app::progress::Task::quiet())
            }
        })
    };

    if running {
        let _ = send_process_command(state, id, "save-on");
    }

    let made = made?;
    record_audit(app, id, "Server", "Scheduled backup", &made.file_name);
    backups::cloud::copy_after_backup(app, vault.join(&made.file_name), &instance.name, id);
    let (keep, count, mine) = (set.keep_backup_days, set.keep_auto_backups, task.keep_count);
    off_runtime(move || {
        backups::sweep_task(&vault, &note, mine);
        backups::sweep(&vault, keep, count)
    });
    Ok(if running { format!("Paused saving and backed up: {}", made.file_name) } else { format!("Backed up: {}", made.file_name) })
}

pub(crate) fn task_target(task: &server::tasks::Task, worlds_default: bool) -> (bool, Vec<String>) {
    match task.backup_scope.as_str() {
        "all" => (false, Vec::new()),
        "worlds" => (true, Vec::new()),
        "picked" => (false, task.backup_paths.clone()),
        _ => (worlds_default, Vec::new()),
    }
}

pub(crate) async fn update_task(app: &AppHandle, id: &str) -> Result<String, String> {
    let updates = check_addon_updates(app.clone(), id.to_string()).await?;
    let (safe, risky): (Vec<_>, Vec<_>) = updates.into_iter().partition(|one| one.issues.is_empty());
    let skipped = if risky.is_empty() {
        String::new()
    } else {
        format!(" Skipped {} that may not work with this server; update those by hand.", risky.len())
    };
    if safe.is_empty() {
        return Ok(format!("Everything is up to date.{skipped}"));
    }
    let names: Vec<String> = safe.iter().map(|one| one.file_name.clone()).collect();
    let result = apply_addon_updates(app.clone(), app.state::<AppState>(), id.to_string(), names.clone()).await?;
    record_audit(app, id, "Plugins", "Scheduled update", &names.join(", "));
    Ok(if result.queued > 0 {
        format!("Downloaded {} update(s); they apply on the next start.{skipped}", result.queued)
    } else {
        format!("Updated {}.{skipped}", result.applied)
    })
}

pub(crate) async fn far_task(app: &AppHandle, instance: &ServerInstance, task: &server::tasks::Task) -> Result<String, String> {
    match task.kind.as_str() {
        "command" => {
            let line = server::launch::console_line(&task.command)?;
            if !instance.panel_host.is_empty() {
                let (api, target) = panel_of(app, instance)?;
                api.command(&target, &line).await?;
            } else {
                let session = session_of(&app.state::<AppState>(), &instance.id);
                if let Err(error) = remote::send_line(app, &instance.remote_host, &instance.id, &line, session).await {
                    if error.contains("isn't running") {
                        return Ok("Skipped because the server is off.".into());
                    }
                    return Err(error);
                }
            }
            Ok(format!("Command sent: {}", task.command))
        }
        "backup" => {
            if !instance.panel_host.is_empty() {
                let (api, target) = panel_of(app, instance)?;
                let name = format!("Monolab auto {}", unix_now());
                api.create_backup(&target, &name).await?;
                record_audit(app, &instance.id, "Server", "Automatic backup (panel)", &name);
                return Ok(format!("Asked the panel to back up: {name}"));
            }
            let (worlds, picks) = task_target(task, read_app_settings(app).backup_worlds_only);
            let name = remote_backup(app, instance, "auto", worlds, &picks).await?;
            record_audit(app, &instance.id, "Server", "Automatic backup (SSH)", &name);
            let keep = read_app_settings(app).keep_backup_days;
            let _ = remote::sweep_backups(app, &instance.remote_host, &instance.path, keep).await;
            Ok(format!("Backed up: {name}"))
        }
        _ => Err("Unknown task type.".into()),
    }
}

pub(crate) async fn remote_backup(
    app: &AppHandle,
    instance: &ServerInstance,
    label: &str,
    worlds_only: bool,
    picked: &[String],
) -> Result<String, String> {
    let mut only = picked.to_vec();
    if worlds_only {
        for (name, dir, _) in server_names(app, instance, "").await {
            if !dir || name.starts_with('.') {
                continue;
            }
            let world = name.ends_with("_nether")
                || name.ends_with("_the_end")
                || server_names(app, instance, &name).await.iter().any(|(one, dir, _)| !dir && one == "level.dat");
            if world {
                only.push(name);
            }
        }
        if only.is_empty() {
            return Err("No world folder to back up. Start the server once.".into());
        }
    }
    let label = if worlds_only {
        format!("{label}_worlds_only")
    } else if !picked.is_empty() {
        format!("{label}_picked")
    } else {
        label.to_string()
    };
    let session = session_of(&app.state::<AppState>(), &instance.id);
    let mut paused = false;
    if let Some(name) = &session {
        paused = remote::send_line(app, &instance.remote_host, &instance.id, "save-off", Some(name.clone())).await.is_ok();
        if paused {
            let _ = remote::send_line(app, &instance.remote_host, &instance.id, "save-all flush", Some(name.clone())).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
    let made = remote::make_backup(app, &instance.remote_host, &instance.path, &label, &only).await;
    if paused {
        let _ = remote::send_line(app, &instance.remote_host, &instance.id, "save-on", session.clone()).await;
    }
    made
}
