#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ] || [ $# -ne 1 ]; then
  echo "usage (as root): bash from-worker.sh https://<worker address>" >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
DB=/var/lib/monolab-relay/accounts.db

if [ ! -f "$DB" ]; then
  echo "No $DB yet: run install.sh with the Discord secret filled in first." >&2
  exit 1
fi

read -rsp "ADMIN_TOKEN: " MONOLAB_ADMIN_TOKEN
echo
export MONOLAB_ADMIN_TOKEN

systemctl stop monolab-relay
trap 'systemctl start monolab-relay' EXIT
runuser -u relay --preserve-environment -- python3 - "$DB" "$1" < "$HERE/from-worker.py"
