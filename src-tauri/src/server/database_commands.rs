use crate::*;

pub(crate) fn known_server_ids(app: &AppHandle) -> Result<Vec<String>, String> {
    let mut known: Vec<String> = load_instances(app)?.into_iter().map(|one| one.id).collect();
    known.extend(load_trash_entries(app)?.into_iter().map(|one| one.id));
    Ok(known)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_databases(app: AppHandle, id: String) -> Result<Vec<server::databases::ServerDb>, String> {
    instance_by_id(&app, &id)?;
    server::databases::of_server(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn db_hosts(app: AppHandle) -> Result<Vec<server::databases::DbHostView>, String> {
    server::databases::list_hosts(&app)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn save_db_host(app: AppHandle, input: server::databases::DbHostInput) -> Result<String, String> {
    server::databases::save_host(&app, input).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn check_db_host(app: AppHandle, id: String) -> Result<String, String> {
    server::databases::check_host(&app, &id).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn delete_db_host(app: AppHandle, id: String) -> Result<(), String> {
    server::databases::delete_host(&app, &id)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn create_server_database(
    app: AppHandle,
    id: String,
    host: String,
    name: String,
) -> Result<server::databases::ServerDb, String> {
    instance_by_id(&app, &id)?;
    let made = server::databases::create(&app, &id, &host, &name).await?;
    record_audit(&app, &id, "Databases", "Create database", &made.database);
    Ok(made)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn link_server_database(
    app: AppHandle,
    id: String,
    input: server::databases::DbLinkInput,
) -> Result<server::databases::ServerDb, String> {
    instance_by_id(&app, &id)?;
    let made = server::databases::link_existing(&app, &id, input).await?;
    record_audit(&app, &id, "Databases", "Add existing database", &made.database);
    Ok(made)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn server_database_password(app: AppHandle, id: String, db: String) -> Result<String, String> {
    server::databases::password_of(&app, &id, &db)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn rotate_server_database_password(app: AppHandle, id: String, db: String) -> Result<(), String> {
    server::databases::rotate_password(&app, &id, &db).await?;
    record_audit(&app, &id, "Databases", "Change database password", "");
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_server_database(app: AppHandle, id: String, db: String) -> Result<(), String> {
    let name = server::databases::record(&app, &id, &db)?.database;
    server::databases::delete(&app, &id, &db).await?;
    record_audit(&app, &id, "Databases", "Delete database", &name);
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn orphan_databases(app: AppHandle) -> Result<Vec<server::databases::ServerDb>, String> {
    server::databases::orphans(&app, &known_server_ids(&app)?)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn delete_orphan_database(app: AppHandle, db: String) -> Result<(), String> {
    let known = known_server_ids(&app)?;
    server::databases::delete_orphan(&app, &known, &db).await
}

pub(crate) async fn db_plugin_files(app: &AppHandle, instance: &ServerInstance) -> Vec<(&'static str, &'static str)> {
    let mut found: Vec<(&'static str, &'static str)> = Vec::new();
    for (plugin, file) in server::databases::PLUGIN_FILES {
        if found.iter().any(|(seen, _)| *seen == plugin) {
            continue;
        }
        let there = if is_far(instance) {
            far_read(app, instance, file).await.is_ok()
        } else {
            app::paths::resolve_in_server(Path::new(&instance.path), file).is_ok_and(|path| path.is_file())
        };
        if there {
            found.push((plugin, file));
        }
    }
    found
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn db_plugin_targets(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let instance = instance_by_id(&app, &id)?;
    Ok(db_plugin_files(&app, &instance).await.into_iter().map(|(plugin, _)| plugin.to_string()).collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn fill_plugin_database(app: AppHandle, id: String, db: String, plugin: String) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    let one = server::databases::record(&app, &id, &db)?;
    let password = server::databases::password_of(&app, &id, &db)?;
    let (_, file) = db_plugin_files(&app, &instance)
        .await
        .into_iter()
        .find(|(name, _)| *name == plugin)
        .ok_or(format!("Could not find the settings file of {plugin}."))?;
    if is_far(&instance) {
        let text = far_read(&app, &instance, file).await?;
        far_write(&app, &instance, file, &server::databases::fill_plugin(&plugin, file, &text, &one, &password)?).await?;
    } else {
        let path = app::paths::resolve_in_server(Path::new(&instance.path), file).map_err(|error| error.to_string())?;
        let text = fs::read_to_string(&path).map_err(|error| format!("Could not read {file}: {error}"))?;
        fs::write(&path, server::databases::fill_plugin(&plugin, file, &text, &one, &password)?)
            .map_err(|error| format!("Could not save {file}: {error}"))?;
    }
    record_audit(&app, &id, "Databases", "Fill plugin settings", &format!("{plugin} · {}", one.database));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn database_tables(app: AppHandle, id: String, db: String) -> Result<Vec<String>, String> {
    let reach = server::databases::reach_of(&app, &id, &db)?;
    server::databases::tables(&app, &reach).await
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn database_rows(
    app: AppHandle,
    id: String,
    db: String,
    table: String,
    offset: u32,
) -> Result<server::databases::TablePage, String> {
    let reach = server::databases::reach_of(&app, &id, &db)?;
    server::databases::rows(&app, &reach, &table, offset).await
}

pub(crate) const SQLITE_DIRS: [&str; 3] = ["plugins", "mods", "config"];

pub(crate) const SQLITE_DEPTH: usize = 4;

pub(crate) const SQLITE_VISITS: usize = 4000;

pub(crate) const SQLITE_COPY_LIMIT: u64 = 256 * 1024 * 1024;

pub(crate) fn scan_sqlite_local(root: &Path) -> SqliteScan {
    let mut scan = SqliteScan::default();
    let mut stack: Vec<(PathBuf, usize)> = SQLITE_DIRS.iter().map(|dir| (root.join(dir), 0)).filter(|(dir, _)| dir.is_dir()).collect();
    let mut visits = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(list) = fs::read_dir(&dir) else {
            scan.incomplete = true;
            continue;
        };
        for entry in list.flatten() {
            visits += 1;
            if visits > SQLITE_VISITS {
                scan.incomplete = true;
                break;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                if depth < SQLITE_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !server::databases::is_sqlite_name(&name) || !server::databases::has_sqlite_header(&path) {
                continue;
            }
            scan.files.push(SqliteFile {
                path: path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/"),
                size_bytes: meta.len(),
                modified_at: meta.modified().ok().and_then(|when| when.duration_since(UNIX_EPOCH).ok()).map_or(0, |gap| gap.as_secs()),
            });
        }
    }
    scan.files.sort_by(|a, b| a.path.cmp(&b.path));
    scan
}

pub(crate) async fn scan_sqlite_far(app: &AppHandle, instance: &ServerInstance) -> SqliteScan {
    let mut scan = SqliteScan::default();
    let Ok(top) = far_list(app, instance, "").await else {
        return SqliteScan { files: Vec::new(), incomplete: true };
    };
    let mut stack: Vec<(String, usize)> =
        top.into_iter().filter(|one| one.directory && SQLITE_DIRS.contains(&one.name.as_str())).map(|one| (one.name, 0)).collect();
    let mut visits = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rows) = far_list(app, instance, &dir).await else {
            scan.incomplete = true;
            continue;
        };
        for one in rows {
            visits += 1;
            if visits > SQLITE_VISITS {
                scan.incomplete = true;
                break;
            }
            let path = format!("{dir}/{}", one.name);
            if one.directory {
                if depth < SQLITE_DEPTH {
                    stack.push((path, depth + 1));
                }
            } else if server::databases::is_sqlite_name(&one.name) {
                scan.files.push(SqliteFile { path, size_bytes: one.size_bytes, modified_at: one.modified_at });
            }
        }
    }
    scan.files.sort_by(|a, b| a.path.cmp(&b.path));
    scan
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn server_sqlite_files(app: AppHandle, id: String) -> Result<SqliteScan, String> {
    let instance = instance_by_id(&app, &id)?;
    if is_far(&instance) {
        return Ok(scan_sqlite_far(&app, &instance).await);
    }
    let root = Path::new(&instance.path).canonicalize().map(plain_path).map_err(|error| format!("Server folder not found: {error}"))?;
    tauri::async_runtime::spawn_blocking(move || scan_sqlite_local(&root)).await.map_err(|error| error.to_string())
}

pub(crate) async fn sqlite_at(app: &AppHandle, id: &str, path: &str, fresh: bool) -> Result<PathBuf, String> {
    let instance = instance_by_id(app, id)?;
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    if !server::databases::is_sqlite_name(name) {
        return Err("This file isn't a SQLite database.".into());
    }
    if !is_far(&instance) {
        return app::paths::resolve_in_server(Path::new(&instance.path), path).map_err(|error| match error {
            app::paths::PathError::Missing => "File not found.".to_string(),
            other => other.to_string(),
        });
    }
    let dir = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("sqlite");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let key: String = <sha2::Sha256 as sha2::Digest>::digest(format!("{id}\n{path}").as_bytes())
        .iter()
        .take(12)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let copy = dir.join(format!("{key}.db"));
    if fresh || !copy.is_file() {
        let bytes = far_read_bytes(app, &instance, path, SQLITE_COPY_LIMIT).await?;
        fs::write(&copy, bytes).map_err(|error| format!("Could not keep a copy of the file: {error}"))?;
    }
    Ok(copy)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sqlite_tables(app: AppHandle, id: String, path: String) -> Result<Vec<String>, String> {
    let at = sqlite_at(&app, &id, &path, true).await?;
    tauri::async_runtime::spawn_blocking(move || server::databases::sqlite_tables(&at)).await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn sqlite_rows(
    app: AppHandle,
    id: String,
    path: String,
    table: String,
    offset: u32,
) -> Result<server::databases::TablePage, String> {
    let at = sqlite_at(&app, &id, &path, false).await?;
    tauri::async_runtime::spawn_blocking(move || server::databases::sqlite_rows(&at, &table, offset))
        .await
        .map_err(|error| error.to_string())?
}
