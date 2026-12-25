use std::sync::Arc;
use std::time::Duration;

use super::{Live, Server, server_bot, temp};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast, mpsc};

struct Fake {
    base: String,
    seen: mpsc::UnboundedSender<(String, Value)>,
    events: broadcast::Sender<Value>,
    identified: Mutex<Vec<Value>>,
}

const TOKEN: &str = "bot-token-for-tests";

async fn socket(fake: Arc<Fake>, mut socket: WebSocket) {
    let mut events = fake.events.subscribe();
    socket.send(Message::Text(json!({ "op": 10, "d": { "heartbeat_interval": 200 } }).to_string().into())).await.unwrap();
    let mut seq = 1;
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(Message::Text(text))) = incoming else { return };
                let value: Value = serde_json::from_str(&text).unwrap();
                match value["op"].as_u64() {
                    Some(2) => {
                        fake.identified.lock().await.push(value["d"].clone());
                        let ready = json!({ "op": 0, "s": seq, "t": "READY", "d": {
                            "session_id": "s1", "resume_gateway_url": fake.base.replace("http", "ws") + "/gate", "application": { "id": "777" }
                        } });
                        socket.send(Message::Text(ready.to_string().into())).await.unwrap();
                    }
                    Some(6) => {
                        fake.seen.send(("resume".into(), value["d"].clone())).unwrap();
                    }
                    Some(1) => socket.send(Message::Text(json!({ "op": 11 }).to_string().into())).await.unwrap(),
                    _ => {}
                }
            }
            event = events.recv() => {
                let event = event.unwrap();
                if event["op"] == 7 {
                    socket.send(Message::Text(event.to_string().into())).await.unwrap();
                    continue;
                }
                seq += 1;
                let text = json!({ "op": 0, "s": seq, "t": event["t"], "d": event["d"] }).to_string();
                if socket.send(Message::Text(text.into())).await.is_err() {
                    return;
                }
            }
        }
    }
}

async fn discord() -> (Arc<Fake>, mpsc::UnboundedReceiver<(String, Value)>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (seen, inbox) = mpsc::unbounded_channel();
    let fake = Arc::new(Fake {
        base: format!("http://{}", listener.local_addr().unwrap()),
        seen,
        events: broadcast::channel(64).0,
        identified: Mutex::new(vec![]),
    });
    let app = Router::new()
        .route(
            "/gateway/bot",
            get(|State(fake): State<Arc<Fake>>, headers: HeaderMap| async move {
                assert_eq!(headers["authorization"], format!("Bot {TOKEN}"));
                Json(json!({ "url": fake.base.replace("http", "ws") + "/gate" }))
            }),
        )
        .route(
            "/gate/",
            get(|State(fake): State<Arc<Fake>>, upgrade: WebSocketUpgrade| async move { upgrade.on_upgrade(move |one| socket(fake, one)) }),
        )
        .route(
            "/applications/{app}/commands",
            put(|State(fake): State<Arc<Fake>>, Json(body): Json<Value>| async move {
                fake.seen.send(("commands".into(), body)).unwrap();
                Json(json!([]))
            }),
        )
        .route(
            "/channels/{id}/messages",
            post(|State(fake): State<Arc<Fake>>, Path(id): Path<String>, Json(body): Json<Value>| async move {
                fake.seen.send((format!("post {id}"), body)).unwrap();
                Json(json!({}))
            }),
        )
        .route(
            "/interactions/{id}/{token}/callback",
            post(|State(fake): State<Arc<Fake>>, Path((id, _)): Path<(String, String)>, Json(body): Json<Value>| async move {
                fake.seen.send((format!("callback {id}"), body)).unwrap();
                axum::http::StatusCode::NO_CONTENT
            }),
        )
        .route(
            "/webhooks/{app}/{token}/messages/@original",
            patch(|State(fake): State<Arc<Fake>>, Json(body): Json<Value>| async move {
                fake.seen.send(("edit".into(), body)).unwrap();
                Json(json!({}))
            }),
        )
        .with_state(fake.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (fake, inbox)
}

async fn next(inbox: &mut mpsc::UnboundedReceiver<(String, Value)>) -> (String, Value) {
    tokio::time::timeout(Duration::from_secs(5), inbox.recv()).await.expect("Discord heard something").unwrap()
}

fn command(id: &str, name: &str, channel: &str, rights: u64, code: Option<&str>) -> Value {
    json!({ "t": "INTERACTION_CREATE", "d": {
        "id": id, "token": "t", "type": 2, "channel_id": channel, "guild_id": "g1", "locale": "ko",
        "member": { "permissions": rights.to_string(), "user": { "id": "5" } },
        "data": { "name": name, "options": code.map(|one| json!([{ "name": "code", "value": one }])).unwrap_or(json!([])) },
    } })
}

struct Linked {
    server: Server,
    fake: Arc<Fake>,
    inbox: mpsc::UnboundedReceiver<(String, Value)>,
    token: String,
    live: Live,
    _dir: super::Temp,
}

async fn linked(name: &str) -> Linked {
    let dir = temp(name);
    let (fake, mut inbox) = discord().await;
    let setup = relay::accounts::bot::Setup { token: TOKEN.into(), api: fake.base.clone() };
    let server = server_bot(&dir, vec![], None, Some(setup)).await;
    let (kind, body) = next(&mut inbox).await;
    assert_eq!(kind, "commands");
    assert_eq!(body.as_array().unwrap().len(), 4);
    let (token, _) = server.sign_up(1, "100", "alice").await;
    let mut live = server.live(&token).await;
    let (_, info) = server.call("GET", "/v2/me/discord", Some(&token), None).await;
    assert_eq!(info["on"], true);
    assert!(info["invite"].as_str().unwrap().contains("client_id=777"));

    let body = json!({ "serverId": "srv", "name": "My *world*", "lang": "ko" });
    let (_, made) = server.call("POST", "/v2/me/discord", Some(&token), Some(body)).await;
    let code = made["code"].as_str().unwrap().to_string();
    fake.events.send(command("1", "link", "c1", 0, Some(&code))).unwrap();
    let (kind, refused) = next(&mut inbox).await;
    assert_eq!(kind, "callback 1");
    assert_eq!(refused["data"]["flags"], 64, "no right to link");
    fake.events.send(command("2", "link", "c1", 16, Some("WRONG000"))).unwrap();
    assert_eq!(next(&mut inbox).await.1["data"]["flags"], 64);
    fake.events.send(command("3", "link", "c1", 16, Some(&code.to_lowercase()))).unwrap();
    let (_, done) = next(&mut inbox).await;
    assert!(done["data"]["content"].as_str().unwrap().contains("My \\*world\\*"), "{done}");
    assert_eq!(live.until("discord_links").await["type"], "discord_links");
    fake.events.send(command("4", "link", "c2", 16, Some(&code))).unwrap();
    assert_eq!(next(&mut inbox).await.1["data"]["flags"], 64, "a code works once");
    Linked { server, fake, inbox, token, live, _dir: dir }
}

#[tokio::test]
async fn chat_goes_both_ways() {
    let mut on = linked("bot-chat").await;
    let intents = on.fake.identified.lock().await[0]["intents"].as_u64().unwrap();
    assert_ne!(intents & (1 << 15), 0);
    let said = |text: &str, bot: bool, channel: &str| {
        json!({ "t": "MESSAGE_CREATE", "d": {
            "type": 0, "channel_id": channel, "content": text, "author": { "id": "9", "username": "bob", "bot": bot }, "member": {}
        } })
    };
    on.fake.events.send(said("ignored", true, "c1")).unwrap();
    on.fake.events.send(said("elsewhere", false, "c9")).unwrap();
    on.fake.events.send(said("hello", false, "c1")).unwrap();
    let chat = on.live.until("discord_chat").await;
    assert_eq!((chat["server"].as_str(), chat["who"].as_str(), chat["text"].as_str()), (Some("srv"), Some("bob"), Some("hello")));

    let lines = json!({ "serverId": "srv", "lines": [
        { "kind": "join", "who": "Steve" }, { "kind": "chat", "who": "Steve", "text": "@everyone hi" }
    ] });
    let (status, _) = on.server.call("POST", "/v2/me/discord/say", Some(&on.token), Some(lines.clone())).await;
    assert_eq!(status, 204);
    let (kind, body) = next(&mut on.inbox).await;
    assert_eq!(kind, "post c1");
    assert_eq!(body["content"], "➕ **Steve** 님이 들어왔어요\n**Steve** @everyone hi");
    assert_eq!(body["allowed_mentions"], json!({ "parse": [] }));

    let (other, _) = on.server.sign_up(2, "200", "mallory").await;
    let (status, _) = on.server.call("POST", "/v2/me/discord/say", Some(&other), Some(lines.clone())).await;
    assert_eq!(status, 404, "another account can't speak in the channel");
    let (status, _) = on.server.call("DELETE", "/v2/me/discord/c1", Some(&other), None).await;
    assert_eq!(status, 404);
    let (status, _) = on.server.call("DELETE", "/v2/me/discord/c1", Some(&on.token), None).await;
    assert_eq!(status, 204);
    let (status, _) = on.server.call("POST", "/v2/me/discord/say", Some(&on.token), Some(lines)).await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn status_and_start() {
    let mut on = linked("bot-ask").await;
    on.fake.events.send(command("10", "status", "c1", 0, None)).unwrap();
    assert_eq!(next(&mut on.inbox).await.1["type"], 5);
    let asked = on.live.until("discord_ask").await;
    assert_eq!((asked["what"].as_str(), asked["server"].as_str()), (Some("status"), Some("srv")));
    let answer = json!({ "id": asked["id"], "answer": { "state": "running", "online": 1, "max": 20, "names": ["Steve"] } });
    let (other, _) = on.server.sign_up(2, "200", "mallory").await;
    let (status, _) = on.server.call("POST", "/v2/me/discord/answer", Some(&other), Some(answer.clone())).await;
    assert_eq!(status, 404);
    let (status, _) = on.server.call("POST", "/v2/me/discord/answer", Some(&on.token), Some(answer)).await;
    assert_eq!(status, 204);
    let (kind, body) = next(&mut on.inbox).await;
    assert_eq!(kind, "edit");
    assert!(body["content"].as_str().unwrap().contains("접속자 1/20 · Steve"));

    on.fake.events.send(command("11", "start", "c1", 0, None)).unwrap();
    assert_eq!(next(&mut on.inbox).await.1["data"]["flags"], 64, "start needs the right by default");
    let (status, _) = on.server.call("PATCH", "/v2/me/discord/c1", Some(&on.token), Some(json!({ "anyoneStart": true }))).await;
    assert_eq!(status, 204);
    on.fake.events.send(command("12", "start", "c1", 0, None)).unwrap();
    assert_eq!(next(&mut on.inbox).await.1["type"], 5);
    let asked = on.live.until("discord_ask").await;
    assert_eq!(asked["what"], "start");
    let answer = json!({ "id": asked["id"], "answer": { "state": "starting" } });
    on.server.call("POST", "/v2/me/discord/answer", Some(&on.token), Some(answer)).await;
    assert!(next(&mut on.inbox).await.1["content"].as_str().unwrap().contains("켜고 있어요"));

    drop(on.live);
    tokio::time::sleep(Duration::from_millis(200)).await;
    on.fake.events.send(command("13", "status", "c1", 0, None)).unwrap();
    assert_eq!(next(&mut on.inbox).await.1["type"], 5);
    assert!(next(&mut on.inbox).await.1["content"].as_str().unwrap().starts_with("💤"), "the PC is off");
}

#[tokio::test]
async fn comes_back_and_forgets_deleted_channels() {
    let mut on = linked("bot-resume").await;
    on.fake.events.send(json!({ "op": 7 })).unwrap();
    let (kind, resume) = next(&mut on.inbox).await;
    assert_eq!(kind, "resume");
    assert_eq!(resume["session_id"], "s1");
    assert!(resume["seq"].as_u64().unwrap() > 1);
    on.fake.events.send(json!({ "t": "GUILD_DELETE", "d": { "id": "g1", "unavailable": true } })).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let (_, info) = on.server.call("GET", "/v2/me/discord", Some(&on.token), None).await;
    assert_eq!(info["links"].as_array().unwrap().len(), 1, "an outage keeps the link");
    on.fake.events.send(json!({ "t": "CHANNEL_DELETE", "d": { "id": "c1" } })).unwrap();
    on.live.until("discord_links").await;
    let (_, info) = on.server.call("GET", "/v2/me/discord", Some(&on.token), None).await;
    assert_eq!(info["links"], json!([]));
}
