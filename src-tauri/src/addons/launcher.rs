use crate::*;
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};

const SETTINGS: [&str; 6] = ["config", "defaultconfigs", "kubejs", "scripts", "global_packs", "patchouli_books"];
const AT_ONCE: usize = 200;
static TURN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const MOST_ICON: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Profile {
    id: String,
    pub name: String,
    pub folder: PathBuf,
    icon: Option<PathBuf>,
    pub version: String,
    pub loader: String,
    build: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LauncherInstance {
    pub id: String,
    pub name: String,
    pub version: String,
    pub core: String,
    pub icon: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LauncherMod {
    pub file: String,
    pub name: String,
    pub version: String,
    pub icon: Option<String>,
    pub server: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LauncherContents {
    pub mods: Vec<LauncherMod>,
    pub worlds: Vec<String>,
    pub guessed: bool,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LauncherCreateInput {
    pub id: String,
    pub mods: Vec<String>,
    #[serde(default)]
    pub world: String,
    #[serde(default)]
    pub operation_id: String,
    #[serde(default = "default_memory_mib")]
    pub max_memory_mib: u32,
}

struct Facts {
    file: String,
    ids: Vec<String>,
    needs: Vec<String>,
    client: bool,
    unsupported: bool,
}

pub(super) fn core_of(loader: &str) -> &'static str {
    match loader.to_lowercase().as_str() {
        "fabric" => "Fabric",
        "neoforge" | "neo_forge" => "NeoForge",
        "forge" => "Forge",
        "vanilla" | "" => "Vanilla",
        _ => "",
    }
}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(chosen) = std::env::var_os("MONOLAB_MODRINTH_HOME") {
        return Ok(PathBuf::from(chosen));
    }
    Ok(app.path().data_dir().map_err(|error| error.to_string())?.join("ModrinthApp"))
}

fn read_book(book: &Path, home: &Path) -> rusqlite::Result<Vec<Profile>> {
    let db = Connection::open(book)?;
    let has = |table: &str| {
        db.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |_| Ok(()))
            .optional()
            .map(|one| one.is_some())
    };
    let custom = db
        .query_row("SELECT custom_dir FROM settings", [], |row| row.get::<_, Option<String>>(0))
        .optional()
        .unwrap_or_default()
        .flatten()
        .filter(|one| !one.trim().is_empty());
    let profiles = custom.map_or_else(|| home.to_path_buf(), PathBuf::from).join("profiles");
    let ask = if has("instances")? {
        "SELECT i.id, i.name, i.path, i.icon_path, s.game_version, s.loader, s.loader_version FROM instances i \
         JOIN instance_content_sets s ON s.instance_id = i.id AND (i.applied_content_set_id IS NULL OR s.id = i.applied_content_set_id) \
         WHERE i.install_stage = 'installed' GROUP BY i.id ORDER BY COALESCE(i.last_played, i.created) DESC"
    } else {
        "SELECT path, name, path, icon_path, game_version, mod_loader, mod_loader_version FROM profiles \
         WHERE install_stage = 'installed' ORDER BY COALESCE(last_played, created) DESC"
    };
    let mut query = db.prepare(ask)?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get::<_, String>(2)?,
            Profile {
                id: row.get(0)?,
                name: row.get(1)?,
                folder: PathBuf::new(),
                icon: row.get::<_, Option<String>>(3)?.map(PathBuf::from),
                version: row.get(4)?,
                loader: row.get(5)?,
                build: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
            },
        ))
    })?;
    let mut found = Vec::new();
    for row in rows {
        let (path, profile) = row?;
        if app::paths::check_relative(&path).is_err() {
            continue;
        }
        let folder = profiles.join(path);
        if folder.is_dir() {
            found.push(Profile { folder, ..profile });
        }
    }
    Ok(found)
}

fn read_projects(book: &Path, id: &str) -> HashMap<String, String> {
    let read = || -> rusqlite::Result<HashMap<String, String>> {
        let db = Connection::open(book)?;
        let mut query = db.prepare(
            "SELECT f.relative_path, e.project_id FROM instance_content_entries e JOIN instance_files f ON f.id = e.file_id \
             WHERE e.instance_id = ?1 AND e.project_id IS NOT NULL",
        )?;
        let rows = query.query_map([id], |row| Ok((row.get::<_, String>(0)?.replace('\\', "/"), row.get::<_, String>(1)?)))?;
        rows.collect()
    };
    read().unwrap_or_default()
}

fn with_copy<T>(app: &AppHandle, work: impl FnOnce(&Path, &Path) -> Result<T, String>) -> Result<T, String> {
    let home = home(app)?;
    if !home.join("app.db").is_file() {
        return Err("The Modrinth App isn't installed on this computer.".into());
    }
    let desk = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("launcher-read").join(format!(
        "{}-{}",
        std::process::id(),
        TURN.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    fs::create_dir_all(&desk).map_err(|error| error.to_string())?;
    let copied = ["app.db", "app.db-wal"].iter().filter(|name| home.join(name).is_file()).try_for_each(|name| {
        fs::copy(home.join(name), desk.join(name)).map(|_| ()).map_err(|error| format!("Could not read the Modrinth App's list: {error}"))
    });
    let done = copied.and_then(|_| work(&desk.join("app.db"), &home));
    let _ = fs::remove_dir_all(&desk);
    done
}

fn profiles(app: &AppHandle) -> Result<Vec<Profile>, String> {
    with_copy(app, |book, home| read_book(book, home).map_err(|error| format!("Could not read the Modrinth App's list: {error}")))
}

pub(super) fn profile(app: &AppHandle, id: &str) -> Result<(Profile, HashMap<String, String>), String> {
    with_copy(app, |book, home| {
        let all = read_book(book, home).map_err(|error| format!("Could not read the Modrinth App's list: {error}"))?;
        let found = all.into_iter().find(|one| one.id == id).ok_or("This instance is no longer in the Modrinth App.")?;
        Ok((found, read_projects(book, id)))
    })
}

fn picture(path: &Path) -> Option<image::DynamicImage> {
    if fs::metadata(path).ok()?.len() > MOST_ICON {
        return None;
    }
    image::load_from_memory(&fs::read(path).ok()?).ok()
}

fn small(path: &Path) -> Option<Vec<u8>> {
    let mut png = std::io::Cursor::new(Vec::new());
    picture(path)?.resize_to_fill(64, 64, image::imageops::FilterType::Lanczos3).write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
}

pub(super) fn jars(folder: &Path) -> Vec<String> {
    let mut found: Vec<String> = fs::read_dir(folder.join("mods"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().is_file())
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.to_lowercase().ends_with(".jar"))
        .collect();
    found.sort_by_key(|name| name.to_lowercase());
    found
}

fn worlds(folder: &Path) -> Vec<String> {
    let mut found: Vec<(std::time::SystemTime, String)> = fs::read_dir(folder.join("saves"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let played = fs::metadata(entry.path().join("level.dat")).ok()?.modified().ok()?;
            Some((played, entry.file_name().to_string_lossy().to_string()))
        })
        .collect();
    found.sort_by_key(|(played, _)| std::cmp::Reverse(*played));
    found.into_iter().map(|(_, name)| name).collect()
}

fn on_server(all: &[Facts]) -> HashSet<String> {
    let mut kept: Vec<&Facts> = all.iter().filter(|one| !one.client && !one.unsupported).collect();
    let mut at = 0;
    while at < kept.len() {
        for need in &kept[at].needs {
            let missing = !kept.iter().any(|one| one.ids.contains(need));
            if let Some(found) = all.iter().find(|one| missing && !one.client && one.ids.contains(need)) {
                kept.push(found);
            }
        }
        at += 1;
    }
    kept.into_iter().map(|one| one.file.clone()).collect()
}

pub(super) fn libraries(chosen: &[PathBuf], left: &[PathBuf], into: &Path) -> Result<Vec<String>, String> {
    let mut have: HashSet<String> = HashSet::new();
    let mut needs: HashSet<String> = HashSet::new();
    let mut take = |one: addons::Bundled, have: &mut HashSet<String>| {
        have.insert(one.id);
        have.extend(one.ids);
        if !one.client_only {
            needs.extend(one.needs);
        }
        needs.iter().filter(|need| !have.contains(*need)).cloned().collect::<HashSet<String>>()
    };
    let mut wanted = HashSet::new();
    for path in chosen {
        let bytes = fs::read(path).map_err(|error| error.to_string())?;
        addons::bundled(&bytes, &file_of(path), &mut |one, _| wanted = take(one, &mut have));
    }
    let mut added = Vec::new();
    while !wanted.is_empty() {
        let mut best: HashMap<String, (String, String, Vec<u8>)> = HashMap::new();
        for path in left {
            let Ok(bytes) = fs::read(path) else { continue };
            let outer = file_of(path);
            addons::bundled(&bytes, &outer, &mut |one, held| {
                let newer = best.get(&one.id).is_none_or(|(version, _, _)| addons::market::needs_update(version, &one.version));
                if one.file != outer && !one.client_only && wanted.contains(&one.id) && newer {
                    best.insert(one.id, (one.version, one.file, held.to_vec()));
                }
            });
        }
        if best.is_empty() {
            break;
        }
        for (_, file, held) in best.into_values() {
            app::paths::check_relative(&file)?;
            fs::write(into.join(&file), &held).map_err(|error| error.to_string())?;
            addons::bundled(&held, &file, &mut |one, _| wanted = take(one, &mut have));
            added.push(file);
        }
    }
    Ok(added)
}

pub(super) fn file_of(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().to_string()
}

fn unsupported(projects: &HashSet<&str>) -> Option<HashSet<String>> {
    let client = addons::client().ok()?;
    let all: Vec<&str> = projects.iter().copied().collect();
    let mut found = HashSet::new();
    for part in all.chunks(AT_ONCE) {
        let cards = addons::fetch_project_cards(&client, &part.iter().copied().collect()).ok()?;
        found.extend(cards.into_iter().filter(|(_, card)| card.server_side == "unsupported").map(|(id, _)| id));
    }
    Some(found)
}

#[tauri::command(async)]
#[specta::specta]
pub fn list_launcher_instances(app: AppHandle) -> Result<Vec<LauncherInstance>, String> {
    if !home(&app)?.join("app.db").is_file() {
        return Ok(Vec::new());
    }
    Ok(in_parallel(profiles(&app)?, |one| LauncherInstance {
        core: core_of(&one.loader).into(),
        icon: one
            .icon
            .as_deref()
            .and_then(small)
            .map(|png| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png))),
        id: one.id,
        name: one.name,
        version: one.version,
    }))
}

pub(super) fn sorted(one: &Profile, projects: &HashMap<String, String>) -> (Vec<(String, addons::JarFacts)>, HashSet<String>, bool) {
    let read = in_parallel(jars(&one.folder), |file| {
        let facts = addons::read_jar(&one.folder.join("mods").join(&file), "mod");
        (file, facts)
    });
    let project = |file: &str| projects.get(&format!("mods/{file}")).map(String::as_str);
    let known: HashSet<&str> = read.iter().filter_map(|(file, _)| project(file)).collect();
    let bad = if known.is_empty() { Some(HashSet::new()) } else { unsupported(&known) };
    let sides: Vec<Facts> = read
        .iter()
        .map(|(file, facts)| Facts {
            file: file.clone(),
            ids: facts.ids.clone(),
            needs: facts.needs.clone(),
            client: facts.client_only,
            unsupported: match (&bad, project(file)) {
                (Some(bad), Some(project)) => bad.contains(project),
                _ => !addons::commands::addon_compatibility(file, "mod", false).is_empty(),
            },
        })
        .collect();
    let kept = on_server(&sides);
    let guessed = bad.is_none();
    drop(sides);
    (read, kept, guessed)
}

#[tauri::command(async)]
#[specta::specta]
pub async fn read_launcher_instance(app: AppHandle, id: String) -> Result<LauncherContents, String> {
    off_runtime(|| {
        let (one, projects) = profile(&app, &id)?;
        let (read, kept, guessed) = sorted(&one, &projects);
        let mut mods: Vec<LauncherMod> = read
            .into_iter()
            .map(|(file, facts)| LauncherMod {
                server: kept.contains(&file),
                name: if facts.listed_name.trim().is_empty() { facts.display_name } else { facts.listed_name },
                version: facts.version,
                icon: facts.icon,
                file,
            })
            .collect();
        mods.sort_by_key(|one| one.name.to_lowercase());
        Ok(LauncherContents { mods, worlds: worlds(&one.folder), guessed })
    })
}

fn fill(app: &AppHandle, one: &Profile, input: &LauncherCreateInput, server: &ServerInstance) -> Result<(), String> {
    let root = Path::new(&server.path);
    let tell = |stage: &str, done: usize, total: usize| {
        let _ = app.emit(
            "server-download",
            serde_json::json!({ "stage": stage, "core": server.core, "version": server.version, "received": done, "total": total }),
        );
    };
    let (chosen, left): (Vec<String>, Vec<String>) = jars(&one.folder).into_iter().partition(|file| input.mods.contains(file));
    if !chosen.is_empty() {
        fs::create_dir_all(root.join("mods")).map_err(|error| error.to_string())?;
    }
    for (done, file) in chosen.iter().enumerate() {
        tell("copy-mods", done, chosen.len());
        fs::copy(one.folder.join("mods").join(file), root.join("mods").join(file))
            .map_err(|error| format!("Could not copy {file}: {error}"))?;
    }
    let paths = |files: &[String]| files.iter().map(|file| one.folder.join("mods").join(file)).collect::<Vec<PathBuf>>();
    libraries(&paths(&chosen), &paths(&left), &root.join("mods"))?;
    for name in SETTINGS {
        let from = one.folder.join(name);
        if from.is_dir() {
            copy_tree_counting(&from, &root.join(name), &|| {})?;
        }
    }
    if !input.world.is_empty() {
        tell("copy-world", 0, 0);
        copy_world(&one.folder.join("saves").join(&input.world), &root.join("world"))?;
    }
    if let Some(png) = one.icon.as_deref().and_then(small) {
        let _ = fs::write(root.join("server-icon.png"), png);
    }
    Ok(())
}

fn copy_world(from: &Path, to: &Path) -> Result<(), String> {
    let lock = from.join("session.lock");
    if lock.is_file() && fs::read(&lock).is_err() {
        return Err("This world is open in the game. Leave the world and try again.".into());
    }
    copy_tree_counting(from, to, &|| {})?;
    let _ = fs::remove_file(to.join("session.lock"));
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub fn create_from_launcher(app: AppHandle, input: LauncherCreateInput) -> Result<InstanceView, String> {
    let (one, _) = profile(&app, &input.id)?;
    let core = core_of(&one.loader);
    if core.is_empty() {
        return Err("Only Fabric, NeoForge, Forge and vanilla instances can become a server.".into());
    }
    if !input.world.is_empty() && !worlds(&one.folder).contains(&input.world) {
        return Err("This world is no longer in the instance.".into());
    }
    if !input.world.is_empty() {
        let lock = one.folder.join("saves").join(&input.world).join("session.lock");
        if lock.is_file() && fs::read(&lock).is_err() {
            return Err("This world is open in the game. Leave the world and try again.".into());
        }
    }
    let target = ModpackTarget { name: one.name.clone(), core: core.into(), version: one.version.clone(), build: one.build.clone() };
    let view = addons::commands::create_for_target(&app, &target, input.max_memory_mib, &input.operation_id)?;
    if let Err(error) = fill(&app, &one, &input, &view.instance) {
        addons::commands::drop_created(&app, &view);
        return Err(format!("The instance could not be copied, so the server was not created: {error}"));
    }
    record_audit(&app, &view.instance.id, "Modpack", "Create from a Modrinth App instance", &one.name);
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(file: &str, needs: &[&str], client: bool, unsupported: bool) -> Facts {
        Facts { file: file.into(), ids: vec![file.into()], needs: needs.iter().map(|one| one.to_string()).collect(), client, unsupported }
    }

    #[test]
    fn keeps_a_library_that_a_server_mod_needs() {
        let all = [
            facts("create", &["lib"], false, false),
            facts("lib", &["deeper"], false, true),
            facts("deeper", &[], false, true),
            facts("sodium", &[], true, true),
            facts("zoom", &["sodium"], false, true),
        ];
        let kept = on_server(&all);
        assert_eq!(kept, ["create", "lib", "deeper"].iter().map(|one| one.to_string()).collect());
    }

    #[test]
    fn never_brings_back_what_only_runs_in_the_game() {
        let all = [facts("map", &["screen"], false, false), facts("screen", &[], true, false)];
        assert_eq!(on_server(&all).len(), 1);
    }

    fn jar(text: &str, inner: &[(&str, Vec<u8>)]) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let plain = zip::write::SimpleFileOptions::default();
        zip.start_file("fabric.mod.json", plain).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
        for (name, held) in inner {
            zip.start_file(format!("META-INF/jars/{name}"), plain).unwrap();
            zip.write_all(held).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn takes_a_needed_library_out_of_a_mod_left_behind() {
        let root = std::env::temp_dir().join(format!("monolab-launcher-libs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("out")).unwrap();
        let put = |name: &str, held: Vec<u8>| {
            fs::write(root.join(name), held).unwrap();
            root.join(name)
        };
        let old = jar(r#"{"id":"cloth-config","version":"1.0.0"}"#, &[]);
        let new = jar(r#"{"id":"cloth-config","version":"1.2.0","depends":{"basic-math":"*"}}"#, &[]);
        let math = jar(r#"{"id":"basic-math","version":"0.6"}"#, &[]);
        let other = jar(r#"{"id":"unused","version":"1"}"#, &[]);
        let chosen =
            [put("loot.jar", jar(r#"{"id":"loot","version":"1","depends":{"cloth-config":"*","minecraft":"*","nowhere":"*"}}"#, &[]))];
        let left = [
            put("hud.jar", jar(r#"{"id":"hud","version":"1","environment":"client"}"#, &[("cloth-1.0.0.jar", old), ("unused.jar", other)])),
            put("cam.jar", jar(r#"{"id":"cam","version":"1","environment":"client"}"#, &[("cloth-1.2.0.jar", new), ("math.jar", math)])),
        ];
        assert_eq!(libraries(&chosen, &left, &root.join("out")).unwrap(), ["cloth-1.2.0.jar", "math.jar"]);
        assert_eq!(fs::read_dir(root.join("out")).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_both_kinds_of_list() {
        let root = std::env::temp_dir().join(format!("monolab-launcher-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("profiles/One/saves/Home")).unwrap();
        fs::create_dir_all(root.join("profiles/One/mods")).unwrap();
        fs::write(root.join("profiles/One/saves/Home/level.dat"), b"x").unwrap();
        fs::write(root.join("profiles/One/saves/Home/session.lock"), b"x").unwrap();
        fs::write(root.join("profiles/One/mods/b.jar"), b"x").unwrap();
        fs::write(root.join("profiles/One/mods/a.jar.disabled"), b"x").unwrap();
        let new = root.join("new.db");
        Connection::open(&new)
            .unwrap()
            .execute_batch(
                "CREATE TABLE settings (custom_dir TEXT); INSERT INTO settings VALUES (NULL);
                 CREATE TABLE instances (id TEXT, path TEXT, applied_content_set_id TEXT, install_stage TEXT, name TEXT, icon_path TEXT, created INTEGER, last_played INTEGER);
                 CREATE TABLE instance_content_sets (id TEXT, instance_id TEXT, game_version TEXT, loader TEXT, loader_version TEXT);
                 INSERT INTO instances VALUES ('a', 'One', 's2', 'installed', 'My pack', NULL, 1, NULL), ('b', '../Two', NULL, 'installed', 'Out', NULL, 1, NULL), ('c', 'Gone', NULL, 'installed', 'Gone', NULL, 1, NULL);
                 INSERT INTO instance_content_sets VALUES ('s1', 'a', '1.20', 'forge', '1'), ('s2', 'a', '1.21.1', 'fabric', '0.19.5'), ('s3', 'b', '1.21.1', 'fabric', NULL), ('s4', 'c', '1.21.1', 'fabric', NULL);",
            )
            .unwrap();
        let found = read_book(&new, &root).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].name.as_str(), found[0].version.as_str(), core_of(&found[0].loader), found[0].build.as_str()),
            ("My pack", "1.21.1", "Fabric", "0.19.5")
        );
        assert_eq!(jars(&found[0].folder), ["b.jar"]);
        assert_eq!(worlds(&found[0].folder), ["Home"]);
        copy_world(&found[0].folder.join("saves/Home"), &root.join("server/world")).unwrap();
        assert!(root.join("server/world/level.dat").is_file() && !root.join("server/world/session.lock").exists());
        let old = root.join("old.db");
        Connection::open(&old)
            .unwrap()
            .execute_batch(
                "CREATE TABLE profiles (path TEXT, install_stage TEXT, name TEXT, icon_path TEXT, game_version TEXT, mod_loader TEXT, mod_loader_version TEXT, created INTEGER, last_played INTEGER);
                 INSERT INTO profiles VALUES ('One', 'installed', 'Old pack', NULL, '1.20.1', 'quilt', '0.2', 1, 2);",
            )
            .unwrap();
        let found = read_book(&old, &root).unwrap();
        assert_eq!((found[0].id.as_str(), core_of(&found[0].loader)), ("One", ""));
        let _ = fs::remove_dir_all(&root);
    }
}
