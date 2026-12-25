use std::net::SocketAddr;
use std::path::PathBuf;

const USAGE: &str = "monolab-relay [--api 127.0.0.1:8080] [--public-url https://mnlab.cc] [--data /var/lib/monolab-relay]
              [--fake-sign-in] [--grant-pin] [--notify-updates] [--updates-dir /var/lib/monolab-updates]
              [--proxy 0.0.0.0:25565 --proxy-udp 0.0.0.0:7843] [--proxy-ports 30000-30999] [--proxy-pin]

  --api           Address and port of the Monolink account server (HTTP, meant to sit behind Caddy).
  --public-url    Where people reach the account server; links and the Discord callback use it.
  --data          Folder for accounts.db and the key that signs role grants.
  --fake-sign-in  Pretend sign-in at /auth/fake instead of Discord. Only with a localhost --public-url.
  --grant-pin     Print the public key that signs Monolink role grants (apps carry it), then exit.
  --proxy       Address and port where Minecraft players reach name.mnlab.cc in relay mode.
  --proxy-udp   UDP address and port where Monolab apps connect to the proxy.
  --proxy-ports Port range where each relay name also gets its own port, for people's own domains.
                MONOLAB_PROXY_IP is the public IP shown next to that port.
  --proxy-pin   Print the proxy's endpoint id (apps carry it), then exit.
  --updates-dir   Keep a copy of the add-on and fork files from the release list here (read by Caddy at
                  /updates/). Each file is downloaded once and checked against its sha256.
  --notify-updates  Ask the server running at --api (on this machine) to read the release list now and
                  tell connected apps about a new add-on or fork, then exit.

Discord sign-in reads MONOLAB_DISCORD_CLIENT_SECRET (and MONOLAB_DISCORD_CLIENT_ID to use another app).
MONOLAB_DISCORD_BOT_TOKEN turns on the Discord bot (chat, /status, /start in linked channels).
MONOLAB_ADMIN_USERS: account ids or 8-digit numbers (comma-separated) who may open /admin.";

const DISCORD_CLIENT_ID: &str = "1572893457385783387";

#[tokio::main]
async fn main() {
    let mut api: SocketAddr = "127.0.0.1:8080".parse().expect("valid default");
    let mut data = PathBuf::from("/var/lib/monolab-relay");
    let mut public_url: Option<String> = None;
    let mut fake_sign_in = false;
    let mut grant_pin = false;
    let mut notify_updates = false;
    let mut updates_dir: Option<PathBuf> = None;
    let mut proxy: Option<SocketAddr> = None;
    let mut proxy_udp: SocketAddr = "0.0.0.0:7843".parse().expect("valid default");
    let mut proxy_pin = false;
    let mut proxy_ports: Option<relay::accounts::names::Ports> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--api" => {
                api = args.next().and_then(|one| one.parse().ok()).unwrap_or_else(|| fail("--api needs an address like 127.0.0.1:8080"))
            }
            "--public-url" => public_url = Some(args.next().unwrap_or_else(|| fail("--public-url needs an address like https://mnlab.cc"))),
            "--data" => data = args.next().map(PathBuf::from).unwrap_or_else(|| fail("--data needs a folder")),
            "--fake-sign-in" => fake_sign_in = true,
            "--grant-pin" => grant_pin = true,
            "--notify-updates" => notify_updates = true,
            "--updates-dir" => updates_dir = Some(args.next().map(PathBuf::from).unwrap_or_else(|| fail("--updates-dir needs a folder"))),
            "--proxy" => {
                proxy = Some(
                    args.next().and_then(|one| one.parse().ok()).unwrap_or_else(|| fail("--proxy needs an address like 0.0.0.0:25565")),
                )
            }
            "--proxy-udp" => {
                proxy_udp =
                    args.next().and_then(|one| one.parse().ok()).unwrap_or_else(|| fail("--proxy-udp needs an address like 0.0.0.0:7843"))
            }
            "--proxy-pin" => proxy_pin = true,
            "--proxy-ports" => {
                proxy_ports = Some(
                    args.next()
                        .and_then(|one| relay::accounts::names::Ports::parse(&one))
                        .unwrap_or_else(|| fail("--proxy-ports needs a range like 30000-30999")),
                )
            }
            "-h" | "--help" => {
                println!("{USAGE}");
                return;
            }
            other => fail(&format!("Unknown option {other}\n\n{USAGE}")),
        }
    }
    if grant_pin {
        let key = relay::accounts::load_or_create_grant_key(&data).unwrap_or_else(|error| fail(&error.to_string()));
        println!("{} {}", relay::accounts::GRANT_KID, relay_proto::hex(&key.verifying_key().to_bytes()));
        return;
    }
    if proxy_pin {
        let key = relay::proxy::load_or_create_key(&data).unwrap_or_else(|error| fail(&error.to_string()));
        println!("{}", key.public());
        return;
    }
    if notify_updates {
        notify(api).await;
        return;
    }
    let public_url = public_url.unwrap_or_else(|| fail(&format!("--public-url is needed\n\n{USAGE}")));
    let local = public_url.starts_with("http://127.0.0.1") || public_url.starts_with("http://localhost");
    if fake_sign_in && !local {
        fail("--fake-sign-in only works with a localhost --public-url. Anyone could sign in as anyone.");
    }
    let client_id =
        std::env::var("MONOLAB_DISCORD_CLIENT_ID").ok().filter(|one| !one.is_empty()).unwrap_or_else(|| DISCORD_CLIENT_ID.into());
    let discord = match std::env::var("MONOLAB_DISCORD_CLIENT_SECRET") {
        Ok(client_secret) if !client_secret.is_empty() => Some(relay::accounts::oauth::Discord { client_id, client_secret }),
        _ => None,
    };
    if discord.is_none() && !fake_sign_in {
        fail("Set MONOLAB_DISCORD_CLIENT_SECRET (in /etc/monolab-relay/env), or use --fake-sign-in on this machine.");
    }
    let admins = std::env::var("MONOLAB_ADMIN_USERS")
        .unwrap_or_default()
        .split(',')
        .map(|one| one.trim().to_string())
        .filter(|one| !one.is_empty())
        .collect();
    let data_dir = data.clone();
    let live = proxy.map(|_| std::sync::Arc::new(relay::proxy::Live::default()));
    let config = relay::accounts::Config {
        listen: api,
        data,
        public_url,
        discord,
        fake_sign_in,
        updates_url: Some(relay::accounts::app::UPDATES_URL.into()),
        updates_dir,
        admins,
        dns: cloudflare(),
        proxy: live.clone(),
        relay_ports: proxy_ports.filter(|_| proxy.is_some()),
        bot: std::env::var("MONOLAB_DISCORD_BOT_TOKEN")
            .ok()
            .map(|one| one.trim().to_string())
            .filter(|one| !one.is_empty())
            .map(|token| relay::accounts::bot::Setup { token, api: relay::accounts::bot::DISCORD_API.into() }),
        relay_ip: std::env::var("MONOLAB_PROXY_IP").unwrap_or_default().trim().to_string(),
    };
    let accounts =
        relay::accounts::start(config).await.unwrap_or_else(|error| fail(&format!("Couldn't start the account server: {error}")));
    println!("account server listening on {}", accounts.addr);
    let proxy = match proxy.zip(live) {
        Some((tcp, live)) => {
            let config = relay::proxy::Config {
                tcp,
                udp: proxy_udp,
                data: data_dir.clone(),
                store: accounts.store.clone(),
                limits: relay::proxy::Limits::from_env(),
                live,
                ports: proxy_ports,
            };
            let started = relay::proxy::start(config).await.unwrap_or_else(|error| fail(&format!("Couldn't start the proxy: {error}")));
            println!("proxy listening on {} (apps on {}), id {}", started.tcp, proxy_udp, started.endpoint.id());
            Some(started)
        }
        None => None,
    };
    let _ = tokio::signal::ctrl_c().await;
    println!("stopping");
    if let Some(proxy) = proxy {
        proxy.stop();
    }
    accounts.stop();
}

async fn notify(api: SocketAddr) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut target = api;
    if target.ip().is_unspecified() {
        target.set_ip(std::net::Ipv4Addr::LOCALHOST.into());
    }
    let url = format!("http://{target}/v2/admin/notify-updates");
    let client =
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap_or_else(|error| fail(&error.to_string()));
    match client.post(&url).send().await {
        Ok(response) if response.status().as_u16() == 204 => println!("The account server is reading the release list now."),
        Ok(response) => fail(&format!("The account server at {target} answered {}.", response.status())),
        Err(error) => fail(&format!("Couldn't reach the account server at {target}: {error}")),
    }
}

fn cloudflare() -> Option<std::sync::Arc<dyn relay::accounts::cloudflare::Dns>> {
    let token = std::env::var("MONOLAB_CLOUDFLARE_TOKEN").ok().filter(|one| !one.is_empty())?;
    let zone = std::env::var("MONOLAB_CLOUDFLARE_ZONE").ok().filter(|one| !one.is_empty())?;
    let _ = rustls::crypto::ring::default_provider().install_default();
    match relay::accounts::cloudflare::Cloudflare::new(token, zone) {
        Ok(one) => Some(std::sync::Arc::new(one)),
        Err(error) => {
            eprintln!("Cloudflare is off: {error}");
            None
        }
    }
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    std::process::exit(2);
}
