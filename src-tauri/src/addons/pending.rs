use crate::*;
static APPLYING: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);

pub(crate) fn applying_changes(id: &str) -> bool {
    APPLYING.locked().as_ref().is_some_and(|ids| ids.contains_key(id))
}

pub(crate) struct Applying {
    app: AppHandle,
    id: String,
}

impl Applying {
    fn begin(app: &AppHandle, id: &str) -> Option<Self> {
        let resting = pending_dir(app, id).ok()?;
        if files::pending::list(&resting).is_empty() {
            return None;
        }
        Some(Self::mark(app, id))
    }

    pub(crate) fn mark(app: &AppHandle, id: &str) -> Self {
        *APPLYING.locked().get_or_insert_with(HashMap::new).entry(id.to_string()).or_insert(0) += 1;
        let _ = app.emit("server-status", serde_json::json!({ "serverId": id, "status": "starting" }));
        Self { app: app.clone(), id: id.to_string() }
    }
}

impl Drop for Applying {
    fn drop(&mut self) {
        if let Some(ids) = APPLYING.locked().as_mut() {
            if let Some(count) = ids.get_mut(&self.id) {
                *count -= 1;
                if *count == 0 {
                    ids.remove(&self.id);
                }
            }
        }
        let _ = self.app.emit("server-status", serde_json::json!({ "serverId": self.id, "status": "stopped" }));
    }
}

pub(crate) async fn apply_pending_remote(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let Ok(resting) = pending_dir(app, &instance.id) else { return Ok(()) };
    for one in files::pending::take(&resting, files::pending::RESTORE) {
        let done = match serde_json::from_str::<RestoreAsk>(&one.detail) {
            Ok(ask) => restore_there(app, instance, &ask).await.map(|_| ()),
            Err(error) => Err(error.to_string()),
        };
        tell_restore(app, &instance.id, &one, done)?;
    }
    for one in files::pending::take(&resting, files::pending::ROLLBACK) {
        tell_core(app, &instance.id, &one, rollback_remote(app, instance.clone()).await.map(|_| ()));
    }
    for one in files::pending::take(&resting, files::pending::CORE) {
        let done = match serde_json::from_str::<UpgradeInput>(&one.detail) {
            Ok(input) => upgrade_remote(app, instance.clone(), &input).await.map(|_| ()),
            Err(error) => Err(error.to_string()),
        };
        tell_core(app, &instance.id, &one, done);
    }
    for one in files::pending::take(&resting, files::pending::WORLD) {
        let done = match serde_json::from_str::<WorldSettingsInput>(&one.detail) {
            Ok(input) => write_world_remote(app, instance, &input).await,
            Err(error) => Err(error.to_string()),
        };
        tell_world(app, &instance.id, &one, done);
    }
    for one in files::pending::take(&resting, files::pending::PACK) {
        let staged = resting.join(&one.staged);
        let kept = if one.detail == PACK_BACKUP {
            remote::make_backup(app, &instance.remote_host, &instance.path, "before-modpack-import", &[]).await.map(|_| ())
        } else {
            Ok(())
        };
        let done = match kept {
            Ok(()) => remote::upload_tree(app, &instance.remote_host, &instance.path, &staged).await.map(|_| ()),
            Err(error) => Err(error),
        };
        let _ = fs::remove_dir_all(&staged);
        tell_pack(app, &instance.id, &one, done)?;
    }
    let current = instance_by_id(app, &instance.id)?;
    let Some(folder_name) = waiting_folder(&current) else { return Ok(()) };
    let mut done = Vec::new();
    for one in files::pending::list(&resting) {
        if !one.action.is_empty() {
            let from = format!("{folder_name}/{}", one.replaces);
            let acted = if one.action == files::pending::TOGGLE {
                remote::move_path(app, &instance.remote_host, &instance.path, &from, &format!("{folder_name}/{}", one.file_name)).await
            } else {
                remote::trash_path(app, &instance.remote_host, &instance.path, &from).await.map(|_| ())
            };
            match acted {
                Ok(()) => {
                    let _ = files::pending::cancel(&resting, &one.id);
                    record_audit(app, &instance.id, "Mod", waiting_title(&one.action), &one.display_name);
                    done.push(one.display_name);
                }
                Err(error) => eprintln!("[pending] {}: {error}", one.replaces),
            }
            continue;
        }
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
    Ok(())
}

fn waiting_folder(instance: &ServerInstance) -> Option<&'static str> {
    match instance_loader(instance) {
        Ok((folder_name, _)) => Some(folder_name),
        Err(_) if addons::pumpkin::is_pumpkin(&instance.core) => Some("plugins"),
        Err(_) => None,
    }
}

fn waiting_title(action: &str) -> &'static str {
    match action {
        files::pending::REMOVE => "Add‑on deleted",
        files::pending::TOGGLE => "Add‑on toggled",
        _ => "Queued updates applied",
    }
}

fn tell_failed(app: &AppHandle, id: &str, message: &str) -> Result<(), String> {
    let _ = app.emit("server-change-failed", serde_json::json!({ "serverId": id, "message": message }));
    announce(app, id, "Server", message)
}

fn tell_core(app: &AppHandle, id: &str, one: &files::pending::Waiting, done: Result<(), String>) {
    let _ = match done {
        Ok(()) => announce(app, id, "Server", &format!("Changed the server to {}.", one.display_name)),
        Err(error) => {
            record_audit(app, id, "Upgrade", "Version change failed", &format!("{} · {error}", one.to_version));
            tell_failed(app, id, &format!("Couldn't change the version, so the server starts as before: {error}"))
        }
    };
}

fn tell_restore(app: &AppHandle, id: &str, one: &files::pending::Waiting, done: Result<(), String>) -> Result<(), String> {
    match done {
        Ok(()) => announce(app, id, "Server", &format!("Restored the backup {}.", one.display_name)),
        Err(error) => {
            record_audit(app, id, "Backup", "Backup restore failed", &format!("{} · {error}", one.display_name));
            stop_start(app, id, format!("Couldn't restore the backup, so the server didn't start: {error}"))
        }
    }
}

fn tell_pack(app: &AppHandle, id: &str, one: &files::pending::Waiting, done: Result<(), String>) -> Result<(), String> {
    match done {
        Ok(()) => {
            record_audit(app, id, "Modpack", "Modpack import", &one.display_name);
            announce(app, id, "Server", &format!("Added the modpack {}.", one.display_name))
        }
        Err(error) => {
            record_audit(app, id, "Modpack", "Modpack import failed", &format!("{} · {error}", one.display_name));
            stop_start(app, id, format!("Couldn't add the modpack, so the server didn't start: {error}"))
        }
    }
}

fn stop_start(app: &AppHandle, id: &str, message: String) -> Result<(), String> {
    let _ = tell_failed(app, id, &message);
    Err(message)
}

fn tell_world(app: &AppHandle, id: &str, one: &files::pending::Waiting, done: Result<(), String>) {
    let _ = match done {
        Ok(()) => announce(app, id, "Server", &format!("Saved the world settings of {}.", one.display_name)),
        Err(error) => {
            record_audit(app, id, "World", "World settings failed", &format!("{} · {error}", one.display_name));
            tell_failed(app, id, &format!("Couldn't save the waiting world settings: {error}"))
        }
    };
}

pub(crate) fn serving(state: &AppState, id: &str) -> bool {
    is_running(state, id) || state.remote_running.locked().contains_key(id)
}

pub(crate) fn title_of(path: &Path, file_name: &str) -> String {
    let (_, title, version) = addons::jar_identity(path);
    if version.is_empty() {
        plain_title(file_name)
    } else {
        title
    }
}

pub(crate) fn plain_title(file_name: &str) -> String {
    let name = [".disabled", ".deactivated"].iter().find_map(|end| file_name.strip_suffix(end)).unwrap_or(file_name);
    name.strip_suffix(".jar").or_else(|| name.strip_suffix(".wasm")).unwrap_or(name).into()
}

pub(crate) fn wait_for_start(
    app: &AppHandle,
    id: &str,
    action: &str,
    replaces: &str,
    file_name: &str,
    display_name: &str,
) -> Result<(), String> {
    let entry = files::pending::Waiting {
        id: files::pending::fresh_id(),
        action: action.into(),
        replaces: replaces.into(),
        file_name: file_name.into(),
        display_name: display_name.into(),
        queued_at: unix_now(),
        ..Default::default()
    };
    files::pending::note(&pending_dir(app, id)?, entry)?;
    record_audit(app, id, "Mods & plugins", "Waits for the next start", display_name);
    Ok(())
}

pub(crate) fn wait_with(app: &AppHandle, id: &str, entry: files::pending::Waiting, detail: &impl Serialize) -> Result<(), String> {
    let detail = serde_json::to_string(detail).map_err(|error| error.to_string())?;
    let entry = files::pending::Waiting { id: files::pending::fresh_id(), queued_at: unix_now(), detail, ..entry };
    let title = entry.display_name.clone();
    files::pending::note(&pending_dir(app, id)?, entry)?;
    record_audit(app, id, "Server", "Waits for the next start", &title);
    Ok(())
}

pub(crate) const PACK_BACKUP: &str = "backup";

pub(crate) fn pack_bed(app: &AppHandle, id: &str) -> Result<(String, PathBuf), String> {
    let name = format!("pack-{}", files::pending::fresh_id());
    let bed = pending_dir(app, id)?.join(&name);
    fs::create_dir_all(&bed).map_err(|error| format!("Could not create the queue folder: {error}"))?;
    Ok((name, bed))
}

pub(crate) fn wait_pack(app: &AppHandle, id: &str, title: &str, staged: String, backup: bool) -> Result<(), String> {
    let entry = files::pending::Waiting {
        id: files::pending::fresh_id(),
        action: files::pending::PACK.into(),
        file_name: format!("pack/{title}"),
        display_name: title.into(),
        staged,
        queued_at: unix_now(),
        detail: if backup { PACK_BACKUP.into() } else { String::new() },
        ..Default::default()
    };
    files::pending::note(&pending_dir(app, id)?, entry)?;
    record_audit(app, id, "Server", "Waits for the next start", title);
    Ok(())
}

pub(crate) fn waiting_pack(app: &AppHandle, id: &str) -> Option<PathBuf> {
    let resting = pending_dir(app, id).ok()?;
    let one = files::pending::list(&resting).into_iter().rev().find(|one| one.action == files::pending::PACK)?;
    Some(resting.join(one.staged)).filter(|bed| bed.is_dir())
}

pub(crate) fn queue_file(
    app: &AppHandle,
    id: &str,
    staging: &Path,
    name: &str,
    older: Option<&addons::InstalledAddon>,
) -> Result<(), String> {
    let (_, display_name, version) = addons::jar_identity(staging);
    files::pending::queue(
        &pending_dir(app, id)?,
        files::pending::Waiting {
            id: files::pending::fresh_id(),
            replaces: older.map(|one| one.file_name.clone()).unwrap_or_default(),
            file_name: name.into(),
            display_name: if version.is_empty() { name.into() } else { display_name },
            from_version: older.map(|one| one.version.clone()).unwrap_or_default(),
            to_version: version,
            queued_at: unix_now(),
            source: "Modrinth".into(),
            ..Default::default()
        },
        staging,
    )
}

pub(crate) fn settle_file(
    app: &AppHandle,
    instance: &ServerInstance,
    folder: &Path,
    staging: &Path,
    name: &str,
    running: bool,
) -> Result<(), String> {
    if running {
        let (mod_id, _, _) = addons::jar_identity(staging);
        let installed = addons::scan(Path::new(&instance.path));
        let older = installed
            .iter()
            .find(|one| one.file_name == name)
            .or_else(|| installed.iter().find(|one| !mod_id.is_empty() && one.mod_id == mod_id));
        if older.is_some() || folder.join(name).exists() {
            return queue_file(app, &instance.id, staging, name, older);
        }
    }
    fs::rename(staging, folder.join(name)).map_err(|error| format!("Could not install the file: {error}"))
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

pub(crate) fn apply_pending_addons(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let applying = Applying::begin(app, &instance.id);
    if applying.is_some() {
        apply_restores(app, instance)?;
        apply_core_and_world(app, instance);
        apply_packs(app, instance)?;
    }
    let changed = instance_by_id(app, &instance.id)?;
    let instance = &changed;
    apply_waiting(app, instance);
    if let Err(error) = bring_sqlite(app, instance) {
        let _ = announce(app, &instance.id, "Server", &format!("The block log can't start: {error}"));
    }
    Ok(())
}

fn apply_restores(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    for one in files::pending::take(&pending_dir(app, &instance.id)?, files::pending::RESTORE) {
        let done = serde_json::from_str::<RestoreAsk>(&one.detail)
            .map_err(|error| error.to_string())
            .and_then(|ask| restore_here(app, instance, &ask).map(|_| ()));
        tell_restore(app, &instance.id, &one, done)?;
    }
    Ok(())
}

fn apply_packs(app: &AppHandle, instance: &ServerInstance) -> Result<(), String> {
    let resting = pending_dir(app, &instance.id)?;
    for one in files::pending::take(&resting, files::pending::PACK) {
        let staged = resting.join(&one.staged);
        let done = off_runtime(|| {
            if one.detail == PACK_BACKUP {
                backups::create(Path::new(&instance.path), "Before modpack import", &backup_folder(app, instance)?, false)?;
            }
            copy_tree_counting(&staged, Path::new(&instance.path), &|| {}).map(|_| ())
        });
        let _ = fs::remove_dir_all(&staged);
        tell_pack(app, &instance.id, &one, done)?;
    }
    Ok(())
}

fn apply_core_and_world(app: &AppHandle, instance: &ServerInstance) {
    let Ok(resting) = pending_dir(app, &instance.id) else { return };
    for one in files::pending::take(&resting, files::pending::ROLLBACK) {
        tell_core(app, &instance.id, &one, rollback_local(app, &instance.id).map(|_| ()));
    }
    for one in &files::pending::take(&resting, files::pending::CORE) {
        let done = serde_json::from_str::<UpgradeInput>(&one.detail)
            .map_err(|error| error.to_string())
            .and_then(|input| off_runtime(|| upgrade_local(app, &input)).map(|_| ()));
        tell_core(app, &instance.id, one, done);
    }
    for one in files::pending::take(&resting, files::pending::WORLD) {
        let done = serde_json::from_str::<WorldSettingsInput>(&one.detail)
            .map_err(|error| error.to_string())
            .and_then(|input| write_world(app, &input));
        tell_world(app, &instance.id, &one, done);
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
    let Some(folder_name) = waiting_folder(instance) else { return };
    let (Ok(keep), Ok(bin)) = (addon_restore_dir(app, &instance.id), addon_trash_dir(app, &instance.id)) else {
        return;
    };
    let done = files::pending::apply(&resting, &home.join(folder_name), &keep, &bin, unix_now());
    for one in &done {
        record_audit(
            app,
            &instance.id,
            "Mod",
            waiting_title(&one.action),
            &if one.action.is_empty() {
                format!("{} {} -> {}", one.display_name, one.from_version, one.to_version)
            } else {
                one.display_name.clone()
            },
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
    pub(crate) version: String,
    pub(crate) replaces: String,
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
