use super::launcher::{core_of, file_of, jars, libraries, profile, sorted};
use crate::*;

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchFile {
    pub file: String,
    pub version: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchRow {
    pub id: String,
    pub name: String,
    pub server: Option<MatchFile>,
    pub instance: Option<MatchFile>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchView {
    pub rows: Vec<MatchRow>,
    pub guessed: bool,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchInput {
    pub id: String,
    pub instance: String,
    pub to_server: bool,
    pub take: Vec<String>,
    pub remove: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Held {
    path: PathBuf,
    id: String,
    name: String,
    version: String,
}

fn held(folder: &Path) -> Vec<Held> {
    let files: Vec<PathBuf> =
        jars(folder).into_iter().filter(|file| !server::events::is_our_addon(file)).map(|file| folder.join("mods").join(file)).collect();
    in_parallel(files, |path| {
        let (id, name, version) = addons::jar_identity(&path);
        Held { id: id.to_lowercase(), name, version, path }
    })
}

fn alike(one: &Held, other: &Held) -> bool {
    if !one.version.is_empty() && one.version == other.version {
        return true;
    }
    let size = |path: &Path| fs::metadata(path).map(|found| found.len()).ok();
    size(&one.path) == size(&other.path) && addons::sha512_of(&one.path).is_ok_and(|sum| addons::sha512_of(&other.path) == Ok(sum))
}

fn differing(server: &[Held], instance: &[Held]) -> Vec<(Option<Held>, Option<Held>)> {
    let same_id = |list: &[Held], id: &str| list.iter().find(|one| one.id == id).cloned();
    let both = server.iter().map(|one| (Some(one.clone()), same_id(instance, &one.id)));
    let rest = instance.iter().filter(|one| same_id(server, &one.id).is_none()).map(|one| (None, Some(one.clone())));
    both.chain(rest)
        .filter(|pair| match pair {
            (Some(one), Some(other)) => !alike(one, other),
            _ => true,
        })
        .collect()
}

fn inside(list: &[Held]) -> HashSet<String> {
    let found = in_parallel(list.iter().map(|one| one.path.clone()).collect(), |path| {
        let mut ids = Vec::new();
        let outer = file_of(&path);
        if let Ok(bytes) = fs::read(&path) {
            addons::bundled(&bytes, &outer, &mut |one, _| {
                if one.file != outer {
                    ids.push(one.id);
                }
            });
        }
        ids
    });
    found.into_iter().flatten().collect()
}

fn server_only(list: &[&Held]) -> Option<HashSet<String>> {
    let sums: Vec<(String, String)> = list.iter().filter_map(|one| Some((one.id.clone(), addons::sha512_of(&one.path).ok()?))).collect();
    let hashes: Vec<String> = sums.iter().map(|(_, sum)| sum.clone()).collect();
    let known = addons::friendpack::known_files(&addons::client().ok()?, &hashes).ok()?;
    Some(sums.into_iter().filter(|(_, sum)| known.get(sum).is_some_and(|one| one.client_side == "unsupported")).map(|(id, _)| id).collect())
}

fn pair(app: &AppHandle, id: &str, instance: &str) -> Result<(ServerInstance, super::launcher::Profile, HashMap<String, String>), String> {
    only_local(app, id, "Matching mods")?;
    let server = instance_by_id(app, id)?;
    let (one, projects) = profile(app, instance)?;
    if core_of(&one.loader) != server.core || one.version != server.version {
        return Err("The server and the instance use a different loader or Minecraft version.".into());
    }
    Ok((server, one, projects))
}

#[tauri::command(async)]
#[specta::specta]
pub async fn compare_with_launcher(app: AppHandle, id: String, instance: String) -> Result<MatchView, String> {
    off_runtime(|| {
        let (server, one, projects) = pair(&app, &id, &instance)?;
        let (ours, theirs) = (held(Path::new(&server.path)), held(&one.folder));
        let pairs = differing(&ours, &theirs);
        if pairs.is_empty() {
            return Ok(MatchView { rows: Vec::new(), guessed: false });
        }
        let only_ours: Vec<&Held> = pairs.iter().filter(|(_, other)| other.is_none()).filter_map(|(one, _)| one.as_ref()).collect();
        let (_, runs, mut guessed) = sorted(&one, &projects);
        let not_for_players = if only_ours.is_empty() { Some(HashSet::new()) } else { server_only(&only_ours) };
        guessed |= not_for_players.is_none();
        let not_for_players = not_for_players.unwrap_or_default();
        let in_theirs = if only_ours.is_empty() { HashSet::new() } else { inside(&theirs) };
        let in_ours = if pairs.iter().any(|(one, _)| one.is_none()) { inside(&ours) } else { HashSet::new() };
        let mut rows: Vec<MatchRow> = pairs
            .into_iter()
            .filter(|pair| match pair {
                (Some(one), None) => !not_for_players.contains(&one.id) && !in_theirs.contains(&one.id),
                (None, Some(other)) => runs.contains(&file_of(&other.path)) && !in_ours.contains(&other.id),
                _ => true,
            })
            .map(|(one, other)| {
                let shown = one.as_ref().or(other.as_ref());
                let file = |held: Option<Held>| held.map(|one| MatchFile { file: file_of(&one.path), version: one.version });
                MatchRow {
                    id: shown.map(|one| one.id.clone()).unwrap_or_default(),
                    name: shown.map(|one| one.name.clone()).unwrap_or_default(),
                    server: file(one),
                    instance: file(other),
                }
            })
            .collect();
        rows.sort_by_key(|one| one.name.to_lowercase());
        Ok(MatchView { rows, guessed })
    })
}

fn swap_in(mods: &Path, aside: &Path, remove: &[String], take: &[PathBuf]) -> Result<(), String> {
    let stamp = unix_now();
    fs::create_dir_all(mods).and_then(|_| fs::create_dir_all(aside)).map_err(|error| error.to_string())?;
    let mut moved: Vec<&String> = Vec::new();
    let mut added: Vec<PathBuf> = Vec::new();
    let mut work = || -> Result<(), String> {
        for file in remove {
            let (from, kept) = (mods.join(file), aside.join(format!("{stamp}-{file}")));
            let gone = fs::rename(&from, &kept).or_else(|_| fs::copy(&from, &kept).and_then(|_| fs::remove_file(&from)));
            if gone.is_err() {
                let _ = fs::remove_file(&kept);
                return Err("Could not change the mod files. Close the game or program that uses them and try again.".into());
            }
            moved.push(file);
        }
        for path in take {
            let target = mods.join(file_of(path));
            if target.exists() {
                continue;
            }
            added.push(target.clone());
            fs::copy(path, target).map_err(|error| format!("Could not copy {}: {error}", file_of(path)))?;
        }
        Ok(())
    };
    let done = work();
    if done.is_err() {
        for path in &added {
            let _ = fs::remove_file(path);
        }
        for file in moved {
            let _ = move_file(&aside.join(format!("{stamp}-{file}")), &mods.join(file));
        }
    }
    done
}

#[derive(Debug, PartialEq)]
enum Step {
    Put { path: PathBuf, replaces: Option<Held> },
    Drop(Held),
}

fn steps_for(ours: &[Held], leaving: &[String], coming: Vec<(PathBuf, Option<String>)>) -> Vec<Step> {
    let mut left: Vec<&Held> = ours.iter().filter(|one| leaving.contains(&file_of(&one.path))).collect();
    let mut steps = Vec::new();
    for (path, id) in coming {
        let name = file_of(&path);
        let at =
            left.iter().position(|one| file_of(&one.path) == name).or_else(|| left.iter().position(|one| id.as_ref() == Some(&one.id)));
        let replaces = at.map(|at| left.remove(at).clone());
        if replaces.is_none() && ours.iter().any(|one| file_of(&one.path) == name) {
            continue;
        }
        steps.push(Step::Put { path, replaces });
    }
    steps.extend(left.into_iter().cloned().map(Step::Drop));
    steps
}

fn wait_all(app: &AppHandle, id: &str, mods: &Path, steps: Vec<Step>) -> Result<(), String> {
    let resting = pending_dir(app, id)?;
    fs::create_dir_all(&resting).map_err(|error| format!("Could not create the queue folder: {error}"))?;
    let mut copies = Vec::new();
    let mut ready = Vec::new();
    for step in steps {
        match step {
            Step::Put { path, replaces } => {
                let copy = resting.join(format!("copy-{}", files::pending::fresh_id()));
                copies.push(copy.clone());
                if let Err(error) = fs::copy(&path, &copy) {
                    copies.iter().for_each(|one| drop(fs::remove_file(one)));
                    return Err(format!("Could not copy {}: {error}", file_of(&path)));
                }
                ready.push((Some(copy), file_of(&path), replaces));
            }
            Step::Drop(one) => ready.push((None, file_of(&one.path), Some(one))),
        }
    }
    let installed = addons::scan(mods.parent().unwrap_or(mods));
    let work = || -> Result<(), String> {
        for (copy, name, held) in &ready {
            match (copy, held) {
                (Some(copy), held) => {
                    let older = held.as_ref().and_then(|one| installed.iter().find(|other| other.file_name == file_of(&one.path)));
                    queue_file(app, id, copy, name, older)?;
                }
                (None, Some(one)) => wait_for_start(app, id, files::pending::REMOVE, name, name, &one.name)?,
                (None, None) => {}
            }
        }
        Ok(())
    };
    let before: Vec<String> = files::pending::list(&resting).into_iter().map(|one| one.id).collect();
    let done = work();
    if done.is_err() {
        for one in files::pending::list(&resting).iter().filter(|one| !before.contains(&one.id)) {
            let _ = files::pending::cancel(&resting, &one.id);
        }
    }
    copies.iter().for_each(|one| drop(fs::remove_file(one)));
    done
}

#[tauri::command(async)]
#[specta::specta]
pub async fn match_with_launcher(app: AppHandle, input: MatchInput) -> Result<(), String> {
    let (server, one, _) = off_runtime(|| pair(&app, &input.id, &input.instance))?;
    let (ours, theirs) = off_runtime(|| (held(Path::new(&server.path)), held(&one.folder)));
    let (from, to) = if input.to_server { (&theirs, &ours) } else { (&ours, &theirs) };
    let take: Vec<&Held> = from.iter().filter(|one| input.take.contains(&file_of(&one.path))).collect();
    let coming: HashSet<String> = take.iter().map(|one| file_of(&one.path)).collect();
    let replaced = |one: &Held| coming.contains(&file_of(&one.path)) || take.iter().any(|other| other.id == one.id);
    let leaving: Vec<String> =
        to.iter().filter(|one| input.remove.contains(&file_of(&one.path)) || replaced(one)).map(|one| file_of(&one.path)).collect();
    let paths: Vec<PathBuf> = take.iter().map(|one| one.path.clone()).collect();
    if paths.is_empty() && leaving.is_empty() {
        return Ok(());
    }
    if !input.to_server {
        let aside = app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("old").join("launcher");
        off_runtime(|| swap_in(&one.folder.join("mods"), &aside, &leaving, &paths))?;
        record_audit(&app, &input.id, "Mod", "Matched a Modrinth App instance to the server", &one.name);
        return Ok(());
    }
    let running = serving(&app.state(), &input.id);
    let bin = addon_trash_dir(&app, &input.id)?;
    let desk =
        app.path().monolab_data_dir().map_err(|error| error.to_string())?.join("launcher-read").join(format!("libraries-{}", input.id));
    let done = off_runtime(|| {
        fs::create_dir_all(&desk).map_err(|error| error.to_string())?;
        let staying = to.iter().filter(|one| !leaving.contains(&file_of(&one.path))).map(|one| one.path.clone());
        let chosen: Vec<PathBuf> = staying.chain(paths.iter().cloned()).collect();
        let left: Vec<PathBuf> = from.iter().map(|one| one.path.clone()).filter(|path| !paths.contains(path)).collect();
        let found = libraries(&chosen, &left, &desk)?;
        let all: Vec<PathBuf> = paths.iter().cloned().chain(found.iter().map(|file| desk.join(file))).collect();
        if running {
            let twin = |path: &Path| take.iter().find(|one| one.path == path).map(|one| one.id.clone());
            let steps = steps_for(to, &leaving, all.iter().map(|path| (path.clone(), twin(path))).collect());
            return wait_all(&app, &input.id, &Path::new(&server.path).join("mods"), steps);
        }
        swap_in(&Path::new(&server.path).join("mods"), &bin, &leaving, &all)
    });
    let _ = fs::remove_dir_all(&desk);
    done?;
    if running {
        return Ok(());
    }
    record_audit(&app, &input.id, "Mod", "Matched the server to a Modrinth App instance", &one.name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(id: &str, version: &str) -> Held {
        Held { path: PathBuf::from(format!("{id}-{version}.jar")), id: id.into(), name: id.into(), version: version.into() }
    }

    #[test]
    fn finds_only_what_differs() {
        let found = differing(&[one("a", "1"), one("b", "1"), one("c", "1")], &[one("a", "1"), one("b", "2"), one("d", "1")]);
        let short: Vec<(Option<String>, Option<String>)> =
            found.into_iter().map(|(one, other)| (one.map(|one| one.id + &one.version), other.map(|one| one.id + &one.version))).collect();
        assert_eq!(short, [(Some("b1".into()), Some("b2".into())), (Some("c1".into()), None), (None, Some("d1".into()))]);
    }

    #[test]
    fn a_running_server_gets_swaps_and_removals_in_order() {
        let ours = [one("a", "1"), one("b", "1"), one("c", "1")];
        let leaving = ["a-1.jar".to_string(), "b-1.jar".to_string()];
        let coming = vec![
            (PathBuf::from("a-2.jar"), Some("a".to_string())),
            (PathBuf::from("c-1.jar"), None),
            (PathBuf::from("d-1.jar"), Some("d".to_string())),
        ];
        assert_eq!(
            steps_for(&ours, &leaving, coming),
            [
                Step::Put { path: "a-2.jar".into(), replaces: Some(one("a", "1")) },
                Step::Put { path: "d-1.jar".into(), replaces: None },
                Step::Drop(one("b", "1")),
            ]
        );
    }

    #[test]
    fn puts_everything_back_when_a_copy_fails() {
        let root = std::env::temp_dir().join(format!("monolab-matching-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (mods, aside) = (root.join("mods"), root.join("aside"));
        fs::create_dir_all(&mods).unwrap();
        fs::write(mods.join("a-1.jar"), b"old").unwrap();
        fs::write(root.join("a-2.jar"), b"new").unwrap();
        let old = ["a-1.jar".to_string()];
        assert!(swap_in(&mods, &aside, &old, &[root.join("a-2.jar"), root.join("gone.jar")]).is_err());
        assert_eq!(jars(&root), ["a-1.jar"]);
        swap_in(&mods, &aside, &old, &[root.join("a-2.jar")]).unwrap();
        assert_eq!(jars(&root), ["a-2.jar"]);
        let kept = fs::read_dir(&aside).unwrap().flatten().next().unwrap().path();
        assert!(file_of(&kept).ends_with("-a-1.jar"));
        assert_eq!(fs::read(kept).unwrap(), b"old");
        let _ = fs::remove_dir_all(&root);
    }
}
