use serde_json::Value;
use std::path::Path;
use tauri::{AppHandle, Manager};

const WHOLE: &[&str] = &[
    "list_instances",
    "addon_status",
    "get_app_settings",
    "list_java_runtimes",
    "get_console_logs",
    "list_log_entries",
    "summarize_logs",
    "list_crash_reports",
    "preview_share_log",
    "list_audit_entries",
    "list_upgrade_history",
    "list_automation_history",
    "list_runs",
    "import_cfpack",
];

pub type Masks = Vec<(String, String)>;

pub fn masks(app: &AppHandle) -> Masks {
    let mut out: Masks = crate::load_instances(app)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|one| {
            let name = one.path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next()?.to_string();
            Some((one.path, name))
        })
        .collect();
    out.push((std::env::temp_dir().to_string_lossy().into_owned(), "%TEMP%".into()));
    if let Some(home) = home(app) {
        out.push((home, "~".into()));
    }
    tidy(out)
}

fn home(app: &AppHandle) -> Option<String> {
    app.path().home_dir().ok().map(|one| one.to_string_lossy().into_owned())
}

fn tidy(masks: Masks) -> Masks {
    let mut out: Masks = masks
        .into_iter()
        .map(|(from, to)| (from.trim_end_matches(['/', '\\']).to_string(), to))
        .filter(|(from, _)| from.len() > 3)
        .collect();
    out.sort_by_key(|(from, _)| std::cmp::Reverse(from.len()));
    out
}

fn is_slash(one: u8) -> bool {
    one == b'/' || one == b'\\'
}

fn matched(text: &[u8], from: &[u8]) -> Option<usize> {
    let mut at = 0;
    for want in from {
        let have = *text.get(at)?;
        if is_slash(*want) {
            if !is_slash(have) {
                return None;
            }
            at += if have == b'\\' && text.get(at + 1) == Some(&b'\\') { 2 } else { 1 };
        } else if have.eq_ignore_ascii_case(want) {
            at += 1;
        } else {
            return None;
        }
    }
    Some(at)
}

pub fn text(source: &str, masks: &Masks) -> String {
    let mut out = String::with_capacity(source.len());
    let mut rest = source;
    while let Some(letter) = rest.chars().next() {
        let hit = masks.iter().find_map(|(from, to)| {
            let end = matched(rest.as_bytes(), from.as_bytes())?;
            let after = rest.get(end..)?.chars().next();
            (!after.is_some_and(|one| one.is_alphanumeric() || one == '_' || one == '-')).then_some((end, to))
        });
        match hit {
            Some((end, to)) => {
                out.push_str(to);
                rest = &rest[end..];
            }
            None => {
                out.push(letter);
                rest = &rest[letter.len_utf8()..];
            }
        }
    }
    out
}

fn every(value: &mut Value, masks: &Masks) {
    match value {
        Value::String(one) => *one = text(one, masks),
        Value::Array(list) => list.iter_mut().for_each(|one| every(one, masks)),
        Value::Object(map) => map.values_mut().for_each(|one| every(one, masks)),
        _ => {}
    }
}

fn events(value: &mut Value, masks: &Masks) {
    let Some(list) = value.get_mut("events").and_then(Value::as_array_mut) else { return };
    for event in list {
        if event.get("event").and_then(Value::as_str).is_some_and(|name| name.starts_with("file-live")) {
            continue;
        }
        if let Some(payload) = event.get_mut("payload") {
            every(payload, masks);
        }
    }
}

fn about_a_server(value: &Value) -> bool {
    value.get("launchMode").is_some() || value.get("trashPath").is_some()
}

pub fn answer(command: &str, result: Result<Value, String>, masks: impl FnOnce() -> Masks) -> Result<Value, String> {
    match result {
        Err(error) => Err(text(&error, &masks())),
        Ok(mut value) if command == "__events" => {
            if value.get("events").and_then(Value::as_array).is_some_and(|list| !list.is_empty()) {
                events(&mut value, &masks());
            }
            Ok(value)
        }
        Ok(mut value) if WHOLE.contains(&command) || about_a_server(&value) => {
            every(&mut value, &masks());
            Ok(value)
        }
        Ok(Value::String(path)) if command == "stash_upload" || command == "download_modpack" => {
            Ok(Value::String(crate::upload_token(Path::new(&path))))
        }
        Ok(value) => Ok(value),
    }
}

fn restore(value: &mut Value, home: &str) {
    match value {
        Value::String(one) => {
            let mut out = String::with_capacity(one.len());
            let mut before = None;
            let mut letters = one.chars().peekable();
            while let Some(letter) = letters.next() {
                let starts = before.is_none_or(|one: char| one.is_whitespace() || "\"'=:;,".contains(one));
                if letter == '~' && starts && letters.peek().is_some_and(|next| *next == '/' || *next == '\\') {
                    out.push_str(home);
                } else {
                    out.push(letter);
                }
                before = Some(letter);
            }
            *one = out;
        }
        Value::Array(list) => list.iter_mut().for_each(|one| restore(one, home)),
        Value::Object(map) => {
            for (name, one) in map.iter_mut() {
                if one.is_object() || one.is_array() || name == "javaPath" || name == "jvmArgs" {
                    restore(one, home);
                }
            }
        }
        _ => {}
    }
}

pub fn request(app: &AppHandle, command: &str, body: Value) -> Value {
    let mut body = body;
    if command == "update_launch_settings" {
        if let Some(home) = home(app) {
            restore(&mut body, home.trim_end_matches(['/', '\\']));
        }
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> Masks {
        tidy(vec![
            ("C:\\Users\\Kim".into(), "~".into()),
            ("C:\\Users\\Kim\\servers\\one".into(), "one".into()),
            ("/home/kim/two/".into(), "two".into()),
        ])
    }

    #[test]
    fn paths_lose_the_folders_above_the_server() {
        let hide = |one: &str| text(one, &sample());
        assert_eq!(hide("C:\\Users\\Kim\\servers\\one"), "one");
        assert_eq!(hide("open c:/users/kim/servers/one/logs/latest.log now"), "open one/logs/latest.log now");
        assert_eq!(hide("{\"a\":\"C:\\\\Users\\\\Kim\\\\jdk\"}"), "{\"a\":\"~\\\\jdk\"}");
        assert_eq!(hide("/home/kim/two/world"), "two/world");
        assert_eq!(hide("C:\\Users\\Kimberly 한글 😀"), "C:\\Users\\Kimberly 한글 😀");
    }

    #[test]
    fn file_contents_and_live_edits_stay_as_they_are() {
        let raw = json!({ "content": "C:\\Users\\Kim" });
        assert_eq!(answer("read_editable_file", Ok(raw.clone()), sample).unwrap(), raw);
        let got = answer(
            "__events",
            Ok(json!({ "at": 1, "events": [
                { "event": "file-live", "payload": { "text": "C:\\Users\\Kim" } },
                { "event": "server-log", "payload": [{ "line": "C:\\Users\\Kim\\x" }] }
            ] })),
            sample,
        )
        .unwrap();
        assert_eq!(got["events"][0]["payload"]["text"], "C:\\Users\\Kim");
        assert_eq!(got["events"][1]["payload"][0]["line"], "~\\x");
        let saved = answer("rename_instance", Ok(json!({ "launchMode": "jar", "path": "C:\\Users\\Kim\\servers\\one" })), sample).unwrap();
        assert_eq!(saved["path"], "one");
        assert_eq!(answer("anything", Err("C:\\Users\\Kim\\x: gone".into()), sample).unwrap_err(), "~\\x: gone");
    }

    #[test]
    fn uploads_answer_with_a_token() {
        let slot = Path::new("top").join("uploads").join("ab12").join("pack.mrpack");
        let got = answer("stash_upload", Ok(json!(slot.to_string_lossy())), sample).unwrap();
        assert_eq!(got, "ab12/pack.mrpack");
    }

    #[test]
    fn a_hidden_java_path_comes_back_whole() {
        let mut body = json!({ "input": { "id": "~/a", "javaPath": "~\\jdk\\java.exe", "jvmArgs": "-Da=~/x -Db=a~/y" } });
        restore(&mut body, "C:\\Users\\Kim");
        assert_eq!(body["input"]["javaPath"], "C:\\Users\\Kim\\jdk\\java.exe");
        assert_eq!(body["input"]["jvmArgs"], "-Da=C:\\Users\\Kim/x -Db=a~/y");
        assert_eq!(body["input"]["id"], "~/a");
    }
}
