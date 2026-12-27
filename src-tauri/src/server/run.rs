use crate::*;

pub(crate) fn check_script_name(name: &str, remote: bool) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Pick a start file.".into());
    }
    if name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err("The start file must be a single file name at the top of the server folder.".into());
    }
    if name.chars().any(|letter| "&|<>^%\"'$`;\n\r\0*?".contains(letter)) {
        return Err("The start file name has characters that can't be used.".into());
    }
    let lower = name.to_ascii_lowercase();
    let fits = if remote { lower.ends_with(".sh") } else { lower.ends_with(".bat") || lower.ends_with(".cmd") };
    if !fits {
        return Err(if remote {
            "SSH servers can start from a .sh file.".into()
        } else {
            "Local servers can start from a .bat or .cmd file.".into()
        });
    }
    Ok(name.to_string())
}

pub(crate) async fn script_digest(app: &AppHandle, instance: &ServerInstance, name: &str) -> Result<String, String> {
    if instance.remote_host.is_empty() {
        let bytes = std::fs::read(Path::new(&instance.path).join(name))
            .map_err(|_| format!("Start file {name} was not found in the server folder."))?;
        return Ok(format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&bytes)));
    }
    let conn = remote::connect(app, &instance.remote_host).await?;
    let path = format!("{}/{}", instance.path.trim_end_matches('/'), name);
    let out = conn.run(&format!("sha256sum -- {}", remote::quote(&path))).await?;
    let digest = out.stdout.split_whitespace().next().unwrap_or("").to_string();
    if digest.len() != 64 {
        return Err(format!("Start file {name} was not found in the server folder on the SSH server."));
    }
    Ok(digest)
}

pub(crate) async fn approve_script(app: &AppHandle, instance: &ServerInstance, trusted: bool) -> Result<String, String> {
    let name = check_script_name(&instance.start_script, !instance.remote_host.is_empty())?;
    let digest = script_digest(app, instance, &name).await?;
    if digest == instance.start_script_hash {
        return Ok(name);
    }
    if !trusted {
        return Err(format!(
            "Start file {name} changed since it was last started in the app. For safety, start it once from the app on this computer."
        ));
    }
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    if let Some(found) = instances.iter_mut().find(|one| one.id == instance.id) {
        found.start_script_hash = digest;
        save_instances(app, &instances)?;
    }
    record_audit(app, &instance.id, "Server", "Check start file", &name);
    Ok(name)
}

pub(crate) fn watch_script_shell(pid: u32) {
    thread::spawn(move || {
        let root = Pid::from_u32(pid);
        let mut system = System::new();
        let mut seen_java = false;
        let mut gone_for = 0;
        loop {
            thread::sleep(Duration::from_secs(1));
            system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            if system.process(root).is_none() {
                return;
            }
            let has_java = system.processes().values().any(|process| {
                let name = process.name().to_string_lossy().to_ascii_lowercase();
                if !name.starts_with("java") {
                    return false;
                }
                let mut current = process.parent();
                for _ in 0..16 {
                    match current {
                        Some(parent) if parent == root => return true,
                        Some(parent) => current = system.process(parent).and_then(|one| one.parent()),
                        None => return false,
                    }
                }
                false
            });
            if has_java {
                seen_java = true;
                gone_for = 0;
            } else if seen_java {
                gone_for += 1;
                if gone_for >= 2 {
                    kill_process_tree(pid);
                    return;
                }
            }
        }
    });
}

pub(crate) fn remote_java_allowed(app: &AppHandle, input: &LaunchSettingsInput) -> Result<(), String> {
    let java = input.java_path.trim();
    if java.is_empty() || java == "java" {
        return Ok(());
    }
    let instance = instance_by_id(app, &input.id)?;
    if instance.java_path.trim() == java {
        return Ok(());
    }
    if !instance.remote_host.is_empty() {
        return Err("The Java path of an SSH server can only be changed on the host PC.".into());
    }
    let same = |one: &str| plain_path(PathBuf::from(one)) == plain_path(PathBuf::from(java));
    if server::java::scan_installed_javas(app).iter().any(|one| same(&one.path)) {
        return Ok(());
    }
    Err("Pick one of the Java versions found on the host PC. Other paths can only be set on the host PC.".into())
}

pub(crate) fn watch_process(
    app: AppHandle,
    state: Arc<Mutex<HashMap<String, ManagedProcess>>>,
    crashed: Arc<Mutex<HashMap<String, String>>>,
    server_id: String,
) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let mut processes = state.locked();
        let Some(process) = processes.get_mut(&server_id) else {
            return;
        };
        match process.console.try_wait() {
            Ok(Some(exit)) => {
                let stop_requested = process.stop_requested_at.is_some();
                let crashed_now = !stop_requested || (process.stop_from_log && process.crash_seen);
                let ran = ran_minutes(process);
                processes.remove(&server_id);
                if crashed_now {
                    crashed
                        .locked()
                        .insert(server_id.clone(), format!("exit code {}", exit.map_or("?".into(), |code: i32| code.to_string())));
                    let _ = announce(&app, &server_id, "Crash", "The server process crashed.");
                    note_run(
                        &app,
                        &server_id,
                        "crash",
                        &format!("exit code {} · ran {} min", exit.map_or("?".into(), |code: i32| code.to_string()), ran),
                    );
                } else {
                    note_run(&app, &server_id, "stop", &format!("Ran {} min", ran));
                    crashed.locked().remove(&server_id);
                }
                drop(processes);
                let done = serde_json::json!({ "serverId": server_id, "status": if crashed_now { "crashed" } else { "stopped" } });
                if server::culprit::quiet(&server_id) {
                    return;
                }
                monolink::team::report(
                    &app,
                    &server_id,
                    if crashed_now { "server_crashed" } else { "server_stopped" },
                    serde_json::json!({}),
                );
                remember_for_web(&app, "server-status", &done);
                let _ = app.emit("server-status", done);
                if crashed_now {
                    heard_crash(&app, &server_id);
                    agent::checkup::heard_crash(&app, &server_id);
                    restart_after_crash(&app, &server_id);
                }
                return;
            }
            Err(error) => {
                processes.remove(&server_id);
                crashed.locked().insert(server_id.clone(), error.to_string());
                drop(processes);
                let _ = announce(&app, &server_id, "Crash", "Could not check the server process.");
                note_run(&app, &server_id, "crash", &error.to_string());
                let _ = app.emit("server-status", serde_json::json!({ "serverId": server_id, "status": "crashed" }));
                restart_after_crash(&app, &server_id);
                return;
            }
            Ok(None) => {}
        }
    });
}

pub(crate) fn publish_log(app: &AppHandle, logs: &Arc<Mutex<HashMap<String, Vec<ServerLogEvent>>>>, mut event: ServerLogEvent) {
    event.noise = server::doctor::harmless(&event.line.to_ascii_lowercase());
    if is_ready_line(&event.line) {
        mark_ready(app, &event.server_id);
    }
    if is_stop_line(&event.line) {
        mark_stop_intended(app, &event.server_id);
    }
    if is_crash_line(&event.line) {
        mark_crash_seen(app, &event.server_id);
    }
    pumpkin_permission_watch(app, &event);
    if event.stream != "input" {
        heard_line(app, &event.server_id, &event.line);
        monolink::discord::heard(app, &event.server_id, &event.line);
        server::conduct::heard(app, &event.server_id, &event.line);
        if let Some(seen) = server::logs::classify(&event.line).filter(|one| one.kind == "Join" || one.kind == "Leave") {
            let _ =
                app.emit("player-presence", serde_json::json!({ "serverId": event.server_id, "kind": seen.kind, "player": seen.player }));
            let name = instance_by_id(app, &event.server_id).map(|one| one.name).unwrap_or_default();
            let (what, said) = if seen.kind == "Join" { ("join", "joined the server.") } else { ("leave", "left the server.") };
            app::webhook::send(app, &event.server_id, &name, what, &format!("{} {said}", seen.player));
        }
    }
    if let Some(progress) = world::pregen::read_line(&event.line, unix_now()) {
        let state = app.state::<AppState>();
        state.pregen.locked().insert(event.server_id.clone(), progress);
    }
    if let Some(url) = server::spark::report_url(&event.line) {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0);
        app.state::<AppState>().spark_reports.locked().insert(event.server_id.clone(), server::spark::SparkReport { url, at });
    }
    if let Some(snapshot) = parse_tps_line(&event.line) {
        let state = app.state::<AppState>();
        let mut snapshots = state.tps.locked();
        let current = snapshots.get(&event.server_id).cloned();
        snapshots.insert(
            event.server_id.clone(),
            TpsSnapshot {
                tps: snapshot.tps.or(current.as_ref().and_then(|value| value.tps)),
                mspt: snapshot.mspt.or(current.as_ref().and_then(|value| value.mspt)),
                updated_at: snapshot.updated_at,
                heap_mib: current.and_then(|value| value.heap_mib),
            },
        );
    }
    {
        let mut stored = logs.locked();
        let entries = stored.entry(event.server_id.clone()).or_default();
        entries.push(event.clone());
        let limit = read_app_settings(app).console_line_limit as usize;
        if entries.len() > limit {
            entries.drain(..entries.len() - limit);
        }
    }
    app.state::<app::logbatch::Batcher<ServerLogEvent>>().push(event);
}

pub(crate) fn log_message_body(line: &str) -> &str {
    line.rsplit_once("]: ").map(|(_, rest)| rest).unwrap_or(line).trim()
}

pub(crate) fn strip_color_codes(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut characters = text.chars();
    while let Some(character) = characters.next() {
        if character == '§' {
            characters.next();
        } else {
            result.push(character);
        }
    }
    result
}

pub(crate) fn first_number(text: &str) -> Option<f32> {
    text.split(|value: char| !value.is_ascii_digit() && value != '.')
        .filter(|part| !part.is_empty())
        .find_map(|part| part.trim_matches('.').parse::<f32>().ok())
}

pub(crate) fn is_ready_line(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    (low.contains("done (") && low.contains("s)!")) || low.contains("started server;")
}

pub(crate) fn is_stop_command(line: &str) -> bool {
    let word = line.trim().trim_start_matches('/').split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    matches!(word.as_str(), "stop" | "end" | "shutdown")
}

pub(crate) fn is_stop_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("stopping the server") || lower.contains("issued server command: /stop") || lower.contains("shutting down the proxy")
}

pub(crate) fn mark_stop_intended(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.locked();
    match processes.get_mut(server_id) {
        Some(process) => {
            if process.stop_requested_at.is_none() {
                process.stop_requested_at = Some(SystemTime::now());
                process.stop_from_log = true;
            }
        }
        None => server::runlog::heard_stop(server_id),
    }
}

pub(crate) fn is_crash_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "---- minecraft crash report ----",
        "crash report has been saved to",
        "crash report saved to",
        "encountered an unexpected exception",
        "exception in server tick loop",
        "the server has stopped responding",
        "considering it to be crashed",
        "java.lang.outofmemoryerror",
    ]
    .iter()
    .any(|mark| lower.contains(mark))
}

pub(crate) fn mark_crash_seen(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.locked();
    match processes.get_mut(server_id) {
        Some(process) => process.crash_seen = true,
        None => server::runlog::heard_crash(server_id),
    }
}

pub(crate) fn mark_ready(app: &AppHandle, server_id: &str) {
    let state = app.state::<AppState>();
    let mut processes = state.processes.locked();
    let Some(process) = processes.get_mut(server_id) else {
        server::runlog::started(server_id);
        return;
    };
    if process.ready {
        return;
    }
    process.ready = true;
    process.console.tell("ready");
    if !process.stop_when_ready {
        return;
    }
    process.stop_when_ready = false;
    let _ = process.send_stop();
}

pub(crate) fn parse_tps_line(line: &str) -> Option<TpsSnapshot> {
    let body = strip_color_codes(log_message_body(line));
    let body = body.trim();
    let normalized = body.to_ascii_lowercase();
    if normalized.starts_with("tps from last") {
        let values = body.rsplit_once(':')?.1;
        return Some(TpsSnapshot {
            tps: first_number(values).map(|value| value.min(20.0)),
            mspt: None,
            updated_at: unix_now(),
            heap_mib: None,
        });
    }
    if body.contains('/') && body.chars().all(|character| character.is_ascii_digit() || " ./,*-◴".contains(character)) {
        return Some(TpsSnapshot { tps: None, mspt: first_number(body), updated_at: unix_now(), heap_mib: None });
    }
    None
}

pub(crate) fn restart_after_crash(app: &AppHandle, server_id: &str) {
    static RECENT: Mutex<Option<HashMap<String, Vec<SystemTime>>>> = Mutex::new(None);
    const WINDOW: Duration = Duration::from_secs(600);
    const MOST: usize = 3;
    fn wanted(app: &AppHandle, id: &str) -> Option<ServerInstance> {
        load_instances(app)
            .ok()
            .and_then(|all| all.into_iter().find(|one| one.id == id))
            .filter(|one| one.crash_restart && one.remote_host.is_empty() && one.panel_host.is_empty())
    }
    if wanted(app, server_id).is_none() {
        return;
    }
    let tries = {
        let mut guard = RECENT.locked();
        let map = guard.get_or_insert_with(HashMap::new);
        let list = map.entry(server_id.to_string()).or_default();
        let now = SystemTime::now();
        list.retain(|at| now.duration_since(*at).map(|gap| gap < WINDOW).unwrap_or(false));
        if list.len() >= MOST {
            None
        } else {
            list.push(now);
            Some(list.len())
        }
    };
    let Some(tries) = tries else {
        let _ = announce(app, server_id, "Crash", "Auto-restart stopped after three crashes within 10 minutes. Please check the logs.");
        record_audit(app, server_id, "Server", "Auto-restart stopped", "Crashed three times within 10 minutes.");
        return;
    };
    let app = app.clone();
    let id = server_id.to_string();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(5));
        let Some(instance) = wanted(&app, &id) else {
            return;
        };
        let state = app.state::<AppState>();
        let approved = if instance.start_script.trim().is_empty() {
            Ok(String::new())
        } else {
            tauri::async_runtime::block_on(approve_script(&app, &instance, false))
        };
        match approved.and_then(|_| start_instance_inner(app.clone(), &state, id.clone())) {
            Ok(()) => {
                let note = format!("Restarted after a crash ({tries}/{MOST}).");
                let _ = announce(&app, &id, "Crash", &note);
                record_audit(&app, &id, "Server", "Auto-restart after crash", &note);
                note_run(&app, &id, "restart", &note);
            }
            Err(reason) if reason.contains("already running") => {}
            Err(reason) => {
                let _ = announce(&app, &id, "Crash", &format!("Auto-restart failed: {reason}"));
                record_audit(&app, &id, "Server", "Auto-restart failed", &reason);
            }
        }
    });
}

pub(crate) fn start_marked_servers(app: &AppHandle) {
    let Ok(instances) = load_instances(app) else {
        return;
    };
    let marked: Vec<ServerInstance> = instances
        .into_iter()
        .filter(|instance| instance.start_with_app && instance.remote_host.is_empty() && instance.panel_host.is_empty())
        .collect();
    if marked.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    for instance in marked {
        let approved = if instance.start_script.trim().is_empty() {
            Ok(String::new())
        } else {
            tauri::async_runtime::block_on(approve_script(app, &instance, false))
        };
        if let Err(reason) = approved.and_then(|_| start_instance_inner(app.clone(), &state, instance.id.clone())) {
            record_audit(app, &instance.id, "Server", "Start with app failed", &reason);
        }
        thread::sleep(Duration::from_secs(3));
    }
}

pub(crate) fn ensure_folder_present(instance: &ServerInstance) -> Result<(), String> {
    if Path::new(&instance.path).is_dir() {
        return Ok(());
    }
    let path = &instance.path;
    Err(format!(
        "The server folder {path} is missing. It may have been moved, renamed or deleted, or its drive is unplugged. Put it back, or remove the server from the list."
    ))
}

pub(crate) fn log_event(id: &str, line: String, err: bool) -> ServerLogEvent {
    ServerLogEvent {
        server_id: id.to_string(),
        noise: false,
        stream: if err { "stderr" } else { "stdout" }.into(),
        ansi: if line.contains('\u{1b}') { line.clone() } else { String::new() },
        line: strip_ansi(&line),
        by: String::new(),
    }
}

pub(crate) fn hold_process(
    state: &AppState,
    id: &str,
    console: server::keeper::Console,
    pid: u32,
    started_at: SystemTime,
    ready: bool,
    stopping: bool,
) {
    state.processes.locked().insert(
        id.to_string(),
        ManagedProcess {
            console,
            pid,
            started_at,
            stop_requested_at: stopping.then(SystemTime::now),
            ready,
            stop_when_ready: false,
            stop_from_log: false,
            crash_seen: false,
        },
    );
}

pub(crate) fn hold_own(app: &AppHandle, state: &AppState, id: &str, shell: bool, mut command: Command) -> Result<(), String> {
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("Could not start the server: {error}"))?;
    app::child_job::bind(&child);
    fn follow(app: &AppHandle, id: &str, output: impl std::io::Read + Send + 'static, err: bool) {
        let (app, id) = (app.clone(), id.to_string());
        let logs = app.state::<AppState>().logs.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                publish_log(&app, &logs, log_event(&id, line, err));
            }
        });
    }
    if let Some(output) = child.stdout.take() {
        follow(app, id, output, false);
    }
    if let Some(output) = child.stderr.take() {
        follow(app, id, output, true);
    }
    let pid = child.id();
    if shell {
        watch_script_shell(pid);
    }
    hold_process(state, id, server::keeper::Console::Own(child), pid, SystemTime::now(), false, false);
    Ok(())
}

pub(crate) fn hold_kept(app: &AppHandle, state: &AppState, id: &str, shell: bool, kept: server::keeper::Kept, ear: server::keeper::Ear) {
    let (pid, started, ready, stopping) = (kept.pid, kept.started, kept.ready, kept.stopping);
    if shell {
        watch_script_shell(pid);
    }
    hold_process(state, id, server::keeper::Console::Kept(kept), pid, started, ready, stopping);
    let (app, id) = (app.clone(), id.to_string());
    let logs = state.logs.clone();
    thread::spawn(move || {
        ear.listen(|lines| restore_log(&app, &logs, &id, lines), |one| publish_log(&app, &logs, log_event(&id, one.text, one.err)));
    });
}

pub(crate) fn restore_log(app: &AppHandle, logs: &Mutex<HashMap<String, Vec<ServerLogEvent>>>, id: &str, lines: Vec<server::keeper::Said>) {
    if lines.is_empty() {
        return;
    }
    let mut events: Vec<ServerLogEvent> = lines.into_iter().map(|one| log_event(id, one.text, one.err)).collect();
    for event in &mut events {
        event.noise = server::doctor::harmless(&event.line.to_ascii_lowercase());
        if is_ready_line(&event.line) {
            mark_ready(app, id);
        }
        if is_stop_line(&event.line) {
            mark_stop_intended(app, id);
        }
        if is_crash_line(&event.line) {
            mark_crash_seen(app, id);
        }
    }
    let limit = read_app_settings(app).console_line_limit as usize;
    events.drain(..events.len().saturating_sub(limit));
    logs.locked().insert(id.to_string(), events);
    let _ = app.emit("server-log-restored", id);
}

pub(crate) fn attach_kept_servers(app: &AppHandle) {
    let Ok(data) = app.path().monolab_data_dir() else { return };
    let state = app.state::<AppState>();
    let instances = load_instances(app).unwrap_or_default();
    for note in server::keeper::notes(&data) {
        let id = note.id.clone();
        let Some(instance) = instances.iter().find(|one| one.id == id) else { continue };
        match server::keeper::attach(&note) {
            Ok((kept, ear)) => {
                hold_kept(app, &state, &id, !instance.start_script.trim().is_empty(), kept, ear);
                record_audit(app, &id, "Server", "Reconnected", "The server kept running while the app was closed.");
                let running = serde_json::json!({ "serverId": id, "status": "running" });
                remember_for_web(app, "server-status", &running);
                let _ = app.emit("server-status", running);
                watch_process(app.clone(), state.processes.clone(), state.crashed.clone(), id);
            }
            Err(_) => {
                note.forget();
                let Some(ended) = &note.ended else { continue };
                let ran = ended.at.saturating_sub(note.started) / 60_000;
                if note.stopping || ended.code == Some(0) {
                    note_run(app, &id, "stop", &format!("Ran {ran} min"));
                    continue;
                }
                let code = ended.code.map_or("?".into(), |code: i32| code.to_string());
                state.crashed.locked().insert(id.clone(), format!("exit code {code}"));
                let _ = announce(app, &id, "Crash", "The server process crashed while the app was closed.");
                note_run(app, &id, "crash", &format!("exit code {code} · ran {ran} min"));
                restart_after_crash(app, &id);
            }
        }
    }
    thread::spawn(move || server::keeper::tidy(&data));
}

pub(crate) fn start_instance_inner(app: AppHandle, state: &AppState, id: String) -> Result<(), String> {
    if state.processes.locked().contains_key(&id) {
        return Err("This server is already running.".into());
    }
    let _hold = app::locks::hold_server(&id)?;
    state.crashed.locked().remove(&id);
    state.pregen.locked().remove(&id);
    state.logs.locked().remove(&id);
    let instance = load_instances(&app)?.into_iter().find(|instance| instance.id == id).ok_or("Server not found.")?;
    ensure_folder_present(&instance)?;
    ensure_port_available(port_from_properties(&instance))?;
    apply_pending_addons(&app, &instance)?;
    let instance = instance_by_id(&app, &id)?;
    if let Ok(all) = load_instances(&app) {
        server::shared_lists::merge_before_start(&app, &instance, &all, server::commands::player_lists_dir);
    }
    server::conduct::before_start(&app, &instance);
    if addons::pumpkin::is_pumpkin(&instance.core) && instance.version == addons::forks::PUMPKIN_FORK {
        app::updates::before_pumpkin_start(&app, Path::new(&instance.path), instance.server_jar.as_deref());
    }
    if addons::pumpkin::is_pumpkin(&instance.core)
        && server::events::installed_addon(Path::new(&instance.path), server::events::AddonKind::Pumpkin).is_some()
    {
        if let Err(error) = server::events::write_timezone(Path::new(&instance.path)) {
            eprintln!("[pumpkin] timezone.json: {error}");
        }
    }
    let custom = instance.custom_command.trim();
    let script = instance.start_script.trim();
    let command = if !script.is_empty() {
        let name = check_script_name(script, false)?;
        if !Path::new(&instance.path).join(&name).is_file() {
            return Err(format!("Start file {name} was not found in the server folder."));
        }
        let mut command = hidden_command("cmd");
        command.current_dir(&instance.path).arg("/c").arg(format!(".\\{name}"));
        command
    } else if !custom.is_empty() && instance.core != "Pumpkin" {
        let (program, rest) = server::launch::custom_command(custom)?;
        let java = if program == "java" { PathBuf::from("java") } else { PathBuf::from(&program) };
        if program != "java" {
            server::launch::verify_java(&java, server::java::ask_java_major)?;
        }
        let mut command = hidden_command(&java);
        command.current_dir(&instance.path);
        if !rest.iter().any(|token| token.starts_with("-Dstdout.encoding")) {
            command.arg("-Dstdout.encoding=UTF-8").arg("-Dstderr.encoding=UTF-8");
        }
        command.args(CONSOLE_FLAGS);
        command.args(rest);
        command
    } else if instance.core == "Pumpkin" {
        let exe = instance
            .server_jar
            .clone()
            .map(PathBuf::from)
            .filter(|path| path.is_file())
            .or_else(|| {
                let guess = Path::new(&instance.path).join(server::cores::PUMPKIN_EXE);
                guess.is_file().then_some(guess)
            })
            .ok_or("The Pumpkin executable is missing. Recreate the server or put the file in the server folder.")?;
        let mut command = hidden_command(exe);
        command.current_dir(&instance.path);
        command
    } else if instance.launch_mode == "script" || needs_args_file(&instance) {
        update_script_memory(
            &Path::new(&instance.path).join("user_jvm_args.txt"),
            instance.max_memory_mib,
            instance.min_memory_mib,
            &instance.jvm_args,
            "",
        )?;
        let args_file = script_args_file(Path::new(&instance.path))?;
        let java = resolve_java_runtime(&app, &instance.core, &instance.version, &instance.java_path)?;
        let mut command = hidden_command(java);
        command
            .current_dir(&instance.path)
            .arg("-Dstdout.encoding=UTF-8")
            .arg("-Dstderr.encoding=UTF-8")
            .args(CONSOLE_FLAGS)
            .arg("@user_jvm_args.txt")
            .arg(format!("@{args_file}"))
            .arg("nogui");
        command
    } else {
        let jar = instance
            .server_jar
            .clone()
            .map(PathBuf::from)
            .or_else(|| find_jar(Path::new(&instance.path)))
            .ok_or("No .jar to run. Put a jar in the server folder and try again.")?;
        if !jar.is_file() {
            return Err("The registered server jar was not found.".into());
        }
        let java = resolve_java_runtime(&app, &instance.core, &instance.version, &instance.java_path)?;
        let mut command = hidden_command(java);
        command
            .current_dir(&instance.path)
            .arg(format!("-Xms{}M", sane_min_memory(instance.min_memory_mib, instance.max_memory_mib)))
            .arg(format!("-Xmx{}M", instance.max_memory_mib))
            .arg("-Dstdout.encoding=UTF-8")
            .arg("-Dstderr.encoding=UTF-8")
            .args(CONSOLE_FLAGS);
        if instance.jvm_args.trim().is_empty() {
            command.arg("-XX:+UseG1GC");
        }
        for argument in server::launch::jvm_arguments(&instance.jvm_args)? {
            command.arg(argument);
        }
        command.arg("-jar").arg(&jar);
        if !server::kinds::is_proxy(&instance.core) {
            command.arg("nogui");
        }
        command
    };
    let server_id = instance.id.clone();
    let shell = !instance.start_script.trim().is_empty();
    let kept = if cfg!(windows) {
        let exe = std::env::current_exe().map_err(|error| error.to_string());
        let data = app.path().monolab_data_dir().map_err(|error| error.to_string());
        match exe.and_then(|exe| Ok((exe, data?))) {
            Ok((exe, data)) => server::keeper::launch(&data, &exe, &server_id, &command),
            Err(error) => Err(server::keeper::Failure::Keeper(error)),
        }
    } else {
        Err(server::keeper::Failure::Keeper(String::new()))
    };
    match kept {
        Ok((kept, ear)) => hold_kept(&app, state, &server_id, shell, kept, ear),
        Err(server::keeper::Failure::Server(error)) => return Err(format!("Could not start the server: {error}")),
        Err(server::keeper::Failure::Keeper(error)) => {
            if !error.is_empty() {
                record_audit(&app, &server_id, "Server", "Started inside the app", &format!("It stops when the app updates. ({error})"));
            }
            hold_own(&app, state, &server_id, shell, command)?;
        }
    }
    let _ = app.emit("server-status", serde_json::json!({ "serverId": instance.id, "status": "running" }));
    remember_for_web(&app, "server-status", &serde_json::json!({ "serverId": instance.id, "status": "running" }));
    monolink::team::report(&app, &instance.id, "server_started", serde_json::json!({}));
    record_audit(&app, &instance.id, "Server", "Server start", "Server process started.");
    mark_last_run(&app, &instance.id);
    note_run(&app, &server_id, "start", "");
    watch_process(app, state.processes.clone(), state.crashed.clone(), server_id);
    Ok(())
}

pub(crate) async fn restart_instance_as(app: AppHandle, state: &AppState, id: String, trusted: bool) -> Result<(), String> {
    if panel_power(&app, state, &id, "restart").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        return restart_remote(&app, state, &instance, trusted).await;
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.start_script.trim().is_empty() {
        approve_script(&app, &instance, trusted).await?;
    }
    request_stop(&app, state, &id)?;
    let waited = std::time::Instant::now();
    loop {
        {
            let processes = state.processes.locked();
            if !processes.contains_key(&id) {
                break;
            }
        }
        if waited.elapsed() > Duration::from_secs(180) {
            return Err("Timed out waiting for the stop. Try End task.".into());
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    record_audit(&app, &id, "Server", "Restart", "Stops, then starts again.");
    start_instance_inner(app, state, id)?;
    Ok(())
}

pub(crate) async fn restart_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance, trusted: bool) -> Result<(), String> {
    if !instance.start_script.trim().is_empty() {
        approve_script(app, instance, trusted).await?;
    }
    let id = instance.id.clone();
    let host = instance.remote_host.clone();
    let live = state.remote_running.locked().get(&id).cloned();
    let mut restarting = None;
    if let Some(live) = live {
        if live.session.is_empty() {
            return Err(format!(
                "This server wasn't started by the app (pid {}), so the console can't attach. Stop it on Ubuntu, then press Start.",
                live.pid
            ));
        }
        remote::send_line(app, &host, &id, "stop", Some(live.session.clone())).await?;
        restarting = Some(Applying::mark(app, &id));
        server::runlog::asked_to_stop(&id);
        record_audit(app, &id, "Server", "Restart via SSH", "Stops, then starts again.");
        let _ = app.emit("server-status", serde_json::json!({ "serverId": id, "status": "stopping" }));
        let waited = std::time::Instant::now();
        let who = [(id.clone(), instance.path.clone())];
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if let Ok(seen) = remote::live_state_checked(app, &host, &who).await {
                if !seen.contains_key(&id) {
                    break;
                }
            }
            if waited.elapsed() > Duration::from_secs(180) {
                return Err("Timed out waiting for the stop. Try End task.".into());
            }
        }
        state.remote_running.locked().remove(&id);
        state.remote_starting.locked().remove(&id);
    }
    let started = start_remote(app, state, instance, trusted).await;
    drop(restarting);
    started
}

pub(crate) fn request_stop(app: &AppHandle, state: &AppState, id: &str) -> Result<bool, String> {
    let mut processes = state.processes.locked();
    let process = processes.get_mut(id).ok_or("The server is not running.")?;
    let deferred = !process.ready;
    if deferred {
        process.stop_when_ready = true;
    } else {
        process.send_stop()?;
    }
    process.stop_requested_at = Some(SystemTime::now());
    let _ = app.emit("server-status", serde_json::json!({ "serverId": id, "status": "stopping" }));
    record_audit(
        app,
        id,
        "Server",
        "Stop requested",
        if deferred { "Stop is queued until startup finishes." } else { "Sent stop to the console." },
    );
    Ok(deferred)
}

pub(crate) fn write_console(state: &AppState, id: &str, line: &str) -> Result<(), String> {
    let mut processes = state.processes.locked();
    let process = processes.get_mut(id).ok_or("The server is not running.")?;
    if is_stop_command(line) && process.stop_requested_at.is_none() {
        process.stop_requested_at = Some(SystemTime::now());
    }
    let line = server::launch::console_line(line)?;
    if is_stop_command(&line) {
        process.console.tell("stopping");
    }
    process.console.send(&format!("{line}\n")).map_err(|error| format!("Could not send the command: {error}"))?;
    Ok(())
}

pub(crate) async fn send_console_command_inner(
    app: &AppHandle,
    state: &State<'_, AppState>,
    id: &str,
    command: &str,
) -> Result<(), String> {
    let (app, state, id, command) = (app.clone(), state, id.to_string(), command.to_string());
    if let Some((_, api, target)) = panel_instance(&app, &id)? {
        api.command(&target, &server::launch::console_line(&command)?).await?;
        record_audit(&app, &id, "Console", "Command via panel", &command);
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        remote::send_line(&app, &instance.remote_host, &id, &server::launch::console_line(&command)?, session_of(state, &id)).await?;
        record_audit(&app, &id, "Console", "Send console command (SSH)", "Command contents are not stored in the audit log for security.");
        return Ok(());
    }
    write_console(state, &id, &command)?;
    record_audit(&app, &id, "Console", "Console command", "Command contents are not stored in the audit log for security.");
    Ok(())
}

pub(crate) fn instance_by_id(app: &AppHandle, id: &str) -> Result<ServerInstance, String> {
    load_instances(app)?.into_iter().find(|instance| instance.id == id).ok_or("Server not found.".into())
}

pub(crate) fn ensure_stopped(state: &AppState, id: &str) -> Result<(), String> {
    if state.processes.locked().contains_key(id) {
        Err("Stop the server completely before changing data.".into())
    } else {
        Ok(())
    }
}

pub(crate) fn restore_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("restore"))
}

pub(crate) fn editable_file(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|one| one.to_str()) else {
        return true;
    };
    !matches!(
        extension.to_ascii_lowercase().as_str(),
        "jar"
            | "zip"
            | "gz"
            | "7z"
            | "rar"
            | "exe"
            | "dll"
            | "mca"
            | "dat"
            | "dat_old"
            | "nbt"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "mp3"
            | "ogg"
            | "wav"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
            | "pdf"
            | "db"
            | "mv"
            | "lock"
            | "class"
            | "so"
            | "dylib"
            | "bin"
            | "hprof"
            | "jfr"
            | "pyc"
            | "tar"
            | "xz"
            | "bz2"
            | "zst"
            | "mp4"
            | "webm"
            | "pump"
            | "mcr"
    )
}

pub(crate) fn looks_binary(text: &str) -> bool {
    let head: Vec<char> = text.chars().take(8192).collect();
    let broken = head.iter().filter(|one| **one == '\u{FFFD}').count();
    head.contains(&'\0') || broken * 20 > head.len().max(1)
}

pub(crate) fn send_process_command(state: &AppState, id: &str, command: &str) -> Result<bool, String> {
    let mut processes = state.processes.locked();
    let Some(process) = processes.get_mut(id) else {
        return Ok(false);
    };
    let command = server::launch::console_line(command)?;
    process.console.send(&format!("{command}\n")).map_err(|error| format!("Could not send the server command: {error}"))?;
    Ok(true)
}

pub(crate) fn start_backup_scheduler(app: AppHandle) {
    {
        let handle = app.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(30));
            run_due_tasks(&handle);
        });
    }
}

#[cfg(test)]
mod crash_restart_tests {
    use super::*;

    #[test]
    fn tells_a_stop_from_a_crash() {
        assert!(is_stop_line("[12:00:01] [Server thread/INFO]: Stopping the server"));
        assert!(is_stop_line("[12:00:01 INFO]: [Steve: Stopping the server...]"));
        assert!(is_stop_line("[12:00:01 INFO]: Steve issued server command: /stop"));
        assert!(is_stop_line("[12:00:01 INFO]: Shutting down the proxy..."));
        assert!(!is_stop_line("[12:00:01] [Server thread/INFO]: Stopping server"));
        assert!(!is_stop_line("[12:00:01] [Server Watchdog/ERROR]: The server has stopped responding!"));
        assert!(is_stop_command("stop"));
        assert!(is_stop_command(" /stop "));
        assert!(is_stop_command("end"));
        assert!(!is_stop_command("stopsound @a"));
        assert!(!is_stop_command("say stop it"));
    }

    #[test]
    fn sees_a_crash_even_when_a_stop_follows() {
        assert!(is_crash_line("[12:00:01] [Server thread/ERROR]: Encountered an unexpected exception"));
        assert!(is_crash_line(
            "[12:00:01] [Server thread/ERROR]: This crash report has been saved to: C:\\server\\crash-reports\\crash.txt"
        ));
        assert!(is_crash_line("[12:00:01] [Server Watchdog/FATAL]: Considering it to be crashed, server will forcibly shutdown."));
        assert!(is_crash_line("java.lang.OutOfMemoryError: Java heap space"));
        assert!(!is_crash_line("[12:00:01] [Server thread/INFO]: Stopping the server"));
        assert!(!is_crash_line("[12:00:01] [Server thread/WARN]: Can't keep up! Is the server overloaded?"));
    }
}
