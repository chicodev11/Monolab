mod gateway;
pub mod links;
pub(super) mod routes;
mod words;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::oneshot;

use super::Shared;
use super::util::{new_invite_code, new_secret, now};
use links::Link;
use words::Lang;

pub(super) use gateway::run;

const CODE_SECS: u64 = 10 * 60;
const ANSWER_WITHIN: Duration = Duration::from_secs(20);

const MANAGE_CHANNELS: u64 = 1 << 4;
const MANAGE_SERVER: u64 = 1 << 5;
const ADMINISTRATOR: u64 = 1 << 3;
const VIEW_AND_SEND: u64 = (1 << 10) | (1 << 11);

pub const DISCORD_API: &str = "https://discord.com/api/v10";

pub struct Setup {
    pub token: String,
    pub api: String,
}

struct Code {
    user: String,
    device: String,
    server_id: String,
    name: String,
    lang: String,
    until: u64,
}

struct Waiting {
    device: String,
    tell: oneshot::Sender<Value>,
}

pub(super) struct Bot {
    token: String,
    api: String,
    app: RwLock<Option<String>>,
    codes: Mutex<HashMap<String, Code>>,
    waiting: Mutex<HashMap<String, Waiting>>,
}

impl Bot {
    pub fn new(setup: Setup) -> Self {
        Self {
            token: setup.token,
            api: setup.api.trim_end_matches('/').to_string(),
            app: RwLock::new(None),
            codes: Mutex::new(HashMap::new()),
            waiting: Mutex::new(HashMap::new()),
        }
    }

    fn app_id(&self) -> Option<String> {
        self.app.read().expect("bot poisoned").clone()
    }

    fn invite_url(&self) -> Option<String> {
        self.app_id().map(|id| {
            format!("https://discord.com/oauth2/authorize?client_id={id}&scope=bot+applications.commands&permissions={VIEW_AND_SEND}")
        })
    }

    fn new_code(&self, user: &str, device: &str, server_id: &str, name: &str, lang: Lang, now: u64) -> String {
        let code = new_invite_code()[..8].to_ascii_uppercase();
        let mut codes = self.codes.lock().expect("bot poisoned");
        codes.retain(|_, one| now < one.until && !(one.device == device && one.server_id == server_id));
        codes.insert(
            code.clone(),
            Code {
                user: user.into(),
                device: device.into(),
                server_id: server_id.into(),
                name: name.into(),
                lang: lang.code().into(),
                until: now + CODE_SECS,
            },
        );
        code
    }

    fn take_code(&self, typed: &str, now: u64) -> Option<Code> {
        let typed: String = typed.chars().filter(|one| one.is_ascii_alphanumeric()).collect::<String>().to_ascii_uppercase();
        let typed = typed.replace('O', "0").replace(['I', 'L'], "1");
        self.codes.lock().expect("bot poisoned").remove(&typed).filter(|one| now < one.until)
    }

    fn answered(&self, device: &str, id: &str, answer: Value) -> bool {
        let mut waiting = self.waiting.lock().expect("bot poisoned");
        if waiting.get(id).is_none_or(|one| one.device != device) {
            return false;
        }
        waiting.remove(id).is_some_and(|one| one.tell.send(answer).is_ok())
    }

    async fn call(&self, http: &reqwest::Client, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, u16> {
        for again in [true, false] {
            let mut request =
                http.request(method.clone(), format!("{}{path}", self.api)).header("authorization", format!("Bot {}", self.token));
            if let Some(body) = body {
                request = request.json(body);
            }
            let Ok(response) = request.send().await else { return Err(0) };
            let status = response.status();
            let answer: Value = response.json().await.unwrap_or(Value::Null);
            if status.is_success() {
                return Ok(answer);
            }
            if status.as_u16() == 429 && again {
                let wait = answer["retry_after"].as_f64().unwrap_or(1.0).clamp(0.1, 5.0);
                tokio::time::sleep(Duration::from_secs_f64(wait)).await;
                continue;
            }
            return Err(status.as_u16());
        }
        Err(429)
    }
}

fn message(text: &str) -> Value {
    json!({ "content": text, "allowed_mentions": { "parse": [] }, "flags": 4 })
}

async fn post(shared: &Shared, bot: &Bot, link: &Link, text: &str) -> Result<(), u16> {
    let path = format!("/channels/{}/messages", link.channel);
    match bot.call(&shared.http, reqwest::Method::POST, &path, Some(&message(text))).await {
        Ok(_) => Ok(()),
        Err(404) => {
            forget(shared, link);
            Err(404)
        }
        Err(status) => {
            eprintln!("[bot] a message wasn't taken: {status}");
            Err(status)
        }
    }
}

fn forget(shared: &Shared, link: &Link) {
    if shared.store.drop_link(&link.channel).unwrap_or(false) {
        links_changed(shared, &link.user);
    }
}

fn links_changed(shared: &Shared, user: &str) {
    shared.hub.send(&[user.to_string()], &json!({ "type": "discord_links" }));
}

async fn ask(shared: &Shared, bot: &Bot, link: &Link, what: &str) -> Option<Value> {
    let id = new_secret();
    let (tell, answer) = oneshot::channel();
    bot.waiting.lock().expect("bot poisoned").insert(id.clone(), Waiting { device: link.device.clone(), tell });
    let sent = shared.hub.send_device(
        &link.user,
        &link.device,
        &json!({ "type": "discord_ask", "id": id, "what": what, "server": link.server_id }),
    );
    let answer = if sent { tokio::time::timeout(ANSWER_WITHIN, answer).await.ok().and_then(Result::ok) } else { None };
    bot.waiting.lock().expect("bot poisoned").remove(&id);
    answer
}

fn heard(shared: &Shared, data: &Value) {
    let Some(channel) = data["channel_id"].as_str() else { return };
    let Ok(Some(link)) = shared.store.link_in(channel) else { return };
    let Some((who, text)) = words::from_discord(data) else { return };
    if !shared.limits.allow(&format!("discord:{channel}"), 60, 60) {
        return;
    }
    let message = json!({ "type": "discord_chat", "server": link.server_id, "who": who, "text": text });
    shared.hub.send_device(&link.user, &link.device, &message);
}

fn may(data: &Value, right: u64) -> bool {
    let bits = data["member"]["permissions"].as_str().and_then(|one| one.parse::<u64>().ok()).unwrap_or(0);
    bits & (right | ADMINISTRATOR) != 0
}

async fn command(shared: Arc<Shared>, bot: Arc<Bot>, data: Value) {
    if data["type"].as_u64() != Some(2) {
        return;
    }
    let (Some(id), Some(token), Some(channel)) = (data["id"].as_str(), data["token"].as_str(), data["channel_id"].as_str()) else { return };
    let lang = Lang::of(data["locale"].as_str().unwrap_or("en"));
    let name = data["data"]["name"].as_str().unwrap_or_default();
    let link = shared.store.link_in(channel).ok().flatten();
    let callback = format!("/interactions/{id}/{token}/callback");
    let quick = match (name, &link) {
        ("link", _) => Some(link_here(&shared, &bot, &data, channel, lang)),
        (_, None) => Some(Err(lang.pick(
            "No server is linked to this channel yet. In Monolab: Settings > Notifications > Discord bot.",
            "이 채널에는 아직 이어진 서버가 없어요. 모노랩의 설정 > 알림 > 디스코드 봇에서 이을 수 있어요.",
            "このチャンネルにはまだサーバーがつながっていません。Monolab の設定 > 通知 > Discord ボットからつなげられます。",
        ))),
        ("unlink", Some(_)) if !may(&data, MANAGE_CHANNELS) => Some(Err(no_right(lang))),
        ("unlink", Some(link)) => {
            forget(&shared, link);
            Some(Ok(lang.pick("Unlinked.", "연결을 끊었어요.", "連携を解除しました。").to_string()))
        }
        ("start", Some(link)) if !link.anyone_start && !may(&data, MANAGE_SERVER) => Some(Err(lang.pick(
            "Only people who manage this Discord server can start it. The owner can let everyone in Monolab.",
            "디스코드 서버 관리 권한이 있는 사람만 켤 수 있어요. 모두가 켤 수 있게 하려면 주인이 모노랩에서 바꾸면 돼요.",
            "この Discord サーバーを管理できる人だけが起動できます。全員に許可するには、持ち主が Monolab で変更します。",
        ))),
        _ => None,
    };
    if let Some(answer) = quick {
        let body = match answer {
            Ok(text) => json!({ "type": 4, "data": message(&text) }),
            Err(text) => json!({ "type": 4, "data": { "content": text, "flags": 64 } }),
        };
        let _ = bot.call(&shared.http, reqwest::Method::POST, &callback, Some(&body)).await;
        return;
    }
    let Some(link) = link else { return };
    if bot.call(&shared.http, reqwest::Method::POST, &callback, Some(&json!({ "type": 5 }))).await.is_err() {
        return;
    }
    let text = if !shared.limits.allow(&format!("discord-ask:{channel}"), 10, 60) {
        lang.pick(
            "Too many commands. Try again in a minute.",
            "명령이 너무 많아요. 1분 뒤에 다시 해 주세요.",
            "コマンドが多すぎます。1分後にもう一度お試しください。",
        )
        .to_string()
    } else {
        match ask(&shared, &bot, &link, name).await {
            Some(answer) if name == "start" => words::started(lang, &link.name, &answer),
            Some(answer) => words::status(lang, &link.name, &answer),
            None => lang
                .pick(
                    "💤 Monolab isn't running on the server's PC, so it can't be reached.",
                    "💤 서버가 있는 컴퓨터에서 모노랩이 켜져 있지 않아 연결할 수 없어요.",
                    "💤 サーバーの PC で Monolab が起動していないため、つながりません。",
                )
                .to_string(),
        }
    };
    let Some(app) = bot.app_id() else { return };
    let path = format!("/webhooks/{app}/{token}/messages/@original");
    let _ = bot.call(&shared.http, reqwest::Method::PATCH, &path, Some(&message(&text))).await;
}

fn no_right(lang: Lang) -> &'static str {
    lang.pick(
        "You need the Manage Channels permission for this.",
        "채널 관리 권한이 있어야 할 수 있어요.",
        "チャンネル管理の権限が必要です。",
    )
}

fn link_here(shared: &Shared, bot: &Bot, data: &Value, channel: &str, lang: Lang) -> Result<String, &'static str> {
    let Some(guild) = data["guild_id"].as_str() else {
        return Err(lang.pick(
            "Use this in a server channel.",
            "디스코드 서버의 채널에서 써 주세요.",
            "サーバーのチャンネルで使ってください。",
        ));
    };
    if !may(data, MANAGE_CHANNELS) {
        return Err(no_right(lang));
    }
    let who = data["member"]["user"]["id"].as_str().unwrap_or(guild);
    if !shared.limits.allow(&format!("discord-link:{who}"), 5, 60) || !shared.limits.allow(&format!("discord-link:{guild}"), 20, 60) {
        return Err(lang.pick(
            "Too many tries. Wait a minute.",
            "너무 많이 시도했어요. 1분만 기다려 주세요.",
            "試行回数が多すぎます。1分お待ちください。",
        ));
    }
    let typed = data["data"]["options"].as_array().into_iter().flatten().find(|one| one["name"] == "code");
    let typed = typed.and_then(|one| one["value"].as_str()).unwrap_or_default();
    let now = now();
    let Some(code) = bot.take_code(typed, now) else {
        return Err(lang.pick(
            "That code is wrong or too old. Make a new one in Monolab.",
            "코드가 틀렸거나 시간이 지났어요. 모노랩에서 새로 만들어 주세요.",
            "コードが違うか、期限が切れています。Monolab で新しく作ってください。",
        ));
    };
    let link = Link {
        channel: channel.into(),
        guild: guild.into(),
        user: code.user,
        device: code.device,
        server_id: code.server_id,
        name: code.name,
        lang: code.lang,
        anyone_start: false,
        created_at: now,
    };
    match shared.store.add_link(&link) {
        Ok(Ok(())) => {}
        Ok(Err("channel_taken")) => {
            return Err(lang.pick(
                "Another server is linked to this channel. Use /unlink first.",
                "이 채널에는 다른 서버가 이어져 있어요. 먼저 /unlink 를 써 주세요.",
                "このチャンネルには別のサーバーがつながっています。先に /unlink を使ってください。",
            ));
        }
        Ok(Err(_)) => {
            return Err(lang.pick("You have too many linked channels.", "이어진 채널이 너무 많아요.", "つないだチャンネルが多すぎます。"));
        }
        Err(error) => {
            eprintln!("[bot] database: {error}");
            return Err(lang.pick(
                "Something went wrong. Try again.",
                "문제가 생겼어요. 다시 해 주세요.",
                "問題が起きました。もう一度お試しください。",
            ));
        }
    }
    links_changed(shared, &link.user);
    Ok(lang
        .pick(
            "🔗 Linked to **{}**. Chat here and in the game now go both ways. Try /status or /start.",
            "🔗 **{}** 서버와 이어졌어요. 이제 여기 채팅과 게임 채팅이 서로 보여요. /status 와 /start 도 써 보세요.",
            "🔗 **{}** とつながりました。ここのチャットとゲームのチャットが行き来します。/status と /start も使えます。",
        )
        .replace("{}", &words::escape(&link.name)))
}

fn commands() -> Value {
    let one = |name: &str, en: &str, ko: &str, ja: &str, right: Option<u64>, options: Value| {
        json!({
            "name": name, "description": en, "description_localizations": { "ko": ko, "ja": ja }, "type": 1, "contexts": [0],
            "integration_types": [0], "default_member_permissions": right.map(|one| one.to_string()), "options": options,
        })
    };
    json!([
        one(
            "status",
            "Is the Minecraft server on, and who is playing?",
            "서버가 켜져 있는지, 누가 있는지 봐요",
            "サーバーの状態と参加者を見る",
            None,
            json!([])
        ),
        one("start", "Start the Minecraft server", "서버를 켜요", "サーバーを起動する", None, json!([])),
        one(
            "link",
            "Link this channel to a server in Monolab",
            "이 채널을 모노랩의 서버와 이어요",
            "このチャンネルを Monolab のサーバーとつなぐ",
            Some(MANAGE_CHANNELS),
            json!([{
                "type": 3, "name": "code", "required": true, "description": "The code from Monolab",
                "description_localizations": { "ko": "모노랩에 나온 코드", "ja": "Monolab に表示されたコード" },
            }])
        ),
        one("unlink", "Unlink this channel", "이 채널의 연결을 끊어요", "このチャンネルの連携を解除する", Some(MANAGE_CHANNELS), json!([])),
    ])
}
