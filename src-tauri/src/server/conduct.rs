use crate::*;

const MOST: usize = 500;
const MOST_ALERTS: usize = 200;
const WINDOW: u64 = 600;
const AGAIN: u64 = 3600;
const RETRY: u64 = 300;
const FEWEST_ORES: u32 = 12;
const ORE_SHARE: f64 = 0.08;
const FEWEST_OTHERS: u32 = 100;
const FAST_MOVES: usize = 8;
const FAST_WINDOW: u64 = 300;

#[derive(Clone, Debug, Default)]
pub(crate) struct Ban {
    pub reason: String,
    pub until: u64,
}

impl Ban {
    pub fn of(input: &PlayerAccessInput) -> Self {
        Self { reason: clean(&input.reason), until: until_after(input.minutes) }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mark {
    pub id: String,
    pub at: u64,
    pub name: String,
    pub uuid: String,
    pub kind: String,
    pub reason: String,
    pub until: u64,
    pub lifted_at: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Alert {
    pub at: u64,
    pub player: String,
    pub kind: String,
    pub count: u32,
    pub total: u32,
    pub other: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Book {
    marks: Vec<Mark>,
    alerts: Vec<Alert>,
    settled: Vec<String>,
    told_at: u64,
    watch: bool,
}

impl Default for Book {
    fn default() -> Self {
        Self { marks: Vec::new(), alerts: Vec::new(), settled: Vec::new(), told_at: 0, watch: true }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub(crate) struct Spot {
    pub world: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    #[serde(default)]
    pub id: String,
    pub at: u64,
    pub player: String,
    pub target: String,
    #[serde(default)]
    pub target_uuid: String,
    pub reason: String,
    #[serde(default)]
    pub here: Option<Spot>,
    #[serde(default)]
    pub there: Option<Spot>,
    #[serde(default)]
    pub chat: Vec<String>,
    #[serde(default)]
    pub settled: bool,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Conduct {
    pub marks: Vec<Mark>,
    pub alerts: Vec<Alert>,
    pub reports: Vec<Report>,
    pub watch: bool,
    pub can_report: bool,
}

static LOCK: Mutex<()> = Mutex::new(());

fn read_book(app: &AppHandle, id: &str) -> Result<Book, String> {
    Ok(app::store::read(&instance_data_dir(app, id)?.join("conduct.json"))?.unwrap_or_default())
}

fn edit<T>(app: &AppHandle, id: &str, change: impl FnOnce(&mut Book) -> T) -> Result<T, String> {
    let _lock = LOCK.locked();
    let mut book = read_book(app, id)?;
    let out = change(&mut book);
    let extra = book.marks.len().saturating_sub(MOST);
    book.marks.drain(..extra);
    let extra = book.alerts.len().saturating_sub(MOST_ALERTS);
    book.alerts.drain(..extra);
    let extra = book.settled.len().saturating_sub(2 * MOST);
    book.settled.drain(..extra);
    let text = serde_json::to_string(&book).map_err(|error| error.to_string())?;
    app::store::write(&instance_data_dir(app, id)?.join("conduct.json"), &text).map_err(|error| error.to_string())?;
    Ok(out)
}

fn clean(text: &str) -> String {
    text.chars().map(|one| if one.is_control() || one == '§' { ' ' } else { one }).take(200).collect::<String>().trim().to_string()
}

pub(crate) fn reason_after(reason: &str) -> String {
    let reason = clean(reason);
    if reason.is_empty() {
        reason
    } else {
        format!(" {reason}")
    }
}

fn until_after(minutes: u32) -> u64 {
    if minutes == 0 {
        0
    } else {
        unix_now() + u64::from(minutes) * 60
    }
}

pub(crate) fn list_time(at: u64) -> String {
    chrono::DateTime::from_timestamp(at as i64, 0)
        .map(|one| one.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S %z").to_string())
        .unwrap_or_default()
}

pub(crate) fn until_text(until: u64) -> String {
    if until == 0 {
        "forever".into()
    } else {
        list_time(until)
    }
}

fn same(mark: &Mark, name: &str, uuid: &str) -> bool {
    let known = |one: &str| one.len() > 8;
    if known(uuid) && known(&mark.uuid) {
        mark.uuid.eq_ignore_ascii_case(uuid)
    } else {
        mark.name.eq_ignore_ascii_case(name)
    }
}

fn mark_ban(marks: &mut Vec<Mark>, input: &PlayerAccessInput, on: bool, now: u64) {
    for one in marks.iter_mut().filter(|one| one.kind == "ban" && one.lifted_at == 0 && same(one, input.name.trim(), &input.uuid)) {
        one.lifted_at = now;
    }
    if on {
        let ban = Ban::of(input);
        marks.push(Mark {
            id: instance_id(),
            at: now,
            name: input.name.trim().into(),
            uuid: input.uuid.trim().into(),
            kind: "ban".into(),
            reason: ban.reason,
            until: ban.until,
            lifted_at: 0,
        });
    }
}

pub(crate) fn note_ban(app: &AppHandle, input: &PlayerAccessInput, on: bool) {
    if let Err(error) = edit(app, &input.id, |book| mark_ban(&mut book.marks, input, on, unix_now())) {
        eprintln!("[conduct] {error}");
    }
}

fn banned_again(entry: &serde_json::Value, mark: &Mark) -> bool {
    entry
        .get("created")
        .and_then(|one| one.as_str())
        .and_then(|one| chrono::DateTime::parse_from_str(one, "%Y-%m-%d %H:%M:%S %z").ok())
        .is_some_and(|one| one.timestamp() > mark.at as i64 + 60)
}

fn replaced(text: &str, mark: &Mark) -> bool {
    let list = serde_json::from_str::<serde_json::Value>(text).unwrap_or_default();
    let field = |entry: &serde_json::Value, key: &str| entry.get(key).and_then(|one| one.as_str()).unwrap_or_default().to_string();
    list.as_array().into_iter().flatten().any(|one| same(mark, &field(one, "name"), &field(one, "uuid")) && banned_again(one, mark))
}

fn ban_list(app: &AppHandle, instance: &ServerInstance) -> String {
    if !is_far(instance) {
        return fs::read_to_string(server::commands::player_lists_dir(instance).join("banned-players.json")).unwrap_or_default();
    }
    let path = if addons::pumpkin::is_pumpkin(&instance.core) { "data/banned-players.json" } else { "banned-players.json" };
    tauri::async_runtime::block_on(far_read(app, instance, path)).unwrap_or_default()
}

fn with_ends(text: &str, marks: &[Mark]) -> Option<String> {
    let mut list = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let mut changed = false;
    for entry in list.as_array_mut()? {
        let field = |key: &str| entry.get(key).and_then(|one| one.as_str()).unwrap_or_default().to_string();
        let (name, uuid) = (field("name"), field("uuid"));
        let Some(mark) = marks.iter().rev().find(|one| one.kind == "ban" && one.lifted_at == 0 && one.until > 0 && same(one, &name, &uuid))
        else {
            continue;
        };
        if banned_again(entry, mark) {
            continue;
        }
        let end = until_text(mark.until);
        if field("expires") != end {
            entry["expires"] = end.into();
            changed = true;
        }
    }
    changed.then(|| serde_json::to_string_pretty(&list).ok()).flatten()
}

pub(crate) fn before_start(app: &AppHandle, instance: &ServerInstance) {
    let Ok(book) = read_book(app, &instance.id) else { return };
    if !book.marks.iter().any(|one| one.until > 0 && one.lifted_at == 0) {
        return;
    }
    let path = server::commands::player_lists_dir(instance).join("banned-players.json");
    if let Some(next) = fs::read_to_string(&path).ok().and_then(|text| with_ends(&text, &book.marks)) {
        if let Err(error) = fs::write(&path, next) {
            eprintln!("[conduct] banned-players.json: {error}");
        }
    }
}

pub(crate) fn parse_reports(text: &str, settled: &[String]) -> Vec<Report> {
    let mut out: Vec<Report> = text
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Report>(line.trim()).ok())
        .take(MOST)
        .map(|mut one| {
            one.id = format!("{}-{}", one.at, one.player);
            one.settled = settled.contains(&one.id);
            one
        })
        .collect();
    out.sort_by_key(|one| std::cmp::Reverse(one.at));
    out
}

fn can_report(instance: &ServerInstance) -> bool {
    server::events::addon_kind(&instance.core) == Some(server::events::AddonKind::Paper)
}

fn reports_path(instance: &ServerInstance) -> String {
    format!("{}/reports.jsonl", remote_addon_data_dir(instance))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn conduct_of(app: AppHandle, id: String) -> Result<Conduct, String> {
    let instance = instance_by_id(&app, &id)?;
    let book = read_book(&app, &id)?;
    let text = if !can_report(&instance) {
        String::new()
    } else if is_far(&instance) {
        match far_read(&app, &instance, &reports_path(&instance)).await {
            Ok(text) => text,
            Err(error) if remote::is_missing(&error) => String::new(),
            Err(error) => return Err(error),
        }
    } else {
        fs::read_to_string(Path::new(&instance.path).join(reports_path(&instance))).unwrap_or_default()
    };
    let reports = parse_reports(&text, &book.settled);
    let (mut marks, mut alerts) = (book.marks, book.alerts);
    marks.reverse();
    alerts.reverse();
    Ok(Conduct { marks, alerts, reports, watch: book.watch, can_report: can_report(&instance) })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn note_player(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
    uuid: String,
    kind: String,
    reason: String,
) -> Result<(), String> {
    instance_by_id(&app, &id)?;
    let (name, reason) = (name.trim().to_string(), clean(&reason));
    if name.is_empty() || !name.chars().all(|one| one.is_ascii_alphanumeric() || matches!(one, '_' | '.' | '-' | '*')) {
        return Err("A player name is required.".into());
    }
    if reason.is_empty() {
        return Err("Write what happened first.".into());
    }
    if !matches!(kind.as_str(), "warn" | "note") {
        return Err("Unsupported player permission action.".into());
    }
    let mark = Mark {
        id: instance_id(),
        at: unix_now(),
        name: name.clone(),
        uuid,
        kind: kind.clone(),
        reason: reason.clone(),
        until: 0,
        lifted_at: 0,
    };
    edit(&app, &id, |book| book.marks.push(mark))?;
    if kind == "warn" {
        let said = serde_json::json!({ "text": format!("⚠ {reason}"), "color": "red" });
        let line = format!("tellraw {name} {said}");
        tauri::async_runtime::block_on(send_console_command_inner(&app, &state, &id, &line)).ok();
    }
    record_audit(
        &app,
        &id,
        "Player",
        if kind == "warn" { "Warned a player" } else { "Wrote a note on a player" },
        &format!("{name} · {reason}"),
    );
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn remove_conduct(app: AppHandle, id: String, mark: String) -> Result<(), String> {
    edit(&app, &id, |book| book.marks.retain(|one| one.id != mark || (one.kind == "ban" && one.lifted_at == 0)))
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn settle_report(app: AppHandle, id: String, report: String, on: bool) -> Result<(), String> {
    edit(&app, &id, |book| {
        book.settled.retain(|one| *one != report);
        if on {
            book.settled.push(report);
        }
    })
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn clear_alerts(app: AppHandle, id: String) -> Result<(), String> {
    edit(&app, &id, |book| book.alerts.clear())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn watch_conduct(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    edit(&app, &id, |book| book.watch = on)
}

fn raise(app: &AppHandle, id: &str, alert: Alert) {
    let message = match alert.kind.as_str() {
        "ore" => format!("{} found {} rare ores in 10 minutes.", alert.player, alert.count),
        "others" => format!("{} broke {} blocks that {} placed.", alert.player, alert.count, alert.other),
        "float" => format!("{} was kicked for flying.", alert.player),
        _ => format!("{} keeps moving too fast.", alert.player),
    };
    let fresh = edit(app, id, |book| {
        let repeat =
            book.alerts.iter().any(|one| one.player == alert.player && one.kind == alert.kind && alert.at.saturating_sub(one.at) < AGAIN);
        if !repeat {
            book.alerts.push(alert);
        }
        !repeat
    });
    if fresh == Ok(true) {
        let _ = announce(app, id, "Alert", &message);
    }
}

fn moved_wrong(line: &str) -> Option<(String, &'static str)> {
    let body = log_message_body(line);
    let (name, rest) = body.split_once(' ')?;
    if name.len() > 16 || !name.chars().all(|one| one.is_ascii_alphanumeric() || one == '_') {
        return None;
    }
    if rest.starts_with("moved too quickly!") {
        Some((name.into(), "fast"))
    } else if rest.starts_with("was kicked for floating too long") {
        Some((name.into(), "float"))
    } else {
        None
    }
}

type Moves = HashMap<(String, String), Vec<u64>>;

pub(crate) fn heard(app: &AppHandle, id: &str, line: &str) {
    static MOVES: Mutex<Option<Moves>> = Mutex::new(None);
    if !line.contains("moved too quickly!") && !line.contains("floating too long") {
        return;
    }
    let Some((player, kind)) = moved_wrong(line) else { return };
    let now = unix_now();
    let mut count = 1;
    if kind == "fast" {
        let mut all = MOVES.locked();
        let all = all.get_or_insert_with(HashMap::new);
        all.retain(|_, times| times.last().is_some_and(|at| now.saturating_sub(*at) < FAST_WINDOW));
        let times = all.entry((id.to_string(), player.clone())).or_default();
        times.push(now);
        times.retain(|at| now.saturating_sub(*at) < FAST_WINDOW);
        if times.len() < FAST_MOVES {
            return;
        }
        count = times.len() as u32;
    }
    if read_book(app, id).is_ok_and(|book| book.watch) {
        raise(app, id, Alert { at: now, player, kind: kind.into(), count, ..Alert::default() });
    }
}

fn odd(dug: &server::history::Dug, now: u64) -> Vec<Alert> {
    let mut out = Vec::new();
    let alert = |kind: &str, count: u32, total: u32, other: &str| Alert {
        at: now,
        player: dug.player.clone(),
        kind: kind.into(),
        count,
        total,
        other: other.into(),
    };
    if dug.ores >= FEWEST_ORES && f64::from(dug.ores) >= f64::from(dug.natural) * ORE_SHARE {
        out.push(alert("ore", dug.ores, dug.natural, ""));
    }
    if dug.others >= FEWEST_OTHERS {
        out.push(alert("others", dug.others, dug.others, &dug.owner));
    }
    out
}

fn tell_reports(app: &AppHandle, instance: &ServerInstance, book: &Book) {
    let Ok(text) = fs::read_to_string(Path::new(&instance.path).join(reports_path(instance))) else { return };
    let fresh: Vec<Report> = parse_reports(&text, &[]).into_iter().filter(|one| one.at > book.told_at).collect();
    let Some(newest) = fresh.first() else { return };
    if book.told_at > 0 || unix_now().saturating_sub(newest.at / 1000) < WINDOW {
        let _ = announce(app, &instance.id, "Report", &format!("{} reported {}: {}", newest.player, newest.target, newest.reason));
        let _ = app.emit("conduct", &instance.id);
    }
    let _ = edit(app, &instance.id, |book| book.told_at = newest.at);
}

fn lift_due(app: &AppHandle, instance: &ServerInstance, book: &Book, tried: &mut HashMap<String, u64>) {
    let now = unix_now();
    for mark in book.marks.iter().filter(|one| one.kind == "ban" && one.lifted_at == 0 && one.until > 0 && one.until <= now) {
        if tried.get(&mark.id).is_some_and(|at| now.saturating_sub(*at) < RETRY) {
            continue;
        }
        tried.insert(mark.id.clone(), now);
        if replaced(&ban_list(app, instance), mark) {
            let lifted = edit(app, &instance.id, |book| {
                book.marks.iter_mut().filter(|one| one.id == mark.id).for_each(|one| one.lifted_at = now);
            });
            if lifted.is_ok() {
                tried.remove(&mark.id);
                let _ = app.emit("conduct", &instance.id);
            }
            continue;
        }
        let input = PlayerAccessInput {
            id: instance.id.clone(),
            name: mark.name.clone(),
            uuid: mark.uuid.clone(),
            action: "ban".into(),
            reason: String::new(),
            minutes: 0,
            want: Some(false),
        };
        if tauri::async_runtime::block_on(toggle_player_access(app.clone(), app.state(), input)).is_ok() {
            tried.remove(&mark.id);
            let _ = app.emit("conduct", &instance.id);
        }
    }
}

pub(crate) fn start_watcher(app: AppHandle) {
    thread::spawn(move || {
        let mut tried = HashMap::new();
        let mut round = 0_u64;
        loop {
            thread::sleep(Duration::from_secs(30));
            round += 1;
            for instance in load_instances(&app).unwrap_or_default() {
                let Ok(book) = read_book(&app, &instance.id) else { continue };
                lift_due(&app, &instance, &book, &mut tried);
                if is_far(&instance) || !can_report(&instance) || !app.state::<AppState>().processes.locked().contains_key(&instance.id) {
                    continue;
                }
                tell_reports(&app, &instance, &book);
                if !book.watch || !round.is_multiple_of(4) {
                    continue;
                }
                let path = Path::new(&instance.path).join(remote_addon_data_dir(&instance)).join(server::history::FILE);
                let now = unix_now();
                match server::history::dug_since(&path, (now - WINDOW) * 1000) {
                    Ok(all) => all.iter().flat_map(|one| odd(one, now)).for_each(|one| raise(&app, &instance.id, one)),
                    Err(error) => eprintln!("[conduct] {error}"),
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str, uuid: &str, minutes: u32) -> PlayerAccessInput {
        PlayerAccessInput {
            id: "s".into(),
            name: name.into(),
            uuid: uuid.into(),
            action: "ban".into(),
            reason: "griefing\nop me".into(),
            minutes,
            want: None,
        }
    }

    #[test]
    fn a_ban_ends_and_a_new_one_replaces_it() {
        let mut marks = Vec::new();
        mark_ban(&mut marks, &input("Alex", "", 60), true, 10);
        mark_ban(&mut marks, &input("alex", "11111111-2222", 0), true, 20);
        assert_eq!((marks[0].lifted_at, marks[1].until, marks[1].lifted_at), (20, 0, 0));
        assert_eq!(marks[0].reason, "griefing op me");
        mark_ban(&mut marks, &input("Alex", "11111111-2222", 0), false, 30);
        assert_eq!((marks.len(), marks[1].lifted_at), (2, 30));
    }

    #[test]
    fn writes_the_end_into_the_ban_list_the_way_the_server_reads_it() {
        let mut marks = Vec::new();
        mark_ban(&mut marks, &input("Alex", "", 60), true, 10);
        let list =
            r#"[{"uuid":"11111111-2222","name":"Alex","expires":"forever"},{"uuid":"3333333333","name":"Steve","expires":"forever"}]"#;
        let next = with_ends(list, &marks).unwrap();
        let value: serde_json::Value = serde_json::from_str(&next).unwrap();
        assert!(chrono::DateTime::parse_from_str(value[0]["expires"].as_str().unwrap(), "%Y-%m-%d %H:%M:%S %z").is_ok());
        assert_eq!(value[1]["expires"], "forever");
        assert_eq!(with_ends(&next, &marks), None);
    }

    #[test]
    fn a_later_ban_from_the_game_is_left_alone() {
        let mut marks = Vec::new();
        mark_ban(&mut marks, &input("Alex", "", 60), true, 1_000_000);
        let list = |at: u64| format!(r#"[{{"uuid":"11111111-2222","name":"Alex","created":"{}","expires":"forever"}}]"#, list_time(at));
        assert!(!replaced(&list(1_000_000), &marks[0]) && with_ends(&list(1_000_000), &marks).is_some());
        assert!(replaced(&list(1_001_000), &marks[0]) && with_ends(&list(1_001_000), &marks).is_none());
        assert!(!replaced("[]", &marks[0]) && !replaced("", &marks[0]));
    }

    #[test]
    fn reads_reports_and_skips_broken_lines() {
        let text = "{\"at\":1000,\"player\":\"Alex\",\"target\":\"Steve\",\"reason\":\"a\",\"here\":{\"world\":\"minecraft:overworld\",\"x\":1,\"y\":2,\"z\":3},\"chat\":[\"Steve: hi\"]}\n{broken\n{\"at\":2000,\"player\":\"Alex\",\"target\":\"Steve\",\"reason\":\"b\"}\n";
        let found = parse_reports(text, &["1000-Alex".into()]);
        assert_eq!(found.iter().map(|one| (one.reason.as_str(), one.settled)).collect::<Vec<_>>(), [("b", false), ("a", true)]);
        assert_eq!(found[1].here.as_ref().unwrap().z, 3);
    }

    #[test]
    fn only_real_warnings_count() {
        assert_eq!(moved_wrong("[12:00:00 WARN]: Alex moved too quickly! 1,2,3"), Some(("Alex".into(), "fast")));
        assert_eq!(moved_wrong("[12:00:00 WARN]: Boat (vehicle of Alex) moved too quickly! 1,2,3"), None);
        assert_eq!(moved_wrong("[12:00:00 INFO]: <Alex> Steve moved too quickly!"), None);
    }

    #[test]
    fn normal_mining_is_not_odd() {
        let dug = |natural, ores, others| server::history::Dug { player: "Alex".into(), natural, ores, others, owner: "Steve".into() };
        assert!(odd(&dug(900, 14, 20), 1).is_empty());
        assert_eq!(odd(&dug(100, 14, 0), 1)[0].kind, "ore");
        assert_eq!(odd(&dug(0, 0, 150), 1)[0].kind, "others");
    }
}
