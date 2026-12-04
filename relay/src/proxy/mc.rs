use std::io;
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MOST_PACKET: usize = 2048;

#[derive(Clone, Debug, PartialEq)]
pub struct Handshake {
    pub protocol: i32,
    pub host: String,
    pub port: u16,
    pub next: i32,
}

fn bad(text: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, text.to_string())
}

pub fn varint(bytes: &[u8], at: &mut usize) -> io::Result<i32> {
    let mut value: u32 = 0;
    for shift in 0..5 {
        let byte = *bytes.get(*at).ok_or_else(|| bad("short"))?;
        *at += 1;
        value |= ((byte & 0x7f) as u32) << (7 * shift);
        if byte & 0x80 == 0 {
            return Ok(value as i32);
        }
    }
    Err(bad("varint too long"))
}

pub fn put_varint(out: &mut Vec<u8>, value: i32) {
    let mut value = value as u32;
    loop {
        if value & !0x7f == 0 {
            out.push(value as u8);
            return;
        }
        out.push(((value & 0x7f) | 0x80) as u8);
        value >>= 7;
    }
}

async fn read_varint<R: AsyncRead + Unpin>(reader: &mut R, raw: &mut Vec<u8>) -> io::Result<i32> {
    let mut value: u32 = 0;
    for shift in 0..5 {
        let byte = reader.read_u8().await?;
        raw.push(byte);
        value |= ((byte & 0x7f) as u32) << (7 * shift);
        if byte & 0x80 == 0 {
            return Ok(value as i32);
        }
    }
    Err(bad("varint too long"))
}

pub async fn read_packet<R: AsyncRead + Unpin>(reader: &mut R) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut raw = Vec::new();
    let size = read_varint(reader, &mut raw).await?;
    if size <= 0 || size as usize > MOST_PACKET {
        return Err(bad("packet size"));
    }
    let mut body = vec![0u8; size as usize];
    reader.read_exact(&mut body).await?;
    raw.extend_from_slice(&body);
    Ok((body, raw))
}

pub fn parse_handshake(body: &[u8]) -> io::Result<Handshake> {
    let mut at = 0;
    if varint(body, &mut at)? != 0 {
        return Err(bad("not a handshake"));
    }
    let protocol = varint(body, &mut at)?;
    let size = varint(body, &mut at)?;
    if !(0..=1024).contains(&size) {
        return Err(bad("host size"));
    }
    let end = at + size as usize;
    let host = String::from_utf8_lossy(body.get(at..end).ok_or_else(|| bad("short"))?).to_string();
    at = end;
    let port = u16::from_be_bytes([*body.get(at).ok_or_else(|| bad("short"))?, *body.get(at + 1).ok_or_else(|| bad("short"))?]);
    at += 2;
    let next = varint(body, &mut at)?;
    Ok(Handshake { protocol, host, port, next })
}

pub async fn read_handshake<R: AsyncRead + Unpin>(reader: &mut R, wait: Duration) -> io::Result<(Handshake, Vec<u8>)> {
    let (body, raw) = tokio::time::timeout(wait, read_packet(reader)).await.map_err(|_| bad("timeout"))??;
    Ok((parse_handshake(&body)?, raw))
}

fn packet(id: i32, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    put_varint(&mut body, id);
    body.extend_from_slice(payload);
    let mut out = Vec::new();
    put_varint(&mut out, body.len() as i32);
    out.extend_from_slice(&body);
    out
}

fn string(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    put_varint(&mut out, text.len() as i32);
    out.extend_from_slice(text.as_bytes());
    out
}

pub fn status_json(motd: &str, protocol: i32) -> Vec<u8> {
    let body = json!({
        "version": { "name": "Monolab", "protocol": protocol },
        "players": { "max": 0, "online": 0 },
        "description": { "text": motd },
    });
    packet(0, &string(&body.to_string()))
}

pub fn disconnect(text: &str) -> Vec<u8> {
    packet(0, &string(&json!({ "text": text }).to_string()))
}

pub async fn refuse<S: AsyncRead + AsyncWrite + Unpin>(stream: &mut S, shake: &Handshake, motd: &str, text: &str) {
    if shake.next == 1 {
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            read_packet(stream).await?;
            stream.write_all(&status_json(motd, shake.protocol)).await?;
            let (ping, _) = read_packet(stream).await?;
            stream.write_all(&packet(1, ping.get(1..).unwrap_or_default())).await?;
            stream.flush().await
        })
        .await;
    } else {
        let _ = stream.write_all(&disconnect(text)).await;
        let _ = stream.flush().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shake(host: &str, port: u16, next: i32) -> Vec<u8> {
        let mut body = Vec::new();
        put_varint(&mut body, 0);
        put_varint(&mut body, 769);
        body.extend_from_slice(&string(host));
        body.extend_from_slice(&port.to_be_bytes());
        put_varint(&mut body, next);
        let mut out = Vec::new();
        put_varint(&mut out, body.len() as i32);
        out.extend_from_slice(&body);
        out
    }

    #[tokio::test]
    async fn reads_a_handshake() {
        let bytes = shake("Survival.mnlab.cc.", 25565, 2);
        let (got, raw) = read_handshake(&mut &bytes[..], Duration::from_secs(1)).await.unwrap();
        assert_eq!(got, Handshake { protocol: 769, host: "Survival.mnlab.cc.".into(), port: 25565, next: 2 });
        assert_eq!(raw, bytes);
        let forge = shake("survival.mnlab.cc\0FML3\0", 25565, 1);
        let (got, _) = read_handshake(&mut &forge[..], Duration::from_secs(1)).await.unwrap();
        assert_eq!(crate::accounts::names::host_name(&got.host).as_deref(), Some("survival"));
    }

    #[tokio::test]
    async fn rejects_bad_input() {
        let bytes = shake("a.mnlab.cc", 25565, 2);
        assert!(read_handshake(&mut &bytes[..bytes.len() - 3], Duration::from_secs(1)).await.is_err());
        assert!(read_handshake(&mut &[0xfeu8, 0x01][..], Duration::from_secs(1)).await.is_err());
        let (_client, mut server) = tokio::io::duplex(64);
        assert!(read_handshake(&mut server, Duration::from_millis(50)).await.is_err());
    }

    #[test]
    fn varints_round_trip() {
        for value in [0, 1, 127, 128, 25565, 2_097_151, i32::MAX, -1] {
            let mut out = Vec::new();
            put_varint(&mut out, value);
            assert_eq!(varint(&out, &mut 0).unwrap(), value);
        }
    }
}
