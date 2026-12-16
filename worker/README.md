# Monolink account server on Cloudflare

The account server for Monolink, rewritten as a Cloudflare Worker so it runs without a VPS: Discord sign-in,
devices, teams, roles and signed role grants, invites, activity, `name.mnlab.cc` addresses (direct mode),
update notices and usage counts (`/v2/app`), crash reports and the admin page. It answers the same API as
`relay/` did, so apps don't change.

- `src/index.ts` serves the website from `../site` and hands `/v2/*`, `/auth/*`, `/invite/*`, `/admin` to one
  Durable Object (`Hub`, SQLite inside), which holds all data and the open WebSockets.
- `/updates/updates.json` and `.sig` come from the GitHub release `updates`; `/updates/addon-N/<file>` and
  `/updates/fork-N/<file>` redirect to the GitHub releases `addon-N` and `fork-N`.
- `www.mnlab.cc` redirects to `mnlab.cc` (the Worker runs before assets for every path).
- Not here any more: relay mode for names (`PUT /v2/me/names` with `mode: "relay"` answers 503 `relay_off`), the
  Minecraft proxy and the iroh relay. Apps fall back to n0's public iroh relays.

## Run locally

```
cd worker
npm install
npx wrangler dev --port 8787 --ip 127.0.0.1
npm run smoke
```

`.dev.vars` (not committed) for local runs:

```
PUBLIC_URL=http://127.0.0.1:8787
FAKE_SIGN_IN=1
GRANT_KEY=<64 hex letters>
CLOUDFLARE_TOKEN=fake
ADMIN_TOKEN=<at least 32 letters>
```

`FAKE_SIGN_IN` only works with a localhost `PUBLIC_URL`. `CLOUDFLARE_TOKEN=fake` skips DNS calls (local only).

## Secrets

| Name | What |
|---|---|
| `DISCORD_CLIENT_SECRET` | Discord Developer Portal → Monolab → OAuth2 → Client Secret |
| `GRANT_KEY` | The key that signs role grants, hex. On the old server: `xxd -p -c 64 /var/lib/monolab-relay/grant-key.bin` |
| `CLOUDFLARE_TOKEN` | API token with Zone → DNS → Edit on mnlab.cc only, no IP filter |
| `CLOUDFLARE_ZONE` | Zone ID of mnlab.cc |
| `ADMIN_USERS` | Account ids or 8-digit numbers who may open /admin, comma-separated |
| `ADMIN_TOKEN` | Random, 32+ letters. Guards `/v2/admin/import` and `/v2/admin/notify-updates` |

Put each with `npx wrangler secret put <NAME>`.

## Moving from the VPS

1. `npx wrangler login`, then put the secrets above. Keep `GRANT_KEY` exactly as on the VPS: apps carry its
   public key.
2. On the VPS: `systemctl stop monolab-relay iroh-relay`.
3. Cloudflare → mnlab.cc → DNS: delete the `A`/`AAAA` records of `mnlab.cc` and `*.mnlab.cc`. Keep the
   `name.mnlab.cc` records.
4. `npx wrangler deploy` (adds mnlab.cc as the Worker's custom domain).
5. Copy `scripts/migrate.py` to the VPS and run
   `python3 migrate.py /var/lib/monolab-relay/accounts.db https://mnlab.cc <ADMIN_TOKEN>`. Sessions move too, so
   nobody has to sign in again.
6. Check: `https://mnlab.cc/v2/keys` shows the same key as `monolab-relay --grant-pin` on the VPS, and signing in
   from the app works.
7. Turn the VPS off.

Direct names point at the address the app calls from. If apps reach mnlab.cc over IPv6, names get an `AAAA`
record that most players can't use, so turn IPv6 off for the zone: `PATCH /zones/<zone>/settings/ipv6` with
`{"value":"off"}`, using a token with Zone Settings → Edit.

## Moving back to a VPS

`npm run vps` in the repository root makes `release/vps`, a folder to upload as it is. Its `README.md` (from
`relay/deploy/guide.ko.md`) has the steps. `GET /v2/admin/export?table=<name>&from=<row>` hands the data over, 500
rows at a time; it needs `ADMIN_TOKEN` and only answers while the Worker runs with `PAUSED=1`
(`npx wrangler deploy --var PAUSED:1`), when everything but the website and `/v2/admin/*` answers 503.

## Telling apps about a release right away

```
curl -X POST -H "Authorization: Bearer <ADMIN_TOKEN>" https://mnlab.cc/v2/admin/notify-updates
```

Otherwise the Worker reads the release list every 5 minutes.
