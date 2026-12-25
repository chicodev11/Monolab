use crate::*;
use std::collections::BTreeMap;

const LEFT_OUT: [&str; 5] = [".monolab-backups", ".monolab-trash", "session.lock", "crash-reports", ".git"];
const TEXT_LIMIT: u64 = 1024 * 1024;
const TEXT_KINDS: [&str; 10] = ["yml", "yaml", "toml", "json", "json5", "conf", "cfg", "properties", "txt", "hocon"];
const NOT_SETTINGS: [&str; 13] =
    ["data", "userdata", "playerdata", "players", "users", "cache", "logs", "storage", "backups", "stats", "database", "db", "libs"];
const APP_FILES: [&str; 8] = [
    "usercache.json",
    "ops.json",
    "whitelist.json",
    "banned-players.json",
    "banned-ips.json",
    "eula.txt",
    "version_history.json",
    "user_jvm_args.txt",
];
const PORT_KEYS: [&str; 6] =
    ["server-port", "query.port", "rcon.port", "enable-rcon", "management-server-enabled", "management-server-port"];

#[derive(Clone, Debug, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Paused {
    pub file: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Record {
    pub files: BTreeMap<String, String>,
    pub paused: Vec<Paused>,
    pub core: String,
    pub version: String,
    pub build: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrialMade {
    pub server: InstanceView,
    pub paused: Vec<Paused>,
    pub left_out: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrialChange {
    pub path: String,
    pub kind: String,
    pub what: String,
    pub both: bool,
    pub picked: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrialState {
    pub source_name: String,
    pub source_running: bool,
    pub paused: Vec<Paused>,
    pub changes: Vec<TrialChange>,
    pub version: Option<String>,
}

fn record_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join("trial.json"))
}

pub(crate) fn copy_live(from: &Path, to: &Path, left: &mut usize) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|error| format!("Could not duplicate the server files: {error}"))?;
    for entry in fs::read_dir(from).map_err(|error| error.to_string())?.flatten() {
        let name = entry.file_name();
        if LEFT_OUT.contains(&name.to_string_lossy().as_ref()) {
            continue;
        }
        let (path, target) = (entry.path(), to.join(&name));
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            copy_live(&path, &target, left)?;
        } else if kind.is_file() {
            if fs::File::open(&path).is_err() {
                *left += 1;
                continue;
            }
            if let Err(error) = fs::copy(&path, &target) {
                if matches!(error.kind(), std::io::ErrorKind::StorageFull) {
                    return Err("There isn't enough free disk space for the copy.".into());
                }
                *left += 1;
                let _ = fs::remove_file(&target);
            }
        } else {
            *left += 1;
        }
    }
    Ok(())
}

pub(crate) fn outside_link(text: &str) -> Option<&'static str> {
    use std::sync::LazyLock;
    static TOKEN: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"[A-Za-z0-9_-]{23,30}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}").unwrap());
    static HOOK: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"discord(app)?\.com/api/webhooks/\d{15,}/").unwrap());
    static STORE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r#"(?i)^[\s"']*[a-z_.-]*(storage|database|sql|backend|driver|type|method)[a-z_.-]*["']?\s*[:=]\s*["']?(mysql|mariadb|postgres(ql)?|mongodb|redis)\b"#,
        )
        .unwrap()
    });
    static SECTION: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"(?i)^\s*["']?(mysql|mariadb|postgres(ql)?|mongodb|redis)["']?\s*:\s*\{?\s*$"#).unwrap());
    static ON: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"(?i)^\s*["']?(enabled?|use)["']?\s*:\s*true"#).unwrap());
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim_start().starts_with(['#', '/', ';'])).collect();
    if lines.iter().any(|line| TOKEN.is_match(line) || HOOK.is_match(line)) {
        return Some("discord");
    }
    let depth = |line: &str| line.len() - line.trim_start().len();
    let section_on = lines.iter().enumerate().any(|(at, line)| {
        SECTION.is_match(line)
            && lines[at + 1..].iter().take_while(|one| one.trim().is_empty() || depth(one) > depth(line)).any(|one| ON.is_match(one))
    });
    (section_on || lines.iter().any(|line| STORE.is_match(line))).then_some("database")
}

fn texts(at: &Path, deep: u8, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(at) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if deep > 0 {
                texts(&path, deep - 1, out);
            }
        } else if is_text(&path) {
            out.push(path);
        }
    }
}

fn is_text(path: &Path) -> bool {
    path.extension().is_some_and(|one| TEXT_KINDS.contains(&one.to_string_lossy().to_lowercase().as_str()))
        && path.metadata().is_ok_and(|one| one.len() <= TEXT_LIMIT)
}

fn find_paused(root: &Path) -> Vec<Paused> {
    let mut out = Vec::new();
    for addon in addons::scan(root).into_iter().filter(|one| one.enabled) {
        let mut files = Vec::new();
        for name in [&addon.display_name, &addon.mod_id] {
            texts(&root.join("plugins").join(name), 1, &mut files);
            texts(&root.join("config").join(name), 1, &mut files);
        }
        let mut flat = Vec::new();
        texts(&root.join("config"), 0, &mut flat);
        files.extend(flat.into_iter().filter(|path| {
            let stem = path.file_stem().map(|one| one.to_string_lossy().to_lowercase()).unwrap_or_default();
            !addon.mod_id.is_empty()
                && (stem == addon.mod_id.to_lowercase() || stem.starts_with(&format!("{}-", addon.mod_id.to_lowercase())))
        }));
        if let Some(reason) = files.iter().filter_map(|path| fs::read_to_string(path).ok()).find_map(|text| outside_link(&text)) {
            out.push(Paused { file: addon.file_name, reason: reason.into() });
        }
    }
    out
}

fn wants(relative: &str) -> Option<&'static str> {
    let parts: Vec<&str> = relative.split('/').collect();
    let name = parts.last()?.to_lowercase();
    if parts.len() == 2 && matches!(parts[0], "mods" | "plugins") && (name.ends_with(".jar") || name.ends_with(".jar.disabled")) {
        return Some("addon");
    }
    if parts.len() == 1 {
        return (!APP_FILES.contains(&name.as_str())).then_some("config");
    }
    let folders = &parts[..parts.len() - 1];
    if !matches!(parts[0], "plugins" | "config" | "defaultconfigs")
        || folders.iter().any(|one| NOT_SETTINGS.contains(&one.to_lowercase().as_str()))
    {
        return None;
    }
    Some("config")
}

fn plain_text(relative: &str, text: String) -> String {
    if relative != "server.properties" {
        return text;
    }
    text.lines()
        .filter(|line| !line.starts_with('#') && !PORT_KEYS.iter().any(|key| line.starts_with(&format!("{key}="))))
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn fingerprints(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, at: &Path, deep: u8, out: &mut BTreeMap<String, String>) {
        let Ok(entries) = fs::read_dir(at) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let relative = path.strip_prefix(root).map(|one| one.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            if path.is_dir() {
                let top = relative.split('/').next().unwrap_or_default();
                if deep > 0 && matches!(top, "mods" | "plugins" | "config" | "defaultconfigs") {
                    walk(root, &path, deep - 1, out);
                }
                continue;
            }
            match wants(&relative) {
                Some("addon") => {
                    if let Ok(bytes) = fs::read(&path) {
                        let on = relative.ends_with(".jar");
                        let name = relative.trim_end_matches(".disabled").to_string();
                        out.insert(name, format!("{}{}", if on { "" } else { "off:" }, backups::rewind::hash_of(&bytes)));
                    }
                }
                Some(_) if is_text(&path) => {
                    if let Ok(text) = fs::read_to_string(&path) {
                        let text = plain_text(&relative, text);
                        out.insert(relative, backups::rewind::hash_of(text.as_bytes()));
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, 6, &mut out);
    out
}

pub(crate) fn compare(
    base: &BTreeMap<String, String>,
    source: &BTreeMap<String, String>,
    trial: &BTreeMap<String, String>,
    paused: &[Paused],
) -> Vec<TrialChange> {
    let mut paths: Vec<&String> = base.keys().chain(trial.keys()).collect();
    paths.sort();
    paths.dedup();
    let mut out = Vec::new();
    for path in paths {
        let (was, here, there) = (base.get(path), trial.get(path), source.get(path));
        if was == here || here == there {
            continue;
        }
        let addon = wants(path) == Some("addon");
        let file = path.rsplit('/').next().unwrap_or(path);
        if addon && here.is_some_and(|one| one.starts_with("off:")) && paused.iter().any(|one| one.file == file) {
            continue;
        }
        let what = match (was, here) {
            (None, _) => "added",
            (_, None) => "removed",
            (Some(old), Some(new)) if addon && new.starts_with("off:") && !old.starts_with("off:") => "off",
            (Some(old), Some(new)) if addon && old.starts_with("off:") && !new.starts_with("off:") => "on",
            _ => "changed",
        };
        let both = was != there;
        let settings = !addon && what != "changed";
        out.push(TrialChange {
            path: path.clone(),
            kind: if addon { "addon" } else { "config" }.into(),
            what: what.into(),
            both,
            picked: !both && !settings,
        });
    }
    out
}

fn port_for(app: &AppHandle, from: u16) -> Result<u16, String> {
    let taken: HashSet<u16> = load_instances(app)?.iter().map(port_from_properties).collect();
    (from.saturating_add(1)..=from.saturating_add(400))
        .find(|port| !taken.contains(port) && ensure_port_available(*port).is_ok())
        .ok_or("Could not find a free port for the test server.".into())
}

fn set_ports(root: &Path, port: u16) -> Result<(), String> {
    let path = root.join("server.properties");
    let mut text = fs::read_to_string(&path).unwrap_or_default();
    for (key, value) in [
        ("server-port", port.to_string()),
        ("query.port", port.to_string()),
        ("enable-rcon", "false".into()),
        ("management-server-enabled", "false".into()),
    ] {
        text = network::proxy::set_property(&text, key, &value);
    }
    fs::write(&path, text).map_err(|error| format!("Could not set the test server's port: {error}"))
}

pub(crate) fn make_copy(
    app: &AppHandle,
    source: &ServerInstance,
    name: &str,
    purpose: &str,
) -> Result<(ServerInstance, Vec<Paused>, usize), String> {
    if server::kinds::is_proxy(&source.core) || addons::pumpkin::is_pumpkin(&source.core) {
        return Err("Test servers work for Paper, Fabric, Forge and NeoForge kinds of servers.".into());
    }
    if !source.start_script.trim().is_empty() || !source.custom_command.trim().is_empty() {
        return Err(
            "Test servers can't be made from a server with its own start file or command, because the copy could start the original."
                .into(),
        );
    }
    let state = app.state::<AppState>();
    let from = PathBuf::from(&source.path);
    let parent = from.parent().ok_or("Could not find the parent of the server folder.")?;
    let stem = from.file_name().map(|one| one.to_string_lossy().to_string()).ok_or("Could not read the server folder name.")?;
    let to = (1..1000).map(|n| parent.join(format!("{stem} - {purpose} {n}"))).find(|one| !one.exists());
    let to = to.ok_or("Could not create a folder name for the copy.")?;
    let running = send_process_command(&state, &source.id, "save-off").unwrap_or(false);
    if running {
        let _ = send_process_command(&state, &source.id, "save-all flush");
        thread::sleep(Duration::from_secs(5));
    }
    let mut left = 0;
    let copied = copy_live(&from, &to, &mut left);
    if running {
        let _ = send_process_command(&state, &source.id, "save-on");
    }
    let finish = || -> Result<(ServerInstance, Vec<Paused>), String> {
        copied?;
        let port = port_for(app, port_from_properties(source))?;
        set_ports(&to, port)?;
        let paused = find_paused(&to);
        for one in &paused {
            for folder in ["plugins", "mods"] {
                let jar = to.join(folder).join(&one.file);
                if jar.is_file() {
                    fs::rename(&jar, to.join(folder).join(format!("{}.disabled", one.file))).map_err(|error| error.to_string())?;
                }
            }
        }
        let made = ServerInstance {
            id: instance_id(),
            name: name.into(),
            path: to.to_string_lossy().to_string(),
            port,
            created_at: unix_now(),
            last_run_at: 0,
            start_with_app: false,
            crash_restart: false,
            linked: false,
            test_of: source.id.clone(),
            server_jar: source.server_jar.as_ref().map(|jar| match Path::new(jar).strip_prefix(&from) {
                Ok(inside) => to.join(inside).to_string_lossy().to_string(),
                Err(_) => jar.clone(),
            }),
            ..source.clone()
        };
        let mut files = fingerprints(&to);
        for one in &paused {
            for folder in ["plugins", "mods"] {
                if let Some(hash) = files.get_mut(&format!("{folder}/{}", one.file)) {
                    *hash = hash.trim_start_matches("off:").to_string();
                }
            }
        }
        let record = Record {
            files,
            paused: paused.clone(),
            core: source.core.clone(),
            version: source.version.clone(),
            build: source.core_build.clone(),
        };
        app::store::write(&record_path(app, &made.id)?, &serde_json::to_string(&record).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
        Ok((made, paused))
    };
    match finish() {
        Ok((made, paused)) => Ok((made, paused, left)),
        Err(error) => {
            let _ = fs::remove_dir_all(&to);
            Err(error)
        }
    }
}

pub(crate) fn register(app: &AppHandle, made: &ServerInstance) -> Result<(), String> {
    let _store = lock_instance_store();
    let mut instances = load_instances(app)?;
    let mut made = made.clone();
    made.sort_order = instances.iter().map(|one| one.sort_order).max().unwrap_or(0).saturating_add(1);
    instances.push(made);
    save_instances(app, &instances)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn make_test_server(app: AppHandle, id: String) -> Result<TrialMade, String> {
    let source = instance_by_id(&app, &id)?;
    only_local(&app, &id, "Making a test server")?;
    if !source.test_of.is_empty() {
        return Err("This is already a test server.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (made, paused, left_out) = make_copy(&app, &source, &format!("{} test", source.name), "test")?;
        register(&app, &made)?;
        record_audit(&app, &source.id, "Server", "Made a test server", &made.path);
        let server = instance_view(instance_by_id(&app, &made.id)?, &app.state::<AppState>());
        Ok(TrialMade { server, paused, left_out })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn both_of(app: &AppHandle, id: &str) -> Result<(ServerInstance, ServerInstance, Record), String> {
    let trial = instance_by_id(app, id)?;
    if trial.test_of.is_empty() {
        return Err("This isn't a test server.".into());
    }
    let source = instance_by_id(app, &trial.test_of).map_err(|_| "The original server is no longer in the list.".to_string())?;
    let record = app::store::read(&record_path(app, id)?)?.ok_or("The test server's starting point is missing. Make a new one.")?;
    Ok((trial, source, record))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn test_server_state(app: AppHandle, id: String) -> Result<TrialState, String> {
    let (trial, source, record) = both_of(&app, &id)?;
    let changes = compare(&record.files, &fingerprints(Path::new(&source.path)), &fingerprints(Path::new(&trial.path)), &record.paused);
    let moved = (&trial.core, &trial.version, &trial.core_build) != (&record.core, &record.version, &record.build);
    let version = moved.then(|| format!("{} {} {}", trial.core, trial.version, trial.core_build).trim().to_string());
    let source_running = app.state::<AppState>().processes.locked().contains_key(&source.id);
    Ok(TrialState { source_name: source.name, source_running, paused: record.paused, changes, version })
}

fn both_names(root: &Path, path: &str) -> [PathBuf; 2] {
    [root.join(path), root.join(format!("{path}.disabled"))]
}

pub(crate) fn carry(from: &Path, to: &Path, bin: &Path, change: &TrialChange) -> Result<(), String> {
    app::paths::check_relative(&change.path).map_err(|_| "A path in the list is malformed.".to_string())?;
    let fail = |error: std::io::Error| format!("Could not carry over {}: {error}", change.path);
    if change.kind == "addon" {
        let new = both_names(from, &change.path).into_iter().find(|one| one.is_file());
        let staged = to.join(format!("{}.incoming", change.path));
        if let Some(new) = &new {
            fs::create_dir_all(staged.parent().unwrap_or(to)).map_err(fail)?;
            fs::copy(new, &staged).map_err(fail)?;
        }
        for old in both_names(to, &change.path).into_iter().filter(|one| one.is_file()) {
            let name = old.file_name().map(|one| one.to_string_lossy().to_string()).unwrap_or_default();
            if let Err(error) = move_file(&old, &bin.join(format!("{}-{name}", unix_now()))) {
                let _ = fs::remove_file(&staged);
                return Err(format!("Could not carry over {}: {error}", change.path));
            }
        }
        if let Some(new) = new {
            fs::rename(&staged, to.join("").join(new.strip_prefix(from).map_err(|error| error.to_string())?)).map_err(fail)?;
        }
        return Ok(());
    }
    let (source, target) = (from.join(&change.path), to.join(&change.path));
    if change.what == "removed" {
        return if target.exists() { fs::remove_file(&target).map_err(fail) } else { Ok(()) };
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(fail)?;
    }
    if change.path != "server.properties" {
        return fs::copy(&source, &target).map(drop).map_err(fail);
    }
    let old = fs::read_to_string(&target).unwrap_or_default();
    let mut text = fs::read_to_string(&source).map_err(fail)?;
    for key in PORT_KEYS {
        let kept = network::proxy::property(&old, key);
        text = match kept {
            Some(value) => network::proxy::set_property(&text, key, &value),
            None => text.lines().filter(|line| !line.starts_with(&format!("{key}="))).collect::<Vec<_>>().join("\n") + "\n",
        };
    }
    fs::write(&target, text).map_err(fail)
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn apply_test_server(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    paths: Vec<String>,
    version: bool,
) -> Result<u32, String> {
    let (trial, source, record) = both_of(&app, &id)?;
    let _holds = (app::locks::hold_server(&source.id)?, app::locks::hold_server(&trial.id)?);
    ensure_stopped(&state, &source.id)?;
    ensure_stopped(&state, &trial.id)?;
    let (from, to) = (PathBuf::from(&trial.path), PathBuf::from(&source.path));
    let changes = compare(&record.files, &fingerprints(&to), &fingerprints(&from), &record.paused);
    let picked: Vec<&TrialChange> = changes.iter().filter(|one| paths.contains(&one.path)).collect();
    if picked.len() != paths.len() {
        return Err("The files changed while you were looking. Check the list again.".into());
    }
    if picked.is_empty() && !version {
        return Err("Pick at least one change to apply.".into());
    }
    let vault = backup_folder(&app, &source)?;
    off_runtime(|| backups::create(&to, "Before test changes", &vault, false))?;
    let bin = addon_trash_dir(&app, &source.id)?;
    for change in &picked {
        carry(&from, &to, &bin, change)?;
    }
    if version {
        let jar = match &trial.server_jar {
            Some(jar) => {
                let path = PathBuf::from(jar);
                let inside = path.strip_prefix(&from).map_err(|_| "A jar outside the server folder cannot be upgraded automatically.")?;
                let target = to.join(inside);
                fs::copy(&path, &target).map_err(|error| format!("Could not copy the server file: {error}"))?;
                Some(target.to_string_lossy().to_string())
            }
            None => return Err("This kind of server can't carry its version over.".into()),
        };
        let _store = lock_instance_store();
        let mut instances = load_instances(&app)?;
        let saved = instances.iter_mut().find(|one| one.id == source.id).ok_or("Server not found.")?;
        saved.core = trial.core.clone();
        saved.version = trial.version.clone();
        saved.core_build = trial.core_build.clone();
        saved.server_jar = jar;
        save_instances(&app, &instances)?;
    }
    let names = picked.iter().map(|one| one.path.as_str()).collect::<Vec<_>>().join(", ");
    record_audit(&app, &source.id, "Server", "Applied changes from the test server", &names);
    Ok(picked.len() as u32 + u32::from(version))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(list: &[(&str, &str)]) -> BTreeMap<String, String> {
        list.iter().map(|(path, hash)| (path.to_string(), hash.to_string())).collect()
    }

    #[test]
    fn finds_what_the_test_changed_and_nothing_else() {
        let base = map(&[
            ("plugins/A-1.jar", "1"),
            ("plugins/B.jar", "2"),
            ("plugins/Bot.jar", "3"),
            ("plugins/A/config.yml", "4"),
            ("bukkit.yml", "5"),
        ]);
        let source = map(&[
            ("plugins/A-1.jar", "1"),
            ("plugins/B.jar", "2"),
            ("plugins/Bot.jar", "3"),
            ("plugins/A/config.yml", "9"),
            ("bukkit.yml", "7"),
        ]);
        let trial = map(&[
            ("plugins/A-2.jar", "8"),
            ("plugins/B.jar", "off:2"),
            ("plugins/Bot.jar", "off:3"),
            ("plugins/A/config.yml", "6"),
            ("bukkit.yml", "5"),
        ]);
        let paused = [Paused { file: "Bot.jar".into(), reason: "discord".into() }];
        let found = compare(&base, &source, &trial, &paused);
        let list: Vec<(&str, &str, bool, bool)> =
            found.iter().map(|one| (one.path.as_str(), one.what.as_str(), one.both, one.picked)).collect();
        assert_eq!(
            list,
            [
                ("plugins/A-1.jar", "removed", false, true),
                ("plugins/A-2.jar", "added", false, true),
                ("plugins/A/config.yml", "changed", true, false),
                ("plugins/B.jar", "off", false, true),
            ]
        );
    }

    #[test]
    fn worlds_and_player_data_are_never_listed() {
        for path in [
            "world/level.dat",
            "world/playerdata/a.json",
            "plugins/Essentials/userdata/a.yml",
            "ops.json",
            "logs/latest.txt",
            "libraries/a.json",
        ] {
            assert_eq!(wants(path), None, "{path}");
        }
        assert_eq!(wants("plugins/Essentials/config.yml"), Some("config"));
        assert_eq!(wants("mods/a.jar"), Some("addon"));
    }

    #[test]
    fn sees_real_bots_and_databases_only() {
        let made_up = format!("BotToken: \"{}.{}.{}\"", "A".repeat(24), "b".repeat(6), "c".repeat(30));
        assert_eq!(outside_link(&made_up), Some("discord"));
        assert_eq!(outside_link("storage-method: h2\ndata:\n  address: localhost"), None);
        assert_eq!(outside_link("# storage-method: mysql\nstorage-method: h2"), None);
        assert_eq!(outside_link("storage-method: MySQL"), Some("database"));
        assert_eq!(outside_link("mysql:\n  enabled: false\n  host: x\nother:\n  enabled: true"), None);
        assert_eq!(outside_link("mysql:\n  host: x\n  enabled: true"), Some("database"));
    }

    #[test]
    fn carries_jars_and_keeps_the_real_port() {
        let dir = std::env::temp_dir().join(format!("trial-{}", unix_now()));
        let (from, to, bin) = (dir.join("from"), dir.join("to"), dir.join("bin"));
        for one in [&from.join("mods"), &to.join("mods"), &bin] {
            fs::create_dir_all(one).unwrap();
        }
        fs::write(from.join("mods/a.jar.disabled"), "new").unwrap();
        fs::write(to.join("mods/a.jar"), "old").unwrap();
        fs::write(from.join("server.properties"), "server-port=25600\nmotd=new\n").unwrap();
        fs::write(to.join("server.properties"), "server-port=25565\nmotd=old\n").unwrap();
        let change = |path: &str, kind: &str, what: &str| TrialChange {
            path: path.into(),
            kind: kind.into(),
            what: what.into(),
            both: false,
            picked: true,
        };
        carry(&from, &to, &bin, &change("mods/a.jar", "addon", "off")).unwrap();
        carry(&from, &to, &bin, &change("server.properties", "config", "changed")).unwrap();
        assert!(!to.join("mods/a.jar").exists());
        assert_eq!(fs::read_to_string(to.join("mods/a.jar.disabled")).unwrap(), "new");
        assert_eq!(fs::read_dir(&bin).unwrap().count(), 1);
        let text = fs::read_to_string(to.join("server.properties")).unwrap();
        assert!(text.contains("server-port=25565") && text.contains("motd=new"));
        assert!(carry(&from, &to, &bin, &change("../x", "config", "changed")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
