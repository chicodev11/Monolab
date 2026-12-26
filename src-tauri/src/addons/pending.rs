use crate::*;

pub(crate) async fn apply_pending_remote(app: &AppHandle, instance: &ServerInstance) {
    let Ok(resting) = pending_dir(app, &instance.id) else { return };
    let Ok((folder_name, _)) = instance_loader(instance) else { return };
    let mut done = Vec::new();
    for one in files::pending::list(&resting) {
        let Ok(bytes) = fs::read(resting.join(&one.staged)) else { continue };
        if !one.replaces.is_empty() && one.replaces != one.file_name {
            remote::drop_path(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", one.replaces)).await;
        }
        let put = remote::upload(app, &instance.remote_host, &instance.path, &format!("{folder_name}/{}", one.file_name), &bytes).await;
        if put.is_ok() {
            let _ = files::pending::cancel(&resting, &one.id);
            record_audit(
                app,
                &instance.id,
                "Mod",
                "Applied queued update (SSH)",
                &format!("{} {} -> {}", one.display_name, one.from_version, one.to_version),
            );
            done.push(one.display_name);
        }
    }
    if !done.is_empty() {
        let _ = announce(app, &instance.id, "Server", &format!("Applied {} pending update(s): {}", done.len(), done.join(", ")));
    }
}

pub(crate) const SQLITE_JAR: &str = "Monolab-sqlite.jar";

pub(crate) const SQLITE_IN_SERVER: &str = "config/monolab/lib/sqlite.jar";

pub(crate) fn needs_sqlite(kind: server::events::AddonKind) -> bool {
    matches!(kind, server::events::AddonKind::NeoForge | server::events::AddonKind::Fabric)
}

pub(crate) fn bring_sqlite(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let home = Path::new(&instance.path);
    let Some(kind) = server::events::addon_kind(&instance.core).filter(|kind| needs_sqlite(*kind)) else { return Ok(()) };
    if server::events::installed_addon(home, kind).is_none() {
        return Ok(());
    }
    let source = app::updates::current_addon(app).resolve(SQLITE_JAR).ok_or("The database file bundled with the app is missing.")?;
    let into = home.join(SQLITE_IN_SERVER);
    let size = |path: &Path| fs::metadata(path).map(|one| one.len()).ok();
    if size(&into).is_some() && size(&into) == size(&source) {
        return Ok(());
    }
    if let Some(folder) = into.parent() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    fs::copy(&source, &into).map(|_| ()).map_err(|error| error.to_string())
}

pub(crate) fn apply_pending_addons(app: &AppHandle, instance: &ServerInstance) {
    apply_waiting(app, instance);
    if let Err(error) = bring_sqlite(app, instance) {
        let _ = announce(app, &instance.id, "Server", &format!("The block log can't start: {error}"));
    }
}

pub(crate) fn apply_waiting(app: &AppHandle, instance: &ServerInstance) {
    let home = Path::new(&instance.path);
    let Ok(resting) = pending_dir(app, &instance.id) else {
        return;
    };
    if files::pending::list(&resting).is_empty() {
        return;
    }
    let folder_name = match instance_loader(instance) {
        Ok((folder_name, _)) => folder_name,
        Err(_) if addons::pumpkin::is_pumpkin(&instance.core) => "plugins",
        Err(_) => return,
    };
    let Ok(keep) = addon_restore_dir(app, &instance.id) else {
        return;
    };
    let done = files::pending::apply(&resting, &home.join(folder_name), &keep, unix_now());
    for one in &done {
        record_audit(
            app,
            &instance.id,
            "Mod",
            "Queued updates applied",
            &format!("{} {} -> {}", one.display_name, one.from_version, one.to_version),
        );
    }
    if !done.is_empty() {
        let names: Vec<String> = done.iter().map(|one| one.display_name.clone()).collect();
        let _ = announce(app, &instance.id, "Server", &format!("Applied {} pending update(s): {}", done.len(), names.join(", ")));
    }
}

pub(crate) fn addon_restore_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = restore_dir(app, id)?.join("addons");
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the folder for previous mods: {error}"))?;
    Ok(path)
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AddonRollbackEntry {
    pub(crate) file_name: String,
    pub(crate) stored_name: String,
    pub(crate) created_at: u64,
}

pub(crate) fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for byte in text.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*byte as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}
