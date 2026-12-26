use crate::*;

pub(crate) async fn lag_report(app: &AppHandle, state: &AppState, id: &str) -> Result<server::lag::LagDiagnosis, String> {
    let app = app.clone();
    let id = id.to_string();
    let instance = instance_by_id(&app, &id)?;
    let server = Path::new(&instance.path);
    let far = is_far(&instance);
    let live = if far { read_live(app.clone(), id.clone()).await.ok().flatten() } else { server::events::read_live(server) };
    let (machine_memory_mib, cpu_percent) = if far {
        (0, None)
    } else {
        let pid = state.processes.locked().get(&id).map(|process| process.pid);
        let mut system = state.system.locked();
        system.refresh_memory();
        let machine = system.total_memory() / 1024 / 1024;
        let cpu = pid.map(|pid| {
            system.refresh_processes_specifics(
                sysinfo::ProcessesToUpdate::All,
                true,
                sysinfo::ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            process_tree_usage(&system, Pid::from_u32(pid)).0
        });
        (machine, cpu)
    };
    let properties = if addons::pumpkin::is_pumpkin(&instance.core) {
        String::new()
    } else if far {
        far_read(&app, &instance, "server.properties").await.unwrap_or_default()
    } else {
        fs::read_to_string(server.join("server.properties")).unwrap_or_default()
    };
    let property = |key: &str| -> Option<u32> {
        properties.lines().find_map(|line| {
            let (name, value) = line.trim().split_once('=')?;
            (name.trim() == key).then(|| value.trim().parse::<u32>().ok())?
        })
    };
    let perf = perf_history(app.clone(), id.clone(), String::new()).unwrap_or_default();
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0);
    let mut found = server::lag::diagnose(&server::lag::Input {
        live: live.as_ref(),
        max_memory_mib: u64::from(instance.max_memory_mib),
        machine_memory_mib,
        cpu_percent,
        view_distance: property("view-distance"),
        simulation_distance: property("simulation-distance"),
        jvm_args: &instance.jvm_args,
        perf: &perf,
        now_ms,
    });
    let mut info = if far {
        let mut has_jar = false;
        for folder in ["mods", "plugins"] {
            if let Ok(rows) = far_list(&app, &instance, folder).await {
                has_jar |= rows.iter().any(|row| !row.directory && server::spark::jar_name_is_spark(&row.name));
            }
        }
        server::spark::info_with(&instance.core, &instance.version, has_jar)
    } else {
        server::spark::info(&instance.core, &instance.version, server)
    };
    info.report = state.spark_reports.locked().get(&id).cloned();
    found.spark = Some(info);
    Ok(found)
}

pub(crate) const LAG_ALERT_COOLDOWN_SECS: u64 = 600;

pub(crate) const RELOOK_EVERY: u64 = 60;

pub(crate) async fn relook_remote(app: &AppHandle, instances: &[ServerInstance], looked: &mut HashMap<String, u64>) {
    let now = unix_now();
    for one in instances.iter().filter(|one| !one.remote_host.is_empty()) {
        if ssh_paused(app, &one.remote_host) {
            continue;
        }
        if one.core != server::sniff::UNKNOWN && looks_like_version(&one.version) {
            continue;
        }
        let last = looked.entry(one.id.clone()).or_insert(0);
        if now.saturating_sub(*last) < RELOOK_EVERY {
            continue;
        }
        *last = now;
        let found = match remote::detect(app, &one.remote_host, &one.path).await {
            Ok(found) => found,
            Err(error) => {
                eprintln!("[remote] relook {}: {error}", one.name);
                continue;
            }
        };
        let fresh_core = found.core != server::sniff::UNKNOWN && one.core == server::sniff::UNKNOWN;
        let fresh_version = looks_like_version(&found.version) && !looks_like_version(&one.version);
        if !fresh_core && !fresh_version {
            continue;
        }
        let _store = lock_instance_store();
        let Ok(mut list) = load_instances(app) else {
            continue;
        };
        let Some(mine) = list.iter_mut().find(|item| item.id == one.id) else {
            continue;
        };
        if fresh_core {
            mine.core = found.core.clone();
        }
        if fresh_version {
            mine.version = found.version.clone();
        }
        let _ = save_instances(app, &list);
    }
}

pub(crate) const SSH_GIVE_UP_AFTER: u32 = 3;

pub(crate) fn ssh_paused(app: &AppHandle, host: &str) -> bool {
    app.state::<AppState>().remote_failures.locked().get(host).is_some_and(|failed| *failed >= SSH_GIVE_UP_AFTER)
}

pub(crate) fn start_remote_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut looked: HashMap<String, u64> = HashMap::new();
        let mut answered: HashMap<String, std::time::Instant> = HashMap::new();
        let kick = app.state::<AppState>().remote_kick.clone();
        let mut first = true;
        let mut rounds: u64 = 0;
        loop {
            if !first {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                    _ = kick.notified() => {}
                }
            }
            first = false;
            let instances = load_instances(&app).unwrap_or_default();
            let mut alive: HashMap<String, remote::Live> = HashMap::new();
            let mut blind: Vec<String> = Vec::new();
            let mut by_host: HashMap<String, Vec<(String, String)>> = HashMap::new();
            for one in instances.iter().filter(|one| !one.remote_host.is_empty()) {
                by_host.entry(one.remote_host.clone()).or_default().push((one.id.clone(), one.path.clone()));
            }
            for (host, servers) in by_host {
                const KEEP_BLIND: Duration = Duration::from_secs(30);
                if ssh_paused(&app, &host) {
                    continue;
                }
                match remote::live_state_checked(&app, &host, &servers).await {
                    Ok(found) => {
                        app.state::<AppState>().remote_failures.locked().remove(&host);
                        alive.extend(found);
                        answered.insert(host.clone(), std::time::Instant::now());
                        app.state::<AppState>().remote_unreachable.locked().remove(&host);
                    }
                    Err(_) => {
                        *app.state::<AppState>().remote_failures.locked().entry(host.clone()).or_insert(0) += 1;
                        app.state::<AppState>().remote_unreachable.locked().insert(host.clone());
                        let fresh = answered.get(&host).is_some_and(|when| when.elapsed() < KEEP_BLIND);
                        if fresh {
                            blind.push(host.clone());
                        }
                    }
                }
                app.state::<AppState>().remote_checked.locked().insert(host);
            }
            relook_remote(&app, &instances, &mut looked).await;
            let state = app.state::<AppState>();
            {
                let mut have = state.remote_running.locked();
                let mut starting = state.remote_starting.locked();
                for one in instances.iter().filter(|one| blind.contains(&one.remote_host)) {
                    if let Some(kept) = have.get(&one.id).cloned() {
                        alive.entry(one.id.clone()).or_insert(kept);
                    }
                }
                for (id, since) in starting.iter() {
                    if since.elapsed() < Duration::from_secs(10) && !alive.contains_key(id) {
                        if let Some(one) = have.get(id).cloned() {
                            alive.insert(id.clone(), one);
                        }
                    }
                }
                starting.retain(|id, _| alive.contains_key(id));
                if rounds > 0 {
                    for one in instances.iter().filter(|one| !one.remote_host.is_empty() && !blind.contains(&one.remote_host)) {
                        let was = have.contains_key(&one.id);
                        let now = alive.contains_key(&one.id);
                        let reachable = !state.remote_unreachable.locked().contains(&one.remote_host);
                        if was && !now && reachable {
                            if server::runlog::take_asked(&one.id) {
                                note_run(&app, &one.id, "stop", "");
                            } else {
                                note_run(&app, &one.id, "crash", "Stopped without a stop request (crash or stopped outside the app)");
                            }
                        } else if !was && now {
                            server::runlog::started(&one.id);
                            note_run(&app, &one.id, "start", "");
                        }
                    }
                }
                rounds += 1;
                *have = alive.clone();
            }
            for one in instances.iter().filter(|one| alive.contains_key(&one.id)) {
                if !app.state::<AppState>().remote_tailing.locked().insert(one.id.clone()) {
                    continue;
                }
                let app = app.clone();
                let id = one.id.clone();
                let host = one.remote_host.clone();
                let folder = one.path.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let logs = state.logs.clone();
                    let running = state.remote_running.clone();
                    let mine = id.clone();
                    let app_for_lines = app.clone();
                    let starting = state.remote_starting.clone();
                    let tail_began = std::time::Instant::now();
                    let backlog_is_fresh = starting
                        .lock()
                        .ok()
                        .and_then(|have| have.get(&id).map(|since| since.elapsed() > Duration::from_millis(2500)))
                        .unwrap_or(false);
                    let result = remote::tail_log(
                        &app,
                        &host,
                        &folder,
                        |line| {
                            if is_ready_line(&line) && (backlog_is_fresh || tail_began.elapsed() > Duration::from_millis(1500)) {
                                if let Ok(mut have) = starting.lock() {
                                    have.remove(&mine);
                                }
                            }
                            publish_log(
                                &app_for_lines,
                                &logs,
                                ServerLogEvent {
                                    server_id: mine.clone(),
                                    line,
                                    stream: "stdout".into(),
                                    noise: false,
                                    ansi: String::new(),
                                    by: String::new(),
                                },
                            );
                        },
                        || running.lock().map(|have| have.contains_key(&id)).unwrap_or(false),
                    )
                    .await;
                    if let Err(error) = result {
                        eprintln!("[remote] tail: {error}");
                    }
                    app.state::<AppState>().remote_tailing.locked().remove(&id);
                });
            }
        }
    });
}

pub(crate) fn start_lag_watcher(app: AppHandle) {
    struct Watch {
        low_since: Option<u64>,
        last_notified: u64,
        recovered: bool,
    }
    thread::spawn(move || {
        let mut watches: HashMap<String, Watch> = HashMap::new();
        loop {
            thread::sleep(Duration::from_secs(10));
            let state = app.state::<AppState>();
            let running: Vec<String> = state.processes.locked().keys().cloned().collect();
            watches.retain(|id, _| running.contains(id));
            let now = unix_now();
            let settings = read_app_settings(&app);
            for id in running {
                if settings.lag_tps == 0 || settings.lag_quiet.contains(&id) {
                    watches.remove(&id);
                    continue;
                }
                let Ok(instance) = instance_by_id(&app, &id) else { continue };
                let Some(tps) = server::events::read_live(Path::new(&instance.path)).and_then(|live| live.tps) else { continue };
                let watch = watches.entry(id.clone()).or_insert(Watch { low_since: None, last_notified: 0, recovered: true });
                if tps >= server::lag::LAGGY_TPS {
                    watch.recovered = true;
                }
                if tps >= f64::from(settings.lag_tps) {
                    watch.low_since = None;
                    continue;
                }
                let since = *watch.low_since.get_or_insert(now);
                if now.saturating_sub(since) < u64::from(settings.lag_minutes) * 60
                    || !watch.recovered
                    || now.saturating_sub(watch.last_notified) < LAG_ALERT_COOLDOWN_SECS
                {
                    continue;
                }
                watch.last_notified = now;
                watch.recovered = false;
                let findings = tauri::async_runtime::block_on(lag_report(&app, &state, &id))
                    .map(|report| report.findings.into_iter().take(3).collect::<Vec<_>>())
                    .unwrap_or_default();
                let payload = serde_json::json!({
                    "serverId": id,
                    "name": instance.name,
                    "tps": tps,
                    "findings": findings,
                });
                remember_for_web(&app, "server-lag", &payload);
                let _ = app.emit("server-lag", payload);
                app::webhook::send(&app, &id, &instance.name, "lag", &format!("Lagging: {tps:.1} TPS."));
            }
        }
    });
}
