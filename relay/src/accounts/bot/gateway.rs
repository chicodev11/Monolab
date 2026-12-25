use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use super::{Bot, Shared, command, commands, forget, heard, links_changed};

const GUILDS: u64 = 1;
const GUILD_MESSAGES: u64 = 1 << 9;
const MESSAGE_CONTENT: u64 = 1 << 15;

#[derive(Default)]
struct Session {
    id: String,
    url: String,
    seq: Option<u64>,
    registered: bool,
}

enum End {
    Again,
    Refused(u16),
}

pub(crate) async fn run(shared: Arc<Shared>, bot: Arc<Bot>) {
    let mut session = Session::default();
    let mut wait = 1u64;
    loop {
        let started = tokio::time::Instant::now();
        match connect(&shared, &bot, &mut session).await {
            End::Again => {
                if started.elapsed() > Duration::from_secs(60) {
                    wait = 1;
                }
                tokio::time::sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(120);
            }
            End::Refused(code) => {
                let why = match code {
                    4004 => "the bot token is wrong",
                    4014 => "turn on Message Content Intent for the bot in Discord's developer portal",
                    _ => "Discord refused the connection",
                };
                eprintln!("[bot] stopped for 10 minutes: {why} ({code})");
                *bot.app.write().expect("bot poisoned") = None;
                session = Session { registered: session.registered, ..Session::default() };
                tokio::time::sleep(Duration::from_secs(600)).await;
            }
        }
    }
}

async fn connect(shared: &Arc<Shared>, bot: &Arc<Bot>, session: &mut Session) -> End {
    let resume = !session.id.is_empty();
    let base = if resume && !session.url.is_empty() {
        session.url.clone()
    } else {
        match bot.call(&shared.http, reqwest::Method::GET, "/gateway/bot", None).await {
            Ok(answer) => answer["url"].as_str().unwrap_or("wss://gateway.discord.gg").to_string(),
            Err(401) => return End::Refused(4004),
            Err(_) => return End::Again,
        }
    };
    let url = format!("{}/?v=10&encoding=json", base.trim_end_matches('/'));
    let socket = tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(url)).await;
    let Ok(Ok((socket, _))) = socket else {
        session.url.clear();
        return End::Again;
    };
    let (mut sink, mut source) = socket.split();
    let hello = tokio::time::timeout(Duration::from_secs(20), next(&mut source)).await;
    let Ok(Ok(hello)) = hello else { return End::Again };
    let every = Duration::from_millis(hello["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250).max(100));
    let first = if resume {
        json!({ "op": 6, "d": { "token": bot.token, "session_id": session.id, "seq": session.seq } })
    } else {
        json!({ "op": 2, "d": {
            "token": bot.token,
            "intents": GUILDS | GUILD_MESSAGES | MESSAGE_CONTENT,
            "properties": { "os": "linux", "browser": "monolab", "device": "monolab" },
        } })
    };
    if sink.send(Message::Text(first.to_string().into())).await.is_err() {
        return End::Again;
    }
    let mut beat = tokio::time::interval_at(tokio::time::Instant::now() + every / 2, every);
    let mut heard_back = true;
    loop {
        tokio::select! {
            _ = beat.tick() => {
                if !heard_back {
                    return End::Again;
                }
                heard_back = false;
                if sink.send(Message::Text(json!({ "op": 1, "d": session.seq }).to_string().into())).await.is_err() {
                    return End::Again;
                }
            }
            incoming = next(&mut source) => {
                let value = match incoming {
                    Ok(value) => value,
                    Err(code) => {
                        if matches!(code, 4004 | 4010..=4014) {
                            return End::Refused(code);
                        }
                        if matches!(code, 1000 | 1001 | 4007 | 4009) {
                            session.id.clear();
                        }
                        return End::Again;
                    }
                };
                match value["op"].as_u64() {
                    Some(0) => {
                        session.seq = value["s"].as_u64().or(session.seq);
                        dispatch(shared, bot, session, value["t"].as_str().unwrap_or_default(), &value["d"]).await;
                    }
                    Some(1) => {
                        if sink.send(Message::Text(json!({ "op": 1, "d": session.seq }).to_string().into())).await.is_err() {
                            return End::Again;
                        }
                    }
                    Some(7) => return End::Again,
                    Some(9) => {
                        if !value["d"].as_bool().unwrap_or(false) {
                            session.id.clear();
                            session.seq = None;
                        }
                        return End::Again;
                    }
                    Some(11) => heard_back = true,
                    _ => {}
                }
            }
        }
    }
}

async fn next<S>(source: &mut S) -> Result<Value, u16>
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        match source.next().await {
            Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).map_err(|_| 0),
            Some(Ok(Message::Close(frame))) => {
                return Err(frame.map_or(0, |one| match one.code {
                    CloseCode::Normal => 1000,
                    other => other.into(),
                }));
            }
            Some(Ok(_)) => continue,
            _ => return Err(0),
        }
    }
}

async fn dispatch(shared: &Arc<Shared>, bot: &Arc<Bot>, session: &mut Session, kind: &str, data: &Value) {
    match kind {
        "READY" => {
            session.id = data["session_id"].as_str().unwrap_or_default().to_string();
            session.url = data["resume_gateway_url"].as_str().unwrap_or_default().to_string();
            let Some(app) = data["application"]["id"].as_str().map(str::to_string) else { return };
            *bot.app.write().expect("bot poisoned") = Some(app.clone());
            println!("[bot] connected to Discord");
            if !session.registered {
                let (shared, bot) = (shared.clone(), bot.clone());
                session.registered = true;
                tokio::spawn(async move {
                    let path = format!("/applications/{app}/commands");
                    if let Err(status) = bot.call(&shared.http, reqwest::Method::PUT, &path, Some(&commands())).await {
                        eprintln!("[bot] couldn't register the commands: {status}");
                    }
                });
            }
        }
        "MESSAGE_CREATE" => heard(shared, data),
        "INTERACTION_CREATE" => {
            tokio::spawn(command(shared.clone(), bot.clone(), data.clone()));
        }
        "CHANNEL_DELETE" => {
            if let Some(link) = data["id"].as_str().and_then(|id| shared.store.link_in(id).ok().flatten()) {
                forget(shared, &link);
            }
        }
        "GUILD_DELETE" if !data["unavailable"].as_bool().unwrap_or(false) => {
            for link in data["id"].as_str().and_then(|id| shared.store.links_in_guild(id).ok()).unwrap_or_default() {
                let _ = shared.store.drop_link(&link.channel);
                links_changed(shared, &link.user);
            }
        }
        _ => {}
    }
}
