use std::future::Future;
use std::net::{IpAddr, Ipv4Addr};
use std::pin::Pin;
use std::time::Duration;

use serde_json::{Value, json};

use super::names::ZONE;

pub type DnsFuture<'a> = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;

pub trait Dns: Send + Sync {
    fn point<'a>(&'a self, name: &'a str, ip: IpAddr, port: u16) -> DnsFuture<'a>;
    fn clear<'a>(&'a self, name: &'a str) -> DnsFuture<'a>;
}

pub struct Cloudflare {
    http: reqwest::Client,
    token: String,
    zone: String,
    base: String,
}

impl Cloudflare {
    pub fn new(token: String, zone: String) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self { http, token, zone, base: "https://api.cloudflare.com/client/v4".into() })
    }

    fn records(&self) -> String {
        format!("{}/zones/{}/dns_records", self.base, self.zone)
    }

    async fn call(&self, request: reqwest::RequestBuilder) -> Result<Value, String> {
        let response = request.bearer_auth(&self.token).send().await.map_err(|error| format!("Cloudflare: {error}"))?;
        let body: Value = response.json().await.map_err(|error| format!("Cloudflare: {error}"))?;
        if body["success"].as_bool() == Some(true) {
            return Ok(body["result"].clone());
        }
        Err(format!("Cloudflare: {}", body["errors"][0]["message"].as_str().unwrap_or("unknown error")))
    }

    async fn find(&self, kind: &str, fqdn: &str) -> Result<Vec<String>, String> {
        let result = self.call(self.http.get(format!("{}?type={kind}&name={}", self.records(), fqdn.replace('*', "%2A")))).await?;
        Ok(result.as_array().map(|list| list.iter().filter_map(|one| one["id"].as_str().map(str::to_string)).collect()).unwrap_or_default())
    }

    async fn upsert(&self, kind: &str, fqdn: &str, body: Value) -> Result<(), String> {
        let ids = self.find(kind, fqdn).await?;
        match ids.split_first() {
            Some((first, rest)) => {
                self.call(self.http.put(format!("{}/{first}", self.records())).json(&body)).await?;
                for id in rest {
                    self.call(self.http.delete(format!("{}/{id}", self.records()))).await?;
                }
            }
            None => {
                self.call(self.http.post(self.records()).json(&body)).await?;
            }
        }
        Ok(())
    }

    async fn drop_all(&self, kind: &str, fqdn: &str) -> Result<(), String> {
        for id in self.find(kind, fqdn).await? {
            self.call(self.http.delete(format!("{}/{id}", self.records()))).await?;
        }
        Ok(())
    }

    async fn point_now(&self, name: &str, ip: IpAddr, port: u16) -> Result<(), String> {
        let fqdn = format!("{name}.{ZONE}");
        let (kind, other) = if ip.is_ipv4() { ("A", "AAAA") } else { ("AAAA", "A") };
        self.upsert(kind, &fqdn, json!({ "type": kind, "name": fqdn, "content": ip.to_string(), "ttl": 60, "proxied": false })).await?;
        self.drop_all(other, &fqdn).await?;
        let srv = format!("_minecraft._tcp.{fqdn}");
        if port == 25565 {
            self.drop_all("SRV", &srv).await
        } else {
            self.upsert(
                "SRV",
                &srv,
                json!({ "type": "SRV", "name": srv, "ttl": 60, "data": { "priority": 0, "weight": 5, "port": port, "target": fqdn } }),
            )
            .await
        }
    }

    async fn clear_now(&self, name: &str) -> Result<(), String> {
        let fqdn = format!("{name}.{ZONE}");
        self.drop_all("A", &fqdn).await?;
        self.drop_all("AAAA", &fqdn).await?;
        self.drop_all("SRV", &format!("_minecraft._tcp.{fqdn}")).await
    }

    pub async fn ensure_wildcard(&self, ip: Ipv4Addr) -> Result<(), String> {
        let fqdn = format!("*.{ZONE}");
        self.upsert("A", &fqdn, json!({ "type": "A", "name": fqdn, "content": ip.to_string(), "ttl": 300, "proxied": false })).await
    }
}

impl Dns for Cloudflare {
    fn point<'a>(&'a self, name: &'a str, ip: IpAddr, port: u16) -> DnsFuture<'a> {
        Box::pin(self.point_now(name, ip, port))
    }

    fn clear<'a>(&'a self, name: &'a str) -> DnsFuture<'a> {
        Box::pin(self.clear_now(name))
    }
}

pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(one) => {
            !(one.is_private()
                || one.is_loopback()
                || one.is_link_local()
                || one.is_unspecified()
                || one.is_broadcast()
                || one.is_documentation())
                && !(one.octets()[0] == 100 && (64..128).contains(&one.octets()[1]))
        }
        IpAddr::V6(one) => {
            let first = one.segments()[0];
            !(one.is_loopback() || one.is_unspecified() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_addresses() {
        assert!(public_ip("8.8.8.8".parse().unwrap()));
        assert!(!public_ip("192.168.0.2".parse().unwrap()));
        assert!(!public_ip("100.70.1.1".parse().unwrap()));
        assert!(!public_ip("127.0.0.1".parse().unwrap()));
        assert!(public_ip("2400:cb00::1".parse().unwrap()));
        assert!(!public_ip("fd00::1".parse().unwrap()));
    }
}
