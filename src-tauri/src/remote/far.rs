use crate::*;

pub(crate) async fn start_instance_as(app: AppHandle, state: &AppState, id: String, trusted: bool) -> Result<(), String> {
    if panel_power(&app, state, &id, "start").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        return start_remote(&app, state, &instance, trusted).await;
    }
    let instance = instance_by_id(&app, &id)?;
    if !instance.start_script.trim().is_empty() {
        approve_script(&app, &instance, trusted).await?;
    }
    start_instance_inner(app, state, id)
}

pub(crate) async fn start_remote(app: &AppHandle, state: &AppState, instance: &ServerInstance, trusted: bool) -> Result<(), String> {
    let id = instance.id.clone();
    let script_line = if instance.start_script.trim().is_empty() {
        String::new()
    } else {
        format!("bash ./{}", approve_script(app, instance, trusted).await?)
    };
    let applying = Applying::mark(app, &id);
    let line = remote_line(app, instance, &script_line).await?;
    let already = |live: &remote::Live| {
        if live.session.is_empty() {
            format!(
                "This server is already running (pid {}). It wasn't started by the app, so the console can't attach — stop it on that machine and try again.",
                live.pid
            )
        } else {
            format!("This server is already running (session {}).", live.session)
        }
    };
    let seen = state.remote_running.locked().get(&id).cloned();
    if let Some(live) = seen {
        return Err(already(&live));
    }
    if let Ok(found) = remote::live_state_checked(app, &instance.remote_host, &[(id.clone(), instance.path.clone())]).await {
        if let Some(live) = found.get(&id) {
            return Err(already(live));
        }
    }
    let waiting = pending_dir(app, &id).is_ok_and(|resting| !files::pending::list(&resting).is_empty());
    let line = if waiting {
        apply_pending_remote(app, instance).await?;
        remote_line(app, &instance_by_id(app, &id)?, &script_line).await?
    } else {
        line
    };
    remote::start(app, &instance.remote_host, &instance.path, &id, &line, instance.crash_restart).await?;
    state.remote_starting.locked().insert(id.clone(), std::time::Instant::now());
    state.remote_running.locked().insert(id.clone(), remote::Live { pid: 0, session: remote::Holder::session(&id), ours: true });
    drop(applying);
    state.remote_kick.notify_one();
    if let Err(error) = remote::confirm_started(app, &instance.remote_host, &id).await {
        state.remote_running.locked().remove(&id);
        state.remote_starting.locked().remove(&id);
        return Err(error);
    }
    keep_port(app, instance).await;
    record_audit(app, &id, "Server", "Start via SSH", &instance.path);
    Ok(())
}

async fn keep_port(app: &AppHandle, instance: &ServerInstance) {
    let Some(port) = far_read(app, instance, "server.properties").await.ok().and_then(|text| port_in(&text)) else {
        return;
    };
    let _store = lock_instance_store();
    let Ok(mut list) = load_instances(app) else {
        return;
    };
    if let Some(mine) = list.iter_mut().find(|one| one.id == instance.id && one.port != port) {
        mine.port = port;
        let _ = save_instances(app, &list);
    }
}

async fn remote_line(app: &AppHandle, instance: &ServerInstance, script_line: &str) -> Result<String, String> {
    let native = addons::pumpkin::is_pumpkin(&instance.core) && instance.custom_command.trim().is_empty() && script_line.is_empty();
    let launch = if instance.custom_command.trim().is_empty() && script_line.is_empty() && !native {
        remote_jar(app, instance).await?
    } else {
        remote::Launch::default()
    };
    if native {
        return Ok("chmod +x ./pumpkin 2>/dev/null; ./pumpkin".to_string());
    }
    remote::launch_line(
        if script_line.is_empty() { &instance.custom_command } else { script_line },
        &instance.java_path,
        &launch,
        instance.min_memory_mib.max(1),
        instance.max_memory_mib.max(1),
        &instance.jvm_args,
    )
}

pub(crate) fn session_of(state: &AppState, id: &str) -> Option<String> {
    state.remote_running.locked().get(id).map(|live| live.session.clone()).filter(|name| !name.is_empty())
}

pub(crate) async fn remote_jar(app: &AppHandle, instance: &ServerInstance) -> Result<remote::Launch, String> {
    let wanted = instance.server_jar.clone().unwrap_or_default();
    let launch = remote::resolve_launch(app, &instance.remote_host, &instance.path, &wanted, &instance.core).await?;
    let jar = launch.jar.clone();
    if launch.args.is_empty() && jar != wanted {
        let _store = lock_instance_store();
        let mut list = load_instances(app)?;
        if let Some(mine) = list.iter_mut().find(|item| item.id == instance.id) {
            mine.server_jar = (!jar.is_empty()).then(|| jar.clone());
            save_instances(app, &list)?;
        }
    }
    Ok(launch)
}

pub(crate) fn remote_instance(app: &AppHandle, id: &str) -> Result<Option<ServerInstance>, String> {
    Ok(load_instances(app)?.into_iter().find(|one| one.id == id && !one.remote_host.is_empty()))
}

pub(crate) fn panel_instance(
    app: &AppHandle,
    id: &str,
) -> Result<Option<(ServerInstance, remote::panel::Api, remote::panel::Target)>, String> {
    let Some(instance) = load_instances(app)?.into_iter().find(|one| one.id == id && !one.panel_host.is_empty()) else {
        return Ok(None);
    };
    let api = remote::panel::api(app, &instance.panel_host)?;
    let target = remote::panel_live::target_of(&instance);
    Ok(Some((instance, api, target)))
}

pub(crate) fn only_local(app: &AppHandle, id: &str, what: &str) -> Result<(), String> {
    if panel_instance(app, id)?.is_some() {
        return Err(format!("{what} isn't available on panel servers yet."));
    }
    if remote_instance(app, id)?.is_none() {
        return Ok(());
    }
    Err(format!("{what} isn't available on SSH servers yet."))
}

pub(crate) fn panel_of(app: &AppHandle, instance: &ServerInstance) -> Result<(remote::panel::Api, remote::panel::Target), String> {
    Ok((remote::panel::api(app, &instance.panel_host)?, remote::panel_live::target_of(instance)))
}

pub(crate) fn is_far(instance: &ServerInstance) -> bool {
    !instance.remote_host.is_empty() || !instance.panel_host.is_empty()
}

pub(crate) async fn far_read(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<String, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.read_text(&target, relative).await;
    }
    remote::read_text(app, &instance.remote_host, &instance.path, relative).await
}

pub(crate) async fn far_read_bytes(app: &AppHandle, instance: &ServerInstance, relative: &str, limit: u64) -> Result<Vec<u8>, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.read_bytes(&target, relative, limit).await;
    }
    remote::read_bytes(app, &instance.remote_host, &instance.path, relative, limit).await
}

pub(crate) async fn far_write(app: &AppHandle, instance: &ServerInstance, relative: &str, text: &str) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.write_text(&target, relative, text).await;
    }
    remote::write_text(app, &instance.remote_host, &instance.path, relative, text).await
}

pub(crate) async fn far_list(app: &AppHandle, instance: &ServerInstance, relative: &str) -> Result<Vec<remote::FileRow>, String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        return api.list(&target, relative).await;
    }
    remote::list_dir(app, &instance.remote_host, &instance.path, relative).await
}

pub(crate) async fn far_upload(
    app: &AppHandle,
    instance: &ServerInstance,
    relative: &str,
    bytes: &[u8],
    shown: &str,
) -> Result<(), String> {
    if !instance.panel_host.is_empty() {
        let (api, target) = panel_of(app, instance)?;
        let (dir, name) = remote::panel::split_path(relative)?;
        tell_upload(app, shown, "uploading", 0, bytes.len() as u64);
        let sent = api.upload(&target, &dir, &name, bytes.to_vec()).await;
        tell_upload(app, shown, "done", 0, 0);
        return sent;
    }
    watched_upload(app, &instance.remote_host, &instance.path, relative, bytes, shown).await
}

pub(crate) async fn ensure_panel_stopped(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let now =
        remote::panel_live::state_now(app, instance).await.map_err(|error| format!("Could not confirm the server is stopped: {error}"))?;
    if now != "offline" {
        return Err("The server is running. Please stop it first.".into());
    }
    Ok(())
}

pub(crate) async fn panel_power(app: &AppHandle, state: &AppState, id: &str, signal: &str) -> Result<bool, String> {
    let Some((instance, api, target)) = panel_instance(app, id)? else { return Ok(false) };
    if signal == "start" {
        if let Ok(now) = remote::panel_live::state_now(app, &instance).await {
            if now != "offline" {
                return Err(format!("This server is already {}.", if now == "stopping" { "Stopping" } else { "Running" }));
            }
        }
    }
    api.power(&target, signal).await?;
    if signal == "stop" || signal == "kill" {
        server::runlog::asked_to_stop(id);
    }
    let what = match signal {
        "start" => "Start via panel",
        "stop" => "Stop via panel",
        "restart" => "Restart via panel",
        _ => "End task via panel",
    };
    record_audit(app, id, "Server", what, &instance.panel_server);
    remote::panel_live::ensure_console(app, &instance);
    state.panel_kick.notify_one();
    Ok(true)
}

pub(crate) async fn stop_instance_as(app: AppHandle, state: &AppState, id: String) -> Result<(), String> {
    if panel_power(&app, state, &id, "stop").await? {
        return Ok(());
    }
    if let Some(instance) = remote_instance(&app, &id)? {
        remote::send_line(&app, &instance.remote_host, &id, "stop", session_of(state, &id)).await?;
        server::runlog::asked_to_stop(&id);
        record_audit(&app, &id, "Server", "Stop via SSH", "Sent stop to the console.");
        return Ok(());
    }
    request_stop(&app, state, &id)?;
    Ok(())
}
