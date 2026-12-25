mod bot;

use std::time::Duration;

use ed25519_dalek::{Signer, SigningKey};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

struct Temp(std::path::PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> Temp {
    let dir = std::env::temp_dir().join(format!("monolab-accounts-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    Temp(dir)
}

struct Server {
    base: String,
    http: reqwest::Client,
    _accounts: relay::accounts::Accounts,
}

async fn server(dir: &Temp) -> Server {
    server_with(dir, vec![]).await
}

async fn server_with(dir: &Temp, admins: Vec<String>) -> Server {
    server_full(dir, admins, None).await
}

async fn server_full(dir: &Temp, admins: Vec<String>, dns: Option<std::sync::Arc<dyn relay::accounts::cloudflare::Dns>>) -> Server {
    server_bot(dir, admins, dns, None).await
}

async fn server_bot(
    dir: &Temp,
    admins: Vec<String>,
    dns: Option<std::sync::Arc<dyn relay::accounts::cloudflare::Dns>>,
    bot: Option<relay::accounts::bot::Setup>,
) -> Server {
    let config = relay::accounts::Config {
        listen: "127.0.0.1:0".parse().unwrap(),
        data: dir.0.clone(),
        public_url: "http://127.0.0.1".into(),
        discord: None,
        fake_sign_in: true,
        updates_url: None,
        updates_dir: None,
        admins,
        dns,
        proxy: None,
        relay_ports: None,
        relay_ip: String::new(),
        bot,
    };
    let accounts = relay::accounts::start(config).await.unwrap();
    Server { base: format!("http://{}", accounts.addr), http: reqwest::Client::new(), _accounts: accounts }
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Server {
    async fn call(&self, method: &str, path: &str, token: Option<&str>, body: Option<Value>) -> (u16, Value) {
        let url = format!("{}{path}", self.base);
        let mut request = match method {
            "GET" => self.http.get(url),
            "POST" => self.http.post(url),
            "PATCH" => self.http.patch(url),
            "DELETE" => self.http.delete(url),
            "PUT" => self.http.put(url),
            _ => unreachable!(),
        };
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn sign_in(&self, seed: u8, subject: &str, name: &str) -> Value {
        let key = SigningKey::from_bytes(&[seed; 32]);
        let at = now();
        let signature = key.sign(format!("monolab-login-v1\nfake\n{at}").as_bytes());
        let (status, begin) = self
            .call(
                "POST",
                "/v2/auth/begin",
                None,
                Some(json!({
                    "provider": "fake",
                    "public_key": hex(&key.verifying_key().to_bytes()),
                    "device_name": format!("PC {seed}"),
                    "at": at,
                    "signature": hex(&signature.to_bytes()),
                    "port": 50123,
                })),
            )
            .await;
        assert_eq!(status, 200, "{begin}");
        let poll = json!({ "login_id": begin["login_id"], "poll_secret": begin["poll_secret"] });
        let (_, waiting) = self.call("POST", "/v2/auth/poll", None, Some(poll.clone())).await;
        assert_eq!(waiting["state"], "waiting");
        let url = begin["url"].as_str().unwrap();
        let path = &url[url.find("/auth/").unwrap()..];
        let browser = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        let page = browser.get(format!("{}{path}&subject={subject}&name={name}", self.base)).send().await.unwrap();
        assert_eq!(page.status().as_u16(), 303);
        let back = page.headers()["location"].to_str().unwrap().to_string();
        assert!(back.starts_with("http://127.0.0.1:50123/monolab-login?login="), "{back}");
        let proof = back.split("proof=").nth(1).unwrap().to_string();
        let (_, still) = self.call("POST", "/v2/auth/poll", None, Some(poll.clone())).await;
        assert_eq!(still["state"], "waiting");
        let wrong = json!({ "login_id": begin["login_id"], "poll_secret": begin["poll_secret"], "proof": "0".repeat(proof.len()) });
        let (_, still) = self.call("POST", "/v2/auth/poll", None, Some(wrong)).await;
        assert_eq!(still["state"], "waiting");
        let twice = browser.get(format!("{}{path}&subject=999&name=intruder", self.base)).send().await.unwrap();
        assert_eq!(twice.status().as_u16(), 200, "an expired page, not another redirect");
        let poll = json!({ "login_id": begin["login_id"], "poll_secret": begin["poll_secret"], "proof": proof });
        let (_, result) = self.call("POST", "/v2/auth/poll", None, Some(poll.clone())).await;
        let (_, again) = self.call("POST", "/v2/auth/poll", None, Some(poll)).await;
        assert_eq!(again["reason"], "expired");
        result
    }

    async fn sign_up(&self, seed: u8, subject: &str, handle: &str) -> (String, String) {
        let result = self.sign_in(seed, subject, handle).await;
        assert_eq!(result["state"], "needs_handle", "{result}");
        let (status, done) =
            self.call("POST", "/v2/auth/finish", None, Some(json!({ "ticket": result["ticket"], "handle": handle }))).await;
        assert_eq!(status, 200, "{done}");
        assert_eq!(done["user"]["handle"], handle.to_lowercase());
        (done["token"].as_str().unwrap().to_string(), done["user"]["id"].as_str().unwrap().to_string())
    }

    async fn live(&self, token: &str) -> Live {
        let url = format!("{}/v2/ws", self.base.replace("http://", "ws://"));
        let (mut socket, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        socket.send(Message::Text(json!({ "type": "auth", "token": token }).to_string().into())).await.unwrap();
        let mut live = Live { socket };
        assert_eq!(live.next().await["type"], "ready");
        live
    }
}

struct Live {
    socket: tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
}

impl Live {
    async fn next(&mut self) -> Value {
        loop {
            let message = tokio::time::timeout(Duration::from_secs(5), self.socket.next()).await.expect("server answered in time");
            match message {
                Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).unwrap(),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                other => panic!("connection ended: {other:?}"),
            }
        }
    }

    async fn until(&mut self, kind: &str) -> Value {
        loop {
            let message = self.next().await;
            if message["type"] == kind {
                return message;
            }
        }
    }
}

#[tokio::test]
async fn team_invite_and_roles() {
    let dir = temp("flow");
    let server = server(&dir).await;

    let (alice, alice_id) = server.sign_up(1, "100", "Alice").await;
    let (_, check) = server.call("GET", "/v2/handles/ALICE", None, None).await;
    assert_eq!(check["reason"], "taken");
    let (_, check) = server.call("GET", "/v2/handles/admin", None, None).await;
    assert_eq!(check["reason"], "reserved");
    let (bob, bob_id) = server.sign_up(2, "200", "bob").await;

    let again = server.sign_in(3, "100", "whatever").await;
    assert_eq!(again["state"], "signed_in");
    assert_eq!(again["user"]["handle"], "alice");

    let (status, team) = server.call("POST", "/v2/teams", Some(&alice), Some(json!({ "name": "  Build Crew " }))).await;
    assert_eq!(status, 200, "{team}");
    assert_eq!(team["name"], "Build Crew");
    assert_eq!(team["role"], "owner");
    let team_id = team["id"].as_str().unwrap().to_string();

    let (status, _) = server.call("GET", &format!("/v2/teams/{team_id}"), Some(&bob), None).await;
    assert_eq!(status, 404);

    let (status, bad) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/invites"),
            Some(&alice),
            Some(json!({ "role": "developer", "expires_in": 31 * 86_400 })),
        )
        .await;
    assert_eq!((status, bad["error"].as_str()), (400, Some("bad_expiry")));
    let (status, bad) = server.call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&alice), Some(json!({ "role": "owner" }))).await;
    assert_eq!((status, bad["error"].as_str()), (400, Some("bad_role")));

    let (status, invite) =
        server.call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&alice), Some(json!({ "role": "developer" }))).await;
    assert_eq!(status, 200, "{invite}");
    assert_eq!(invite["needs_approval"], true);
    let code = invite["code"].as_str().unwrap().to_string();
    assert!(invite["url"].as_str().unwrap().ends_with(&format!("/invite/{code}")));

    let mut alice_live = server.live(&alice).await;

    let link = format!("https://mnlab.cc/invite/{}", code.to_uppercase());
    let (_, preview) = server.call("GET", &format!("/v2/invites/{}", urlencode(&link)), None, None).await;
    assert_eq!(preview["valid"], true, "{preview}");
    assert_eq!(preview["team"]["name"], "Build Crew");
    assert_eq!(preview["by"], "alice");
    assert_eq!(preview["role"], "developer");

    let page = server.http.get(format!("{}/invite/{code}", server.base)).send().await.unwrap();
    assert_eq!(page.status().as_u16(), 200);
    let html = page.text().await.unwrap();
    assert!(html.contains("Build Crew") && html.contains(&format!("monolab://invite/{code}")));

    let (_, joined) = server.call("POST", &format!("/v2/invites/{code}/accept"), Some(&bob), None).await;
    assert_eq!(joined["state"], "waiting");
    let notice = alice_live.until("notice").await;
    assert_eq!(notice["kind"], "join_request");
    assert_eq!(notice["data"]["user"], "bob");

    let (_, joined) = server.call("POST", &format!("/v2/invites/{code}/accept"), Some(&bob), None).await;
    assert_eq!(joined["state"], "waiting");

    let (_, requests) = server.call("GET", &format!("/v2/teams/{team_id}/requests"), Some(&alice), None).await;
    assert_eq!(requests["requests"][0]["user"]["handle"], "bob");
    let (status, _) =
        server.call("POST", &format!("/v2/teams/{team_id}/requests/{bob_id}"), Some(&alice), Some(json!({ "accept": true }))).await;
    assert_eq!(status, 204);
    let changed = alice_live.until("team_changed").await;
    assert_eq!(changed["team"], team_id.as_str());

    let mut bob_live = server.live(&bob).await;
    let presence = alice_live.until("presence").await;
    assert_eq!((presence["user"].as_str(), presence["online"].as_bool()), (Some(bob_id.as_str()), Some(true)));

    let (_, team) = server.call("GET", &format!("/v2/teams/{team_id}"), Some(&bob), None).await;
    assert_eq!(team["role"], "developer");
    assert_eq!(team["members"].as_array().unwrap().len(), 2);
    assert_eq!(team["members"][0]["online"], true);

    let (status, _) = server.call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&bob), Some(json!({ "role": "viewer" }))).await;
    assert_eq!(status, 403);
    let (status, _) = server.call("DELETE", &format!("/v2/teams/{team_id}/members/{alice_id}"), Some(&bob), None).await;
    assert_eq!(status, 403);

    let (status, _) =
        server.call("PATCH", &format!("/v2/teams/{team_id}/members/{bob_id}"), Some(&alice), Some(json!({ "role": "viewer" }))).await;
    assert_eq!(status, 200);
    assert_eq!(bob_live.until("team_changed").await["team"], team_id.as_str());
    let notice = bob_live.until("notice").await;
    assert_eq!((notice["kind"].as_str(), notice["data"]["role"].as_str()), (Some("role_changed"), Some("viewer")));

    let (status, bad) =
        server.call("PATCH", &format!("/v2/teams/{team_id}/members/{alice_id}"), Some(&alice), Some(json!({ "role": "admin" }))).await;
    assert_eq!((status, bad["error"].as_str()), (403, Some("self")));
    let (status, bad) = server.call("POST", &format!("/v2/teams/{team_id}/transfer"), Some(&alice), Some(json!({ "user": bob_id }))).await;
    assert_eq!((status, bad["error"].as_str()), (409, Some("not_admin")));

    let (_, activity) = server.call("GET", &format!("/v2/teams/{team_id}/activity"), Some(&bob), None).await;
    let kinds: Vec<&str> = activity["items"].as_array().unwrap().iter().map(|item| item["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["role_changed", "member_joined", "team_created"]);
    assert_eq!(activity["items"][0]["actor"], "alice");

    let (status, bad) = server.call("DELETE", &format!("/v2/teams/{team_id}/members/{alice_id}"), Some(&alice), None).await;
    assert_eq!((status, bad["error"].as_str()), (409, Some("owner_cannot_leave")));
    let (status, _) = server.call("DELETE", &format!("/v2/teams/{team_id}/members/{bob_id}"), Some(&bob), None).await;
    assert_eq!(status, 204);
    let (_, team) = server.call("GET", &format!("/v2/teams/{team_id}"), Some(&alice), None).await;
    assert_eq!(team["members"].as_array().unwrap().len(), 1);
    assert_eq!(bob_live.until("team_changed").await["team"], team_id.as_str());
}

#[tokio::test]
async fn invites_handles_and_devices() {
    let dir = temp("rules");
    let server = server(&dir).await;
    let (alice, _) = server.sign_up(1, "100", "alice").await;
    let (bob, _) = server.sign_up(2, "200", "bob").await;

    let (status, bad) = server.call("PATCH", "/v2/me", Some(&alice), Some(json!({ "handle": "alice2" }))).await;
    assert_eq!((status, bad["error"].as_str()), (409, Some("too_soon")));
    assert!(bad["next"].as_u64().unwrap() > now() + 29 * 86_400);

    let (_, team) = server.call("POST", "/v2/teams", Some(&alice), Some(json!({ "name": "Open" }))).await;
    let team_id = team["id"].as_str().unwrap();
    let (_, invite) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/invites"),
            Some(&alice),
            Some(json!({ "role": "viewer", "max_uses": 1, "needs_approval": false })),
        )
        .await;
    let code = invite["code"].as_str().unwrap();
    let (_, joined) = server.call("POST", &format!("/v2/invites/{code}/accept"), Some(&bob), None).await;
    assert_eq!(joined["state"], "joined");
    let (_, preview) = server.call("GET", &format!("/v2/invites/{code}"), None, None).await;
    assert_eq!((preview["valid"].as_bool(), preview["reason"].as_str()), (Some(false), Some("used_up")));

    let (_, second) = server.call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&alice), Some(json!({ "role": "viewer" }))).await;
    let (_, list) = server.call("GET", &format!("/v2/teams/{team_id}/invites"), Some(&alice), None).await;
    assert_eq!(list["invites"].as_array().unwrap().len(), 1);
    assert!(list["invites"][0].get("code").is_none());
    let (status, _) =
        server.call("DELETE", &format!("/v2/teams/{team_id}/invites/{}", second["id"].as_str().unwrap()), Some(&alice), None).await;
    assert_eq!(status, 204);
    let (_, preview) = server.call("GET", &format!("/v2/invites/{}", second["code"].as_str().unwrap()), None, None).await;
    assert_eq!(preview["reason"], "revoked");
    let (_, preview) = server.call("GET", "/v2/invites/not-a-code", None, None).await;
    assert_eq!(preview["reason"], "not_found");

    let other = server.sign_in(9, "100", "alice").await;
    let other_token = other["token"].as_str().unwrap();
    let (_, devices) = server.call("GET", "/v2/me/devices", Some(&alice), None).await;
    let devices = devices["devices"].as_array().unwrap().clone();
    assert_eq!(devices.len(), 2);
    let gone = devices.iter().find(|device| device["this"] == false).unwrap()["id"].as_str().unwrap().to_string();
    let (status, _) = server.call("DELETE", &format!("/v2/me/devices/{gone}"), Some(&alice), None).await;
    assert_eq!(status, 204);
    let (status, _) = server.call("GET", "/v2/me", Some(other_token), None).await;
    assert_eq!(status, 401);

    let (status, bad) = server.call("DELETE", "/v2/me", Some(&alice), None).await;
    assert_eq!((status, bad["error"].as_str()), (409, Some("owns_team")));
    let (status, _) = server.call("DELETE", "/v2/me", Some(&bob), None).await;
    assert_eq!(status, 204);
    let (_, check) = server.call("GET", "/v2/handles/bob", None, None).await;
    assert_eq!(check["reason"], "taken");
    let (status, _) = server.call("POST", "/v2/auth/logout", Some(&alice), None).await;
    assert_eq!(status, 204);
    let (status, _) = server.call("GET", "/v2/me", Some(&alice), None).await;
    assert_eq!(status, 401);
}

fn urlencode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (byte as char).to_string(),
            other => format!("%{other:02X}"),
        })
        .collect()
}

#[tokio::test]
async fn servers_and_grants() {
    let dir = temp("grants");
    let server = server(&dir).await;
    let (alice, _) = server.sign_up(11, "1100", "alice").await;
    let (bob, bob_id) = server.sign_up(12, "1200", "bob").await;
    let alice_device = relay_proto::DeviceId::of(&SigningKey::from_bytes(&[11; 32]).verifying_key().to_bytes());
    let bob_device = relay_proto::DeviceId::of(&SigningKey::from_bytes(&[12; 32]).verifying_key().to_bytes());

    let (_, team) = server.call("POST", "/v2/teams", Some(&alice), Some(json!({ "name": "Crew" }))).await;
    let team_id = team["id"].as_str().unwrap().to_string();
    let (_, invite) = server
        .call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&alice), Some(json!({ "role": "developer", "needs_approval": false })))
        .await;
    let (status, joined) = server.call("POST", &format!("/v2/invites/{}/accept", invite["code"].as_str().unwrap()), Some(&bob), None).await;
    assert_eq!(status, 200, "{joined}");

    let (status, _) =
        server.call("POST", &format!("/v2/teams/{team_id}/servers"), Some(&bob), Some(json!({ "instance_id": "x", "name": "X" }))).await;
    assert_eq!(status, 403);
    let (status, team) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/servers"),
            Some(&alice),
            Some(json!({ "instance_id": "survival-1", "name": "Survival" })),
        )
        .await;
    assert_eq!(status, 200, "{team}");
    assert_eq!(team["servers"][0]["host"], "alice");
    assert_eq!(team["servers"][0]["mine"], true);
    let server_id = team["servers"][0]["id"].as_str().unwrap().to_string();
    let version = team["version"].as_u64().unwrap();
    let (status, _) = server
        .call("POST", &format!("/v2/teams/{team_id}/servers"), Some(&alice), Some(json!({ "instance_id": "survival-1", "name": "Again" })))
        .await;
    assert_eq!(status, 409);

    let (status, _) = server.call("PUT", "/v2/me/addr", Some(&alice), Some(json!({ "addr": { "id": "abc", "addrs": [] } }))).await;
    assert_eq!(status, 204);
    let (status, got) = server.call("POST", "/v2/grants", Some(&bob), Some(json!({ "team": team_id }))).await;
    assert_eq!(status, 200, "{got}");
    assert_eq!(got["grants"].as_array().unwrap().len(), 1);
    let one = &got["grants"][0];
    assert_eq!(one["host"], "alice");
    assert_eq!(one["addr"]["id"], "abc");
    let (_, keys) = server.call("GET", "/v2/keys", None, None).await;
    let public: [u8; 32] = (0..32)
        .map(|at| u8::from_str_radix(&keys["keys"][0]["public_key"].as_str().unwrap()[at * 2..at * 2 + 2], 16).unwrap())
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let grant = relay_proto::grant::open(one["grant"].as_str().unwrap(), &[(1, public)]).unwrap();
    assert_eq!(grant.handle, "bob");
    assert_eq!(grant.user, bob_id);
    assert_eq!(grant.role, relay_proto::grant::Role::Developer);
    assert_eq!(grant.device, bob_device);
    assert_eq!(grant.host, alice_device);
    assert_eq!(grant.servers, vec!["survival-1".to_string()]);
    assert_eq!(grant.team_version, version);
    assert_eq!(grant.check(&bob_device, &alice_device, now(), version), Ok(()));
    let (_, own) = server.call("POST", "/v2/grants", Some(&alice), Some(json!({ "team": team_id }))).await;
    assert_eq!(own["grants"].as_array().unwrap().len(), 0);

    let (status, _) = server
        .call("POST", &format!("/v2/teams/{team_id}/activity"), Some(&bob), Some(json!({ "server": server_id, "kind": "server_started" })))
        .await;
    assert_eq!(status, 403);
    let (status, _) = server
        .call("POST", &format!("/v2/teams/{team_id}/activity"), Some(&alice), Some(json!({ "server": server_id, "kind": "rm_rf" })))
        .await;
    assert_eq!(status, 400);
    let (status, _) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/activity"),
            Some(&alice),
            Some(json!({ "server": server_id, "kind": "file_changed", "data": { "path": "server.properties" } })),
        )
        .await;
    assert_eq!(status, 204);
    let (_, activity) = server.call("GET", &format!("/v2/teams/{team_id}/activity"), Some(&bob), None).await;
    assert_eq!(activity["items"][0]["kind"], "file_changed");
    assert_eq!(activity["items"][0]["data"]["server"], "Survival");

    let (_, team) =
        server.call("PATCH", &format!("/v2/teams/{team_id}/members/{bob_id}"), Some(&alice), Some(json!({ "role": "viewer" }))).await;
    let newer = team["version"].as_u64().unwrap();
    assert!(newer > version);
    assert_eq!(grant.check(&bob_device, &alice_device, now(), newer), Err(relay_proto::grant::Refused::Outdated));

    let (status, _) = server.call("DELETE", &format!("/v2/teams/{team_id}/servers/{server_id}"), Some(&bob), None).await;
    assert_eq!(status, 403);
    let (status, _) = server.call("DELETE", &format!("/v2/teams/{team_id}/servers/{server_id}"), Some(&alice), None).await;
    assert_eq!(status, 204);
    let (_, got) = server.call("POST", "/v2/grants", Some(&bob), Some(json!({ "team": team_id }))).await;
    assert_eq!(got["grants"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn nodes_pair_and_host_servers() {
    let dir = temp("nodes");
    let server = server(&dir).await;
    let (alice, _) = server.sign_up(21, "2100", "alice").await;
    let (bob, _) = server.sign_up(22, "2200", "bob").await;
    let (_, team) = server.call("POST", "/v2/teams", Some(&alice), Some(json!({ "name": "Crew" }))).await;
    let team_id = team["id"].as_str().unwrap().to_string();
    let (_, invite) = server
        .call("POST", &format!("/v2/teams/{team_id}/invites"), Some(&alice), Some(json!({ "role": "developer", "needs_approval": false })))
        .await;
    server.call("POST", &format!("/v2/invites/{}/accept", invite["code"].as_str().unwrap()), Some(&bob), None).await;

    let (status, made) = server.call("POST", "/v2/me/nodes", Some(&alice), None).await;
    assert_eq!(status, 200, "{made}");
    let code = made["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 10);
    let node_key = SigningKey::from_bytes(&[77; 32]);
    let public = hex(&node_key.verifying_key().to_bytes());
    let node_device = relay_proto::DeviceId::of(&node_key.verifying_key().to_bytes());
    let sign = |text: &str| hex(&node_key.sign(relay::accounts::node_pair_message(text).as_bytes()).to_bytes());
    let (status, _) = server
        .call(
            "POST",
            "/v2/nodes/pair",
            None,
            Some(json!({ "code": code, "public_key": public, "signature": sign("OTHER"), "name": "box" })),
        )
        .await;
    assert_eq!(status, 400);
    let (status, _) = server
        .call(
            "POST",
            "/v2/nodes/pair",
            None,
            Some(json!({ "code": "ZZZZZZZZZZ", "public_key": public, "signature": sign("ZZZZZZZZZZ"), "name": "box" })),
        )
        .await;
    assert_eq!(status, 400);
    let (status, paired) = server
        .call(
            "POST",
            "/v2/nodes/pair",
            None,
            Some(json!({ "code": code.to_lowercase(), "public_key": public, "signature": sign(&code), "name": "box" })),
        )
        .await;
    assert_eq!(status, 200, "{paired}");
    assert_eq!(paired["device"], node_device.text());
    let node = paired["token"].as_str().unwrap().to_string();
    let (status, _) = server
        .call("POST", "/v2/nodes/pair", None, Some(json!({ "code": code, "public_key": public, "signature": sign(&code), "name": "box" })))
        .await;
    assert_eq!(status, 400);
    let (_, devices) = server.call("GET", "/v2/me/devices", Some(&alice), None).await;
    assert!(devices["devices"].as_array().unwrap().iter().any(|one| one["id"] == node_device.text() && one["kind"] == "node"), "{devices}");

    let (status, _) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/servers"),
            Some(&alice),
            Some(json!({ "instance_id": "survival", "name": "Survival", "host": "not-a-node" })),
        )
        .await;
    assert_eq!(status, 403);
    let (status, team) = server
        .call(
            "POST",
            &format!("/v2/teams/{team_id}/servers"),
            Some(&alice),
            Some(json!({ "instance_id": "survival", "name": "Survival", "host": node_device.text() })),
        )
        .await;
    assert_eq!(status, 200, "{team}");
    let server_id = team["servers"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(team["servers"][0]["node"], true);
    assert_eq!(team["servers"][0]["host"], "alice");
    assert_eq!(team["servers"][0]["host_online"], false, "no address yet");

    let (status, _) = server.call("PUT", "/v2/me/addr", Some(&node), Some(json!({ "addr": { "id": "node-addr", "addrs": [] } }))).await;
    assert_eq!(status, 204);
    let (_, got) = server.call("POST", "/v2/grants", Some(&bob), Some(json!({ "team": team_id }))).await;
    let one = &got["grants"][0];
    assert_eq!(one["addr"]["id"], "node-addr", "{got}");
    let (_, keys) = server.call("GET", "/v2/keys", None, None).await;
    let key: [u8; 32] = (0..32)
        .map(|at| u8::from_str_radix(&keys["keys"][0]["public_key"].as_str().unwrap()[at * 2..at * 2 + 2], 16).unwrap())
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let grant = relay_proto::grant::open(one["grant"].as_str().unwrap(), &[(1, key)]).unwrap();
    assert_eq!(grant.host, node_device);
    assert_eq!(grant.servers, vec!["survival".to_string()]);
    let (status, _) = server
        .call("POST", &format!("/v2/teams/{team_id}/activity"), Some(&node), Some(json!({ "server": server_id, "kind": "server_started" })))
        .await;
    assert_eq!(status, 204);

    let access = |id: String, forwarded: bool| {
        let mut request = server.http.post(format!("{}/v2/relay-access", server.base)).header("X-Iroh-Endpoint-Id", id);
        if forwarded {
            request = request.header("X-Forwarded-For", "203.0.113.9");
        }
        async move {
            let answer = request.send().await.unwrap();
            (answer.status().as_u16(), answer.text().await.unwrap())
        }
    };
    assert_eq!(access(public.clone(), false).await, (200, "true".to_string()));
    assert_eq!(access(hex(&[5; 32]), false).await.0, 403);
    assert_eq!(access("not hex".into(), false).await.0, 403);
    assert_eq!(access(public.clone(), true).await.0, 404);

    let (status, _) = server.call("DELETE", &format!("/v2/me/devices/{}", node_device.text()), Some(&alice), None).await;
    assert_eq!(status, 204);
    assert_eq!(access(public.clone(), false).await.0, 403, "a removed node may not use the relay");
    let (_, got) = server.call("POST", "/v2/grants", Some(&bob), Some(json!({ "team": team_id }))).await;
    assert_eq!(got["grants"].as_array().unwrap().len(), 0);
    let (status, _) = server.call("PUT", "/v2/me/addr", Some(&node), Some(json!({ "addr": { "id": "x" } }))).await;
    assert_eq!(status, 401);
}

#[tokio::test]
async fn numbers_and_person_invites() {
    let dir = temp("numbers");
    let server = server(&dir).await;
    let (alice, _) = server.sign_up(1, "100", "alice").await;
    let (bob, bob_id) = server.sign_up(2, "200", "bob").await;
    let (carol, _) = server.sign_up(3, "300", "carol").await;

    let mut numbers = Vec::new();
    for token in [&alice, &bob, &carol] {
        let (_, me) = server.call("GET", "/v2/me", Some(token), None).await;
        let number = me["user"]["number"].as_u64().unwrap();
        assert!((10_000_000..100_000_000).contains(&number), "{number}");
        numbers.push(number);
    }
    numbers.dedup();
    assert_eq!(numbers.len(), 3);

    let (_, team) = server.call("POST", "/v2/teams", Some(&alice), Some(json!({ "name": "Build" }))).await;
    let team_id = team["id"].as_str().unwrap();
    let members_path = format!("/v2/teams/{team_id}/members");
    let invite = |who: Value| server.call("POST", &members_path, Some(&alice), Some(json!({ "who": who, "role": "developer" })));

    let (status, sent) = invite(json!("@bob")).await;
    assert_eq!(status, 200, "{sent}");
    assert_eq!(sent["user"]["id"], bob_id.as_str());
    let (status, _) = invite(json!(numbers[2].to_string())).await;
    assert_eq!(status, 200);
    let (status, bad) = invite(json!("nobody")).await;
    assert_eq!((status, bad["error"].as_str()), (404, Some("no_such_user")));

    let (_, mine) = server.call("GET", "/v2/me/invites", Some(&bob), None).await;
    assert_eq!(mine["invites"][0]["name"], "Build");
    assert_eq!(mine["invites"][0]["by"], "alice");
    let (_, answer) = server.call("POST", &format!("/v2/me/invites/{team_id}"), Some(&bob), Some(json!({ "accept": true }))).await;
    assert_eq!(answer["state"], "joined");
    let (_, answer) = server.call("POST", &format!("/v2/me/invites/{team_id}"), Some(&carol), Some(json!({ "accept": false }))).await;
    assert_eq!(answer["state"], "declined");
    let (_, full) = server.call("GET", &format!("/v2/teams/{team_id}"), Some(&alice), None).await;
    let members: Vec<&str> = full["members"].as_array().unwrap().iter().map(|one| one["handle"].as_str().unwrap()).collect();
    assert_eq!(members, ["alice", "bob"]);
    let (status, _) = server.call("POST", &format!("/v2/me/invites/{team_id}"), Some(&carol), Some(json!({ "accept": true }))).await;
    assert_eq!(status, 404);

    let (status, bad) = invite(json!("bob")).await;
    assert_eq!((status, bad["error"].as_str()), (409, Some("already_member")));
    let (status, _) = server.call("POST", &members_path, Some(&bob), Some(json!({ "who": "carol", "role": "viewer" }))).await;
    assert_eq!(status, 403);
}

#[tokio::test]
async fn crash_reports_are_checked_limited_and_stored() {
    let dir = temp("crash");
    let server = server(&dir).await;
    let report = json!({ "version": "2.0.0", "os": "windows", "kind": "panic", "message": "boom", "detail": "at main.rs:1" });
    let (status, answer) = server.call("POST", "/v2/crash", None, Some(report.clone())).await;
    assert_eq!(status, 200, "{answer}");
    assert!(answer["id"].as_i64().unwrap() > 0);

    let (status, answer) =
        server.call("POST", "/v2/crash", None, Some(json!({ "version": "2.0.0", "os": "windows", "kind": "other", "message": "x" }))).await;
    assert_eq!((status, answer["error"].as_str()), (400, Some("bad_crash")));
    let big = json!({ "version": "2.0.0", "os": "windows", "kind": "ui", "message": "m".repeat(1001) });
    let (status, answer) = server.call("POST", "/v2/crash", None, Some(big)).await;
    assert_eq!((status, answer["error"].as_str()), (400, Some("crash_too_big")));
    let huge = json!({ "version": "2.0.0", "os": "windows", "kind": "ui", "message": "m", "detail": "d".repeat(20_000) });
    let (status, _) = server.call("POST", "/v2/crash", None, Some(huge)).await;
    assert_eq!(status, 413);

    for _ in 0..2 {
        assert_eq!(server.call("POST", "/v2/crash", None, Some(report.clone())).await.0, 200);
    }
    let (status, answer) = server.call("POST", "/v2/crash", None, Some(report.clone())).await;
    assert_eq!((status, answer["error"].as_str()), (429, Some("slow_down")));

    let db = rusqlite::Connection::open(dir.0.join("accounts.db")).unwrap();
    let stored: i64 = db.query_row("SELECT COUNT(*) FROM crash_reports WHERE message = 'boom'", [], |row| row.get(0)).unwrap();
    assert_eq!(stored, 3);
}

#[tokio::test]
async fn app_connection_hello_updates_and_counts() {
    let dir = temp("app");
    let server = server(&dir).await;
    let url = format!("{}/v2/app", server.base.replace("http://", "ws://"));
    let install = "0123456789abcdef0123456789abcdef";

    let (socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let mut app = Live { socket };
    let hello = json!({ "type": "hello", "app": "1.0.2", "addon": 41, "fork": 0, "os": "windows-x86_64", "install": install });
    app.socket.send(Message::Text(hello.to_string().into())).await.unwrap();
    assert_eq!(app.next().await, json!({ "type": "updates", "addon": 0, "fork": 0 }));
    app.socket.send(Message::Text(json!({ "type": "ping" }).to_string().into())).await.unwrap();
    assert_eq!(app.next().await["type"], "pong");

    let (socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let mut quiet = Live { socket };
    let hello = json!({ "type": "hello", "app": "1.0.2", "addon": 41, "fork": 0, "os": "linux-x86_64", "install": null });
    quiet.socket.send(Message::Text(hello.to_string().into())).await.unwrap();
    assert_eq!(quiet.next().await["type"], "updates");

    let (socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let mut bad = Live { socket };
    let hello = json!({ "type": "hello", "app": "1.0.2", "os": "windows-x86_64", "install": "ABC" });
    bad.socket.send(Message::Text(hello.to_string().into())).await.unwrap();
    assert_eq!(bad.next().await, json!({ "type": "error", "code": "bad_hello" }));

    let stats = server._accounts.store.stats(now()).unwrap();
    assert_eq!((stats.today, stats.installs), (1, 1));
    assert_eq!(stats.by_os, vec![("windows-x86_64".to_string(), 1)]);

    let through_caddy =
        server.http.post(format!("{}/v2/admin/notify-updates", server.base)).header("x-forwarded-for", "203.0.113.9").send().await.unwrap();
    assert_eq!(through_caddy.status().as_u16(), 404);
    let local = server.http.post(format!("{}/v2/admin/notify-updates", server.base)).send().await.unwrap();
    assert_eq!(local.status().as_u16(), 204);
}

#[tokio::test]
async fn admin_page_needs_an_admin() {
    let dir = temp("admin");
    let id = {
        let first = server(&dir).await;
        let (_, id) = first.sign_up(31, "301", "boss").await;
        first.sign_up(32, "302", "someone").await;
        id
    };
    let server = server_with(&dir, vec![id]).await;
    let browser = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();

    let page = browser.get(format!("{}/admin", server.base)).send().await.unwrap();
    assert_eq!(page.status().as_u16(), 200);
    assert_eq!(page.headers()["x-frame-options"], "DENY");
    assert!(page.headers()["content-security-policy"].to_str().unwrap().contains("default-src 'none'"));
    assert!(page.text().await.unwrap().contains("/admin/login"));

    let other = browser.get(format!("{}/admin/login?subject=302", server.base)).send().await.unwrap();
    assert_eq!(other.status().as_u16(), 403);
    assert!(other.headers().get("set-cookie").is_none());

    let login = browser.get(format!("{}/admin/login?subject=301", server.base)).send().await.unwrap();
    assert_eq!(login.status().as_u16(), 303);
    let cookie = login.headers()["set-cookie"].to_str().unwrap().to_string();
    for part in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/admin", "Max-Age=43200"] {
        assert!(cookie.contains(part), "{cookie}");
    }
    let pair = cookie.split(';').next().unwrap().to_string();
    let page = browser.get(format!("{}/admin", server.base)).header("cookie", &pair).send().await.unwrap();
    assert_eq!(page.status().as_u16(), 200);
    assert_eq!(page.headers()["cache-control"], "no-store");
    let text = page.text().await.unwrap();
    assert!(text.contains("Usage") && text.contains("@boss") && text.contains("Signed-in devices"), "{text}");
    assert!(text.contains("Names and relay") && text.contains("Relay traffic today") && text.contains("Off"), "{text}");

    let out = browser.post(format!("{}/admin/logout", server.base)).header("cookie", &pair).send().await.unwrap();
    assert_eq!(out.status().as_u16(), 303);
    let page = browser.get(format!("{}/admin", server.base)).header("cookie", &pair).send().await.unwrap();
    assert!(page.text().await.unwrap().contains("/admin/login"));
}

#[derive(Default)]
struct FakeDns(std::sync::Mutex<Vec<String>>, std::sync::atomic::AtomicBool);

impl relay::accounts::cloudflare::Dns for FakeDns {
    fn point<'a>(&'a self, name: &'a str, ip: std::net::IpAddr, port: u16) -> relay::accounts::cloudflare::DnsFuture<'a> {
        self.0.lock().unwrap().push(format!("point {name} {ip} {port}"));
        let fail = self.1.load(std::sync::atomic::Ordering::SeqCst);
        Box::pin(async move { if fail { Err("down".into()) } else { Ok(()) } })
    }

    fn clear<'a>(&'a self, name: &'a str) -> relay::accounts::cloudflare::DnsFuture<'a> {
        self.0.lock().unwrap().push(format!("clear {name}"));
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn names_claim_point_and_limit() {
    let dir = temp("names");
    let dns = std::sync::Arc::new(FakeDns::default());
    let server = server_full(&dir, vec![], Some(dns.clone())).await;
    let (token, _) = server.sign_up(41, "4100", "namer").await;
    let (other, _) = server.sign_up(42, "4200", "rival").await;
    let calls = || dns.0.lock().unwrap().clone();

    let (status, _) = server.call("PUT", "/v2/me/names/demo", None, Some(json!({ "serverId": "s1", "mode": "relay" }))).await;
    assert_eq!(status, 401);

    let (status, body) = server
        .call("PUT", "/v2/me/names/Demo", Some(&token), Some(json!({ "serverId": "s1", "mode": "direct", "port": 25570, "ip": "8.8.8.8" })))
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["address"], "demo.mnlab.cc");
    assert_eq!(body["target"], "8.8.8.8:25570");
    assert_eq!(calls(), vec!["point demo 8.8.8.8 25570"]);

    let (status, _) = server
        .call("PUT", "/v2/me/names/demo", Some(&token), Some(json!({ "serverId": "s1", "mode": "direct", "port": 25570, "ip": "8.8.8.8" })))
        .await;
    assert_eq!(status, 200);
    assert_eq!(calls().len(), 1, "same address, no dns call");

    let (status, _) = server.call("PUT", "/v2/me/names/demo", Some(&token), Some(json!({ "serverId": "s1", "mode": "relay" }))).await;
    assert_eq!(status, 200);
    assert_eq!(calls().last().unwrap(), "clear demo");

    let (status, body) = server.call("PUT", "/v2/me/names/demo", Some(&other), Some(json!({ "serverId": "x", "mode": "relay" }))).await;
    assert_eq!((status, body["error"].as_str()), (409, Some("taken")));

    for name in ["two", "three"] {
        let (status, _) =
            server.call("PUT", &format!("/v2/me/names/{name}"), Some(&token), Some(json!({ "serverId": "s1", "mode": "relay" }))).await;
        assert_eq!(status, 200);
    }
    let (status, body) = server.call("PUT", "/v2/me/names/four", Some(&token), Some(json!({ "serverId": "s1", "mode": "relay" }))).await;
    assert_eq!((status, body["error"].as_str(), body["most"].as_i64()), (409, Some("limit"), Some(3)));

    let (_, list) = server.call("GET", "/v2/me/names", Some(&token), None).await;
    assert_eq!(list["names"].as_array().unwrap().len(), 3);

    let (_, check) = server.call("GET", "/v2/names/www", None, None).await;
    assert_eq!((check["free"].as_bool(), check["reason"].as_str()), (Some(false), Some("reserved_name")));
    let (_, check) = server.call("GET", "/v2/names/demo", None, None).await;
    assert_eq!(check["reason"], "taken");
    let (_, check) = server.call("GET", "/v2/names/freebie", None, None).await;
    assert_eq!(check["free"], true);

    dns.1.store(true, std::sync::atomic::Ordering::SeqCst);
    let (status, body) =
        server.call("PUT", "/v2/me/names/fresh", Some(&other), Some(json!({ "serverId": "x", "mode": "direct", "ip": "8.8.4.4" }))).await;
    assert_eq!((status, body["error"].as_str()), (502, Some("dns_failed")));
    let (_, check) = server.call("GET", "/v2/names/fresh", None, None).await;
    assert_eq!(check["free"], true, "a failed first claim is rolled back");
    dns.1.store(false, std::sync::atomic::Ordering::SeqCst);

    let (status, _) = server.call("DELETE", "/v2/me/names/demo", Some(&token), None).await;
    assert_eq!(status, 204);
    let (_, check) = server.call("GET", "/v2/names/demo", None, None).await;
    assert_eq!(check["reason"], "held");
    let (status, _) = server.call("DELETE", "/v2/me/names/demo", Some(&token), None).await;
    assert_eq!(status, 404);
}

fn handshake(host: &str, next: i32) -> Vec<u8> {
    let mut body = Vec::new();
    relay::proxy::mc::put_varint(&mut body, 0);
    relay::proxy::mc::put_varint(&mut body, 769);
    relay::proxy::mc::put_varint(&mut body, host.len() as i32);
    body.extend_from_slice(host.as_bytes());
    body.extend_from_slice(&25565u16.to_be_bytes());
    relay::proxy::mc::put_varint(&mut body, next);
    let mut out = Vec::new();
    relay::proxy::mc::put_varint(&mut out, body.len() as i32);
    out.extend_from_slice(&body);
    out
}

async fn read_text(stream: &mut tokio::net::TcpStream) -> String {
    use tokio::io::AsyncReadExt;
    let mut all = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(3), stream.read_to_end(&mut all)).await;
    String::from_utf8_lossy(&all).to_string()
}

#[tokio::test]
async fn proxy_routes_names_to_the_app() {
    use iroh::endpoint::presets;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let dir = temp("proxy");
    let dns = std::sync::Arc::new(FakeDns::default());
    let server = server_full(&dir, vec![], Some(dns)).await;
    let (token, _) = server.sign_up(51, "5100", "hoster").await;
    let (status, _) = server.call("PUT", "/v2/me/names/demo", Some(&token), Some(json!({ "serverId": "srv1", "mode": "relay" }))).await;
    assert_eq!(status, 200);
    let limits = relay::proxy::Limits { per_name: 1, ..Default::default() };
    let live = std::sync::Arc::new(relay::proxy::Live::default());
    let spare = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let ports = relay::accounts::names::Ports { low: spare, high: spare };
    assert_eq!(server._accounts.store.give_port("demo", ports).unwrap(), Some(spare));
    let proxy = relay::proxy::start(relay::proxy::Config {
        tcp: "127.0.0.1:0".parse().unwrap(),
        udp: "127.0.0.1:0".parse().unwrap(),
        data: dir.0.clone(),
        store: server._accounts.store.clone(),
        limits,
        live: live.clone(),
        ports: Some(ports),
    })
    .await
    .unwrap();

    let mut cold = tokio::net::TcpStream::connect(proxy.tcp).await.unwrap();
    cold.write_all(&handshake("demo.mnlab.cc", 2)).await.unwrap();
    assert!(read_text(&mut cold).await.contains("offline"));

    let app = iroh::Endpoint::builder(presets::N0).relay_mode(iroh::RelayMode::Disabled).clear_address_lookup().bind().await.unwrap();
    let link = app.connect(proxy.endpoint.addr(), relay::proxy::ALPN_PROXY).await.unwrap();
    let (mut control, mut answers) = link.open_bi().await.unwrap();
    control.write_all(format!("{}\n", json!({ "token": token })).as_bytes()).await.unwrap();
    let mut first = vec![0u8; 256];
    let size = answers.read(&mut first).await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&first[..size]).contains("\"ok\":true"));

    let serving = link.clone();
    let echo = tokio::spawn(async move {
        while let Ok((mut send, mut recv)) = serving.accept_bi().await {
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 4096];
                while let Ok(Some(size)) = recv.read(&mut buffer).await {
                    if size == 0 || send.write_all(&buffer[..size]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });

    let mut player = tokio::net::TcpStream::connect(proxy.tcp).await.unwrap();
    let shake = handshake("Demo.mnlab.cc.", 2);
    player.write_all(&shake).await.unwrap();
    player.write_all(b"hello-from-player").await.unwrap();
    let mut header = Vec::new();
    loop {
        let byte = player.read_u8().await.unwrap();
        if byte == b'\n' {
            break;
        }
        header.push(byte);
    }
    let header: serde_json::Value = serde_json::from_slice(&header).unwrap();
    assert_eq!((header["name"].as_str(), header["serverId"].as_str()), (Some("demo"), Some("srv1")));
    assert_eq!(header["ip"].as_str(), Some("127.0.0.1"));
    let mut back = vec![0u8; shake.len() + 17];
    player.read_exact(&mut back).await.unwrap();
    assert_eq!(&back[..shake.len()], &shake[..]);
    assert_eq!(&back[shake.len()..], b"hello-from-player");

    let mut by_port = tokio::net::TcpStream::connect(("127.0.0.1", spare)).await.unwrap();
    by_port.write_all(&handshake("play.example.com", 1)).await.unwrap();
    let mut header = Vec::new();
    loop {
        let byte = by_port.read_u8().await.unwrap();
        if byte == b'\n' {
            break;
        }
        header.push(byte);
    }
    let header: serde_json::Value = serde_json::from_slice(&header).unwrap();
    assert_eq!(header["name"].as_str(), Some("demo"));
    drop(by_port);

    let mut second = tokio::net::TcpStream::connect(proxy.tcp).await.unwrap();
    second.write_all(&handshake("demo.mnlab.cc", 2)).await.unwrap();
    assert!(read_text(&mut second).await.contains("full"));
    assert_eq!(live.apps.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(live.players.load(std::sync::atomic::Ordering::SeqCst), 1);

    let mut stranger = tokio::net::TcpStream::connect(proxy.tcp).await.unwrap();
    stranger.write_all(&handshake("nobody.mnlab.cc", 2)).await.unwrap();
    assert!(read_text(&mut stranger).await.contains("No server uses this address"));

    echo.abort();
    proxy.stop();
}

#[tokio::test]
async fn staff_tools() {
    let dir = temp("staff");
    let (boss, boss_id, other, other_id) = {
        let first = server(&dir).await;
        let (boss, boss_id) = first.sign_up(41, "401", "chief").await;
        let (other, other_id) = first.sign_up(42, "402", "member").await;
        (boss, boss_id, other, other_id)
    };
    let server = server_with(&dir, vec![boss_id.clone()]).await;

    let (_, me) = server.call("GET", "/v2/me", Some(&boss), None).await;
    assert_eq!(me["user"]["staff"], true);
    let (_, me) = server.call("GET", "/v2/me", Some(&other), None).await;
    assert_eq!(me["user"]["staff"], false);
    let (status, _) = server.call("GET", "/v2/staff/overview", Some(&other), None).await;
    assert_eq!(status, 403);
    let (status, _) = server.call("GET", "/v2/staff/overview", None, None).await;
    assert_eq!(status, 401);

    let (status, overview) = server.call("GET", "/v2/staff/overview", Some(&boss), None).await;
    assert_eq!(status, 200, "{overview}");
    assert_eq!(overview["accounts"], 2);
    assert!(overview["by_os"].is_array() && overview["proxy"].is_null());

    let (_, found) = server.call("GET", "/v2/staff/users?q=mem", Some(&boss), None).await;
    assert_eq!(found["users"].as_array().unwrap().len(), 1);
    assert_eq!(found["users"][0]["handle"], "member");
    let (_, all) = server.call("GET", "/v2/staff/users", Some(&boss), None).await;
    assert_eq!(all["users"].as_array().unwrap().len(), 2);

    let path = format!("/v2/staff/users/{other_id}/limits");
    let (status, _) = server.call("PUT", &path, Some(&boss), Some(json!({ "rate": 0 }))).await;
    assert_eq!(status, 400);
    let (status, set) = server.call("PUT", &path, Some(&boss), Some(json!({ "rate": 4194304, "per_name": 30 }))).await;
    assert_eq!(status, 200, "{set}");
    let (_, detail) = server.call("GET", &format!("/v2/staff/users/{other_id}"), Some(&boss), None).await;
    assert_eq!(detail["limits"]["rate"], 4194304);
    assert_eq!(detail["limits"]["daily"], Value::Null);
    assert_eq!(detail["devices"].as_array().unwrap().len(), 1);

    let (status, _) =
        server.call("PUT", &format!("/v2/staff/users/{boss_id}/disabled"), Some(&boss), Some(json!({ "disabled": true }))).await;
    assert_eq!(status, 400);
    let (status, _) =
        server.call("PUT", &format!("/v2/staff/users/{other_id}/disabled"), Some(&boss), Some(json!({ "disabled": true }))).await;
    assert_eq!(status, 204);
    let (status, _) = server.call("GET", "/v2/me", Some(&other), None).await;
    assert_eq!(status, 401);
    let (_, found) = server.call("GET", "/v2/staff/users?q=member", Some(&boss), None).await;
    assert_eq!(found["users"][0]["disabled"], true);

    let calm = json!({ "maintenance": true, "message": "Back soon", "relay_paused": false, "min_app": "", "notice": "" });
    let (status, _) = server.call("PUT", "/v2/staff/service", Some(&boss), Some(calm)).await;
    assert_eq!(status, 200);
    let (status, body) = server.call("POST", "/v2/teams", Some(&boss), Some(json!({ "name": "Crew" }))).await;
    assert_eq!(status, 503);
    assert_eq!(body["message"], "Back soon");
    let (status, _) = server.call("GET", "/v2/me", Some(&boss), None).await;
    assert_eq!(status, 200);

    let strict = json!({ "maintenance": false, "message": "", "relay_paused": false, "min_app": "2.0.0", "notice": "Update please" });
    let (status, _) = server.call("PUT", "/v2/staff/service", Some(&boss), Some(strict)).await;
    assert_eq!(status, 200);
    let old = server
        .http
        .post(format!("{}/v2/teams", server.base))
        .bearer_auth(&boss)
        .header("x-monolab-app", "1.9.0")
        .json(&json!({ "name": "Crew" }))
        .send()
        .await
        .unwrap();
    assert_eq!(old.status().as_u16(), 426);
    let new = server
        .http
        .post(format!("{}/v2/teams", server.base))
        .bearer_auth(&boss)
        .header("x-monolab-app", "2.0.0")
        .json(&json!({ "name": "Crew" }))
        .send()
        .await
        .unwrap();
    assert_eq!(new.status().as_u16(), 200);
    let (status, _) = server.call("PUT", "/v2/staff/service", Some(&boss), Some(json!({ "min_app": "soon" }))).await;
    assert_eq!(status, 400);

    let (_, log) = server.call("GET", "/v2/staff/log", Some(&boss), None).await;
    let actions: Vec<&str> = log["items"].as_array().unwrap().iter().map(|one| one["action"].as_str().unwrap()).collect();
    assert_eq!(actions, vec!["service", "service", "disable", "limits"]);
    assert_eq!(log["items"][0]["actor"], "chief");

    drop(server);
    let again = server_with(&dir, vec![boss_id]).await;
    let (_, service) = again.call("GET", "/v2/staff/service", Some(&boss), None).await;
    assert_eq!(service["service"]["notice"], "Update please");
}
