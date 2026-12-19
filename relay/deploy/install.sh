#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this as root (sudo)." >&2
  exit 1
fi

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
DATA=/var/lib/monolab-relay

echo "== Packages"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q build-essential pkg-config curl ca-certificates sqlite3 gpg python3

if ! command -v caddy >/dev/null 2>&1; then
  echo "== Installing Caddy"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q caddy
fi

if ! swapon --show | grep -q .; then
  echo "== Adding a 2 GB swap file"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v cargo >/dev/null 2>&1 && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  echo "== Installing Rust"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
fi
. "$HOME/.cargo/env"

echo "== Building (takes a few minutes the first time)"
cd "$SRC/relay"
cargo build --release --locked

IROH_RELAY_VERSION=1.4.1
if ! /usr/local/bin/iroh-relay --version 2>/dev/null | grep -q "$IROH_RELAY_VERSION"; then
  echo "== Building iroh-relay $IROH_RELAY_VERSION"
  cargo install iroh-relay --version "$IROH_RELAY_VERSION" --features server --locked --root /usr/local
fi

echo "== Installing"
id relay >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin relay
id iroh-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin iroh-relay
install -m 644 deploy/iroh-relay.service /etc/systemd/system/iroh-relay.service
install -d -m 700 -o relay -g relay "$DATA"
install -d -m 755 -o relay -g relay /var/lib/monolab-updates
install -m 755 target/release/monolab-relay /usr/local/bin/monolab-relay
install -m 644 deploy/monolab-relay.service /etc/systemd/system/monolab-relay.service
install -d -m 755 /etc/monolab-relay
if [ ! -f /etc/monolab-relay/env ]; then
  install -m 600 deploy/env.example /etc/monolab-relay/env
  echo "Put the Discord client secret in /etc/monolab-relay/env"
fi
install -m 644 deploy/iroh-relay.toml /etc/monolab-relay/iroh-relay.toml

for KEY in grant-key.bin proxy-key.bin; do
  if [ -f "$SRC/keys/$KEY" ] && [ ! -f "$DATA/$KEY" ]; then
    install -m 600 -o relay -g relay "$SRC/keys/$KEY" "$DATA/$KEY"
  fi
done

GRANT_PIN="$(runuser -u relay -- /usr/local/bin/monolab-relay --data "$DATA" --grant-pin)"
PROXY_PIN="$(runuser -u relay -- /usr/local/bin/monolab-relay --data "$DATA" --proxy-pin)"

install -m 755 deploy/backup.sh /usr/local/sbin/monolab-relay-backup
install -m 644 deploy/monolab-relay-backup.service /etc/systemd/system/monolab-relay-backup.service
install -m 644 deploy/monolab-relay-backup.timer /etc/systemd/system/monolab-relay-backup.timer

if [ -d "$SRC/site" ]; then
  echo "== Website"
  install -d -m 755 /var/www/mnlab-releases
  NEW="$(mktemp -d /var/www/mnlab-releases/site-XXXXXX)"
  cp -R "$SRC/site/." "$NEW/"
  chown -R root:root "$NEW"
  chmod -R u=rwX,go=rX "$NEW"
  if [ -d /var/www/mnlab ] && [ ! -L /var/www/mnlab ]; then
    mv /var/www/mnlab "/var/www/mnlab-releases/old-$(date +%s)"
  fi
  ln -sfn "$NEW" /var/www/.mnlab-next
  mv -T /var/www/.mnlab-next /var/www/mnlab
  find /var/www/mnlab-releases -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -rn | tail -n +3 | cut -d' ' -f2- |
    while read -r OLD; do if [ "$OLD" != "$NEW" ]; then rm -rf -- "$OLD"; fi; done
else
  echo "No site/ folder next to relay/: the website was not updated." >&2
fi

install -d -m 755 /var/log/caddy
chown caddy:caddy /var/log/caddy
install -m 644 deploy/Caddyfile /etc/caddy/Caddyfile

if [ ! -f /etc/ssh/sshd_config.d/10-monolab.conf ]; then
  cat > /etc/ssh/sshd_config.d/10-monolab.conf <<'SSHD'
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
X11Forwarding no
AllowTcpForwarding no
AllowAgentForwarding no
MaxAuthTries 3
LoginGraceTime 20
SSHD
  if sshd -t; then systemctl reload ssh; else rm -f /etc/ssh/sshd_config.d/10-monolab.conf; fi
fi
chmod 600 "$DATA"/accounts.db* 2>/dev/null || true

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 25565/tcp >/dev/null
  ufw allow 30000:30999/tcp >/dev/null
  ufw allow 7843/udp >/dev/null
  ufw delete allow 8443/tcp >/dev/null 2>&1 || true
fi

systemctl daemon-reload
systemctl enable monolab-relay iroh-relay monolab-relay-backup.timer caddy >/dev/null
systemctl start monolab-relay-backup.timer

if ! grep -Eq '^MONOLAB_DISCORD_CLIENT_SECRET=.+' /etc/monolab-relay/env; then
  echo
  echo "Not started: MONOLAB_DISCORD_CLIENT_SECRET in /etc/monolab-relay/env is empty."
  echo "Fill it in, then: systemctl restart monolab-relay caddy"
  echo "Grant key (goes into GRANT_KEYS in src-tauri/src/monolink/team.rs): $GRANT_PIN"
  exit 0
fi

systemctl restart monolab-relay
systemctl restart iroh-relay
systemctl restart caddy
sleep 2
systemctl --no-pager --lines=5 status monolab-relay iroh-relay caddy || true

echo
echo "Monolink account server at https://mnlab.cc through Caddy; the website from /var/www/mnlab."
echo "Grant key (number and public key; goes into GRANT_KEYS in src-tauri/src/monolink/team.rs): $GRANT_PIN"
echo "iroh relay at https://mnlab.cc/relay (only devices of an account)."
echo "Name proxy on 25565/tcp, apps on 7843/udp. Proxy id (goes into PROXY_ID in src-tauri/src/network/names.rs): $PROXY_PIN"
echo "Logs: journalctl -u monolab-relay -f   journalctl -u iroh-relay -f   journalctl -u caddy -f"
echo "Backups: /var/backups/monolab-relay (daily, 14 days)"
