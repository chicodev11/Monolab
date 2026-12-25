use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub name: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub server_id: String,
    pub kind: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub message: String,
    pub schedule: String,
    #[serde(default)]
    pub interval_minutes: u32,
    #[serde(default)]
    pub daily_time: String,
    #[serde(default)]
    pub last_run_at: u64,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    #[serde(default)]
    pub warn_minutes: u32,
    #[serde(default)]
    pub warn_at: Vec<u32>,
    #[serde(default)]
    pub warn_style: String,
    #[serde(default)]
    pub final_message: String,
    #[serde(default)]
    pub time_words: Vec<String>,
    #[serde(default)]
    pub last_result: String,
    #[serde(default)]
    pub last_ok: bool,
    #[serde(default)]
    pub backup_scope: String,
    #[serde(default)]
    pub backup_paths: Vec<String>,
    #[serde(default)]
    pub only_when_running: bool,
    #[serde(default)]
    pub keep_count: u32,
    #[serde(default)]
    pub when_kind: String,
    #[serde(default)]
    pub when_minutes: u32,
    #[serde(default)]
    pub when_tps: f64,
    #[serde(default)]
    pub when_text: String,
    #[serde(default)]
    pub when_gap_minutes: u32,
    #[serde(default)]
    pub then: Vec<Step>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub kind: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub backup_scope: String,
}

pub const MOST_STEPS: usize = 8;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Reading {
    pub players: Option<u32>,
    pub tps: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Gate {
    since: Option<u64>,
    fired: bool,
}

impl Gate {
    pub fn met(&mut self, task: &Task, now: u64, reading: Reading) -> bool {
        let holds = match task.when_kind.as_str() {
            "empty" => reading.players == Some(0),
            "lag" => reading.tps.is_some_and(|tps| tps < task.when_tps),
            _ => false,
        };
        if !holds {
            *self = Self::default();
            return false;
        }
        let since = *self.since.get_or_insert(now);
        if self.fired || now.saturating_sub(since) < u64::from(task.when_minutes) * 60 || !rested(task, now) {
            return false;
        }
        self.fired = true;
        true
    }
}

pub fn rested(task: &Task, now: u64) -> bool {
    now.saturating_sub(task.last_run_at) >= u64::from(task.when_gap_minutes) * 60
}

pub fn waits_for(task: &Task, kind: &str) -> bool {
    task.enabled && task.schedule == "when" && task.when_kind == kind
}

pub fn says(task: &Task, line: &str) -> bool {
    waits_for(task, "log") && line.to_lowercase().contains(&task.when_text.to_lowercase())
}

pub fn steps(task: &Task) -> Vec<Task> {
    let mut out = vec![Task { then: Vec::new(), ..task.clone() }];
    out.extend(task.then.iter().map(|step| Task {
        kind: step.kind.clone(),
        command: step.command.clone(),
        message: step.message.clone(),
        backup_scope: step.backup_scope.clone(),
        backup_paths: Vec::new(),
        only_when_running: false,
        warn_minutes: 0,
        warn_at: Vec::new(),
        final_message: String::new(),
        then: Vec::new(),
        ..task.clone()
    }));
    out
}

pub fn after_crash(task: &Task) -> bool {
    task.schedule == "when" && task.when_kind == "crash"
}

pub fn was_off(task: &Task, step: &str, said: &str) -> bool {
    !after_crash(task) && matches!(step, "restart" | "stop") && said.starts_with("Skipped")
}

fn tidy_steps(task: &mut Task) -> Result<(), String> {
    if task.then.len() > MOST_STEPS {
        return Err(format!("A task can have up to {MOST_STEPS} more steps."));
    }
    if !task.then.is_empty() && task.server_id.trim().is_empty() {
        return Err("Pick a server for this task.".into());
    }
    let whole = steps(task);
    for (step, one) in task.then.iter_mut().zip(whole.into_iter().skip(1)) {
        if one.kind == "backup" && one.backup_scope == "picked" {
            return Err("Unknown backup target.".into());
        }
        let clean = tidy(one)?;
        *step = Step { kind: clean.kind, command: clean.command, message: clean.message, backup_scope: clean.backup_scope };
    }
    Ok(())
}

fn yes() -> bool {
    true
}

pub fn tidy(mut task: Task) -> Result<Task, String> {
    task.name = task.name.trim().to_string();
    if task.name.is_empty() {
        return Err("Enter a task name.".into());
    }
    match task.kind.as_str() {
        "command" => {
            task.command = task.command.trim().trim_start_matches('/').to_string();
            if task.command.is_empty() {
                return Err("Enter a command to send.".into());
            }
            if task.server_id.trim().is_empty() {
                return Err("Choose a server to send the command to.".into());
            }
        }
        "notify" => {
            task.message = task.message.trim().to_string();
            if task.message.is_empty() {
                return Err("Enter a message.".into());
            }
        }
        "backup" => {
            if task.server_id.trim().is_empty() {
                return Err("Choose a server to back up.".into());
            }
            match task.backup_scope.as_str() {
                "" | "all" | "worlds" => task.backup_paths.clear(),
                "picked" => {
                    task.backup_paths = crate::backups::clean_picks(&task.backup_paths)
                        .map_err(|_| "Pick at least one file or folder to back up.".to_string())?;
                }
                _ => return Err("Unknown backup target.".into()),
            }
            task.keep_count = task.keep_count.min(1000);
        }
        "update" => {
            if task.server_id.trim().is_empty() {
                return Err("Choose a server whose plugins and mods to update.".into());
            }
        }
        "restart" | "start" | "stop" => {
            if task.server_id.trim().is_empty() {
                return Err("Pick a server for this task.".into());
            }
            task.message = task.message.trim().to_string();
            task.final_message = task.final_message.trim().to_string();
            if task.kind == "start" {
                task.warn_minutes = 0;
                task.warn_at.clear();
            } else {
                if task.warn_at.is_empty() && task.warn_minutes > 0 {
                    task.warn_at = legacy_marks(task.warn_minutes.min(30));
                }
                task.warn_at.retain(|seconds| (1..=1800).contains(seconds));
                task.warn_at.sort_unstable_by(|a, b| b.cmp(a));
                task.warn_at.dedup();
                task.warn_minutes = task.warn_at.first().map_or(0, |most| most.div_ceil(60));
            }
            if !matches!(task.warn_style.as_str(), "say" | "tellraw" | "title") {
                task.warn_style = "say".into();
            }
            task.time_words.truncate(2);
        }
        _ => return Err("Unknown task type.".into()),
    }
    match task.schedule.as_str() {
        "interval" => {
            if task.interval_minutes == 0 {
                return Err("Set how many minutes between runs.".into());
            }
            task.interval_minutes = task.interval_minutes.clamp(1, 60 * 24 * 30);
        }
        "daily" | "weekly" => {
            parse_daily(&task.daily_time).ok_or("Enter the time in 24‑hour format (e.g. 04:30).")?;
            if task.schedule == "weekly" {
                task.weekdays.retain(|day| *day < 7);
                task.weekdays.sort_unstable();
                task.weekdays.dedup();
                if task.weekdays.is_empty() {
                    return Err("Pick at least one day.".into());
                }
            }
        }
        "when" => {
            if task.server_id.trim().is_empty() {
                return Err("Pick a server for this task.".into());
            }
            task.when_text = task.when_text.trim().to_string();
            match task.when_kind.as_str() {
                "empty" => task.when_minutes = task.when_minutes.clamp(1, 1440),
                "lag" => {
                    task.when_minutes = task.when_minutes.clamp(1, 1440);
                    if !(1.0..=20.0).contains(&task.when_tps) {
                        return Err("Set a TPS between 1 and 20.".into());
                    }
                }
                "log" if task.when_text.chars().count() < 3 => {
                    return Err("Enter at least 3 letters to look for in the log.".into());
                }
                "log" | "crash" => {}
                _ => return Err("Pick what the task waits for.".into()),
            }
            task.when_gap_minutes = task.when_gap_minutes.clamp(1, 60 * 24 * 30);
        }
        _ => return Err("Unknown repeat mode.".into()),
    }
    tidy_steps(&mut task)?;
    Ok(task)
}

fn legacy_marks(minutes: u32) -> Vec<u32> {
    let mut out = Vec::new();
    let mut left = minutes;
    while left > 0 {
        out.push(left * 60);
        left -= if left > 5 {
            left - 5
        } else if left > 1 {
            left - 1
        } else {
            1
        };
    }
    out
}

pub fn warn_marks(task: &Task) -> Vec<u32> {
    let mut marks = if task.warn_at.is_empty() { legacy_marks(task.warn_minutes.min(30)) } else { task.warn_at.clone() };
    marks.retain(|seconds| (1..=1800).contains(seconds));
    marks.sort_unstable_by(|a, b| b.cmp(a));
    marks.dedup();
    marks
}

fn time_left(task: &Task, seconds: u32) -> String {
    let pick = |index: usize, fallback: &str| {
        task.time_words.get(index).filter(|one| one.contains("{0}")).cloned().unwrap_or_else(|| fallback.to_string())
    };
    if seconds >= 60 && seconds.is_multiple_of(60) {
        pick(0, "{0} min").replace("{0}", &(seconds / 60).to_string())
    } else {
        pick(1, "{0} sec").replace("{0}", &seconds.to_string())
    }
}

pub fn warn_text(task: &Task, seconds: u32) -> String {
    let template = if task.message.trim().is_empty() {
        if task.kind == "stop" {
            "The server stops in {time}."
        } else {
            "The server restarts in {time}."
        }
    } else {
        task.message.trim()
    };
    template
        .replace("{time}", &time_left(task, seconds))
        .replace("{minutes}", &seconds.div_ceil(60).to_string())
        .replace("{seconds}", &seconds.to_string())
}

pub fn announce_line(style: &str, text: &str) -> String {
    let text: String = text.chars().filter(|letter| !letter.is_control()).collect();
    let json = serde_json::json!({ "text": text, "color": "yellow" }).to_string();
    match style {
        "tellraw" => format!("tellraw @a {json}"),
        "title" => format!("title @a title {json}"),
        _ => format!("say {text}"),
    }
}

pub fn parse_daily(value: &str) -> Option<u32> {
    let (hour, minute) = value.trim().split_once(':')?;
    let hour: u32 = hour.trim().parse().ok()?;
    let minute: u32 = minute.trim().parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(hour * 60 + minute)
}

pub fn lead_seconds(task: &Task) -> u64 {
    if matches!(task.kind.as_str(), "restart" | "stop") && matches!(task.schedule.as_str(), "daily" | "weekly") {
        warn_marks(task).first().map_or(0, |most| u64::from(*most))
    } else {
        0
    }
}

pub fn is_due(task: &Task, now: u64, minutes_today: u32, weekday: u8) -> bool {
    if !task.enabled {
        return false;
    }
    match task.schedule.as_str() {
        "interval" => {
            let gap = u64::from(task.interval_minutes) * 60;
            gap > 0 && now.saturating_sub(task.last_run_at) >= gap
        }
        "daily" | "weekly" => {
            let Some(at) = parse_daily(&task.daily_time) else {
                return false;
            };
            let lead = lead_seconds(task);
            let today_started = now.saturating_sub(u64::from(minutes_today) * 60);
            [(0u64, weekday), (1, (weekday + 1) % 7)].into_iter().any(|(days, day)| {
                if task.schedule == "weekly" && !task.weekdays.contains(&day) {
                    return false;
                }
                let begins = (today_started + days * 86_400 + u64::from(at) * 60).saturating_sub(lead);
                now >= begins && task.last_run_at < begins
            })
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{announce_line, is_due, parse_daily, says, steps, tidy, warn_text, Gate, Reading, Step, Task};

    fn sample(kind: &str, schedule: &str) -> Task {
        Task {
            id: "t1".into(),
            name: "test".into(),
            enabled: true,
            server_id: "s1".into(),
            kind: kind.into(),
            command: "say hi".into(),
            message: "hi".into(),
            schedule: schedule.into(),
            interval_minutes: 30,
            daily_time: "04:30".into(),
            last_run_at: 0,
            weekdays: Vec::new(),
            warn_minutes: 0,
            warn_at: Vec::new(),
            warn_style: String::new(),
            final_message: String::new(),
            time_words: Vec::new(),
            last_result: String::new(),
            last_ok: false,
            backup_scope: String::new(),
            backup_paths: Vec::new(),
            only_when_running: false,
            keep_count: 0,
            when_kind: String::new(),
            when_minutes: 0,
            when_tps: 0.0,
            when_text: String::new(),
            when_gap_minutes: 0,
            then: Vec::new(),
        }
    }

    fn when(kind: &str) -> Task {
        Task { when_kind: kind.into(), when_minutes: 10, when_tps: 15.0, when_gap_minutes: 30, ..sample("stop", "when") }
    }

    #[test]
    fn an_empty_server_fires_once_until_someone_joins() {
        let mut task = when("empty");
        let mut gate = Gate::default();
        let empty = Reading { players: Some(0), tps: None };
        assert!(!gate.met(&task, 10_000, empty));
        assert!(!gate.met(&task, 10_599, empty));
        assert!(gate.met(&task, 10_600, empty));
        task.last_run_at = 10_600;
        assert!(!gate.met(&task, 20_000, empty));
        assert!(!gate.met(&task, 20_010, Reading { players: Some(1), tps: None }));
        assert!(!gate.met(&task, 20_020, empty));
        assert!(gate.met(&task, 20_620, empty));
    }

    #[test]
    fn an_unknown_reading_starts_the_wait_over() {
        let task = when("empty");
        let mut gate = Gate::default();
        gate.met(&task, 10_000, Reading { players: Some(0), tps: None });
        assert!(!gate.met(&task, 10_700, Reading::default()));
        assert!(!gate.met(&task, 10_710, Reading { players: Some(0), tps: None }));
    }

    #[test]
    fn keeps_the_gap_between_runs() {
        let task = Task { last_run_at: 10_000, ..when("lag") };
        let mut gate = Gate::default();
        let slow = Reading { players: None, tps: Some(9.0) };
        gate.met(&task, 10_100, slow);
        assert!(!gate.met(&task, 11_000, slow));
        assert!(gate.met(&task, 11_800, slow));
    }

    #[test]
    fn finds_log_text_without_caring_about_case() {
        let task = Task { when_text: "can't keep up".into(), ..when("log") };
        assert!(says(&task, "[WARN]: Can't keep up! Is the server overloaded?"));
        assert!(!says(&Task { enabled: false, ..task.clone() }, "can't keep up"));
        assert!(tidy(Task { when_text: "a".into(), ..task }).is_err());
    }

    #[test]
    fn a_condition_needs_a_server_and_a_kind() {
        assert!(tidy(when("empty")).is_ok());
        assert!(tidy(when("sunny")).is_err());
        assert!(tidy(Task { server_id: String::new(), kind: "notify".into(), ..when("empty") }).is_err());
        assert!(tidy(Task { when_tps: 0.0, ..when("lag") }).is_err());
    }

    #[test]
    fn a_server_that_was_off_is_not_started_by_a_later_step() {
        let night = sample("stop", "daily");
        assert!(super::was_off(&night, "stop", "Skipped because the server is off."));
        assert!(!super::was_off(&night, "stop", "Stopped the server."));
        assert!(!super::was_off(&night, "backup", "Skipped because the server is off."));
        assert!(!super::was_off(&when("crash"), "stop", "Skipped because the server is off."));
    }

    #[test]
    fn chained_steps_are_checked_and_share_the_server() {
        let mut task = sample("backup", "daily");
        task.warn_at = vec![60];
        task.then = vec![
            Step { kind: "update".into(), ..Step::default() },
            Step { kind: "command".into(), command: "/say hi".into(), ..Step::default() },
        ];
        let clean = tidy(task.clone()).unwrap();
        assert_eq!(clean.then[1].command, "say hi");
        let all = steps(&clean);
        assert_eq!(all.iter().map(|one| one.kind.as_str()).collect::<Vec<_>>(), ["backup", "update", "command"]);
        assert!(all.iter().all(|one| one.server_id == "s1" && one.then.is_empty()));
        task.then.push(Step { kind: "command".into(), ..Step::default() });
        assert!(tidy(task).is_err());
    }

    #[test]
    fn a_picked_backup_needs_paths_inside_the_server() {
        let mut task = sample("backup", "interval");
        task.backup_scope = "picked".into();
        assert!(tidy(task.clone()).is_err());
        task.backup_paths = vec!["world".into(), "world/region".into(), "plugins/Essentials".into()];
        let done = tidy(task.clone()).unwrap();
        assert_eq!(done.backup_paths, vec!["plugins/Essentials".to_string(), "world".to_string()]);
        task.backup_paths = vec!["../etc".into()];
        assert!(tidy(task.clone()).is_err());
        task.backup_scope = "worlds".into();
        task.keep_count = 5000;
        let done = tidy(task).unwrap();
        assert!(done.backup_paths.is_empty());
        assert_eq!(done.keep_count, 1000);
    }

    #[test]
    fn runs_a_weekly_task_only_on_its_days() {
        let mut task = sample("restart", "weekly");
        task.weekdays = vec![0, 4];
        let now = 1_700_000_000 + 5 * 3600;
        assert!(is_due(&task, now, 300, 4));
        assert!(!is_due(&task, now, 300, 2));
        task.weekdays.clear();
        assert!(tidy(task).is_err());
    }

    #[test]
    fn a_backup_task_needs_a_server() {
        let mut task = sample("backup", "daily");
        task.daily_time = "04:00".into();
        task.server_id = String::new();
        assert!(tidy(task.clone()).is_err());
        task.server_id = "instance-1".into();
        task.command = String::new();
        task.message = String::new();
        let done = tidy(task).unwrap();
        assert_eq!(done.kind, "backup");
        assert_eq!(done.server_id, "instance-1");
    }

    #[test]
    fn warns_at_the_chosen_times_in_the_chosen_style() {
        let mut task = sample("restart", "daily");
        task.message = String::new();
        task.warn_minutes = 10;
        let old = tidy(task.clone()).unwrap();
        assert_eq!(old.warn_at, vec![600, 300, 60]);
        task.warn_at = vec![10, 300, 300, 5000, 60];
        let done = tidy(task).unwrap();
        assert_eq!(done.warn_at, vec![300, 60, 10]);
        assert_eq!(done.warn_minutes, 5);
        assert_eq!(warn_text(&done, 300), "The server restarts in 5 min.");
        assert_eq!(warn_text(&done, 10), "The server restarts in 10 sec.");
        let local = Task { message: "{time} left".into(), time_words: vec!["{0}m".into(), "{0}s".into()], ..done.clone() };
        assert_eq!(warn_text(&local, 60), "1m left");
        assert_eq!(announce_line("say", "hi\nthere"), "say hithere");
        assert_eq!(announce_line("tellraw", "a\"b"), r#"tellraw @a {"color":"yellow","text":"a\"b"}"#);
        assert!(announce_line("title", "x").starts_with("title @a title {"));
    }

    #[test]
    fn reads_the_clock() {
        assert_eq!(parse_daily("04:30"), Some(270));
        assert_eq!(parse_daily("00:00"), Some(0));
        assert_eq!(parse_daily("23:59"), Some(1439));
        assert_eq!(parse_daily("24:00"), None);
        assert_eq!(parse_daily("morning"), None);
    }

    #[test]
    fn strips_the_leading_slash() {
        let task = tidy(Task { command: "/say hi".into(), ..sample("command", "interval") }).expect("should be fixable");
        assert_eq!(task.command, "say hi");
    }

    #[test]
    fn refuses_an_empty_command() {
        let result = tidy(Task { command: "   ".into(), ..sample("command", "interval") });
        assert!(result.is_err());
    }

    #[test]
    fn waits_out_the_interval() {
        let mut task = sample("command", "interval");
        task.last_run_at = 1_000;
        assert!(!is_due(&task, 1_000 + 1_799, 0, 0));
        assert!(is_due(&task, 1_000 + 1_800, 0, 0));
    }

    #[test]
    fn runs_a_daily_task_once() {
        let mut task = sample("notify", "daily");
        let midnight = 1_700_000_000_u64;
        let now = midnight + 5 * 3600;
        task.last_run_at = 0;
        assert!(is_due(&task, now, 300, 0));
        task.last_run_at = now;
        assert!(!is_due(&task, now, 300, 0));
    }

    #[test]
    fn skips_a_daily_task_before_its_time() {
        let mut task = sample("notify", "daily");
        task.last_run_at = 0;
        assert!(!is_due(&task, 1_700_000_000 + 4 * 3600, 240, 0));
    }

    #[test]
    fn ignores_a_task_that_is_turned_off() {
        let mut task = sample("command", "interval");
        task.enabled = false;
        task.last_run_at = 0;
        assert!(!is_due(&task, 999_999, 0, 0));
    }

    #[test]
    fn warnings_start_early_so_the_restart_is_on_time() {
        let mut task = sample("restart", "daily");
        task.daily_time = "05:00".into();
        task.warn_at = vec![300, 60];
        let midnight = 1_700_000_000 - 1_700_000_000 % 86_400;
        let at = |minutes: u64| midnight + minutes * 60;
        assert!(!is_due(&task, at(294), 294, 0));
        assert!(is_due(&task, at(295), 295, 0));
        task.last_run_at = at(295);
        assert!(!is_due(&task, at(300), 300, 0));
    }

    #[test]
    fn an_early_warning_can_start_before_midnight() {
        let mut task = sample("stop", "weekly");
        task.daily_time = "00:02".into();
        task.warn_at = vec![300];
        task.weekdays = vec![1];
        let midnight = 1_700_000_000 - 1_700_000_000 % 86_400;
        let late = midnight + 23 * 3600 + 57 * 60;
        assert!(is_due(&task, late, 23 * 60 + 57, 0));
        assert!(!is_due(&task, late, 23 * 60 + 57, 3));
        task.last_run_at = late;
        assert!(!is_due(&task, midnight + 86_400 + 120, 2, 1));
    }
}
