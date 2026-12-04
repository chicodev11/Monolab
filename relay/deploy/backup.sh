#!/usr/bin/env bash
set -euo pipefail

DATA=/var/lib/monolab-relay
OUT=/var/backups/monolab-relay
DAY="$(date -u +%Y-%m-%d)"
DIR="$OUT/$DAY"

install -d -m 700 "$OUT"
rm -rf "$DIR.tmp"
install -d -m 700 "$DIR.tmp"

for db in accounts.db; do
  if [ -f "$DATA/$db" ]; then
    sqlite3 "$DATA/$db" ".backup '$DIR.tmp/$db'"
    sqlite3 "$DIR.tmp/$db" "PRAGMA integrity_check;" | grep -qx ok
  fi
done
find "$DATA" -maxdepth 1 -type f ! -name '*.db' ! -name '*.db-wal' ! -name '*.db-shm' -exec cp -p {} "$DIR.tmp/" \;

rm -rf "$DIR"
mv "$DIR.tmp" "$DIR"
find "$OUT" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "backed up to $DIR"
