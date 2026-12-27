use crate::app::locks::LockExt;
use crate::*;

pub(crate) type WebEvents = Arc<Mutex<Vec<(u64, String, serde_json::Value)>>>;

pub(crate) fn remember_for_web<T: serde::Serialize>(app: &AppHandle, event: &str, payload: &T) {
    let Ok(value) = serde_json::to_value(payload) else {
        return;
    };
    let held = app.state::<WebEvents>();
    let mut queue = held.locked();
    let at = queue.last().map(|(at, _, _)| *at).unwrap_or(0) + 1;
    queue.push((at, event.to_string(), value));
    if queue.len() > 2000 {
        let cut = queue.len() - 2000;
        queue.drain(..cut);
    }
}

pub(crate) fn web_invoke(app: &AppHandle, command: &str, body: &serde_json::Value) -> Result<serde_json::Value, String> {
    fn arg<T: serde::de::DeserializeOwned>(body: &serde_json::Value, name: &str) -> Result<T, String> {
        serde_json::from_value(body.get(name).cloned().unwrap_or(serde_json::Value::Null))
            .map_err(|error| format!("{name} is invalid: {error}"))
    }
    fn ok<T: serde::Serialize>(value: T) -> Result<serde_json::Value, String> {
        serde_json::to_value(value).map_err(|error| error.to_string())
    }
    match command {
        "list_instances" => ok(list_instances(app.clone(), app.state())?),
        "get_app_settings" => ok(get_app_settings(app.clone())?),
        "app_version" => ok(app_version(app.clone())),
        "get_servers_root" => ok(get_servers_root(app.clone())?),
        "list_trash_instances" => ok(list_trash_instances(app.clone())?),
        "read_live" => ok(tauri::async_runtime::block_on(read_live(app.clone(), arg(body, "id")?))?),
        "list_runs" => ok(list_runs(app.clone(), arg(body, "id")?)?),
        "server_memo" => ok(server_memo(app.clone(), arg(body, "id")?)?),
        "set_server_memo" => ok(set_server_memo(app.clone(), arg(body, "id")?, arg(body, "memo")?, arg(body, "expectHash")?)?),
        "agent_read_memo" => ok(agent_read_memo(app.clone(), arg(body, "id")?)?),
        "agent_update_todo" => ok(agent_update_todo(
            app.clone(),
            arg(body, "id")?,
            arg(body, "action")?,
            arg(body, "todo")?,
            arg(body, "text")?,
            arg(body, "status")?,
            arg(body, "assignee")?,
        )?),
        "rewind_scan" => ok(rewind_scan(app.clone(), arg(body, "id")?)?),
        "rewind_list" => ok(rewind_list(app.clone(), arg(body, "id")?, arg(body, "path")?, arg(body, "limit")?)?),
        "rewind_versions" => ok(rewind_versions(app.clone(), arg(body, "id")?, arg(body, "entry")?)?),
        "rewind_restore" => ok(rewind_restore(app.clone(), arg(body, "id")?, arg(body, "entry")?, arg(body, "side")?)?),
        "rewind_enabled" => ok(rewind_enabled(app.clone(), arg(body, "id")?)?),
        "msmp_state" => ok(tauri::async_runtime::block_on(msmp_state(app.clone(), app.state(), arg(body, "id")?))?),
        "msmp_setup" => ok(tauri::async_runtime::block_on(msmp_setup(app.clone(), arg(body, "id")?))?),
        "msmp_settings" => ok(tauri::async_runtime::block_on(msmp_settings(app.clone(), arg(body, "id")?))?),
        "msmp_set_setting" => {
            ok(tauri::async_runtime::block_on(msmp_set_setting(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "value")?))?)
        }
        "msmp_rules" => ok(tauri::async_runtime::block_on(msmp_rules(app.clone(), arg(body, "id")?))?),
        "msmp_set_rule" => {
            ok(tauri::async_runtime::block_on(msmp_set_rule(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "value")?))?)
        }
        "set_rewind_enabled" => ok(set_rewind_enabled(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "create_web_invite" => ok(create_web_invite(app.clone(), app.state(), arg(body, "id")?, arg(body, "role")?)?),
        "list_web_invites" => ok(list_web_invites(app.clone(), arg(body, "id")?)?),
        "revoke_web_invite" => ok(revoke_web_invite(app.clone(), arg(body, "invite")?)?),
        "server_people" => ok(server_people(app.clone(), app.state(), arg(body, "id")?)?),
        "remove_server_access" => ok(remove_server_access(app.clone(), app.state(), arg(body, "id")?, arg(body, "name")?)?),
        "add_memo_image" => ok(add_memo_image(app.clone(), arg(body, "id")?, arg(body, "extension")?, arg(body, "data")?)?),
        "memo_image" => ok(memo_image(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "delete_memo_image" => ok(delete_memo_image(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "map_surface_height" => {
            ok(map_surface_height(app.state(), arg(body, "id")?, arg(body, "realm")?, arg(body, "x")?, arg(body, "z")?))
        }
        "disk_usage" => ok(tauri::async_runtime::block_on(disk_usage(app.clone(), arg(body, "id")?))?),
        "chunk_stats" => ok(tauri::async_runtime::block_on(chunk_stats(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "realm")?,
            arg(body, "metric")?,
            arg(body, "rx")?,
            arg(body, "rz")?,
        ))?),
        "pregen_status" => ok(tauri::async_runtime::block_on(pregen_status(app.clone(), app.state(), arg(body, "id")?))?),
        "pregen_progress" => ok(pregen_progress(app.state(), arg(body, "id")?)),
        "pregen_run" => ok(tauri::async_runtime::block_on(pregen_run(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "action")?,
            arg(body, "world")?,
            arg(body, "x")?,
            arg(body, "z")?,
            arg(body, "radius")?,
            arg(body, "radiusZ")?,
            arg(body, "shape")?,
        ))?),
        "clean_disk" => ok(tauri::async_runtime::block_on(clean_disk(app.clone(), arg(body, "id")?, arg(body, "kind")?))?),
        "read_loaded_chunks" => ok(tauri::async_runtime::block_on(read_loaded_chunks(app.clone(), arg(body, "id")?))?),
        "diagnose_lag" => ok(tauri::async_runtime::block_on(diagnose_lag(app.clone(), app.state(), arg(body, "id")?))?),
        "addon_status" => ok(tauri::async_runtime::block_on(addon_status(app.clone(), app.state(), arg(body, "id")?))?),
        "read_server_properties" => ok(tauri::async_runtime::block_on(read_server_properties(app.clone(), arg(body, "id")?))?),
        "list_worlds" => ok(tauri::async_runtime::block_on(list_worlds(app.clone(), arg(body, "id")?))?),
        "browse_server_files" => ok(tauri::async_runtime::block_on(browse_server_files(
            app.clone(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "offset")?,
            arg(body, "limit")?,
        ))?),
        "list_clients" => ok(client::clients::list_clients(app.clone())?),
        "create_client" => {
            ok(client::clients::create_client(app.clone(), arg(body, "name")?, arg(body, "version")?, arg(body, "loader")?)?)
        }
        "rename_client" => ok(client::clients::rename_client(app.clone(), arg(body, "id")?, arg(body, "name")?)?),
        "delete_client" => ok(client::clients::delete_client(app.clone(), arg(body, "id")?)?),
        "client_content" => ok(client::content::client_content(app.clone(), arg(body, "id")?)?),
        "client_content_cards" => ok(client::content::client_content_cards(app.clone(), arg(body, "id")?)?),
        "set_client_content_enabled" => ok(client::content::set_client_content_enabled(
            app.clone(),
            arg(body, "id")?,
            arg(body, "kind")?,
            arg(body, "fileName")?,
            arg(body, "enabled")?,
        )?),
        "remove_client_content" => {
            ok(client::content::remove_client_content(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "fileNames")?)?)
        }
        "update_client_content" => {
            ok(client::content::update_client_content(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "fileNames")?)?)
        }
        "get_client_account" => ok(client::launch::get_client_account(app.clone())?),
        "set_offline_name" => ok(client::launch::set_offline_name(app.clone(), arg(body, "name")?)?),
        "launch_client" => ok(client::launch::launch_client(app.clone(), arg(body, "id")?)?),
        "client_runs" => ok(client::launch::client_runs()),
        "bundled_forks" => ok(addons::forks::bundled_forks()),
        "stop_client" => ok(client::launch::stop_client(arg(body, "id")?)?),
        "dismiss_client_run" => {
            client::launch::dismiss_client_run(arg(body, "id")?);
            ok(())
        }
        "nbt_open" => ok(world::nbt_edit::nbt_open(app.clone(), arg(body, "id")?, arg(body, "path")?)?),
        "nbt_open_chunk" => ok(world::nbt_edit::nbt_open_chunk(arg(body, "session")?, arg(body, "index")?)?),
        "nbt_act" => ok(world::nbt_edit::nbt_act(arg(body, "session")?, arg(body, "action")?, arg(body, "search")?)?),
        "nbt_copy" => ok(world::nbt_edit::nbt_copy(arg(body, "session")?, arg(body, "path")?, arg(body, "pretty")?)?),
        "nbt_save" => ok(world::nbt_edit::nbt_save(app.clone(), arg(body, "id")?, arg(body, "session")?, arg(body, "force")?)?),
        "nbt_close" => {
            world::nbt_edit::nbt_close(arg(body, "session")?);
            ok(())
        }
        "studio_overview" => ok(tauri::async_runtime::block_on(studio_overview(app.clone(), arg(body, "id")?))?),
        "studio_read" => {
            ok(tauri::async_runtime::block_on(studio_read(app.clone(), arg(body, "id")?, arg(body, "kind")?, arg(body, "name")?))?)
        }
        "studio_save" => ok(tauri::async_runtime::block_on(studio_save(
            app.clone(),
            arg(body, "id")?,
            arg(body, "kind")?,
            arg(body, "name")?,
            arg(body, "text")?,
            arg(body, "hash")?,
        ))?),
        "studio_template" => ok(studio_template(arg(body, "kind")?, arg(body, "name")?)?),
        "studio_worldgen_preview" => ok(studio_worldgen_preview(
            arg(body, "generator")?,
            arg(body, "seed")?,
            arg(body, "world")?,
            arg(body, "x")?,
            arg(body, "z")?,
            arg(body, "size")?,
            arg(body, "step")?,
        )?),
        "studio_watch" => ok(tauri::async_runtime::block_on(studio_watch_for(app.clone(), arg(body, "id")?, true))?),
        "studio_unwatch" => {
            let _server: String = arg(body, "id")?;
            ok(())
        }
        "read_server_agents_md" => ok(agent::team_agent::read_server_agents_md(app.clone(), arg(body, "id")?)?),
        "save_server_agents_md" => ok(agent::team_agent::save_server_agents_md(app.clone(), arg(body, "id")?, arg(body, "content")?)?),
        "read_editable_file" => ok(tauri::async_runtime::block_on(read_editable_file(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "read_server_image" => ok(tauri::async_runtime::block_on(read_server_image(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "view_server_file" => ok(tauri::async_runtime::block_on(view_server_file(app.clone(), arg(body, "id")?, arg(body, "path")?))?),
        "read_texture_animation" => {
            ok(tauri::async_runtime::block_on(read_texture_animation(app.clone(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "read_server_file_download" => {
            ok(tauri::async_runtime::block_on(read_server_file_download(app.clone(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "list_backups" => ok(tauri::async_runtime::block_on(list_backups(app.clone(), arg(body, "id")?))?),
        "list_log_files" => ok(tauri::async_runtime::block_on(list_log_files(app.clone(), arg(body, "id")?))?),
        "list_crash_reports" => ok(tauri::async_runtime::block_on(list_crash_reports(app.clone(), arg(body, "id")?))?),
        "inspect_addons" => ok(tauri::async_runtime::block_on(inspect_addons(app.clone(), arg(body, "id")?))?),
        "list_event_days" => ok(list_event_days(app.clone(), arg(body, "id")?)?),
        "perf_history" => ok(perf_history(app.clone(), arg(body, "id")?, arg(body, "day")?)?),
        "server_commands" => ok(tauri::async_runtime::block_on(server_commands(app.clone(), arg(body, "id")?))?),
        "list_java_runtimes" => ok(list_java_runtimes(app.clone())?),
        "required_java" => ok(required_java(app.clone(), arg(body, "id")?)?),
        "list_tasks" => ok(list_tasks(app.clone())?),
        "list_audit_entries" => ok(list_audit_entries(app.clone(), arg(body, "id")?)?),
        "get_console_logs" => ok(get_console_logs(app.state(), arg(body, "id")?)),
        "panel_usage" => ok(panel_usage(app.state(), arg(body, "id")?)),
        "get_resource_snapshot" => ok(tauri::async_runtime::block_on(get_resource_snapshot(app.clone(), app.state(), arg(body, "id")?))?),
        "system_memory_mib" => ok(system_memory_mib(app.state())),
        "get_server_icon" => ok(tauri::async_runtime::block_on(get_server_icon(app.clone(), arg(body, "id")?))?),
        "list_players" => ok(tauri::async_runtime::block_on(list_players(app.clone(), arg(body, "id")?))?),
        "read_world_settings" => {
            ok(tauri::async_runtime::block_on(read_world_settings(app.clone(), arg(body, "id")?, arg(body, "world")?))?)
        }
        "list_bookmarks" => ok(list_bookmarks(app.clone(), arg(body, "id")?)?),
        "summarize_logs" => ok(tauri::async_runtime::block_on(summarize_logs(app.clone(), arg(body, "id")?))?),
        "read_log_timeline" => ok(tauri::async_runtime::block_on(read_log_timeline(
            app.clone(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "list_log_entries" => ok(tauri::async_runtime::block_on(list_log_entries(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "query")?,
            arg(body, "level")?,
            arg(body, "fileName")?,
        ))?),
        "list_player_activity" => ok(tauri::async_runtime::block_on(list_player_activity(app.clone(), arg(body, "id")?))?),
        "player_times" => ok(tauri::async_runtime::block_on(player_times(app.clone(), arg(body, "id")?))?),
        "list_core_versions" => ok(list_core_versions(arg(body, "core")?, arg(body, "snapshots")?)?),
        "list_remote_javas" => ok(tauri::async_runtime::block_on(list_remote_javas(app.clone(), arg(body, "id")?))?),
        "start_instance" => {
            ok(tauri::async_runtime::block_on(start_instance_as(app.clone(), app.state::<AppState>().inner(), arg(body, "id")?, false))?)
        }
        "stop_instance" => ok(tauri::async_runtime::block_on(stop_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "restart_instance" => {
            ok(tauri::async_runtime::block_on(restart_instance_as(app.clone(), app.state::<AppState>().inner(), arg(body, "id")?, false))?)
        }
        "send_console_command" => {
            ok(tauri::async_runtime::block_on(send_console_command(app.clone(), app.state(), arg(body, "id")?, arg(body, "command")?))?)
        }
        "plugin_integrations" => ok(tauri::async_runtime::block_on(plugin_integrations(app.clone(), arg(body, "id")?))?),
        "luckperms_data" => ok(tauri::async_runtime::block_on(luckperms_data(app.clone(), app.state(), arg(body, "id")?))?),
        "addon_config" => ok(tauri::async_runtime::block_on(addon_config(app.clone(), arg(body, "id")?))?),
        "set_addon_config" => {
            ok(tauri::async_runtime::block_on(set_addon_config(app.clone(), arg(body, "id")?, arg(body, "key")?, arg(body, "on")?))?)
        }
        "save_server_properties" => ok(tauri::async_runtime::block_on(save_server_properties(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "properties")?,
        ))?),
        "save_editable_file" => ok(tauri::async_runtime::block_on(save_editable_file(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "content")?,
            arg(body, "expectHash")?,
        ))?),
        "rename_server_path" => ok(tauri::async_runtime::block_on(rename_server_path(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "newName")?,
        ))?),
        "move_server_path" => ok(tauri::async_runtime::block_on(move_server_path(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "to")?,
        ))?),
        "trash_server_path" => {
            ok(tauri::async_runtime::block_on(trash_server_path(app.clone(), app.state(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "list_server_trash" => ok(tauri::async_runtime::block_on(list_server_trash(app.clone(), arg(body, "id")?))?),
        "restore_server_trash" => {
            ok(tauri::async_runtime::block_on(restore_server_trash(app.clone(), app.state(), arg(body, "id")?, arg(body, "stored")?))?)
        }
        "delete_server_trash" => {
            ok(tauri::async_runtime::block_on(delete_server_trash(app.clone(), arg(body, "id")?, arg(body, "stored")?))?)
        }
        "empty_server_trash" => ok(tauri::async_runtime::block_on(empty_server_trash(app.clone(), arg(body, "id")?))?),
        "create_server_folder" => ok(tauri::async_runtime::block_on(create_server_folder(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "name")?,
        ))?),
        "create_server_file" => ok(tauri::async_runtime::block_on(create_server_file(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "name")?,
        ))?),
        "add_server_files" => ok(tauri::async_runtime::block_on(add_server_files(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "sources")?,
            arg::<Option<bool>>(body, "merge")?.unwrap_or(false),
        ))?),
        "add_server_uploads" => ok(tauri::async_runtime::block_on(add_server_uploads(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "path")?,
            arg(body, "uploads")?,
        ))?),
        "zip_server_paths" => {
            ok(tauri::async_runtime::block_on(zip_server_paths(app.clone(), arg(body, "id")?, arg(body, "paths")?, arg(body, "name")?))?)
        }
        "unzip_server_path" => {
            ok(tauri::async_runtime::block_on(unzip_server_path(app.clone(), app.state(), arg(body, "id")?, arg(body, "path")?))?)
        }
        "create_backup" => ok(tauri::async_runtime::block_on(create_backup(
            app.clone(),
            arg(body, "id")?,
            arg(body, "note")?,
            arg(body, "worldsOnly").unwrap_or(false),
            arg(body, "paths").unwrap_or_default(),
        ))?),
        "update_launch_settings" => {
            let input: LaunchSettingsInput = arg(body, "input")?;
            remote_java_allowed(app, &input)?;
            ok(update_launch_settings(app.clone(), app.state(), input)?)
        }
        "toggle_addon" => ok(tauri::async_runtime::block_on(toggle_addon(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "save_task" => ok(save_task(app.clone(), arg(body, "task")?)?),
        "delete_task" => ok(delete_task(app.clone(), arg(body, "id")?)?),
        "run_task_now" => ok(run_task_now(app.clone(), app.state(), arg(body, "id")?)?),
        "save_bookmark" => ok(save_bookmark(app.clone(), arg(body, "input")?)?),
        "save_world_settings" => ok(tauri::async_runtime::block_on(save_world_settings(app.clone(), app.state(), arg(body, "input")?))?),
        "conduct_of" => ok(tauri::async_runtime::block_on(conduct_of(app.clone(), arg(body, "id")?))?),
        "note_player" => ok(note_player(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "name")?,
            arg(body, "uuid")?,
            arg(body, "kind")?,
            arg(body, "reason")?,
        )?),
        "remove_conduct" => ok(remove_conduct(app.clone(), arg(body, "id")?, arg(body, "mark")?)?),
        "settle_report" => ok(settle_report(app.clone(), arg(body, "id")?, arg(body, "report")?, arg(body, "on")?)?),
        "clear_alerts" => ok(clear_alerts(app.clone(), arg(body, "id")?)?),
        "watch_conduct" => ok(watch_conduct(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "toggle_player_access" => ok(tauri::async_runtime::block_on(toggle_player_access(app.clone(), app.state(), arg(body, "input")?))?),
        "scan_addons" => ok(tauri::async_runtime::block_on(scan_addons(app.clone(), arg(body, "id")?))?),
        "list_addon_rollbacks" => ok(list_addon_rollbacks(app.clone(), arg(body, "id")?)?),
        "list_automation_history" => ok(list_automation_history(arg(body, "id")?)?),
        "list_upgrade_history" => ok(list_upgrade_history(app.clone(), arg(body, "id")?)),
        "get_resource_history" => ok(get_resource_history(app.state(), arg(body, "id")?)),
        "get_tps_snapshot" => ok(get_tps_snapshot(app.clone(), app.state(), arg(body, "id")?)?),
        "check_core_build" => ok(check_core_build(app.clone(), arg(body, "id")?)?),
        "list_core_builds" => ok(server::cores::list_core_builds(&arg::<String>(body, "core")?, &arg::<String>(body, "version")?)?),
        "suggest_server_name" => ok(suggest_server_name(app.clone())?),
        "create_instance" => ok(create_instance(app.clone(), app.state(), arg(body, "input")?)?),
        "create_from_modpack" => ok(create_from_modpack(app.clone(), app.state(), arg(body, "input")?)?),
        "set_server_icon_upload" => ok(tauri::async_runtime::block_on(set_server_icon_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "name")?,
            arg(body, "data")?,
        ))?),
        "add_addon_upload" => {
            ok(tauri::async_runtime::block_on(add_addon_upload(app.clone(), app.state(), arg(body, "id")?, arg(body, "files")?))?)
        }
        "stash_upload" => ok(stash_upload(app.clone(), arg(body, "name")?, arg(body, "data")?)?),
        "preview_mrpack" => ok(preview_mrpack(remote_upload_path(app, &arg::<String>(body, "path")?)?)?),
        "search_modpacks" => ok(search_modpacks(arg(body, "query")?, arg(body, "page")?)?),
        "download_modpack" => ok(download_modpack(app.clone(), arg(body, "projectId")?)?),
        "datapack_folder" => ok(tauri::async_runtime::block_on(datapack_folder(app.clone(), arg(body, "id")?))?),
        "search_datapacks" => ok(search_datapacks(app.clone(), arg(body, "id")?, arg(body, "query")?, arg(body, "page")?)?),
        "install_datapack" => ok(tauri::async_runtime::block_on(install_datapack(app.clone(), arg(body, "id")?, arg(body, "projectId")?))?),
        "import_mrpack" => {
            let mut input: MrpackImportInput = arg(body, "input")?;
            input.path = remote_upload_path(app, &input.path)?;
            ok(tauri::async_runtime::block_on(import_mrpack(app.clone(), app.state(), input))?)
        }
        "preview_cfpack" => ok(preview_cfpack(remote_upload_path(app, &arg::<String>(body, "path")?)?)?),
        "import_cfpack" => ok(tauri::async_runtime::block_on(import_cfpack(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            remote_upload_path(app, &arg::<String>(body, "path")?)?,
        ))?),
        "list_java_processes" => ok(list_java_processes(app.clone(), app.state())?),
        "list_pending_addons" => ok(list_pending_addons(app.clone(), arg(body, "id")?)?),
        "item_icons" => ok(item_icons(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "item_ids" => ok(item_ids(app.clone(), arg(body, "version")?)?),
        "server_item_icons" => ok(server_item_icons(app.clone(), arg(body, "id")?, arg(body, "ids")?)?),
        "server_item_ids" => ok(server_item_ids(app.clone(), arg(body, "id")?)?),
        "server_block_ids" => ok(server_block_ids(app.clone(), arg(body, "id")?)?),
        "block_props" => ok(block_props(app.clone(), arg(body, "id")?, arg(body, "block")?)?),
        "game_files" => ok(game_files(app.clone(), arg(body, "version")?, arg(body, "paths")?)?),
        "studio_assets" => ok(studio_assets(app.clone(), arg(body, "id")?)?),
        "studio_asset_list" => ok(tauri::async_runtime::block_on(studio_asset_list(app.clone(), arg(body, "id")?))?),
        "studio_asset_image" => ok(tauri::async_runtime::block_on(studio_asset_image(app.clone(), arg(body, "id")?, arg(body, "file")?))?),
        "studio_expansions" => ok(tauri::async_runtime::block_on(studio::expansions::studio_expansions(app.clone(), arg(body, "id")?))?),
        "studio_asset_add_upload" => ok(tauri::async_runtime::block_on(studio_asset_add_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
            arg(body, "upload")?,
        ))?),
        "studio_asset_add" => ok(tauri::async_runtime::block_on(studio_asset_add(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
            arg(body, "data")?,
        ))?),
        "studio_asset_remove" => ok(tauri::async_runtime::block_on(studio_asset_remove(
            app.clone(),
            arg(body, "id")?,
            arg(body, "folder")?,
            arg(body, "file")?,
        ))?),
        "studio_pack_build" => ok(tauri::async_runtime::block_on(studio_pack_build(app.clone(), arg(body, "id")?))?),
        "studio_bundle_peek_upload" => ok(tauri::async_runtime::block_on(studio::bundle::studio_bundle_peek_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "upload")?,
        ))?),
        "studio_bundle_import_upload" => ok(tauri::async_runtime::block_on(studio::bundle::studio_bundle_import_upload(
            app.clone(),
            arg(body, "id")?,
            arg(body, "upload")?,
            arg(body, "replace")?,
        ))?),
        "download_studio_assets" => ok(download_studio_assets(app.clone(), arg(body, "id")?)?),
        "item_names" => ok(app::lang::item_names(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "enchantment_names" => ok(app::lang::enchantment_names(app.clone(), arg(body, "version")?, arg(body, "ids")?)?),
        "cancel_pending_addon" => ok(cancel_pending_addon(app.clone(), arg(body, "id")?, arg(body, "entryId")?)?),
        "kill_java_process" => ok(kill_java_process(app.clone(), arg(body, "pid")?)?),
        "export_mrpack_download" => ok(tauri::async_runtime::block_on(export_mrpack_download(app.clone(), arg(body, "id")?))?),
        "add_addon_files" => {
            let paths: Vec<String> =
                arg::<Vec<String>>(body, "paths")?.iter().map(|one| remote_upload_path(app, one)).collect::<Result<_, _>>()?;
            let done = tauri::async_runtime::block_on(add_addon_files(app.clone(), app.state(), arg(body, "id")?, paths.clone()));
            for one in &paths {
                unstash(Path::new(one));
            }
            ok(done?)
        }
        "get_server_ping" => ok(get_server_ping(app.clone(), app.state(), arg(body, "id")?)?),
        "list_addon_versions" => {
            ok(list_addon_versions(app.clone(), arg(body, "id")?, arg(body, "projectId")?, arg(body, "projectType")?)?)
        }
        "modrinth_project_detail" => ok(modrinth_project_detail(arg(body, "projectId")?)?),
        "hidden_deaths" => ok(hidden_deaths(app.clone(), arg(body, "id")?)?),
        "hide_deaths" => ok(hide_deaths(app.clone(), arg(body, "id")?, arg(body, "keys")?)?),
        "list_deaths" => ok(tauri::async_runtime::block_on(list_deaths(app.clone(), arg(body, "id")?))?),
        "list_player_spots" => ok(tauri::async_runtime::block_on(list_player_spots(app.clone(), arg(body, "id")?))?),
        "lookup_mojang_profile" => ok(lookup_mojang_profile(app.clone(), arg(body, "name")?)?),
        "plan_addon_install" => ok(plan_addon_install(app.clone(), arg(body, "id")?, arg(body, "projectId")?, arg(body, "installed")?)?),
        "read_player_nbt" => ok(tauri::async_runtime::block_on(read_player_nbt(app.clone(), arg(body, "id")?, arg(body, "uuid")?))?),
        "edit_player_item" => ok(tauri::async_runtime::block_on(edit_player_item(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "uuid")?,
            arg(body, "ender")?,
            arg(body, "slot")?,
            arg(body, "count")?,
        ))?),
        "block_box" => {
            ok(tauri::async_runtime::block_on(block_box(app.clone(), arg(body, "id")?, arg(body, "area")?, arg(body, "extra")?))?)
        }
        "block_skins" => ok(block_skins(app.clone(), arg(body, "id")?, arg(body, "names")?)?),
        "armor_skins" => ok(armor_skins(app.clone(), arg(body, "id")?, arg(body, "keys")?)?),
        "mob_skins" => ok(mob_skins(app.clone(), arg(body, "id")?, arg(body, "kinds")?)?),
        "mod_mobs" => ok(mod_mobs(app.clone(), arg(body, "id")?, arg(body, "kinds")?)?),
        "surface_tile" => ok(tauri::async_runtime::block_on(world::surface::surface_tile(
            app.clone(),
            arg(body, "id")?,
            arg(body, "world")?,
            arg(body, "rx")?,
            arg(body, "rz")?,
            arg(body, "step")?,
            String::new(),
        ))?),
        "filled_gaps" => {
            ok(tauri::async_runtime::block_on(filled_gaps(app.clone(), arg(body, "id")?, arg(body, "world")?, arg(body, "gaps")?))?)
        }
        "changed_chunks" => {
            ok(tauri::async_runtime::block_on(changed_chunks(app.clone(), arg(body, "id")?, arg(body, "world")?, arg(body, "chunks")?))?)
        }
        "watch_world" => {
            ok(tauri::async_runtime::block_on(watch_world(app.clone(), arg(body, "id")?, String::new(), arg(body, "since")?))?)
        }
        "render_map_tile" => ok(tauri::async_runtime::block_on(render_map_tile(
            app.clone(),
            arg(body, "id")?,
            arg(body, "realm")?,
            arg(body, "z")?,
            arg(body, "tx")?,
            arg(body, "ty")?,
            arg(body, "night")?,
        ))?),
        "world_map_bounds" => {
            ok(tauri::async_runtime::block_on(world_map_bounds(app.clone(), app.state(), arg(body, "id")?, arg(body, "realm")?))?)
        }
        "map_changes" => ok(tauri::async_runtime::block_on(map_changes(app.clone(), app.state(), arg(body, "id")?, arg(body, "realm")?))?),
        "search_addon_catalog" => ok(search_addon_catalog(
            app.clone(),
            arg(body, "id")?,
            arg(body, "query")?,
            arg(body, "page")?,
            arg(body, "categories")?,
            arg(body, "environment")?,
            arg(body, "versions")?,
            arg(body, "loader")?,
            arg(body, "excluded").unwrap_or_default(),
        )?),
        "friend_invite" => ok(tauri::async_runtime::block_on(friend_invite(app.clone(), arg(body, "id")?, arg(body, "address")?))?),
        "check_addon_updates" => ok(tauri::async_runtime::block_on(check_addon_updates(app.clone(), arg(body, "id")?))?),
        "enrich_addons" => ok(tauri::async_runtime::block_on(enrich_addons(app.clone(), arg(body, "id")?))?),
        "apply_addon_updates" => {
            ok(tauri::async_runtime::block_on(apply_addon_updates(app.clone(), app.state(), arg(body, "id")?, arg(body, "fileNames")?))?)
        }
        "delete_addon" => ok(tauri::async_runtime::block_on(delete_addon(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "kind")?,
        ))?),
        "delete_backup" => ok(tauri::async_runtime::block_on(delete_backup(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?),
        "delete_bookmark" => ok(delete_bookmark(app.clone(), arg(body, "id")?)?),
        "force_stop_instance" => ok(tauri::async_runtime::block_on(force_stop_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "install_addon" => ok(tauri::async_runtime::block_on(install_addon(app.clone(), app.state(), arg(body, "id")?))?),
        "pumpkin_addon_allowed" => ok(tauri::async_runtime::block_on(pumpkin_addon_allowed(app.clone(), arg(body, "id")?))?),
        "set_pumpkin_addon_allowed" => {
            ok(tauri::async_runtime::block_on(set_pumpkin_addon_allowed(app.clone(), arg(body, "id")?, arg(body, "allow")?))?)
        }
        "pumpkin_refused_permissions" => {
            ok(tauri::async_runtime::block_on(pumpkin_refused_permissions(app.clone(), arg(body, "id")?, arg(body, "plugin")?))?)
        }
        "allow_pumpkin_plugin" => ok(tauri::async_runtime::block_on(allow_pumpkin_plugin(
            app.clone(),
            arg(body, "id")?,
            arg(body, "plugin")?,
            arg(body, "permissions")?,
        ))?),
        "install_addon_with_dependencies" => ok(install_addon_with_dependencies(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "projectId")?,
            arg(body, "dependencies")?,
            arg(body, "installed")?,
        )?),
        "install_modrinth" => ok(install_modrinth(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "projectId")?,
            arg(body, "projectType")?,
            arg(body, "versionId")?,
        )?),
        "remove_addon" => ok(tauri::async_runtime::block_on(remove_addon(app.clone(), app.state(), arg(body, "id")?))?),
        "rollback_addon_update" => ok(rollback_addon_update(app.clone(), app.state(), arg(body, "id")?, arg(body, "storedName")?)?),
        "send_rcon_command" => ok(send_rcon_command(app.clone(), arg(body, "id")?, arg(body, "command")?)?),
        "clear_server_icon" => ok(tauri::async_runtime::block_on(clear_server_icon(app.clone(), arg(body, "id")?))?),
        "share_log" => {
            ok(tauri::async_runtime::block_on(share_log(app.clone(), arg(body, "id")?, arg(body, "fileName")?, arg(body, "only")?))?)
        }
        "preview_share_log" => ok(tauri::async_runtime::block_on(preview_share_log(
            app.clone(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "only")?,
        ))?),
        "set_start_with_app" => ok(set_start_with_app(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "set_crash_restart" => ok(set_crash_restart(app.clone(), arg(body, "id")?, arg(body, "on")?)?),
        "rename_instance" => ok(rename_instance(app.clone(), app.state(), arg(body, "input")?)?),
        "set_server_group" => ok(set_server_group(app.clone(), app.state(), arg(body, "id")?, arg(body, "group")?)?),
        "rename_server_group" => ok(rename_server_group(app.clone(), arg(body, "from")?, arg(body, "to")?)?),
        "duplicate_instance" => ok(tauri::async_runtime::block_on(duplicate_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "make_test_server" => ok(tauri::async_runtime::block_on(make_test_server(app.clone(), arg(body, "id")?))?),
        "test_server_state" => ok(test_server_state(app.clone(), arg(body, "id")?)?),
        "apply_test_server" => {
            ok(apply_test_server(app.clone(), app.state(), arg(body, "id")?, arg(body, "paths")?, arg(body, "version")?)?)
        }
        "find_culprit" => ok(find_culprit(app.clone(), app.state(), arg(body, "id")?)?),
        "culprit_state" => ok(culprit_state(arg(body, "id")?)),
        "stop_culprit" => {
            stop_culprit(arg(body, "id")?);
            ok(())
        }
        "trash_instance" => ok(tauri::async_runtime::block_on(trash_instance(app.clone(), app.state(), arg(body, "id")?))?),
        "restore_trash_instance" => ok(restore_trash_instance(app.clone(), app.state(), arg(body, "id")?)?),
        "purge_trash_instance" => ok(purge_trash_instance(app.clone(), arg(body, "id")?)?),
        "empty_trash" => ok(empty_trash(app.clone())?),
        "reorder_instances" => ok(reorder_instances(app.clone(), arg(body, "ids")?)?),
        "upgrade_instance" => ok(tauri::async_runtime::block_on(upgrade_instance(app.clone(), app.state(), arg(body, "input")?))?),
        "rollback_last_upgrade" => ok(tauri::async_runtime::block_on(rollback_last_upgrade(app.clone(), app.state(), arg(body, "id")?))?),
        "restore_backup" => {
            ok(tauri::async_runtime::block_on(restore_backup(app.clone(), app.state(), arg(body, "id")?, arg(body, "fileName")?))?)
        }
        "proxy_network" => ok(tauri::async_runtime::block_on(proxy_network(app.clone(), arg(body, "id")?))?),
        "link_proxy" => {
            ok(tauri::async_runtime::block_on(link_proxy(app.clone(), arg(body, "id")?, arg(body, "servers")?, arg(body, "first")?))?)
        }
        "backup_contents" => ok(tauri::async_runtime::block_on(backup_contents(app.clone(), arg(body, "id")?, arg(body, "fileName")?))?),
        "backup_entry_text" => ok(tauri::async_runtime::block_on(backup_entry_text(
            app.clone(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "path")?,
        ))?),
        "restore_backup_paths" => ok(tauri::async_runtime::block_on(restore_backup_paths(
            app.clone(),
            app.state(),
            arg(body, "id")?,
            arg(body, "fileName")?,
            arg(body, "paths")?,
        ))?),
        "set_app_settings" => ok(set_app_settings(app.clone(), arg(body, "settings")?)?),
        "lan_ip" => ok(lan_ip()),
        "list_web_accounts" => ok(list_web_accounts(app.clone())),
        "save_web_account" => ok(save_web_account(
            app.clone(),
            app.state(),
            arg(body, "name")?,
            arg(body, "password")?,
            arg(body, "role")?,
            arg(body, "servers")?,
        )?),
        "delete_web_account" => ok(delete_web_account(app.clone(), app.state(), arg(body, "name")?)?),
        "role_catalog" => ok(role_catalog(app.clone())),
        "save_custom_role" => ok(save_custom_role(app.clone(), arg(body, "id")?, arg(body, "name")?, arg(body, "perms")?)?),
        "delete_custom_role" => ok(delete_custom_role(app.clone(), arg(body, "id")?, arg(body, "moveTo")?)?),
        "download_java" => ok(download_java(app.clone(), arg(body, "major")?)?),
        "remove_java_runtime" => ok(remove_java_runtime(app.clone(), arg(body, "path")?)?),
        "cancel_create_download" => ok(cancel_create_download(app.state(), arg(body, "operationId")?)?),
        _ => Err("Not available from the web.".into()),
    }
}

pub(crate) fn stash(app: &AppHandle, name: &str, data: &str) -> Result<PathBuf, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "Could not read the uploaded file.".to_string())?;
    let path = stash_slot(app, name)?;
    fs::write(&path, bytes).map_err(|error| format!("Could not store the uploaded file: {error}"))?;
    Ok(path)
}

pub(crate) fn upload_token(slot: &Path) -> String {
    slot.strip_prefix(slot.parent().and_then(|one| one.parent()).unwrap_or(slot))
        .map(|one| one.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

pub(crate) fn stash_slot(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = uploads_dir(app)?;
    let safe: String = Path::new(name)
        .file_name()
        .map(|one| one.to_string_lossy().to_string())
        .unwrap_or_else(|| "upload".into())
        .chars()
        .filter(|letter| !matches!(letter, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    sweep_uploads(&dir)?;
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|error| error.to_string())?;
    let folder = dir.join(random.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    Ok(folder.join(safe))
}

pub(crate) const UPLOADS_KEEP: Duration = Duration::from_secs(24 * 60 * 60);
pub(crate) const UPLOADS_MAX_BYTES: u64 = 16 * 1024 * 1024 * 1024;

pub(crate) fn sweep_uploads(dir: &Path) -> Result<(), String> {
    let mut total = 0u64;
    for entry in fs::read_dir(dir).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        let old =
            entry.metadata().and_then(|one| one.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > UPLOADS_KEEP);
        if old {
            let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
            continue;
        }
        total += if path.is_dir() { folder_size(&path) } else { entry.metadata().map(|one| one.len()).unwrap_or(0) };
    }
    if total > UPLOADS_MAX_BYTES {
        return Err("The host has too many unfinished uploads (16 GB). Try again later, or ask the host to restart the app.".into());
    }
    Ok(())
}

pub(crate) fn folder_size(path: &Path) -> u64 {
    fs::read_dir(path)
        .map(|list| {
            list.flatten()
                .map(|one| if one.path().is_dir() { folder_size(&one.path()) } else { one.metadata().map(|meta| meta.len()).unwrap_or(0) })
                .sum()
        })
        .unwrap_or(0)
}

pub(crate) fn uploads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("uploads");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

pub(crate) fn uploaded_path(app: &AppHandle, token: &str) -> Result<PathBuf, String> {
    let relative = app::paths::check_relative(token).map_err(|_| "The uploaded file list is malformed.".to_string())?;
    if relative.components().count() != 2 {
        return Err("The uploaded file list is malformed.".into());
    }
    let path = uploads_dir(app)?.join(relative);
    if !path.is_file() {
        return Err("The uploaded file could not be found. Please upload it again.".into());
    }
    Ok(path)
}

pub(crate) fn remote_upload_path(app: &AppHandle, text: &str) -> Result<String, String> {
    let text = text.trim();
    let outside = || "Upload the file first: only uploaded files can be used from here.".to_string();
    let path = if Path::new(text).is_absolute() { PathBuf::from(text) } else { uploaded_path(app, text).map_err(|_| outside())? };
    let real = fs::canonicalize(&path).map_err(|_| outside())?;
    let base = fs::canonicalize(uploads_dir(app)?).map_err(|error| error.to_string())?;
    if !real.starts_with(&base) || !real.is_file() {
        return Err(outside());
    }
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn unstash(path: &Path) {
    let _ = fs::remove_file(path);
    if let Some(folder) = path.parent() {
        let _ = fs::remove_dir(folder);
    }
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UploadFile {
    pub(crate) name: String,
    pub(crate) data: String,
}

pub(crate) fn web_accounts(app: &AppHandle) -> Vec<web::auth::Account> {
    read_app_settings(app).web_accounts
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebPanelView {
    pub(crate) on: bool,
    pub(crate) port: u16,
    pub(crate) key: String,
    pub(crate) address: String,
    pub(crate) accounts: usize,
    pub(crate) viewers: usize,
    pub(crate) direct: bool,
    pub(crate) https: bool,
    pub(crate) bind: String,
    pub(crate) fingerprint: String,
}

pub(crate) fn lan_address() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("8.8.8.8:80")?;
            socket.local_addr()
        })
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebAccountView {
    pub(crate) name: String,
    pub(crate) role: String,
    pub(crate) servers: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoleView {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) builtin: bool,
    pub(crate) perms: Vec<String>,
    pub(crate) people: u32,
    pub(crate) holders: Vec<RoleHolder>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoleHolder {
    pub(crate) name: String,
    pub(crate) via: String,
    pub(crate) team: String,
}

pub(crate) fn role_holders(settings: &AppSettings, role: &str) -> Vec<RoleHolder> {
    let web = settings.web_accounts.iter().filter(|one| one.role == role).map(|one| RoleHolder {
        name: one.name.clone(),
        via: "web".into(),
        team: String::new(),
    });
    let team = settings.monolink_teams.iter().flat_map(|link| {
        link.people.iter().filter(|one| one.role == role).map(|one| RoleHolder {
            name: format!("@{}", one.handle),
            via: "monolink".into(),
            team: link.team.clone(),
        })
    });
    web.chain(team).collect()
}

pub(crate) fn role_users(settings: &AppSettings, role: &str) -> u32 {
    role_holders(settings, role).len() as u32
}

pub(crate) fn move_role(settings: &mut AppSettings, from: &str, to: &str) {
    settings.web_accounts.iter_mut().filter(|one| one.role == from).for_each(|one| one.role = to.to_string());
    settings.web_invites.iter_mut().filter(|one| one.role == from).for_each(|one| one.role = to.to_string());
    settings
        .monolink_teams
        .iter_mut()
        .flat_map(|one| one.people.iter_mut())
        .filter(|one| one.role == from)
        .for_each(|one| one.role = to.to_string());
}

pub(crate) fn write_app_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    app::store::write(&app_settings_path(app)?, &serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InviteLink {
    pub(crate) id: String,
    pub(crate) link: String,
    pub(crate) role: String,
    pub(crate) expires: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerPerson {
    pub(crate) name: String,
    pub(crate) role: String,
    pub(crate) online: bool,
    pub(crate) here: bool,
}

pub(crate) fn accept_web_invite(app: &AppHandle, token: &str, name: &str, password: &str) -> Result<String, String> {
    static ACCEPTING: Mutex<()> = Mutex::new(());
    let _held = ACCEPTING.locked();
    let now = unix_now();
    let mut settings = read_app_settings(app);
    let invite = web::auth::find_invite(&settings.web_invites, token, now)
        .cloned()
        .ok_or("This invite link has expired or was already used. Ask for a new one.")?;
    if instance_by_id(app, &invite.server).is_err() {
        return Err("The server this invite was for is gone.".into());
    }
    web::auth::accept_invite(&mut settings.web_accounts, &invite, name, password, &settings.custom_roles)?;
    settings.web_invites.retain(|one| one.id != invite.id && one.expires > now);
    write_app_settings(app, &settings)?;
    record_audit(
        app,
        &invite.server,
        "People",
        "Joined",
        &format!("{} joined as {}", name.trim(), role_name(&invite.role, &settings.custom_roles)),
    );
    Ok(name.trim().to_string())
}

pub(crate) fn web_invite_info(app: &AppHandle, token: &str) -> Option<serde_json::Value> {
    let settings = read_app_settings(app);
    let invite = web::auth::find_invite(&settings.web_invites, token, unix_now())?;
    let server = instance_by_id(app, &invite.server).ok()?;
    Some(serde_json::json!({ "server": server.name, "role": invite.role, "roleName": role_name(&invite.role, &settings.custom_roles) }))
}

pub(crate) fn web_servers_of(app: &AppHandle, command: &str, body: &serde_json::Value) -> Vec<String> {
    let text = |value: &serde_json::Value| value.as_str().filter(|one| !one.is_empty()).map(str::to_string);
    let id = body.get("id").and_then(text);
    match command {
        "delete_task" | "run_task_now" => {
            let task = read_tasks(app).into_iter().find(|one| Some(&one.id) == id.as_ref());
            return task.map(|one| vec![one.server_id]).unwrap_or_else(|| vec![String::new()]);
        }
        "delete_bookmark" => {
            let mark = load_bookmarks(app).into_iter().find(|one| Some(&one.id) == id.as_ref());
            return mark.map(|one| vec![one.server_id]).unwrap_or_else(|| vec![String::new()]);
        }
        "save_task" => {
            let task = body.get("task");
            let mut out: Vec<String> = task.and_then(|one| one.get("serverId")).and_then(text).into_iter().collect();
            let existing = task.and_then(|one| one.get("id")).and_then(text);
            if let Some(found) = existing.and_then(|wanted| read_tasks(app).into_iter().find(|one| one.id == wanted)) {
                out.push(found.server_id);
            }
            if out.is_empty() {
                out.push(String::new());
            }
            return out;
        }
        _ => {}
    }
    if let Some(input) = body.get("input") {
        if let Some(server) = input.get("serverId").and_then(text).or_else(|| input.get("id").and_then(text)) {
            return vec![server];
        }
    }
    id.into_iter().collect()
}

pub(crate) fn web_audit(app: &AppHandle, server: &str, who: &str, command: &str) {
    if matches!(command, "stash_upload" | "set_server_memo" | "search_modpacks" | "preview_mrpack" | "preview_cfpack") {
        return;
    }
    record_audit(app, server, "Web", &command.replace('_', " "), &format!("by {who}"));
}
