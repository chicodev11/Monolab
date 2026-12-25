use crate::*;
use std::collections::BTreeSet;

const MOST_RUNS: u32 = 60;
const START_LIMIT: Duration = Duration::from_secs(420);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Outcome {
    Same,
    Fine,
    Other,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CulpritState {
    pub phase: String,
    pub runs: u32,
    pub left: u32,
    pub total: u32,
    pub culprits: Vec<String>,
    pub note: String,
}

struct Hunt {
    state: CulpritState,
    trial: String,
    stop: bool,
}

static HUNTS: Mutex<Option<HashMap<String, Hunt>>> = Mutex::new(None);

pub(crate) fn quiet(id: &str) -> bool {
    HUNTS.locked().as_ref().is_some_and(|all| all.values().any(|one| one.trial == id))
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Part {
    pub file: String,
    pub ids: Vec<String>,
    pub needs: Vec<String>,
}

pub(crate) fn with_needs(parts: &[Part], picked: &BTreeSet<usize>) -> BTreeSet<usize> {
    let mut out = picked.clone();
    let mut queue: Vec<usize> = picked.iter().copied().collect();
    while let Some(one) = queue.pop() {
        for need in &parts[one].needs {
            for (at, part) in parts.iter().enumerate() {
                if part.ids.contains(need) && out.insert(at) {
                    queue.push(at);
                }
            }
        }
    }
    out
}

type Test<'a> = dyn FnMut(&BTreeSet<usize>, usize) -> Result<Outcome, String> + 'a;

fn split(parts: &[Part], base: &BTreeSet<usize>, grown: bool, list: &[usize], test: &mut Test) -> Result<BTreeSet<usize>, String> {
    if grown && test(&with_needs(parts, base), list.len())? == Outcome::Same {
        return Ok(BTreeSet::new());
    }
    if list.len() <= 1 {
        return Ok(list.iter().copied().collect());
    }
    let (first, second) = list.split_at(list.len() / 2);
    let with_first = base.iter().chain(first).copied().collect();
    let mut found = split(parts, &with_first, true, second, test)?;
    let with_found = base.union(&found).copied().collect();
    found.extend(split(parts, &with_found, !found.is_empty(), first, test)?);
    Ok(found)
}

pub(crate) fn narrow(
    parts: &[Part],
    mut test: impl FnMut(&BTreeSet<usize>, usize) -> Result<Outcome, String>,
) -> Result<Vec<usize>, String> {
    let all: Vec<usize> = (0..parts.len()).collect();
    let mut found = split(parts, &BTreeSet::new(), false, &all, &mut test)?;
    'deeper: loop {
        for one in &found {
            let mut rest: BTreeSet<usize> = found.iter().copied().filter(|other| other != one).collect();
            rest.extend(
                parts.iter().enumerate().filter(|(_, part)| parts[*one].needs.iter().any(|need| part.ids.contains(need))).map(|(at, _)| at),
            );
            let rest = with_needs(parts, &rest);
            if rest.len() < found.len() || rest.contains(one) {
                continue;
            }
            if test(&rest, rest.len())? == Outcome::Same {
                let list: Vec<usize> = rest.into_iter().collect();
                found = split(parts, &BTreeSet::new(), false, &list, &mut test)?;
                continue 'deeper;
            }
        }
        return Ok(found.into_iter().collect());
    }
}

pub(crate) fn crash_mark(lines: &[String]) -> String {
    let body = |line: &str| {
        let line = log_message_body(line).trim().to_string();
        let cut: String = line.chars().filter(|one| !one.is_ascii_digit()).take(120).collect();
        cut
    };
    let odd = |line: &&String| {
        let line = line.trim();
        !line.starts_with("at ")
            && !line.starts_with("...")
            && (line.contains("Exception") || line.contains("Error:") || line.contains("Error "))
    };
    let fatal = lines
        .iter()
        .position(|line| is_crash_line(line) || line.contains("Failed to start the minecraft server") || line.contains("/FATAL]"));
    let from = fatal.unwrap_or(0);
    lines[from..].iter().find(odd).or_else(|| lines.iter().rev().find(odd)).map(|line| body(line)).unwrap_or_default()
}

fn told(app: &AppHandle, source: &str, change: impl FnOnce(&mut CulpritState)) {
    let mut all = HUNTS.locked();
    let Some(hunt) = all.as_mut().and_then(|all| all.get_mut(source)) else { return };
    change(&mut hunt.state);
    let _ = app.emit("culprit", serde_json::json!({ "id": source, "state": hunt.state }));
}

fn stopped(source: &str) -> bool {
    HUNTS.locked().as_ref().and_then(|all| all.get(source)).is_none_or(|one| one.stop)
}

fn running(app: &AppHandle, id: &str) -> Option<bool> {
    app.state::<AppState>().processes.locked().get(id).map(|one| one.ready)
}

fn kill(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let _ = tauri::async_runtime::block_on(force_stop_instance(app.clone(), state, id.to_string()));
    let began = std::time::Instant::now();
    while running(app, id).is_some() && began.elapsed() < Duration::from_secs(30) {
        thread::sleep(Duration::from_millis(300));
    }
}

struct Bench<'a> {
    app: &'a AppHandle,
    source: &'a str,
    trial: &'a ServerInstance,
    folder: PathBuf,
    levels: Vec<(PathBuf, Vec<u8>)>,
    first: String,
}

impl Bench<'_> {
    fn enable(&self, parts: &[Part], on: &BTreeSet<usize>) -> Result<(), String> {
        for (at, part) in parts.iter().enumerate() {
            let (live, off) = (self.folder.join(&part.file), self.folder.join(format!("{}.disabled", part.file)));
            let (from, to) = if on.contains(&at) { (off, live) } else { (live, off) };
            if from.is_file() {
                fs::rename(&from, &to).map_err(|error| format!("Could not toggle the add‑on: {error}"))?;
            }
        }
        for (path, bytes) in &self.levels {
            fs::write(path, bytes).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    fn run(&mut self, parts: &[Part], on: &BTreeSet<usize>) -> Result<Outcome, String> {
        if stopped(self.source) {
            return Err("Stopped.".into());
        }
        self.enable(parts, on)?;
        let id = self.trial.id.clone();
        start_instance_inner(self.app.clone(), &self.app.state::<AppState>(), id.clone())?;
        let began = std::time::Instant::now();
        let ended = loop {
            thread::sleep(Duration::from_millis(500));
            if stopped(self.source) {
                kill(self.app, &id);
                return Err("Stopped.".into());
            }
            match running(self.app, &id) {
                Some(true) => {
                    thread::sleep(Duration::from_secs(5));
                    if running(self.app, &id).is_some() {
                        kill(self.app, &id);
                        return Ok(Outcome::Fine);
                    }
                    break false;
                }
                Some(false) if began.elapsed() > START_LIMIT => {
                    kill(self.app, &id);
                    break true;
                }
                Some(false) => {}
                None => break false,
            }
        };
        let mark = if ended {
            "took too long".to_string()
        } else {
            let lines: Vec<String> =
                self.app.state::<AppState>().logs.locked().get(&id).into_iter().flatten().map(|one| one.line.clone()).collect();
            crash_mark(&lines)
        };
        if self.first.is_empty() {
            self.first = if mark.is_empty() { "?".into() } else { mark };
            return Ok(Outcome::Same);
        }
        Ok(if mark == self.first || (self.first == "?" && mark.is_empty()) { Outcome::Same } else { Outcome::Other })
    }
}

fn hunt(app: &AppHandle, source: &ServerInstance, trial: &ServerInstance) -> Result<(Vec<String>, String), String> {
    let root = Path::new(&trial.path);
    let (folder_name, kind) = instance_loader(source)?;
    let folder = root.join(folder_name);
    let parts: Vec<Part> = addons::scan(root)
        .into_iter()
        .filter(|one| one.enabled)
        .map(|one| {
            let facts = addons::read_jar(&folder.join(&one.file_name), kind);
            Part { file: one.file_name, ids: facts.ids, needs: facts.needs }
        })
        .collect();
    if parts.is_empty() {
        return Ok((Vec::new(), "none".into()));
    }
    let levels = backups::world_dirs(root)
        .iter()
        .map(|world| root.join(world).join("level.dat"))
        .filter_map(|path| fs::read(&path).ok().map(|bytes| (path, bytes)))
        .collect();
    let mut bench = Bench { app, source: &source.id, trial, folder, levels, first: String::new() };
    let mut runs = 0;
    let all: BTreeSet<usize> = (0..parts.len()).collect();
    told(app, &source.id, |state| {
        state.phase = "running".into();
        state.total = parts.len() as u32;
        state.left = parts.len() as u32;
    });
    let mut go = |on: &BTreeSet<usize>, left: usize| -> Result<Outcome, String> {
        runs += 1;
        if runs > MOST_RUNS {
            return Err("It took too many tries. Look at the crash report instead.".into());
        }
        told(app, &source.id, |state| {
            state.runs = runs;
            state.left = left as u32;
        });
        bench.run(&parts, on)
    };
    if go(&all, parts.len())? == Outcome::Fine {
        return Ok((Vec::new(), "fine".into()));
    }
    if go(&BTreeSet::new(), parts.len())? != Outcome::Fine {
        return Ok((Vec::new(), "server".into()));
    }
    let found = narrow(&parts, go)?;
    Ok((found.into_iter().map(|at| parts[at].file.clone()).collect(), "found".into()))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn find_culprit(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    only_local(&app, &id, "Finding the cause")?;
    ensure_stopped(&state, &id)?;
    let source = instance_by_id(&app, &id)?;
    instance_loader(&source)?;
    {
        let mut all = HUNTS.locked();
        let all = all.get_or_insert_with(HashMap::new);
        if all.values().any(|one| matches!(one.state.phase.as_str(), "copying" | "running")) {
            return Err("It is already looking for a cause. Wait until it finishes.".into());
        }
        let state = CulpritState { phase: "copying".into(), ..CulpritState::default() };
        all.insert(id.clone(), Hunt { state, trial: String::new(), stop: false });
    }
    thread::spawn(move || {
        let mut trial = None;
        let result =
            server::trial::make_copy(&app, &source, &format!("{} crash check", source.name), "crash check").and_then(|(made, _, _)| {
                if let Some(hunt) = HUNTS.locked().as_mut().and_then(|all| all.get_mut(&source.id)) {
                    hunt.trial = made.id.clone();
                }
                trial = Some(made.clone());
                server::trial::register(&app, &made)?;
                hunt(&app, &source, &made)
            });
        if let Some(made) = &trial {
            clear(&app, made);
        }
        told(&app, &source.id, |state| match result {
            Ok((culprits, note)) => {
                state.phase = "done".into();
                state.culprits = culprits;
                state.note = note;
            }
            Err(error) => {
                state.phase = if error == "Stopped." { "stopped" } else { "failed" }.into();
                state.note = error;
            }
        });
        if let Some(hunt) = HUNTS.locked().as_mut().and_then(|all| all.get_mut(&source.id)) {
            hunt.trial.clear();
        }
    });
    Ok(())
}

fn is_left(test_of: &str, path: &str) -> bool {
    let folder = Path::new(path).file_name().map(|one| one.to_string_lossy().to_string()).unwrap_or_default();
    let number = folder.rsplit_once(" - crash check ").map(|(_, number)| number).unwrap_or_default();
    !test_of.is_empty() && !number.is_empty() && number.bytes().all(|one| one.is_ascii_digit())
}

pub(crate) fn clear_left(app: AppHandle) {
    let left: Vec<ServerInstance> = load_instances(&app)
        .unwrap_or_default()
        .into_iter()
        .filter(|one| one.remote_host.is_empty() && one.panel_host.is_empty() && is_left(&one.test_of, &one.path))
        .collect();
    if !left.is_empty() {
        thread::spawn(move || left.iter().for_each(|one| clear(&app, one)));
    }
}

fn clear(app: &AppHandle, made: &ServerInstance) {
    if running(app, &made.id).is_some() {
        kill(app, &made.id);
    }
    {
        let _store = lock_instance_store();
        if let Ok(mut instances) = load_instances(app) {
            instances.retain(|one| one.id != made.id);
            let _ = save_instances(app, &instances);
        }
    }
    let state = app.state::<AppState>();
    state.crashed.locked().remove(&made.id);
    state.logs.locked().remove(&made.id);
    for _ in 0..10 {
        if fs::remove_dir_all(&made.path).is_ok() || !Path::new(&made.path).exists() {
            break;
        }
        thread::sleep(Duration::from_secs(1));
    }
    if let Ok(folder) = instance_data_dir(app, &made.id) {
        let _ = fs::remove_dir_all(folder);
    }
    let _ = app.emit("server-status", serde_json::json!({ "serverId": made.id, "status": "stopped" }));
}

#[tauri::command]
#[specta::specta]
pub(crate) fn culprit_state(id: String) -> Option<CulpritState> {
    HUNTS.locked().as_ref().and_then(|all| all.get(&id)).map(|one| one.state.clone())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn stop_culprit(id: String) {
    if let Some(hunt) = HUNTS.locked().as_mut().and_then(|all| all.get_mut(&id)) {
        hunt.stop = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(count: usize) -> Vec<Part> {
        (0..count).map(|at| Part { file: format!("{at}.jar"), ids: vec![format!("m{at}")], needs: Vec::new() }).collect()
    }

    fn find(parts: &[Part], bad: &[usize]) -> (Vec<usize>, u32) {
        let mut runs = 0;
        let found = narrow(parts, |on, _| {
            runs += 1;
            Ok(if bad.iter().all(|one| on.contains(one)) { Outcome::Same } else { Outcome::Fine })
        });
        (found.unwrap(), runs)
    }

    #[test]
    fn only_a_copy_made_for_the_hunt_is_cleared() {
        assert!(is_left("a", "/servers/My server - crash check 1"));
        assert!(!is_left("", "/servers/My server - crash check 1"));
        assert!(!is_left("a", "/servers/My server - test 1"));
        assert!(!is_left("a", "/servers/My server - crash check old"));
    }

    #[test]
    fn finds_any_single_mod_quickly() {
        let list = parts(60);
        for bad in 0..60 {
            let (found, runs) = find(&list, &[bad]);
            assert_eq!(found, [bad]);
            assert!(runs <= 14, "{bad}: {runs}");
        }
    }

    #[test]
    fn finds_two_mods_that_clash() {
        let list = parts(60);
        for bad in [[0, 59], [3, 4], [10, 40]] {
            let (found, runs) = find(&list, &bad);
            assert_eq!(found, bad);
            assert!(runs <= 30, "{bad:?}: {runs}");
        }
    }

    #[test]
    fn never_starts_a_mod_without_what_it_needs() {
        let mut list = parts(10);
        list[7].needs = vec!["m2".into()];
        list[2].needs = vec!["m0".into()];
        let found = narrow(&list, |on, _| {
            assert!(!on.contains(&7) || (on.contains(&2) && on.contains(&0)));
            Ok(if on.contains(&7) { Outcome::Same } else { Outcome::Fine })
        });
        assert_eq!(found.unwrap(), [7]);
    }

    #[test]
    fn blames_the_broken_library_and_not_the_mod_that_uses_it() {
        let mut list = parts(12);
        list[9].needs = vec!["m2".into()];
        list[4].needs = vec!["m9".into()];
        assert_eq!(find(&list, &[2]).0, [2]);
        assert_eq!(find(&list, &[9]).0, [9]);
    }

    #[test]
    fn a_different_crash_is_not_the_culprit() {
        let list = parts(8);
        let found = narrow(&list, |on, _| Ok(if on.contains(&5) { Outcome::Same } else { Outcome::Other }));
        assert_eq!(found.unwrap(), [5]);
    }

    #[test]
    fn marks_the_same_crash_the_same_way() {
        let log = |time: &str, id: u32| {
            vec![
                format!("[{time}] [main/WARN]: Error: harmless"),
                format!("[{time}] [main/ERROR]: Failed to start the minecraft server"),
                format!("java.lang.IllegalStateException: Registry id {id} missing"),
                "\tat a.b.C".to_string(),
            ]
        };
        assert_eq!(crash_mark(&log("12:00:01", 12)), crash_mark(&log("13:09:55", 7)));
        assert!(crash_mark(&log("12:00:01", 12)).contains("IllegalStateException"));
    }
}
