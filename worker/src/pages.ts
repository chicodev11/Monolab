import type { NameStats, Stats } from "./store";

export const DOWNLOAD = "https://github.com/chicodev11/Monolab/releases/latest";

export function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const CSS = `:root{--bg:#f6f6f6;--panel:#fff;--text:#141414;--text-2:#3a3a3a;--muted:#6a6a6a;--line:#e2e2e2;--raise:#efefef;--primary:#141414;--primary-ink:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#111;--panel:#1a1a1a;--text:#f5f5f5;--text-2:#d0d0d0;--muted:#a3a3a3;--line:#2e2e2e;--raise:#272727;--primary:#f5f5f5;--primary-ink:#0f0f0f}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--text);
font:15px/1.6 "Inter Variable",Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
a{color:inherit}
header,footer{width:100%;max-width:1160px;margin:0 auto;padding:0 28px}
header{height:64px;display:flex;align-items:center}
.mark{font-size:15px;font-weight:650;text-decoration:none;letter-spacing:-.01em}
.wrap{flex:1 0 auto;display:flex;align-items:center;justify-content:center;padding:40px 20px 64px}
main{width:100%;max-width:460px;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:36px}
main.wide{max-width:1040px}
h1{font-size:24px;line-height:1.25;font-weight:650;letter-spacing:-.015em;margin:0 0 10px}
h2{font-size:15px;font-weight:600;margin:0 0 12px}
p{margin:0 0 12px;color:var(--text-2)}.muted{color:var(--muted);font-size:13px}
dl{display:grid;grid-template-columns:auto 1fr;gap:10px 20px;margin:24px 0;padding:20px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
dt{color:var(--muted)}dd{margin:0}
.chip{display:inline-block;background:var(--raise);border-radius:999px;padding:1px 10px;font-size:13px}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:28px}
.button{display:inline-flex;align-items:center;min-height:40px;padding:0 18px;border-radius:10px;text-decoration:none;font:inherit;font-weight:550;
border:1px solid var(--line);background:transparent;color:var(--text);cursor:pointer;transition:background-color 140ms ease,border-color 140ms ease}
.button:hover{background:var(--raise)}
.button.primary{background:var(--primary);color:var(--primary-ink);border-color:var(--primary)}
.button.primary:hover{opacity:.9}
.link{border:0;background:none;padding:0;font:inherit;color:var(--muted);text-decoration:underline;cursor:pointer}
:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.top{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:28px}
.top form{margin:0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:0 0 32px}
.tile{border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.tile b{display:block;font-size:26px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums}
.tile span{color:var(--muted);font-size:13px}
h1.next{margin:40px 0 16px}
.tables{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:28px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:7px 0;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:500;font-size:13px}td.n,th.n{text-align:right}
footer{display:flex;flex-wrap:wrap;gap:20px;padding-top:24px;padding-bottom:32px;font-size:13px;color:var(--muted)}
footer a{text-decoration:none}footer a:hover{color:var(--text)}
@media (max-width:520px){main{padding:26px 22px;border-radius:14px}header,footer{padding-left:20px;padding-right:20px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

function layout(title: string, kind: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="color-scheme" content="dark light"><title>${title} · Monolab</title><style>
${CSS}</style></head><body><header><a class="mark" href="https://mnlab.cc">Monolab</a></header>
<div class="wrap"><main class="${kind}">${body}</main></div>
<footer><a href="/privacy">Privacy</a><a href="/changelog">Changelog</a><a href="${DOWNLOAD}">Download</a></footer></body></html>`;
}

function page(title: string, body: string): string {
  return layout(title, "", body);
}

export function signedIn(): string {
  return page(
    "Done with Discord",
    "<h1>Done with Discord</h1><p>Go back to Monolab. If you're new, pick your user ID there.</p><p class=\"muted\">You can close this tab.</p>",
  );
}

export function failed(reason: string): string {
  const english =
    reason === "denied"
      ? "Sign-in was cancelled on Discord."
      : reason === "expired"
        ? "This sign-in expired. Start again in the app."
        : reason === "disabled"
          ? "This account can't be used."
          : reason === "too_many_devices"
            ? "Too many devices. Remove one you don't use in the app's Monolink settings."
            : "Couldn't sign in. Try again in a moment.";
  return page("Couldn't sign in", `<h1>Couldn't sign in</h1><p>${english}</p>`);
}

export interface InvitePreview {
  code: string;
  team: string;
  by: string;
  role: string;
  members: number;
  needsApproval: boolean;
}

export function invite(preview: InvitePreview): string {
  const role = preview.role === "admin" ? "Admin" : preview.role === "developer" ? "Developer" : "Viewer";
  const approval = preview.needsApproval ? "<p class=\"muted\">You join once an admin approves.</p>" : "";
  return page(
    `Invite to ${esc(preview.team)}`,
    `<h1>You're invited to ${esc(preview.team)}</h1><p class="muted">A team on Monolab.</p>
<dl><dt>Invited by</dt><dd>@${esc(preview.by)}</dd><dt>Role</dt><dd><span class="chip">${role}</span></dd><dt>Members</dt><dd>${preview.members}</dd></dl>${approval}
<div class="actions"><a class="button primary" href="monolab://invite/${esc(preview.code)}">Open in Monolab</a>
<a class="button" href="${DOWNLOAD}">Download Monolab</a></div>
<p class="muted" style="margin-top:16px">If the app doesn't open, paste this link into the app's Monolink page.</p>`,
  );
}

export function inviteUnusable(reason: string): string {
  const english =
    reason === "expired"
      ? "This invite link has expired."
      : reason === "used_up"
        ? "This invite link has been used up."
        : reason === "revoked"
          ? "This invite link was cancelled."
          : "This invite link doesn't exist.";
  return page("Invite link", `<h1>This invite can't be used</h1><p>${english} Ask whoever invited you for a new link.</p>`);
}

export function adminLogin(): string {
  return page(
    "Admin",
    `<h1>Admin</h1><p>Sign in with Discord to see Monolab's usage numbers.</p>
<div class="actions"><a class="button primary" href="/admin/login">Sign in with Discord</a></div>`,
  );
}

export function adminForbidden(): string {
  return page(
    "Not allowed",
    `<h1>Not allowed</h1><p>This account can't open the admin page.</p>
<div class="actions"><form method="post" action="/admin/logout"><button class="button" type="submit">Sign out</button></form></div>`,
  );
}

export interface AdminView {
  handle: string;
  connected: number;
  anonymous: number;
  addon: number;
  fork: number;
  stats: Stats;
  names: NameStats;
}

function tile(value: string | number, label: string): string {
  return `<div class="tile"><b>${value}</b><span>${label}</span></div>`;
}

function table(title: string, column: string, rows: [string, number][]): string {
  const body =
    rows.length === 0
      ? "<tr><td class=\"muted\" colspan=\"2\">None yet</td></tr>"
      : rows.map(([value, count]) => `<tr><td>${esc(value)}</td><td class="n">${count}</td></tr>`).join("");
  return `<section><h2>${title}</h2><table><thead><tr><th>${column}</th><th class="n">Installs</th></tr></thead><tbody>${body}</tbody></table></section>`;
}

export function admin(view: AdminView): string {
  const stats = view.stats;
  const tiles = [
    tile(view.connected, `Apps connected now (${view.anonymous} without usage counts)`),
    tile(stats.today, "Users today"),
    tile(stats.week, "Users in 7 days"),
    tile(stats.month, "Users in 30 days"),
    tile(stats.accounts, "Accounts"),
    tile(stats.devices, "Signed-in devices"),
    tile(view.addon, "Add-on in the release list"),
    tile(view.fork, "Fork build in the release list"),
  ].join("");
  const tables = [
    table("App", "Version", stats.by_app),
    table("Add-on", "Version", stats.by_addon),
    table("Fork", "Build", stats.by_fork),
    table("OS", "OS", stats.by_os),
    table("Tabs opened (30 days)", "Tab", stats.by_tab),
  ].join("");
  const names = view.names;
  const nameTiles = [tile(names.direct, "Names"), tile(names.users, "Users with names"), tile(names.held, "Names on 7-day hold")].join("");
  return layout(
    "Admin",
    "wide",
    `<div class="top"><h1>Usage</h1><form method="post" action="/admin/logout"><span class="muted">@${esc(view.handle)} · </span><button class="link" type="submit">Sign out</button></form></div>
<div class="tiles">${tiles}</div><div class="tables">${tables}</div>
<h1 class="next">Names</h1><div class="tiles">${nameTiles}</div>
<p class="muted" style="margin:28px 0 0">Versions and OS count installs seen in the last 30 days (${stats.installs}). Days are UTC.</p>`,
  );
}
