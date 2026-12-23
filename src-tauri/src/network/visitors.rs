use crate::app::locks::LockExt;
use std::collections::{HashMap, VecDeque};
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tokio::net::{TcpSocket, TcpStream};

pub const FILE: &str = "relay-ips.json";
const KEPT: usize = 1000;

type Known = HashMap<String, VecDeque<(Ipv4Addr, IpAddr)>>;

fn known() -> &'static Mutex<Known> {
    static KNOWN: OnceLock<Mutex<Known>> = OnceLock::new();
    KNOWN.get_or_init(Default::default)
}

pub fn header_ip(line: &[u8]) -> Option<IpAddr> {
    let value: Value = serde_json::from_slice(line).ok()?;
    let ip = value["ip"].as_str()?.parse::<IpAddr>().ok()?.to_canonical();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

fn spot(ip: IpAddr, step: u32) -> Ipv4Addr {
    let bytes = match ip {
        IpAddr::V4(one) => one.octets().to_vec(),
        IpAddr::V6(one) => one.octets().to_vec(),
    };
    let hash = bytes.iter().fold(0x811c_9dc5_u32, |hash, byte| (hash ^ u32::from(*byte)).wrapping_mul(0x0100_0193));
    let [_, b, c, d] = ((hash ^ (hash >> 22)).wrapping_add(step)).to_be_bytes();
    Ipv4Addr::new(127, 64 | (b & 63), c, d.clamp(1, 254))
}

fn stand_in(rows: &VecDeque<(Ipv4Addr, IpAddr)>, ip: IpAddr) -> (Ipv4Addr, bool) {
    if let Some((from, _)) = rows.iter().find(|(_, real)| *real == ip) {
        return (*from, false);
    }
    let from = (0..=KEPT as u32 * 4).map(|step| spot(ip, step)).find(|one| rows.iter().all(|(used, _)| used != one));
    (from.unwrap_or_else(|| spot(ip, 0)), true)
}

fn table(rows: &VecDeque<(Ipv4Addr, IpAddr)>) -> String {
    let map: serde_json::Map<String, Value> = rows.iter().map(|(from, real)| (from.to_string(), json!(real.to_string()))).collect();
    Value::Object(map).to_string()
}

fn save(folder: &Path, text: &str) -> io::Result<()> {
    if !folder.is_dir() {
        return Ok(());
    }
    let next = folder.join(format!("{FILE}.tmp"));
    std::fs::write(&next, text)?;
    std::fs::rename(next, folder.join(FILE))
}

fn note(server_id: &str, folder: &Path, ip: IpAddr) -> Ipv4Addr {
    let mut known = known().locked();
    let rows = known.entry(server_id.to_string()).or_default();
    let (from, new) = stand_in(rows, ip);
    if new {
        rows.push_back((from, ip));
        while rows.len() > KEPT {
            rows.pop_front();
        }
    }
    if new || !folder.join(FILE).is_file() {
        let _ = save(folder, &table(rows));
    }
    from
}

async fn connect_from(from: Ipv4Addr, port: u16) -> io::Result<TcpStream> {
    let socket = TcpSocket::new_v4()?;
    socket.bind(SocketAddr::from((from, 0)))?;
    socket.connect(SocketAddr::from(([127, 0, 0, 1], port))).await
}

pub async fn connect(server_id: &str, folder: &Path, ip: Option<IpAddr>, port: u16) -> io::Result<TcpStream> {
    if let Some(ip) = ip {
        let from = note(server_id, folder, ip);
        if let Ok(stream) = connect_from(from, port).await {
            return Ok(stream);
        }
    }
    TcpStream::connect(("127.0.0.1", port)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_player_address_from_the_header() {
        assert_eq!(header_ip(br#"{"serverId":"s1","ip":"203.0.113.7"}"#), Some("203.0.113.7".parse().unwrap()));
        assert_eq!(header_ip(br#"{"serverId":"s1","ip":"::ffff:203.0.113.7"}"#), Some("203.0.113.7".parse().unwrap()));
        assert_eq!(header_ip(br#"{"serverId":"s1","ip":"127.0.0.1"}"#), None);
        assert_eq!(header_ip(br#"{"serverId":"s1","ip":"nope"}"#), None);
        assert_eq!(header_ip(br#"{"serverId":"s1"}"#), None);
    }

    #[test]
    fn every_player_keeps_an_own_local_address() {
        let mut rows = VecDeque::new();
        for last in 0..=255u8 {
            for third in 0..3u8 {
                let ip = IpAddr::from([203, 0, third, last]);
                let (from, new) = stand_in(&rows, ip);
                assert!(new && from.is_loopback() && from != Ipv4Addr::LOCALHOST);
                assert!(rows.iter().all(|(used, _)| *used != from));
                rows.push_back((from, ip));
                assert_eq!(stand_in(&rows, ip), (from, false));
            }
        }
        assert_eq!(spot("2001:db8::1".parse().unwrap(), 0), spot("2001:db8::1".parse().unwrap(), 0));
    }

    #[tokio::test]
    async fn the_server_sees_different_players_and_the_addon_gets_their_addresses() {
        let folder = std::env::temp_dir().join(format!("monolab-visitors-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        let mut seen = Vec::new();
        for ip in ["203.0.113.7", "203.0.113.8"] {
            let _stream = connect("visitors-test", &folder, Some(ip.parse().unwrap()), port).await.unwrap();
            seen.push(server.accept().await.unwrap().1.ip().to_string());
        }
        let map: Value = serde_json::from_str(&std::fs::read_to_string(folder.join(FILE)).unwrap()).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        if cfg!(not(target_os = "macos")) {
            assert_ne!(seen[0], seen[1]);
            assert_eq!(map[&seen[0]], "203.0.113.7");
            assert_eq!(map[&seen[1]], "203.0.113.8");
        }
    }
}
