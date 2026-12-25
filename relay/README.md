# Monolink account server

The account server for Monolink (sharing servers between Monolab apps): Discord sign-in, teams,
roles and signed role grants, plus update notices and anonymous usage counts for every running app
(`/v2/app`) and a small admin page (`/admin`). It runs on loopback and Caddy serves it at
https://mnlab.cc, together with the static website from `site/`.

## What Caddy sends where (`deploy/Caddyfile`)

- `/v2/*`, `/auth/*`, `/invite/*`, `/admin`, `/admin/*` → the account server on `127.0.0.1:8080`.
- `/relay`, `/ping`, `/generate_204` → `iroh-relay` on `127.0.0.1:3340`.
- `/v2/relay-access` and `/v2/admin/*` → 404 from outside (only callers on this machine use them).
- `/v2/staff/*` → the account server; staff tools in the app (signed-in accounts listed in `MONOLAB_ADMIN_USERS`).
- `/updates/*` → files in `/var/lib/monolab-updates` when the server has them, otherwise a redirect to the
  GitHub `updates` release (the list) or the matching `addon-N` release (add-on files).
- Everything else (`/`, `/privacy`, `/changelog`, …) → the website in `/var/www/mnlab`
  (`{path}`, `{path}.html`, `{path}/index.html`; a missing page shows `/404.html` when the site has one).

## App connection `/v2/app`

A WebSocket every app opens, signed in or not (design: `docs/updates-and-stats.md` §3). The app sends
`{"type":"hello","app":"1.0.2","addon":41,"fork":0,"os":"windows-x86_64","install":"<32 lowercase hex>"|null}`
first, then `{"type":"ping"}` every 60 seconds; the server answers `pong` and sends
`{"type":"updates","addon":N,"fork":M}` right after the hello and whenever the release list changes.

- The server reads `https://github.com/chicodev11/Monolab/releases/download/updates/updates.json` every
  5 minutes and takes only `addon.version` and `fork.build` (apps check the signature themselves).
- With `--updates-dir <dir>` (the service uses `/var/lib/monolab-updates`), each new list is mirrored:
  the add-on files go in `<dir>/addon-N/` (checked against the list's size and sha256, files already
  there aren't downloaded again), then `updates.json` and `updates.json.sig`; older `addon-*` folders
  are removed. Apps try `https://mnlab.cc/updates/addon-N/<file>` first and fall back to the address in
  the list. Fork builds aren't mirrored: apps take them from the fork's GitHub release.
- `install` set (usage counts on): the install's versions and OS go in `installs`, and one row per UTC
  day in `install_days`; daily rows and installs older than 400 days are dropped once a day.
  `install` null: only an in-memory count of connections.
- IP addresses are never stored: they're held in memory only for the per-address limits (20 new
  connections a minute, 16 open at once; 50,000 open in all).

### Telling apps about a release right away

After a new `updates.json` is up, on the server:

```
monolab-relay --notify-updates
```

It calls `POST /v2/admin/notify-updates` on the running server at `--api` (default `127.0.0.1:8080`),
which then reads the release list at once. The endpoint answers only calls from this machine that
didn't come through Caddy, and Caddy answers 404 for `/v2/admin/*`.

## Admin page `/admin`

https://mnlab.cc/admin shows apps connected now, users today / 7 days / 30 days, accounts, signed-in
devices, app / add-on / fork versions and OS, and the release list's add-on and fork numbers.

- Sign-in is Discord in the browser through the same `/auth/callback/discord` the apps use (told apart by
  the OAuth state), so the Discord app's redirect URL stays as it is. The session is a 12-hour
  `HttpOnly; Secure; SameSite=Lax` cookie; only its hash is stored.
- Who may open it: `MONOLAB_ADMIN_USERS` in `/etc/monolab-relay/env`, Monolab account ids or permanent
  8-digit numbers, comma-separated (handles aren't accepted: they can change hands). Anyone else gets
  403. Add the line to an existing env file by hand, then `systemctl restart monolab-relay`.

## Names `name.mnlab.cc`

Each account may hold up to 3 names (3–20 of a–z, 0–9, `-`; a list of reserved words is refused). A
deleted name stays held for 7 days, and only its last owner may take it back in that time.

- `GET /v2/me/names`, `PUT /v2/me/names/{name}` with `{serverId, mode: "direct" | "relay", port}`,
  `DELETE /v2/me/names/{name}`, `GET /v2/names/{name}` (free or not, no sign-in).
- **Direct:** the server writes `A name.mnlab.cc` to the caller's public IP (from Caddy's
  `X-Forwarded-For`) and, when the port isn't 25565, `SRV _minecraft._tcp.name.mnlab.cc`. Apps send it
  again on start and every 30 minutes, so a changed home IP follows.
- **Relay:** no own record; `*.mnlab.cc` points at this server. The proxy (`--proxy 0.0.0.0:25565`) reads
  the host from the Minecraft handshake and hands the connection to the owner's app over iroh
  (`--proxy-udp 0.0.0.0:7843`, ALPN `monolab/proxy/1`). An app signs in with its session token.
  Offline or unknown names answer the server list with an "Offline" line.
- **Own domains:** with `--proxy-ports 30000-30999` every relay name also gets its own port in that range
  (kept while the name is held, freed when it's deleted). A connection on that port goes to that name
  whatever host the player typed, so people can point `SRV _minecraft._tcp.play.example.com` at
  `proxy.mnlab.cc` and that port (or use the IP from `MONOLAB_PROXY_IP` with the port). `GET /v2/me/names`
  shows `relayPort`, `relayHost` and `relayIp`.
- Relay limits: 10 players per name, 2 MB/s per account, 10 GB per account per UTC day, 300 connections in
  all, 20 new connections per IP a minute (env `MONOLAB_PROXY_*` changes them). Only per-account daily
  byte totals are stored (`proxy_days`); player IPs are not.
- DNS needs `MONOLAB_CLOUDFLARE_TOKEN` (DNS Write on mnlab.cc, allowed from this server's IPv4 only) and
  `MONOLAB_CLOUDFLARE_ZONE`. Calls go out over IPv4 on purpose.
- Keep `/var/lib/monolab-relay/proxy-key.bin` when moving servers: apps carry its id
  (`monolab-relay --proxy-pin`).

## Discord bot

One bot for everyone, off until `MONOLAB_DISCORD_BOT_TOKEN` is set in `/etc/monolab-relay/env`. It uses
the same Discord app as sign-in.

Turning it on, in https://discord.com/developers/applications > the Monolab app > Bot:

1. Reset Token, and put the token in the env file (nowhere else: whoever has it is the bot).
2. Keep **Public Bot** on (otherwise only you can add it) and switch on **Message Content Intent**. Without it Discord closes the connection (4014), the log says so and
   the bot tries again every 10 minutes. From 100 Discord servers on, Discord asks for a review of this intent.
3. Installation: leave the default scopes empty; apps make the invite link themselves (View Channels and Send
   Messages only).
4. `systemctl restart monolab-relay`. The log says `[bot] connected to Discord`, and the commands register
   themselves.

How it works:

- The app asks `POST /v2/me/discord` for a code (8 letters, 10 minutes, one use). Someone with Manage Channels types
  `/link code:…` in a channel, which ties the channel to that server on that PC (`discord_links`). One channel, one
  server.
- The app sends chat, joins, leaves and on/off/crash with `POST /v2/me/discord/say` and only for linked servers.
  Channel messages go to that PC over `/v2/ws` (`discord_chat`). Neither is stored or logged.
- `/status` and `/start` ask the PC (`discord_ask`) and wait up to 20 seconds for `POST /v2/me/discord/answer`.
  `/start` needs Manage Server unless the owner lets everyone in the app. If the app isn't running, the bot says so.
- Deleting the channel or removing the bot deletes the link.

## Run locally

```
cd relay
cargo test
cargo run -- --api 127.0.0.1:8080 --public-url http://127.0.0.1:8080 --fake-sign-in --data ./.data
```

`--fake-sign-in` (a pretend sign-in at `/auth/fake` instead of Discord) only works with a localhost
`--public-url`. For real Discord sign-in set `MONOLAB_DISCORD_CLIENT_SECRET` instead.

## Install or update on a server (Ubuntu)

From the repository root in PowerShell:

```
tar --exclude=target -czf $env:TEMP\relay-src.tgz relay crates/relay-proto site
scp $env:TEMP\relay-src.tgz root@<server>:/root/
ssh root@<server>
```

On the server:

```
rm -rf /root/monolab-src && mkdir -p /root/monolab-src
tar -xzf /root/relay-src.tgz -C /root/monolab-src
bash /root/monolab-src/relay/deploy/install.sh
```

`install.sh` also copies `site/` to a new folder under `/var/www/mnlab-releases` and swaps the
`/var/www/mnlab` link to it in one step (the newest two copies are kept).

Put the Discord client secret (and `MONOLAB_ADMIN_USERS`) in `/etc/monolab-relay/env` (see `deploy/env.example`). Keep
`/var/lib/monolab-relay/grant-key.bin` when moving servers: apps carry its public key
(`monolab-relay --grant-pin` prints it). Open 80/tcp and 443/tcp for Caddy, 25565/tcp, 30000-30999/tcp and 7843/udp for the name proxy.

`install.sh` also builds `iroh-relay` (the version the apps use) and runs it on `127.0.0.1:3340`; Caddy serves
it at `https://mnlab.cc/relay`. It carries teammates' connections when there's no direct path, and only
for devices of an account (it asks the account server at `/v2/relay-access`, which Caddy hides from outside).
The apps and nodes use it from 1.0.0 on; `MONOLAB_IROH_RELAY=n0` puts one back on n0's public relays.

- Status: `systemctl status iroh-relay`
- Logs: `journalctl -u iroh-relay -f`

- Status: `systemctl status monolab-relay`
- Logs: `journalctl -u monolab-relay -f`
