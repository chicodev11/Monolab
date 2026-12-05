use crate::*;

#[tauri::command]
#[specta::specta]
pub(crate) fn monolink_team_route(team: String, host: String) -> String {
    relay_proto::DeviceId::parse(&host).map(|host| monolink::direct::team_route(&team, &host)).unwrap_or("none").to_string()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn monolink_call(app: AppHandle, peer: String, command: String, body: String, team: String) -> Result<String, String> {
    if !monolink::account::is_signed_in(&app) {
        return Err("Sign in to Monolink first (Monolink page, Account).".into());
    }
    let peer = relay_proto::DeviceId::parse(&peer).ok_or("Unknown device.")?;
    let body: serde_json::Value = serde_json::from_str(&body).map_err(|error| error.to_string())?;
    let wait = std::time::Duration::from_secs(if command == "__events" { 40 } else { 90 });
    if team.is_empty() {
        return Err("Open the server from its team.".into());
    }
    Ok(monolink::direct::call_team(&app, &team, peer, &command, &body, wait).await?.to_string())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn monolink_open(app: AppHandle, peer: String, name: String, team: String, server: Option<String>) -> Result<(), String> {
    let device = relay_proto::DeviceId::parse(&peer).ok_or("Unknown device.")?;
    if team.is_empty() {
        return Err("Open the server from its team.".into());
    }
    let label = monolink_label(&device, &team);
    let main = app.get_window("main").ok_or("The Monolab window isn't open.")?;
    let _ = main.unminimize();
    let _ = main.show();
    if let Some(open) = app.get_webview(&label) {
        let _ = open.show();
        return open.set_focus().map_err(|error| error.to_string());
    }
    for other in main.webviews().into_iter().filter(|one| one.label().starts_with("monolink-")) {
        let _ = other.close();
    }
    let name = relay_proto::clean_name(&name);
    let mut url = tauri::Url::parse("http://monolab/index.html").map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("monolink", &device.text()).append_pair("name", &name).append_pair("team", &team);
        if let Some(server) = server.filter(|one| !one.is_empty()) {
            query.append_pair("server", &server);
        }
    }
    let url = format!("index.html?{}", url.query().unwrap_or_default());
    let size: tauri::Size = match main.inner_size() {
        Ok(size) if size.width > 0 && size.height > 0 => size.into(),
        _ => tauri::LogicalSize::new(1600.0, 1000.0).into(),
    };
    let builder = tauri::webview::WebviewBuilder::new(label, tauri::WebviewUrl::App(url.into())).auto_resize();
    let view = main
        .add_child(builder, tauri::PhysicalPosition::new(0, 0), size)
        .map_err(|error| format!("Could not open the team view: {error}"))?;
    let _ = view.set_focus();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn monolink_close(app: AppHandle, peer: String, team: String) -> Result<(), String> {
    let device = relay_proto::DeviceId::parse(&peer).ok_or("Unknown device.")?;
    if let Some(view) = app.get_webview(&monolink_label(&device, &team)) {
        view.close().map_err(|error| error.to_string())?;
    }
    if let Some(main) = app.get_webview("main") {
        let _ = main.set_focus();
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn content_sync_links(app: AppHandle, id: String) -> Result<Vec<addons::content_sync::SyncLink>, String> {
    instance_by_id(&app, &id)?;
    Ok(addons::content_sync::read(&sync_file(&app, &id)?).links)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn content_sync_save(
    app: AppHandle,
    id: String,
    links: Vec<addons::content_sync::SyncLink>,
) -> Result<Vec<addons::content_sync::SyncLink>, String> {
    instance_by_id(&app, &id)?;
    let path = sync_file(&app, &id)?;
    let mut saved = addons::content_sync::read(&path);
    saved.links = addons::content_sync::checked(links, &saved.links)?;
    let ids: HashSet<String> = saved.links.iter().map(|one| one.id.clone()).collect();
    saved.pushed.retain(|link, _| ids.contains(link));
    addons::content_sync::write(&path, &saved)?;
    Ok(saved.links)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn content_sync_now(app: AppHandle, id: String, link_id: String) -> Result<String, String> {
    sync_link(&app, &id, &link_id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_view(app: AppHandle, team: String) -> Result<monolink::team_storage::StorageView, String> {
    Ok(team_storage_of(&app, &team)?.view())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_put_file(
    app: AppHandle,
    team: String,
    path: String,
    name: String,
    note: String,
    tags: Vec<String>,
) -> Result<monolink::team_storage::StorageItem, String> {
    team_storage_of(&app, &team)?.put(Path::new(&path), &name, &note, &tags, "host")
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_trash(app: AppHandle, team: String, item: String, trashed: bool) -> Result<(), String> {
    team_storage_of(&app, &team)?.set_trashed(&item, trashed)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_edit(
    app: AppHandle,
    team: String,
    item: String,
    name: String,
    note: String,
    tags: Vec<String>,
) -> Result<monolink::team_storage::StorageItem, String> {
    team_storage_of(&app, &team)?.edit(&item, &name, &note, &tags)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_drop_version(app: AppHandle, team: String, item: String, version: u32) -> Result<(), String> {
    team_storage_of(&app, &team)?.drop_version(&item, version)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_empty_trash(app: AppHandle, team: String) -> Result<u32, String> {
    team_storage_of(&app, &team)?.empty_trash()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_set_limit(app: AppHandle, team: String, gb: u32) -> Result<(), String> {
    team_storage_of(&app, &team)?.set_limit(u64::from(gb))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn storage_to_server(
    app: AppHandle,
    team: String,
    item: String,
    version: u32,
    id: String,
    folder: String,
) -> Result<String, String> {
    storage_into_server(&app, &team, &item, version, &id, &folder).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn storage_put_from_server(
    app: AppHandle,
    team: String,
    id: String,
    path: String,
) -> Result<monolink::team_storage::StorageItem, String> {
    storage_from_server(&app, &team, &id, &path, "host").await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn storage_save_copy(app: AppHandle, team: String, item: String, version: u32, target: String) -> Result<(), String> {
    let source = team_storage_of(&app, &team)?.file(&item, version)?;
    fs::copy(source, target).map(|_| ()).map_err(|error| format!("Could not save the copy: {error}"))
}
