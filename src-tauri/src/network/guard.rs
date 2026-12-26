use crate::*;
use std::net::IpAddr;

const PER_ADDRESS: u64 = 30;
const FLOOD: u64 = 60;
const FLOOD_SOURCES: u64 = 15;
const CROWD: usize = 4;
const BOTS: usize = 8;
const BOT_SECS: u64 = 30;
const AGAIN_SECS: u64 = 600;
const FAR_EVERY: Duration = Duration::from_secs(30);
const FAR_WAIT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetPlayer {
    pub name: String,
    pub ip: String,
    pub ping: i64,
    pub r#in: u64,
    pub out: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetJoin {
    pub name: String,
    pub ip: String,
    pub fresh: bool,
    pub ago: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetVisit {
    pub ip: String,
    pub opened: u64,
    pub blocked: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetVisits {
    pub sources: u64,
    pub top: Vec<NetVisit>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetState {
    pub at: u64,
    pub r#in: u64,
    pub out: u64,
    pub opened: u64,
    pub players: Vec<NetPlayer>,
    pub joins: Vec<NetJoin>,
    pub visits: NetVisits,
    pub banned: Vec<String>,
    pub history: Vec<(u64, u64)>,
}

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetTrouble {
    pub kind: String,
    pub ip: String,
    pub count: u64,
    pub sources: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetSpeed {
    pub r#in: u64,
    pub out: u64,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetView {
    pub state: NetState,
    pub troubles: Vec<NetTrouble>,
    pub computer: Option<NetSpeed>,
}

pub fn from_text(text: &str) -> Option<NetState> {
    let state: NetState = serde_json::from_str(text).ok()?;
    (state.at > 0 && !server::events::stale(state.at, server::events::LIVE_STALE_MS)).then_some(state)
}

fn shared(ip: &str) -> bool {
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V4(one)) => one.is_loopback() || one.is_private() || one.is_link_local() || one.is_unspecified(),
        Ok(IpAddr::V6(one)) => {
            one.is_loopback() || one.is_unspecified() || one.segments()[0] & 0xfe00 == 0xfc00 || one.segments()[0] & 0xffc0 == 0xfe80
        }
        Err(_) => true,
    }
}

pub fn troubles(state: &NetState) -> Vec<NetTrouble> {
    let mut found = Vec::new();
    let mut inside = 0;
    for one in &state.visits.top {
        if shared(&one.ip) {
            inside += one.opened;
        } else if one.opened > PER_ADDRESS && !one.blocked {
            found.push(NetTrouble { kind: "address".into(), ip: one.ip.clone(), count: one.opened, sources: 1 });
        }
    }
    if state.opened > FLOOD && (state.visits.sources >= FLOOD_SOURCES || inside > FLOOD) {
        found.push(NetTrouble { kind: "flood".into(), ip: String::new(), count: state.opened, sources: state.visits.sources });
    }
    let mut crowds: HashMap<&str, HashSet<&str>> = HashMap::new();
    for one in state.joins.iter().filter(|one| one.fresh && !shared(&one.ip)) {
        crowds.entry(&one.ip).or_default().insert(&one.name);
    }
    let mut crowds: Vec<_> = crowds.into_iter().filter(|(_, names)| names.len() >= CROWD).collect();
    crowds.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then(a.0.cmp(b.0)));
    for (ip, names) in crowds {
        if state.visits.top.iter().any(|one| one.ip == ip && one.blocked) {
            continue;
        }
        found.push(NetTrouble { kind: "crowd".into(), ip: ip.into(), count: names.len() as u64, sources: 1 });
    }
    let fresh: HashSet<&str> = state.joins.iter().filter(|one| one.fresh && one.ago <= BOT_SECS).map(|one| one.name.as_str()).collect();
    if fresh.len() >= BOTS {
        found.push(NetTrouble { kind: "bots".into(), ip: String::new(), count: fresh.len() as u64, sources: 0 });
    }
    found
}

fn message(trouble: &NetTrouble) -> String {
    match trouble.kind.as_str() {
        "address" | "flood" if trouble.sources == 1 => format!("One address opened {} connections in a minute.", trouble.count),
        "crowd" => format!("{} new players joined from one address in a minute.", trouble.count),
        "bots" => format!("{} new players joined within 30 seconds.", trouble.count),
        _ => format!("{} connections came from {} addresses in a minute.", trouble.count, trouble.sources),
    }
}

fn computer_speed() -> Option<NetSpeed> {
    static KEPT: Mutex<Option<(sysinfo::Networks, Instant, Option<NetSpeed>)>> = Mutex::new(None);
    let mut kept = KEPT.locked();
    let Some((networks, at, last)) = kept.as_mut() else {
        *kept = Some((sysinfo::Networks::new_with_refreshed_list(), Instant::now(), None));
        return None;
    };
    let took = at.elapsed().as_secs_f64();
    if took < 0.8 {
        return *last;
    }
    networks.refresh(true);
    *at = Instant::now();
    let speed = |bytes: u64| (bytes as f64 / took) as u64;
    *last = networks
        .iter()
        .filter(|(name, _)| !name.to_lowercase().contains("loopback") && name.as_str() != "lo")
        .map(|(_, one)| NetSpeed { r#in: speed(one.received()), out: speed(one.transmitted()) })
        .max_by_key(|one| one.r#in + one.out);
    if took > 30.0 {
        *last = None;
    }
    *last
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) async fn read_net(app: AppHandle, id: String) -> Result<Option<NetView>, String> {
    let instance = instance_by_id(&app, &id)?;
    let far = is_far(&instance);
    let text = if far {
        far_read(&app, &instance, &format!("{}/net.json", remote_addon_data_dir(&instance))).await.ok()
    } else {
        fs::read_to_string(server::events::event_folder(Path::new(&instance.path)).join("net.json")).ok()
    };
    Ok(text.and_then(|text| from_text(&text)).map(|state| NetView {
        troubles: troubles(&state),
        computer: if far { None } else { computer_speed() },
        state,
    }))
}

#[derive(Default)]
struct Told(HashMap<(String, String), u64>);

impl Told {
    fn next(&mut self, id: &str, state: &NetState, now: u64) -> Option<NetTrouble> {
        self.0.retain(|_, at| now.saturating_sub(*at) < AGAIN_SECS);
        let first = troubles(state).into_iter().find(|one| !self.0.contains_key(&(id.to_string(), one.kind.clone())))?;
        self.0.insert((id.to_string(), first.kind.clone()), now);
        Some(first)
    }
}

pub(crate) fn start_net_watcher(app: AppHandle) {
    let far = app.clone();
    tauri::async_runtime::spawn(async move { watch_far(far).await });
    thread::spawn(move || {
        let mut told = Told::default();
        loop {
            thread::sleep(Duration::from_secs(10));
            let running: Vec<String> = app.state::<AppState>().processes.locked().keys().cloned().collect();
            for id in running {
                let Ok(instance) = instance_by_id(&app, &id) else { continue };
                let path = server::events::event_folder(Path::new(&instance.path)).join("net.json");
                let Some(state) = fs::read_to_string(path).ok().and_then(|text| from_text(&text)) else { continue };
                if let Some(first) = told.next(&id, &state, unix_now()) {
                    let _ = announce(&app, &id, "Alert", &message(&first));
                }
            }
        }
    });
}

async fn watch_far(app: AppHandle) {
    let mut told = Told::default();
    let mut silent: HashMap<String, u64> = HashMap::new();
    loop {
        tokio::time::sleep(FAR_EVERY).await;
        let running: Vec<String> = app.state::<AppState>().remote_running.locked().keys().cloned().collect();
        silent.retain(|id, at| running.contains(id) && unix_now().saturating_sub(*at) < AGAIN_SECS);
        for id in running {
            if silent.contains_key(&id) {
                continue;
            }
            let Ok(instance) = instance_by_id(&app, &id) else { continue };
            if app.state::<AppState>().remote_unreachable.locked().contains(&instance.remote_host) {
                continue;
            }
            let file = format!("{}/net.json", remote_addon_data_dir(&instance));
            let read = far_read(&app, &instance, &file);
            let Ok(Ok(text)) = tokio::time::timeout(FAR_WAIT, read).await else {
                silent.insert(id, unix_now());
                continue;
            };
            let Some(state) = from_text(&text) else { continue };
            if let Some(first) = told.next(&id, &state, unix_now()) {
                let _ = announce(&app, &id, "Alert", &message(&first));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visit(ip: &str, opened: u64) -> NetVisit {
        NetVisit { ip: ip.into(), opened, blocked: false }
    }

    fn join(name: String, ip: &str, fresh: bool, ago: u64) -> NetJoin {
        NetJoin { name, ip: ip.into(), fresh, ago }
    }

    fn kinds(state: &NetState) -> Vec<String> {
        troubles(state).into_iter().map(|one| one.kind).collect()
    }

    #[test]
    fn tells_the_same_trouble_once_until_it_has_been_a_while() {
        let state = NetState { opened: 40, visits: NetVisits { sources: 1, top: vec![visit("203.0.113.5", 40)] }, ..NetState::default() };
        let mut told = Told::default();
        assert!(told.next("a", &state, 1000).is_some());
        assert!(told.next("a", &state, 1010).is_none());
        assert!(told.next("b", &state, 1010).is_some());
        assert!(told.next("a", &state, 1000 + AGAIN_SECS).is_some());
    }

    #[test]
    fn a_quiet_server_has_no_trouble() {
        let state = NetState {
            opened: 12,
            visits: NetVisits { sources: 3, top: vec![visit("203.0.113.5", 8), visit("127.0.0.1", 4)] },
            joins: (0..3).map(|at| join(format!("p{at}"), "203.0.113.5", true, 2)).collect(),
            ..NetState::default()
        };
        assert!(troubles(&state).is_empty());
    }

    #[test]
    fn one_busy_address_is_named_until_it_is_blocked() {
        let mut state =
            NetState { opened: 40, visits: NetVisits { sources: 1, top: vec![visit("203.0.113.5", 40)] }, ..NetState::default() };
        let found = troubles(&state);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].kind.as_str(), found[0].ip.as_str(), found[0].count), ("address", "203.0.113.5", 40));
        state.visits.top[0].blocked = true;
        assert!(troubles(&state).is_empty());
    }

    #[test]
    fn a_tunnel_or_proxy_is_never_offered_for_blocking() {
        let state = NetState {
            opened: 90,
            visits: NetVisits { sources: 1, top: vec![visit("127.0.0.1", 90)] },
            joins: (0..5).map(|at| join(format!("p{at}"), "192.168.0.2", true, 2)).collect(),
            ..NetState::default()
        };
        let found = troubles(&state);
        assert_eq!(kinds(&state), ["flood"]);
        assert!(found.iter().all(|one| one.ip.is_empty()));
    }

    #[test]
    fn many_addresses_are_a_flood() {
        let state = NetState {
            opened: 200,
            visits: NetVisits { sources: 50, top: (0..20).map(|at| visit(&format!("203.0.113.{at}"), 4)).collect() },
            ..NetState::default()
        };
        assert_eq!(kinds(&state), ["flood"]);
    }

    #[test]
    fn players_coming_back_after_a_restart_are_not_bots() {
        let mut state = NetState {
            joins: (0..12).map(|at| join(format!("p{at}"), &format!("203.0.113.{at}"), false, 5)).collect(),
            ..NetState::default()
        };
        assert!(troubles(&state).is_empty());
        state.joins.iter_mut().for_each(|one| one.fresh = true);
        assert_eq!(kinds(&state), ["bots"]);
        state.joins.iter_mut().for_each(|one| one.ago = 45);
        assert!(troubles(&state).is_empty());
    }

    #[test]
    fn what_the_addon_writes_is_read() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        let text = format!(
            r#"{{"at":{now},"in":10,"out":20,"opened":1,"players":[{{"name":"A","ip":"203.0.113.5","ping":31,"in":5,"out":6}}],"joins":[],"visits":{{"sources":1,"top":[{{"ip":"203.0.113.5","opened":1,"blocked":false}}]}},"history":[[10,20]]}}"#
        );
        let state = from_text(&text).unwrap();
        assert_eq!((state.r#in, state.players[0].ping, state.history[0]), (10, 31, (10, 20)));
        assert!(from_text(r#"{"at":1000}"#).is_none());
    }
}
