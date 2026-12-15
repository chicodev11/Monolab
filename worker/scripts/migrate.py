import json
import sqlite3
import sys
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
BATCH = 500


def plain(value):
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value).hex()
    return value


def send(base, token, table, rows):
    body = json.dumps({"table": table, "rows": rows}).encode()
    request = urllib.request.Request(
        base.rstrip("/") + "/v2/admin/import",
        data=body,
        method="POST",
        headers={"authorization": "Bearer " + token, "content-type": "application/json", "user-agent": "monolab-migrate"},
    )
    with urllib.request.urlopen(request, timeout=60) as answer:
        return json.loads(answer.read())["written"]


def main():
    if len(sys.argv) != 4:
        print("usage: python3 migrate.py /var/lib/monolab-relay/accounts.db https://<worker address> <ADMIN_TOKEN>")
        sys.exit(2)
    path, base, token = sys.argv[1:]
    db = sqlite3.connect("file:" + path + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    for table in TABLES:
        rows = [{key: plain(row[key]) for key in row.keys()} for row in db.execute("SELECT * FROM " + table)]
        written = 0
        for start in range(0, len(rows), BATCH):
            written += send(base, token, table, rows[start : start + BATCH])
        print(f"{table}: {written} of {len(rows)}")


main()
