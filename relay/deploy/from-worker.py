import json
import os
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

TABLES = [
    "users",
    "oauth_identities",
    "handle_holds",
    "devices",
    "sessions",
    "teams",
    "members",
    "servers",
    "invites",
    "join_requests",
    "activity",
    "direct_invites",
    "installs",
    "install_days",
    "tab_days",
    "crash_reports",
    "names",
]


def page(base, token, table, start):
    query = urllib.parse.urlencode({"table": table, "from": start})
    request = urllib.request.Request(
        base.rstrip("/") + "/v2/admin/export?" + query,
        headers={"authorization": "Bearer " + token, "user-agent": "monolab-migrate"},
    )
    with urllib.request.urlopen(request, timeout=60) as answer:
        return json.loads(answer.read())


def read(base, token, table):
    rows = []
    while True:
        got = page(base, token, table, len(rows))
        rows += got["rows"]
        if len(rows) >= got["total"]:
            return rows
        if not got["rows"]:
            raise SystemExit(f"{table}: got {len(rows)} of {got['total']} rows")


def main():
    token = os.environ.get("MONOLAB_ADMIN_TOKEN", "")
    if len(sys.argv) != 3 or not token:
        raise SystemExit("usage: MONOLAB_ADMIN_TOKEN=... python3 from-worker.py <accounts.db> https://<worker address>")
    path, base = sys.argv[1:]
    data = {table: read(base, token, table) for table in TABLES}
    if not data["users"]:
        raise SystemExit("The Worker has no accounts. Nothing was changed.")
    db = sqlite3.connect("file:" + urllib.parse.quote(path) + "?mode=rw", uri=True)
    copy = sqlite3.connect(f"{path}.before-{int(time.time())}")
    db.backup(copy)
    copy.close()
    with db:
        for table in reversed(TABLES):
            db.execute(f"DELETE FROM {table}")
        for table in TABLES:
            kinds = {row[1]: row[2].upper() for row in db.execute(f"PRAGMA table_info({table})")}
            for row in data[table]:
                keys = list(row)
                missing = [key for key in keys if key not in kinds]
                if missing:
                    raise SystemExit(f"{table}: this server has no column {', '.join(missing)}. Nothing was changed.")
                values = [bytes.fromhex(row[key]) if kinds[key] == "BLOB" and row[key] is not None else row[key] for key in keys]
                marks = ", ".join("?" for _ in keys)
                db.execute(f"INSERT INTO {table} ({', '.join(keys)}) VALUES ({marks})", values)
        broken = db.execute("PRAGMA foreign_key_check").fetchall()
        if broken:
            raise SystemExit(f"{len(broken)} rows point at something missing. Nothing was changed.")
    db.close()
    for table in TABLES:
        print(f"{table}: {len(data[table])}")


main()
