use crate::app::locks::LockExt;
use crate::*;

pub(crate) async fn far_log_files(app: &AppHandle, instance: &ServerInstance) -> Vec<remote::FileRow> {
    if !instance.panel_host.is_empty() {
        return match panel_of(app, instance) {
            Ok((api, target)) => files::pfs::log_files(&api, &target).await,
            Err(_) => Vec::new(),
        };
    }
    remote::log_files(app, &instance.remote_host, &instance.path).await
}

pub(crate) async fn far_read_log(app: &AppHandle, instance: &ServerInstance, name: &str, lines: u32) -> Result<String, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return files::pfs::read_log(&api, &target, name, lines).await;
    }
    remote::read_log(app, &instance.remote_host, &instance.path, name, lines).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn send_console_command(app: AppHandle, state: State<'_, AppState>, id: String, command: String) -> Result<(), String> {
    send_console_command_inner(&app, &state, &id, &command).await?;
    remember_sent_command(&app, &state, &id, &command);
    Ok(())
}

pub(crate) fn remember_sent_command(app: &AppHandle, state: &AppState, id: &str, command: &str) {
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

pub(crate) fn parse_log_entry(line: String, source: &str) -> ParsedLogEntry {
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

pub(crate) async fn shared_lines(app: &AppHandle, id: &str, file_name: &str, only: Option<Vec<String>>) -> Result<Vec<String>, String> {
    match only {
        Some(lines) if lines.is_empty() => Err("There are no lines to share.".into()),
        Some(lines) => Ok(lines),
        None => log_lines_of(app, id, file_name, 200_000).await,
    }
}

pub(crate) async fn log_lines_of(app: &AppHandle, id: &str, file_name: &str, limit: u32) -> Result<Vec<String>, String> {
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
