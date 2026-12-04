use crate::*;

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn web_panel_state(app: AppHandle, running: State<'_, web::Running>) -> WebPanelView {
    let settings = read_app_settings(&app);
    let fingerprint = web::tls::fingerprint(&app);
    let held = running.lock().expect("web panel poisoned");
    let Some(panel) = held.as_ref() else {
        return WebPanelView {
            on: false,
            port: settings.web_panel_port,
            key: String::new(),
            address: String::new(),
            accounts: web_accounts(&app).len(),
            viewers: 0,
            direct: settings.web_direct,
            https: settings.web_https,
            bind: settings.web_bind,
            fingerprint,
        };
    };
    let host = if panel.bound().is_unspecified() { lan_address() } else { panel.bound().to_string() };
    let scheme = if panel.https() { "https" } else { "http" };
    WebPanelView {
        on: true,
        port: panel.port(),
        key: String::new(),
        address: format!("{scheme}://{host}:{}/", panel.port()),
        accounts: web_accounts(&app).len(),
        viewers: panel.viewers(),
        direct: settings.web_direct,
        https: panel.https(),
        bind: settings.web_bind,
        fingerprint,
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn web_bind_choices() -> Vec<web::BindChoice> {
    web::bind_choices()
}

fn restart_web_panel(app: &AppHandle) -> Result<(), String> {
    let running = app.state::<web::Running>().inner().clone();
    let port = match running.lock().expect("web panel poisoned").as_ref() {
        Some(panel) => panel.port(),
        None => return Ok(()),
    };
    web::stop(app);
    web::start(app, port).map(|_| ())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_web_https(app: AppHandle, running: State<'_, web::Running>, on: bool) -> Result<WebPanelView, String> {
    if on {
        web::tls::ensure(&app)?;
    }
    let mut settings = read_app_settings(&app);
    settings.web_https = on;
    write_app_settings(&app, &settings)?;
    restart_web_panel(&app)?;
    Ok(web_panel_state(app.clone(), running))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_web_bind(app: AppHandle, running: State<'_, web::Running>, bind: String) -> Result<WebPanelView, String> {
    let bind = bind.trim().to_string();
    web::bind_address(&bind)?;
    let mut settings = read_app_settings(&app);
    settings.web_bind = bind;
    write_app_settings(&app, &settings)?;
    restart_web_panel(&app)?;
    Ok(web_panel_state(app.clone(), running))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_web_direct(app: AppHandle, running: State<'_, web::Running>, on: bool) -> Result<WebPanelView, String> {
    let mut settings = read_app_settings(&app);
    settings.web_direct = on;
    app::store::write(&app_settings_path(&app)?, &serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    Ok(web_panel_state(app.clone(), running))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_web_accounts(app: AppHandle) -> Vec<WebAccountView> {
    web_accounts(&app).into_iter().map(|one| WebAccountView { name: one.name, role: one.role, servers: one.servers }).collect()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_web_account(
    app: AppHandle,
    running: State<'_, web::Running>,
    name: String,
    password: String,
    role: String,
    servers: Vec<String>,
) -> Result<(), String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Enter an account name.".into());
    }
    let password = password.trim();
    let mut settings = read_app_settings(&app);
    if !web::auth::is_role(&role) && !web::auth::is_server_role(&role, &settings.custom_roles) {
        return Err("Pick Admin, Manager, Viewer or one of your own roles.".into());
    }
    let found = settings.web_accounts.iter().position(|one| one.name == name);
    if !password.is_empty() && password.chars().count() < 8 {
        return Err("Passwords must be at least 8 characters.".into());
    }
    if password.is_empty() && found.is_none() {
        return Err("A new account needs a password.".into());
    }
    let hash = if password.is_empty() {
        settings.web_accounts[found.expect("Would have been rejected above if missing")].hash.clone()
    } else {
        web::auth::Guard::hash(password)?
    };
    let servers = if role == web::auth::ADMIN { Vec::new() } else { servers };
    let account = web::auth::Account { name, hash, role, servers };
    match found {
        Some(at) => settings.web_accounts[at] = account,
        None => settings.web_accounts.push(account),
    }
    save_web_accounts(&app, &running, settings)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_web_account(app: AppHandle, running: State<'_, web::Running>, name: String) -> Result<(), String> {
    let mut settings = read_app_settings(&app);
    settings.web_accounts.retain(|one| one.name != name);
    save_web_accounts(&app, &running, settings)
}

fn role_views(settings: &AppSettings) -> Vec<RoleView> {
    let builtin = [web::auth::ADMIN, web::auth::MANAGER, web::auth::VIEWER].into_iter().map(|id| RoleView {
        id: id.into(),
        name: id.into(),
        builtin: true,
        perms: web::auth::perms_of(id, &[]),
        people: role_users(settings, id),
        holders: role_holders(settings, id),
    });
    let custom = settings.custom_roles.iter().map(|one| RoleView {
        id: one.id.clone(),
        name: one.name.clone(),
        builtin: false,
        perms: web::auth::perms_of(&one.id, &settings.custom_roles),
        people: role_users(settings, &one.id),
        holders: role_holders(settings, &one.id),
    });
    builtin.chain(custom).collect()
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn role_catalog(app: AppHandle) -> Vec<RoleView> {
    role_views(&read_app_settings(&app))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn save_custom_role(app: AppHandle, id: String, name: String, perms: Vec<String>) -> Result<Vec<RoleView>, String> {
    let mut settings = read_app_settings(&app);
    let id = if id.is_empty() {
        if settings.custom_roles.len() >= 50 {
            return Err("You already have 50 roles. Delete some first.".into());
        }
        let mut random = [0u8; 6];
        getrandom::fill(&mut random).map_err(|error| format!("Could not make a role: {error}"))?;
        format!("{}{}", web::auth::CUSTOM_PREFIX, relay_proto::hex(&random))
    } else if settings.custom_roles.iter().any(|one| one.id == id) {
        id
    } else {
        return Err("That role no longer exists.".into());
    };
    let role = web::auth::clean_role(&id, &name, &perms, &settings.custom_roles)?;
    match settings.custom_roles.iter_mut().find(|one| one.id == id) {
        Some(found) => *found = role,
        None => settings.custom_roles.push(role),
    }
    write_app_settings(&app, &settings)?;
    Ok(role_views(&settings))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_custom_role(app: AppHandle, id: String, move_to: Option<String>) -> Result<Vec<RoleView>, String> {
    let mut settings = read_app_settings(&app);
    if !settings.custom_roles.iter().any(|one| one.id == id) {
        return Err("That role no longer exists.".into());
    }
    let open_invites = settings.web_invites.iter().any(|one| one.role == id);
    if role_users(&settings, &id) > 0 || open_invites {
        let Some(to) = move_to.filter(|to| *to != id && web::auth::is_server_role(to, &settings.custom_roles)) else {
            return Err("People still have this role. Pick a role to move them to first.".into());
        };
        move_role(&mut settings, &id, &to);
    }
    settings.custom_roles.retain(|one| one.id != id);
    write_app_settings(&app, &settings)?;
    Ok(role_views(&settings))
}

fn web_panel_base(running: &State<'_, web::Running>) -> Result<String, String> {
    let port = running
        .lock()
        .expect("web panel poisoned")
        .as_ref()
        .map(|one| one.port())
        .ok_or("Turn on the web panel in Settings first. Invites open it.")?;
    Ok(format!("http://{}:{port}/", lan_address()))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn create_web_invite(app: AppHandle, running: State<'_, web::Running>, id: String, role: String) -> Result<InviteLink, String> {
    let instance = instance_by_id(&app, &id)?;
    let base = web_panel_base(&running)?;
    let now = unix_now();
    let mut settings = read_app_settings(&app);
    let (token, invite) = web::auth::new_invite(&id, &role, now, &settings.custom_roles)?;
    let shown = role_name(&role, &settings.custom_roles);
    settings.web_invites.retain(|one| one.expires > now);
    if settings.web_invites.iter().filter(|one| one.server == id).count() >= 20 {
        return Err("This server already has 20 open invites. Remove some first.".into());
    }
    settings.web_invites.push(invite.clone());
    write_app_settings(&app, &settings)?;
    record_audit(&app, &id, "People", "Invite created", &format!("{shown} invite for {}", instance.name));
    Ok(InviteLink { id: invite.id, link: format!("{base}#invite={token}"), role, expires: invite.expires })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn list_web_invites(app: AppHandle, id: String) -> Result<Vec<web::auth::Invite>, String> {
    instance_by_id(&app, &id)?;
    let now = unix_now();
    Ok(read_app_settings(&app)
        .web_invites
        .into_iter()
        .filter(|one| one.server == id && one.expires > now)
        .map(|mut one| {
            one.digest.clear();
            one
        })
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn revoke_web_invite(app: AppHandle, invite: String) -> Result<(), String> {
    let mut settings = read_app_settings(&app);
    settings.web_invites.retain(|one| one.id != invite);
    write_app_settings(&app, &settings)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_people(app: AppHandle, running: State<'_, web::Running>, id: String) -> Result<Vec<ServerPerson>, String> {
    instance_by_id(&app, &id)?;
    let online = running.lock().expect("web panel poisoned").as_ref().map(|one| one.online()).unwrap_or_default();
    let mut people: Vec<ServerPerson> = web_accounts(&app)
        .into_iter()
        .filter(|one| one.may(&id))
        .map(|one| {
            let now = online.iter().find(|row| row.name == one.name);
            ServerPerson { online: now.is_some(), here: now.is_some_and(|row| row.server == id), name: one.name, role: one.role }
        })
        .collect();
    people.sort_by(|a, b| b.here.cmp(&a.here).then(b.online.cmp(&a.online)).then(a.name.cmp(&b.name)));
    Ok(people)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn remove_server_access(app: AppHandle, running: State<'_, web::Running>, id: String, name: String) -> Result<(), String> {
    let mut settings = read_app_settings(&app);
    let Some(at) = settings.web_accounts.iter().position(|one| one.name == name) else {
        return Err("That account no longer exists.".into());
    };
    if settings.web_accounts[at].is_admin() {
        return Err("Admins can open every server. Change or delete the account in Settings.".into());
    }
    settings.web_accounts[at].servers.retain(|one| one != &id);
    if settings.web_accounts[at].servers.is_empty() {
        settings.web_accounts.remove(at);
    }
    record_audit(&app, &id, "People", "Access removed", &name);
    save_web_accounts(&app, &running, settings)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn web_online(running: State<'_, web::Running>) -> Vec<web::auth::Online> {
    running.lock().expect("web panel poisoned").as_ref().map(|one| one.online()).unwrap_or_default()
}

fn save_web_accounts(app: &AppHandle, running: &State<'_, web::Running>, settings: AppSettings) -> Result<(), String> {
    app::store::write(&app_settings_path(app)?, &serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    if let Some(panel) = running.lock().expect("web panel poisoned").as_ref() {
        panel.forget_everyone();
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_web_panel(app: AppHandle, running: State<'_, web::Running>, on: bool, port: u16) -> Result<WebPanelView, String> {
    let mut settings = read_app_settings(&app);
    if on && port < 1024 {
        return Err("Choose a port above 1024.".into());
    }
    web::stop(&app);
    if on {
        web::start(&app, port)?;
    }
    settings.web_panel = on;
    settings.web_panel_port = port;
    app::store::write(&app_settings_path(&app)?, &serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    Ok(web_panel_state(app.clone(), running))
}
