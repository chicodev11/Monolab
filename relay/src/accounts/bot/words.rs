use serde_json::Value;

pub const MOST: usize = 1900;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    Ko,
    Ja,
}

impl Lang {
    pub fn of(code: &str) -> Self {
        match code.split('-').next().unwrap_or_default() {
            "ko" => Lang::Ko,
            "ja" => Lang::Ja,
            _ => Lang::En,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::Ko => "ko",
            Lang::Ja => "ja",
        }
    }

    pub fn pick(self, en: &'static str, ko: &'static str, ja: &'static str) -> &'static str {
        match self {
            Lang::En => en,
            Lang::Ko => ko,
            Lang::Ja => ja,
        }
    }
}

pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for one in text.chars().filter(|one| !one.is_control()) {
        if matches!(one, '\\' | '*' | '_' | '`' | '~' | '|' | '>' | '#' | '[' | ']' | '<') {
            out.push('\\');
        }
        out.push(one);
    }
    out
}

fn cut(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

pub fn line(lang: Lang, server: &str, kind: &str, who: &str, text: &str) -> Option<String> {
    let (who, server) = (escape(&cut(who, 32)), escape(&cut(server, 60)));
    Some(match kind {
        "chat" => format!("**{who}** {}", escape(&cut(text, 400))),
        "join" => format!("➕ {}", lang.pick("**{}** joined", "**{}** 님이 들어왔어요", "**{}** さんが参加しました").replace("{}", &who)),
        "leave" => format!("➖ {}", lang.pick("**{}** left", "**{}** 님이 나갔어요", "**{}** さんが退出しました").replace("{}", &who)),
        "on" => format!(
            "🟢 {}",
            lang.pick(
                "**{}** is on. You can join now.",
                "**{}** 서버가 켜졌어요. 이제 들어올 수 있어요.",
                "**{}** が起動しました。参加できます。"
            )
            .replace("{}", &server)
        ),
        "off" => {
            format!("⚫ {}", lang.pick("**{}** is off.", "**{}** 서버가 꺼졌어요.", "**{}** が停止しました。").replace("{}", &server))
        }
        "crash" => format!(
            "🔴 {}",
            lang.pick("**{}** crashed.", "**{}** 서버가 오류로 꺼졌어요.", "**{}** がクラッシュしました。").replace("{}", &server)
        ),
        _ => return None,
    })
}

pub fn pack(lines: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in lines {
        let line = cut(line, MOST);
        match out.last_mut() {
            Some(last) if last.chars().count() + line.chars().count() < MOST => {
                last.push('\n');
                last.push_str(&line);
            }
            _ => out.push(line),
        }
    }
    out
}

pub fn from_discord(message: &Value) -> Option<(String, String)> {
    let author = &message["author"];
    if author["bot"].as_bool().unwrap_or(false) || !message["webhook_id"].is_null() || !matches!(message["type"].as_u64(), Some(0 | 19)) {
        return None;
    }
    let who = [&message["member"]["nick"], &author["global_name"], &author["username"]].into_iter().find_map(Value::as_str)?;
    let mut text = message["content"].as_str().unwrap_or_default().to_string();
    for one in message["mentions"].as_array().into_iter().flatten() {
        let Some(id) = one["id"].as_str() else { continue };
        let name = [&one["member"]["nick"], &one["global_name"], &one["username"]].into_iter().find_map(Value::as_str).unwrap_or("?");
        text = text.replace(&format!("<@{id}>"), &format!("@{name}")).replace(&format!("<@!{id}>"), &format!("@{name}"));
    }
    let mut text = plain(&emoji_names(&text), 256);
    let files = message["attachments"].as_array().map_or(0, Vec::len) + message["sticker_items"].as_array().map_or(0, Vec::len);
    if files > 0 {
        text = format!("{text} 📎{}", if files > 1 { files.to_string() } else { String::new() }).trim().to_string();
    }
    let who = plain(who, 32);
    (!text.is_empty() && !who.is_empty()).then_some((who, text))
}

pub fn plain(text: &str, most: usize) -> String {
    let flat: String = text.chars().filter(|one| *one != '§').map(|one| if one.is_control() { ' ' } else { one }).collect();
    cut(flat.trim(), most)
}

fn emoji_names(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let found = tail.find('>').and_then(|end| {
            let mut parts = tail[1..end].split(':');
            let (kind, name, id) = (parts.next()?, parts.next()?, parts.next()?);
            let fits = matches!(kind, "" | "a") && !name.is_empty() && id.bytes().all(|one| one.is_ascii_digit()) && parts.next().is_none();
            fits.then(|| (format!(":{name}:"), end))
        });
        match found {
            Some((name, end)) => {
                out.push_str(&name);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('<');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn status(lang: Lang, server: &str, answer: &Value) -> String {
    let server = escape(&cut(server, 60));
    let state = answer["state"].as_str().unwrap_or_default();
    let (mark, word) = match state {
        "running" => ("🟢", lang.pick("On", "켜져 있어요", "起動中")),
        "starting" => ("🟡", lang.pick("Starting", "켜지는 중이에요", "起動しています")),
        "stopping" => ("🟡", lang.pick("Stopping", "꺼지는 중이에요", "停止しています")),
        "crashed" => ("🔴", lang.pick("Crashed", "오류로 꺼졌어요", "クラッシュしました")),
        _ => ("⚫", lang.pick("Off", "꺼져 있어요", "停止中")),
    };
    let mut out = format!("{mark} **{server}** · {word}");
    if state != "running" {
        return out;
    }
    if let (Some(online), Some(max)) = (answer["online"].as_u64(), answer["max"].as_u64()) {
        out.push_str(&format!("\n{} {online}/{max}", lang.pick("Players", "접속자", "プレイヤー")));
        let names: Vec<String> =
            answer["names"].as_array().into_iter().flatten().filter_map(Value::as_str).take(30).map(|one| escape(&cut(one, 32))).collect();
        if !names.is_empty() {
            out.push_str(&format!(" · {}", names.join(", ")));
        }
    }
    if let Some(tps) = answer["tps"].as_f64() {
        out.push_str(&format!("\nTPS {tps:.1}"));
    }
    cut(&out, MOST)
}

pub fn started(lang: Lang, server: &str, answer: &Value) -> String {
    let server = escape(&cut(server, 60));
    match answer["state"].as_str().unwrap_or_default() {
        "starting" => lang
            .pick(
                "🟡 Starting **{}**. I'll say so here when it's ready.",
                "🟡 **{}** 서버를 켜고 있어요. 다 켜지면 여기에 알려 줄게요.",
                "🟡 **{}** を起動しています。準備ができたらここでお知らせします。",
            )
            .replace("{}", &server),
        "running" => lang
            .pick("🟢 **{}** is already on.", "🟢 **{}** 서버는 이미 켜져 있어요.", "🟢 **{}** はすでに起動しています。")
            .replace("{}", &server),
        _ => lang
            .pick(
                "🔴 Couldn't start **{}**. Check it in Monolab.",
                "🔴 **{}** 서버를 켜지 못했어요. 모노랩에서 확인해 주세요.",
                "🔴 **{}** を起動できませんでした。Monolab で確認してください。",
            )
            .replace("{}", &server),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lines_cannot_break_out() {
        assert_eq!(line(Lang::En, "S", "chat", "Steve_", "hi **all**\n@everyone").unwrap(), "**Steve\\_** hi \\*\\*all\\*\\*@everyone");
        assert_eq!(line(Lang::Ko, "S", "join", "Alex", "").unwrap(), "➕ **Alex** 님이 들어왔어요");
        assert!(line(Lang::En, "S", "other", "Alex", "").is_none());
    }

    #[test]
    fn packs_within_the_limit() {
        let lines: Vec<String> = (0..10).map(|_| "a".repeat(500)).collect();
        let packed = pack(&lines);
        assert_eq!(packed.len(), 4);
        assert!(packed.iter().all(|one| one.chars().count() <= MOST));
        assert_eq!(pack(&["one".into(), "two".into()]), vec!["one\ntwo".to_string()]);
    }

    #[test]
    fn reads_discord_messages() {
        let message = json!({
            "type": 0, "content": "hey <@12> <:wave:99> §cred\nnext <b>", "mentions": [{ "id": "12", "username": "bob", "member": { "nick": "Bobby" } }],
            "author": { "id": "1", "username": "al", "global_name": "Al" }, "member": { "nick": null }
        });
        assert_eq!(from_discord(&message).unwrap(), ("Al".into(), "hey @Bobby :wave: cred next <b>".into()));
        let bot = json!({ "type": 0, "content": "x", "author": { "username": "b", "bot": true } });
        assert!(from_discord(&bot).is_none());
        let hook = json!({ "type": 0, "content": "x", "webhook_id": "5", "author": { "username": "b" } });
        assert!(from_discord(&hook).is_none());
        let picture = json!({ "type": 0, "content": "", "attachments": [{}], "author": { "username": "b" } });
        assert_eq!(from_discord(&picture).unwrap().1, "📎");
    }

    #[test]
    fn status_text() {
        let on = json!({ "state": "running", "online": 2, "max": 20, "names": ["A_b", "C"], "tps": 19.96 });
        assert_eq!(status(Lang::En, "My", &on), "🟢 **My** · On\nPlayers 2/20 · A\\_b, C\nTPS 20.0");
        assert_eq!(status(Lang::Ko, "My", &json!({ "state": "stopped" })), "⚫ **My** · 꺼져 있어요");
    }
}
