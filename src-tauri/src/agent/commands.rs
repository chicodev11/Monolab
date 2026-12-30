use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn agent_read_memo(app: AppHandle, id: String) -> Result<String, String> {
    instance_by_id(&app, &id)?;
    memo_for_agent(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) fn agent_update_todo(
    app: AppHandle,
    id: String,
    action: String,
    todo: Option<String>,
    text: Option<String>,
    status: Option<String>,
    assignee: Option<String>,
) -> Result<String, String> {
    instance_by_id(&app, &id)?;
    update_todo(
        &app,
        &id,
        &server::memo::TodoChange {
            action: &action,
            todo: todo.as_deref(),
            words: text.as_deref(),
            status: status.as_deref(),
            assignee: assignee.as_deref(),
            by: "AI",
        },
    )
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_info(app: AppHandle, server: String) -> Result<agent::claude_agent::ClaudeInfo, String> {
    agent::claude_agent::info(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_version(app: AppHandle) -> Result<String, String> {
    agent::claude_agent::version(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_update(app: AppHandle) -> Result<String, String> {
    agent::claude_agent::update(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_open_folder(app: AppHandle, server: String) -> Result<(), String> {
    agent::claude_agent::open_folder(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_workspace_list(app: AppHandle, server: String, path: String) -> Result<Vec<BrowseEntry>, String> {
    let dir = agent::claude_agent::workspace_path(&app, &server, &path)?;
    let here = path.trim().trim_matches(['/', '\\']).replace('\\', "/");
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|error| error.to_string())?.flatten().take(1000) {
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        let modified_at =
            meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|since| since.as_secs()).unwrap_or(0);
        out.push(BrowseEntry {
            path: if here.is_empty() { name.clone() } else { format!("{here}/{name}") },
            editable: !meta.is_dir() && editable_file(Path::new(&name)),
            is_dir: meta.is_dir(),
            size_bytes: if meta.is_dir() { 0 } else { meta.len() },
            modified_at,
            item_count: 0,
            name,
        });
    }
    Ok(out)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_workspace_read(app: AppHandle, server: String, path: String) -> Result<String, String> {
    let file = agent::claude_agent::workspace_path(&app, &server, &path)?;
    let meta = std::fs::metadata(&file).map_err(|error| error.to_string())?;
    if meta.is_dir() {
        return Err("That is a folder.".into());
    }
    if meta.len() > 2 * 1024 * 1024 {
        return Err("This file is too big to show here.".into());
    }
    let bytes = std::fs::read(&file).map_err(|error| error.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_accounts(app: AppHandle, server: String) -> agent::claude_accounts::ClaudeAccounts {
    agent::claude_accounts::list(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_add(app: AppHandle, name: String) -> Result<String, String> {
    agent::claude_accounts::add(&app, &name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_rename(app: AppHandle, id: String, name: String) -> Result<(), String> {
    agent::claude_accounts::rename(&app, &id, &name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_remove(app: AppHandle, id: String) -> Result<(), String> {
    agent::claude_accounts::remove(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_logout(app: AppHandle, id: String) -> Result<(), String> {
    agent::claude_accounts::logout(&app, &id)?;
    agent::claude_chat::close_all();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn claude_account_login(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent::claude_accounts::login(&app, &id)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_login_code(code: String) -> Result<(), String> {
    agent::claude_accounts::login_code(&code)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_login_cancel() {
    agent::claude_accounts::login_cancel()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_account_use(app: AppHandle, server: String, id: String) -> Result<(), String> {
    agent::claude_accounts::use_for(&app, &server, &id)?;
    agent::claude_chat::close_server(&server);
    agent::acp::close_server(&server);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_recover(app: AppHandle, server: String) -> Result<Option<String>, String> {
    agent::codex_chat::recover(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_queue(app: AppHandle, id: String, key: String, body: String) -> Result<String, String> {
    agent::codex_chat::queue(&app, &id, &key, &body)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn codex_live_models(app: AppHandle, server: String) -> Result<Vec<agent::codex_chat::CodexModel>, String> {
    tauri::async_runtime::spawn_blocking(move || agent::codex_chat::live_models(&app, &server)).await.map_err(|e| e.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_models(app: AppHandle, server: String) -> Vec<agent::codex_chat::CodexModel> {
    agent::codex_chat::models(&app, &server)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn codex_limits(app: AppHandle, server: String) -> Result<agent::codex_chat::Limits, String> {
    tauri::async_runtime::spawn_blocking(move || agent::codex_chat::limits(&app, &server)).await.map_err(|e| e.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_accounts(
    app: AppHandle,
    server: String,
    action: String,
    id: String,
    name: String,
) -> Result<agent::claude_accounts::ClaudeAccounts, String> {
    agent::codex_chat::accounts(&app, &server, &action, &id, &name)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn codex_login(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent::codex_chat::login(&app, &id)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_state(server: String, engine: String, session: String) -> agent::claude_chat::ChatState {
    if engine == "codex" {
        agent::codex_chat::state(&server, &session)
    } else {
        agent::claude_chat::state(&server, &session)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn agent_skills(app: AppHandle, server: String) -> Result<Vec<agent::skills::AgentSkill>, String> {
    agent::skills::list(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_agent_skill(
    app: AppHandle,
    server: String,
    old: String,
    name: String,
    description: String,
    body: String,
) -> Result<(), String> {
    agent::skills::save(&app, &server, &old, &name, &description, &body)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_agent_skill_enabled(app: AppHandle, server: String, name: String, enabled: bool) -> Result<(), String> {
    agent::skills::set_enabled(&app, &server, &name, enabled)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_agent_skill(app: AppHandle, server: String, name: String) -> Result<(), String> {
    agent::skills::delete(&app, &server, &name)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn copy_agent_skill(app: AppHandle, server: String, name: String, to: String) -> Result<(), String> {
    agent::skills::copy(&app, &server, &name, &to)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_sessions(app: AppHandle, server: String) -> Result<Vec<agent::claude_chat::ChatSession>, String> {
    agent::claude_chat::sessions(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_chat_sessions(app: AppHandle, server: String) -> Result<Vec<agent::claude_chat::ChatSession>, String> {
    agent::codex_chat::list(&app, &server)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn codex_chat_edit(app: AppHandle, server: String, session: String, title: Option<String>) -> Result<(), String> {
    agent::codex_chat::edit(&app, &server, &session, title)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_rename(app: AppHandle, session: String, title: String) -> Result<(), String> {
    agent::claude_chat::rename(&app, &session, &title)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_delete(app: AppHandle, server: String, session: String) -> Result<(), String> {
    agent::claude_chat::delete(&app, &server, &session)
}

#[tauri::command(async)]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) fn claude_chat_open(
    app: AppHandle,
    server: String,
    session: String,
    mode: String,
    model: String,
    effort: String,
    engine: String,
    code_mode: bool,
    compact: u32,
    boost: agent::claude_chat::ChatBoost,
) -> Result<String, String> {
    if engine == "codex" {
        agent::codex_chat::open(&app, &server, &session, &mode, &model, &effort)
    } else {
        agent::claude_chat::open(&app, &server, &session, &mode, &model, &effort, code_mode, compact, boost)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_model(id: String, model: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        agent::codex_chat::set_model(&id, &model)
    } else {
        agent::claude_chat::set_model(&id, &model)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_effort(id: String, effort: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        return agent::codex_chat::set_effort(&id, &effort);
    }
    agent::claude_chat::set_effort(&id, &effort)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_mode(id: String, mode: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        agent::codex_chat::set_mode(&id, &mode)
    } else {
        agent::claude_chat::set_mode(&id, &mode)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_attach_paths(app: AppHandle, server: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    let mut done = Vec::new();
    for path in paths {
        let path = PathBuf::from(path);
        if path.is_dir() {
            return Err(format!("Folders can't be attached: {}", path.display()));
        }
        let name = path.file_name().map(|one| one.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
        let bytes = fs::read(&path).map_err(|error| format!("Could not read {name}: {error}"))?;
        done.push(agent::claude_agent::attach(&app, &server, &name, &bytes)?);
    }
    Ok(done)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_attach_bytes(app: AppHandle, server: String, name: String, data: String) -> Result<String, String> {
    use base64::Engine;
    let bytes =
        base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|_| "Could not read the attached file.".to_string())?;
    agent::claude_agent::attach(&app, &server, &name, &bytes)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_send(app: AppHandle, id: String, content: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        agent::codex_chat::send(&app, &id, &content)
    } else {
        agent::claude_chat::send(&app, &id, &content)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_answer(
    id: String,
    request_id: String,
    allow: bool,
    input: Option<String>,
    permissions: Option<String>,
    message: Option<String>,
) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        return agent::codex_chat::answer(&id, &request_id, allow, input);
    }
    agent::claude_chat::answer(&id, &request_id, allow, input, permissions, message)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_stop_task(id: String, task: String) -> Result<(), String> {
    agent::claude_chat::stop_task(&id, &task)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_context(id: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        return Ok(());
    }
    agent::claude_chat::ask_context(&id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_interrupt(app: AppHandle, id: String) -> Result<(), String> {
    if agent::codex_chat::is_codex(&id) {
        agent::codex_chat::interrupt(&app, &id)
    } else {
        agent::claude_chat::interrupt(&id)
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn claude_chat_history(app: AppHandle, server: String, engine: String, session: String) -> Result<Vec<String>, String> {
    if engine == "codex" {
        agent::codex_chat::history(&app, &server, &session)
    } else {
        agent::claude_chat::history(&app, &server, &session)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_agents(app: AppHandle, refresh: bool) -> Result<Vec<agent::acp::AcpAgent>, String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::agents(&app, refresh)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_install(app: AppHandle, agent: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::install(&app, &agent)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_uninstall(app: AppHandle, agent: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp_binary::remove(&app, &agent)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_open(app: AppHandle, server: String, agent: String, session: String) -> Result<agent::acp::AcpOpened, String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::open(&app, &server, &agent, &session))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_authenticate(id: String, method: String) -> Result<agent::acp::AcpOpened, String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::authenticate(&id, &method)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_prompt(id: String, content: String) -> Result<(), String> {
    agent::acp::prompt(&id, &content)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_cancel(id: String) -> Result<(), String> {
    agent::acp::cancel(&id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_answer(id: String, request_id: String, option: Option<String>) -> Result<(), String> {
    agent::acp::answer(&id, &request_id, option)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_set_mode(id: String, mode: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::set_mode(&id, &mode)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn acp_set_config(id: String, config: String, value: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agent::acp::set_config(&id, &config, &value)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_close(id: String) {
    agent::acp::close(&id)
}

fn acp_chat_root(app: &AppHandle, server: &str) -> Result<PathBuf, String> {
    if server != agent::team_agent::NO_SERVER && agent::team_agent::parse(server).is_none() {
        instance_by_id(app, server)?;
    }
    app.path().monolab_data_dir().map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_chats(app: AppHandle, server: String) -> Result<Vec<agent::acp_chats::AcpChatMeta>, String> {
    Ok(agent::acp_chats::list(&acp_chat_root(&app, &server)?, &server))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_chat_read(app: AppHandle, server: String, id: String) -> Result<agent::acp_chats::AcpChat, String> {
    agent::acp_chats::read(&acp_chat_root(&app, &server)?, &server, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_chat_save(app: AppHandle, server: String, chat: agent::acp_chats::AcpChat) -> Result<(), String> {
    agent::acp_chats::save(&acp_chat_root(&app, &server)?, &server, &chat)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn acp_chat_delete(app: AppHandle, server: String, id: String) -> Result<(), String> {
    agent::acp_chats::delete(&acp_chat_root(&app, &server)?, &server, &id)
}
