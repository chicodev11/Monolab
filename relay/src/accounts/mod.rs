mod admin;
pub mod app;
pub mod bot;
mod http;
pub use http::node_pair_message;
pub mod cloudflare;
mod live;
mod mirror;
pub mod names;
pub mod oauth;
mod pages;
pub mod staff;
pub mod store;
pub mod util;

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ed25519_dalek::SigningKey;
use serde_json::json;
use tokio::task::JoinHandle;

use store::Store;
use util::{Limiter, Role};

pub struct Config {
    pub listen: SocketAddr,
    pub data: PathBuf,
    pub public_url: String,
    pub discord: Option<oauth::Discord>,
    pub fake_sign_in: bool,
    pub updates_url: Option<String>,
    pub updates_dir: Option<PathBuf>,
    pub admins: Vec<String>,
    pub dns: Option<Arc<dyn cloudflare::Dns>>,
    pub proxy: Option<Arc<crate::proxy::Live>>,
    pub relay_ports: Option<names::Ports>,
    pub relay_ip: String,
    pub bot: Option<bot::Setup>,
}

pub struct Accounts {
    pub addr: SocketAddr,
    pub store: Arc<Store>,
    tasks: Vec<JoinHandle<()>>,
}

impl Accounts {
    pub fn stop(self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

pub const GRANT_KID: u8 = 1;
const GRANT_KEY_FILE: &str = "grant-key.bin";

pub fn load_or_create_grant_key(data: &std::path::Path) -> io::Result<SigningKey> {
    let path = data.join(GRANT_KEY_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => {
            let secret: [u8; 32] = bytes.try_into().map_err(|_| io::Error::other(format!("{} is damaged", path.display())))?;
            Ok(SigningKey::from_bytes(&secret))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std::fs::create_dir_all(data)?;
            let secret = util::random::<32>();
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write;
            options.open(&path)?.write_all(&secret)?;
            Ok(SigningKey::from_bytes(&secret))
        }
        Err(error) => Err(error),
    }
}

const LOGIN_SECS: u64 = 10 * 60;
const SIGNUP_SECS: u64 = 30 * 60;

#[derive(Clone)]
enum LoginResult {
    SignedIn { token: String, user: store::User },
    NeedsHandle { ticket: String, suggested: String },
    Failed(&'static str),
}

struct Login {
    device: String,
    provider: &'static str,
    poll_hash: Vec<u8>,
    state: String,
    verifier: String,
    created: u64,
    result: Option<LoginResult>,
    port: u16,
    proof: String,
    identity: Option<oauth::Identity>,
}

struct Signup {
    device: String,
    provider: &'static str,
    subject: String,
    avatar: Option<String>,
    created: u64,
}

pub(crate) struct Shared {
    store: Arc<Store>,
    public_url: String,
    discord: Option<oauth::Discord>,
    fake_sign_in: bool,
    http: reqwest::Client,
    logins: Mutex<HashMap<String, Login>>,
    signups: Mutex<HashMap<Vec<u8>, Signup>>,
    hub: live::Hub,
    limits: Limiter,
    grant_key: SigningKey,
    addrs: Mutex<HashMap<String, (String, u64)>>,
    node_codes: Mutex<HashMap<Vec<u8>, (String, u64)>>,
    apps: app::AppHub,
    updates_now: tokio::sync::Notify,
    admins: Vec<String>,
    web_logins: Mutex<HashMap<String, (String, u64)>>,
    dns: Option<Arc<dyn cloudflare::Dns>>,
    proxy: Option<Arc<crate::proxy::Live>>,
    relay_ports: Option<names::Ports>,
    relay_ip: String,
    service: Mutex<staff::Service>,
    bot: Option<Arc<bot::Bot>>,
}

pub async fn start(config: Config) -> io::Result<Accounts> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    std::fs::create_dir_all(&config.data)?;
    let store = Arc::new(Store::open(&config.data.join("accounts.db")).map_err(io::Error::other)?);
    let grant_key = load_or_create_grant_key(&config.data)?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(io::Error::other)?;
    let shared = Arc::new(Shared {
        store: store.clone(),
        public_url: config.public_url.trim_end_matches('/').to_string(),
        discord: config.discord,
        fake_sign_in: config.fake_sign_in,
        http,
        logins: Mutex::new(HashMap::new()),
        signups: Mutex::new(HashMap::new()),
        hub: live::Hub::default(),
        limits: Limiter::default(),
        grant_key,
        addrs: Mutex::new(HashMap::new()),
        node_codes: Mutex::new(HashMap::new()),
        apps: app::AppHub::default(),
        updates_now: tokio::sync::Notify::new(),
        admins: config.admins.iter().map(|one| one.trim().to_string()).filter(|one| !one.is_empty()).collect(),
        web_logins: Mutex::new(HashMap::new()),
        dns: config.dns,
        proxy: config.proxy,
        relay_ports: config.relay_ports,
        relay_ip: config.relay_ip,
        service: Mutex::new(staff::Service::default()),
        bot: config.bot.map(|one| Arc::new(bot::Bot::new(one))),
    });
    staff::load(&shared);
    let listener = tokio::net::TcpListener::bind(config.listen).await?;
    let addr = listener.local_addr()?;
    let app = http::router(shared.clone());
    let mut tasks = vec![tokio::spawn(async move {
        let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await;
    })];
    if let Some(url) = config.updates_url {
        tasks.push(tokio::spawn(app::watch_updates(shared.clone(), url, config.updates_dir.clone())));
    }
    if let Some(bot) = shared.bot.clone() {
        tasks.push(tokio::spawn(bot::run(shared.clone(), bot)));
    }
    let pruner = shared.clone();
    tasks.push(tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_secs(util::DAY));
        loop {
            every.tick().await;
            if let Err(error) = pruner.store.prune_usage(util::now()) {
                eprintln!("[accounts] pruning usage counts: {error}");
            }
        }
    }));
    Ok(Accounts { addr, store, tasks })
}

impl Shared {
    fn is_admin(&self, user: &store::User) -> bool {
        self.admins.iter().any(|one| *one == user.id || one.parse::<u64>().is_ok_and(|number| number == user.number && number != 0))
    }

    fn redirect_url(&self, provider: &str) -> String {
        format!("{}/auth/callback/{provider}", self.public_url)
    }

    fn invite_url(&self, code: &str) -> String {
        format!("{}/invite/{code}", self.public_url)
    }

    fn sweep(&self, now: u64) {
        self.logins.lock().expect("logins poisoned").retain(|_, login| now < login.created + LOGIN_SECS);
        self.signups.lock().expect("signups poisoned").retain(|_, signup| now < signup.created + SIGNUP_SECS);
        self.web_logins.lock().expect("web logins poisoned").retain(|_, (_, created)| now < *created + LOGIN_SECS);
    }

    fn identified(&self, login_id: &str, identity: oauth::Identity, now: u64) -> LoginResult {
        let Some((device, provider)) =
            self.logins.lock().expect("logins poisoned").get(login_id).map(|one| (one.device.clone(), one.provider))
        else {
            return LoginResult::Failed("expired");
        };
        let result = match self.store.user_by_identity(provider, &identity.subject) {
            Err(_) => LoginResult::Failed("server"),
            Ok(Some((_, true))) => LoginResult::Failed("disabled"),
            Ok(Some((user, false))) => {
                let _ = self.store.set_avatar(&user.id, identity.avatar.as_deref());
                match self.new_session(&user.id, &device, now) {
                    Ok(Some(token)) => LoginResult::SignedIn { token, user: store::User { avatar: identity.avatar, ..user } },
                    Ok(None) => LoginResult::Failed("too_many_devices"),
                    Err(_) => LoginResult::Failed("server"),
                }
            }
            Ok(None) => {
                let ticket = util::new_secret();
                self.signups.lock().expect("signups poisoned").insert(
                    util::sha256(&ticket),
                    Signup { device, provider, subject: identity.subject, avatar: identity.avatar, created: now },
                );
                LoginResult::NeedsHandle { ticket, suggested: util::suggest_handle(&identity.name) }
            }
        };
        if let Some(login) = self.logins.lock().expect("logins poisoned").get_mut(login_id) {
            login.result = Some(result.clone());
        }
        result
    }

    fn new_session(&self, user: &str, device: &str, now: u64) -> rusqlite::Result<Option<String>> {
        let token = util::new_secret();
        Ok(self.store.open_session(&util::sha256(&token), user, device, now)?.then_some(token))
    }

    fn team_changed(&self, team: &str, also: &[String]) {
        let Ok(version) = self.store.bump(team) else { return };
        let mut people: Vec<String> = self.store.members(team).unwrap_or_default().into_iter().map(|one| one.user.id).collect();
        people.extend(also.iter().cloned());
        self.hub.send(&people, &json!({ "type": "team_changed", "team": team, "version": version }));
    }

    fn notice(&self, people: &[String], kind: &str, data: serde_json::Value) {
        self.hub.send(people, &json!({ "type": "notice", "kind": kind, "data": data }));
    }

    fn record(&self, team: &str, actor: Option<&str>, kind: &str, data: serde_json::Value, now: u64) {
        self.record_for(team, None, actor, kind, data, now);
    }

    fn record_for(&self, team: &str, server: Option<&str>, actor: Option<&str>, kind: &str, data: serde_json::Value, now: u64) {
        let Ok(item) = self.store.record_for(team, server, actor, kind, &data, now) else { return };
        let people: Vec<String> = self.store.members(team).unwrap_or_default().into_iter().map(|one| one.user.id).collect();
        self.hub.send(&people, &json!({ "type": "activity", "team": team, "item": http::activity_json(self, &item) }));
    }

    fn managers(&self, team: &str) -> Vec<String> {
        self.store.members(team).unwrap_or_default().into_iter().filter(|one| one.role.manages()).map(|one| one.user.id).collect()
    }
}

pub fn may_set_role(actor: Role, current: Role, new: Role, same_person: bool) -> Result<(), &'static str> {
    if !actor.manages() {
        return Err("forbidden");
    }
    if same_person {
        return Err("self");
    }
    if current == Role::Owner {
        return Err("owner");
    }
    if new == Role::Owner {
        return Err("use_transfer");
    }
    if actor == Role::Admin && current == Role::Admin {
        return Err("peer");
    }
    if new > actor {
        return Err("above_you");
    }
    Ok(())
}

pub fn may_remove(actor: Role, target: Role) -> Result<(), &'static str> {
    if !actor.manages() {
        return Err("forbidden");
    }
    if target == Role::Owner {
        return Err("owner");
    }
    if actor == Role::Admin && target == Role::Admin {
        return Err("peer");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use Role::*;

    #[test]
    fn role_rules() {
        assert_eq!(may_set_role(Owner, Developer, Admin, false), Ok(()));
        assert_eq!(may_set_role(Owner, Admin, Viewer, false), Ok(()));
        assert_eq!(may_set_role(Admin, Developer, Admin, false), Ok(()));
        assert_eq!(may_set_role(Admin, Admin, Viewer, false), Err("peer"));
        assert_eq!(may_set_role(Admin, Owner, Viewer, false), Err("owner"));
        assert_eq!(may_set_role(Owner, Admin, Owner, false), Err("use_transfer"));
        assert_eq!(may_set_role(Developer, Viewer, Developer, false), Err("forbidden"));
        assert_eq!(may_set_role(Admin, Viewer, Viewer, true), Err("self"));
        assert_eq!(may_remove(Owner, Admin), Ok(()));
        assert_eq!(may_remove(Admin, Admin), Err("peer"));
        assert_eq!(may_remove(Admin, Owner), Err("owner"));
        assert_eq!(may_remove(Viewer, Viewer), Err("forbidden"));
    }
}
