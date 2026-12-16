import { DurableObject } from "cloudflare:workers";
import * as pages from "./pages";
import { authorizeUrl, identify, type Identity } from "./discord";
import { Cloudflare, nameOk, publicIp, ZONE } from "./dns";
import { grantKey, signGrant, verify, type GrantKey } from "./keys";
import {
  HANDLE_COOLDOWN,
  NAMES_PER_USER,
  inviteUnusable,
  Store,
  type Activity,
  type Invite,
  type Mode,
  type Name,
  type User,
} from "./store";
import {
  DAY,
  Limiter,
  charCount,
  checkHandle,
  cleanName,
  deviceIdOf,
  hasControl,
  hex,
  manages,
  newInviteCode,
  newSecret,
  normalizeCode,
  now,
  parseDeviceId,
  parseRole,
  rank,
  sha256Hex,
  suggestHandle,
  unhex,
  type Role,
} from "./util";

export interface Env {
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
  PUBLIC_URL: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_CLIENT_SECRET?: string;
  FAKE_SIGN_IN?: string;
  GRANT_KEY: string;
  CLOUDFLARE_TOKEN?: string;
  CLOUDFLARE_ZONE?: string;
  ADMIN_USERS?: string;
  ADMIN_TOKEN?: string;
  UPDATES_URL?: string;
  PAUSED?: string;
}

export const IP_HEADER = "x-monolab-client-ip";
const UPDATES_URL = "https://github.com/chicodev11/Monolab/releases/download/updates/updates.json";
const UPDATES_EVERY = 5 * 60;
const LIVE_PER_USER = 12;
const APP_MOST = 50_000;
const APP_PER_IP = 16;
const APP_CONNECTS_PER_MINUTE = 20;
const FIRST_MESSAGE_WITHIN = 10;
const INVITE_MAX = 30 * DAY;
const INVITE_DEFAULT = 7 * DAY;
const NODE_CODE_SECS = 10 * 60;
const ADDR_FRESH = 15 * 60;
const GRANT_LIFE = 15 * 60;
const GRANT_KID = 1;
const ADMIN_COOKIE = "mnlab_admin";
const ADMIN_SESSION_SECS = 12 * 3600;
const HOST_ACTIVITY = [
  "server_started",
  "server_stopped",
  "server_crashed",
  "file_changed",
  "plugin_added",
  "studio_asset_added",
  "storage_added",
  "storage_used",
];
const TEXT_MAX = 32;
const NUMBER_MAX = 1_000_000_000;
const TABS_MOST = 40;
const EXPORT_BATCH = 500;
const MOVED_TABLES = [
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
];

class ApiError {
  constructor(
    public status: number,
    public code: string,
    public extra: Record<string, unknown> = {},
  ) {}
}

const bad = (code: string) => new ApiError(400, code);
const forbidden = (code: string) => new ApiError(403, code);
const conflict = (code: string, extra: Record<string, unknown> = {}) => new ApiError(409, code, extra);
const notFound = () => new ApiError(404, "not_found");
const slow = () => new ApiError(429, "slow_down");

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function html(body: string, status = 200, noStore = false): Response {
  const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
  if (noStore) headers["cache-control"] = "no-store";
  return new Response(body, { status, headers });
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

type Body = Record<string, unknown>;

function text(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new ApiError(422, "bad_request");
  return value;
}

function optText(body: Body, key: string): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ApiError(422, "bad_request");
  return value;
}

function bool(body: Body, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") throw new ApiError(422, "bad_request");
  return value;
}

function optNumber(body: Body, key: string, most = Number.MAX_SAFE_INTEGER): number | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > most) throw new ApiError(422, "bad_request");
  return value;
}

function userJson(user: User) {
  return {
    id: user.id,
    handle: user.handle,
    number: user.number,
    avatar: user.avatar,
    handle_change_after: user.handle_changed_at + HANDLE_COOLDOWN,
  };
}

function nameJson(name: Name) {
  return {
    name: name.name,
    address: `${name.name}.${ZONE}`,
    serverId: name.server_id,
    mode: name.mode,
    target: name.target,
    createdAt: name.created_at,
  };
}

function teamName(value: string): string {
  const name = value.trim();
  const count = charCount(name);
  if (count === 0 || count > 40 || hasControl(name)) throw bad("bad_name");
  return name;
}

function shortText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed !== "" && trimmed.length <= TEXT_MAX && /^[A-Za-z0-9._+-]+$/.test(trimmed) ? trimmed : null;
}

function smallNumber(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= NUMBER_MAX ? value : null;
}

interface Hello {
  app: string;
  addon: number;
  fork: number;
  os: string;
  install: string | null;
}

export function parseHello(raw: string): Hello | string {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw);
  } catch {
    return "bad_hello";
  }
  if (typeof value !== "object" || value === null) return "bad_hello";
  if (value.type !== "hello") return "hello_first";
  const app = shortText(value.app);
  const os = shortText(value.os);
  const addon = smallNumber(value.addon);
  const fork = smallNumber(value.fork);
  if (app === null || os === null || addon === null || fork === null) return "bad_hello";
  let install: string | null = null;
  if (value.install !== undefined && value.install !== null) {
    if (typeof value.install !== "string" || !/^[0-9a-f]{32}$/.test(value.install)) return "bad_hello";
    install = value.install;
  }
  return { app, addon, fork, os, install };
}

export function parseTabs(value: Record<string, unknown>): [string, number][] | null {
  const counts = value.counts;
  if (typeof counts !== "object" || counts === null || Array.isArray(counts)) return null;
  const entries = Object.entries(counts as Record<string, unknown>);
  if (entries.length === 0 || entries.length > TABS_MOST) return null;
  const out: [string, number][] = [];
  for (const [tab, opens] of entries) {
    if (!/^[a-z0-9-]{1,24}$/.test(tab)) return null;
    if (typeof opens !== "number" || !Number.isInteger(opens) || opens < 1 || opens > 10_000) return null;
    out.push([tab, opens]);
  }
  return out;
}

export function manifestNumbers(raw: string, before: [number, number]): [number, number] {
  try {
    const value = JSON.parse(raw) as { addon?: { version?: unknown }; fork?: { build?: unknown } };
    const ok = (one: unknown) => typeof one === "number" && Number.isInteger(one) && one >= 0;
    return [ok(value.addon?.version) ? (value.addon!.version as number) : before[0], ok(value.fork?.build) ? (value.fork!.build as number) : before[1]];
  } catch {
    return before;
  }
}

export function maySetRole(actor: Role, current: Role, next: Role, samePerson: boolean): string | null {
  if (!manages(actor)) return "forbidden";
  if (samePerson) return "self";
  if (current === "owner") return "owner";
  if (next === "owner") return "use_transfer";
  if (actor === "admin" && current === "admin") return "peer";
  if (rank(next) > rank(actor)) return "above_you";
  return null;
}

export function mayRemove(actor: Role, target: Role): string | null {
  if (!manages(actor)) return "forbidden";
  if (target === "owner") return "owner";
  if (actor === "admin" && target === "admin") return "peer";
  return null;
}

interface LiveTag {
  kind: "live";
  opened: number;
  user?: string;
  device?: string;
}

interface AppTag {
  kind: "app";
  opened: number;
  hello: boolean;
  install: string | null;
}

interface Me {
  user: User;
  device: string;
  tokenHash: string;
}

interface Ctx {
  request: Request;
  url: URL;
  ip: string;
  params: string[];
}

type Handler = (ctx: Ctx) => Promise<Response>;

export class Hub extends DurableObject<Env> {
  private store: Store;
  private limits = new Limiter();
  private key: Promise<GrantKey> | null = null;
  private routes: [string, RegExp, Handler][];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(ctx.storage);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + 5_000);
    });
    const r = (method: string, pattern: string, handler: Handler): [string, RegExp, Handler] => [
      method,
      new RegExp(`^${pattern.replace(/\{[a-z]+\}/g, "([^/]+)")}$`),
      handler,
    ];
    this.routes = [
      r("GET", "/admin", (c) => this.adminPage(c)),
      r("GET", "/admin/login", (c) => this.adminLogin(c)),
      r("POST", "/admin/logout", (c) => this.adminLogout(c)),
      r("POST", "/v2/admin/notify-updates", (c) => this.notifyUpdates(c)),
      r("POST", "/v2/admin/import", (c) => this.importRows(c)),
      r("GET", "/v2/admin/export", (c) => this.exportRows(c)),
      r("GET", "/v2/app", (c) => this.appSocket(c)),
      r("GET", "/invite/{code}", (c) => this.invitePage(c)),
      r("GET", "/auth/callback/{provider}", (c) => this.authCallback(c)),
      r("GET", "/auth/done", async () => html(pages.signedIn())),
      r("GET", "/auth/{provider}", (c) => this.authStart(c)),
      r("POST", "/v2/auth/begin", (c) => this.authBegin(c)),
      r("POST", "/v2/auth/poll", (c) => this.authPoll(c)),
      r("POST", "/v2/auth/finish", (c) => this.authFinish(c)),
      r("POST", "/v2/auth/logout", (c) => this.logout(c)),
      r("GET", "/v2/handles/{handle}", (c) => this.handleCheck(c)),
      r("GET", "/v2/me", (c) => this.meGet(c)),
      r("PATCH", "/v2/me", (c) => this.mePatch(c)),
      r("DELETE", "/v2/me", (c) => this.meDelete(c)),
      r("GET", "/v2/me/devices", (c) => this.devicesGet(c)),
      r("DELETE", "/v2/me/devices/{id}", (c) => this.deviceDelete(c)),
      r("POST", "/v2/me/nodes", (c) => this.nodeCode(c)),
      r("POST", "/v2/nodes/pair", (c) => this.nodePair(c)),
      r("POST", "/v2/teams", (c) => this.teamCreate(c)),
      r("GET", "/v2/teams/{team}", (c) => this.teamGet(c)),
      r("PATCH", "/v2/teams/{team}", (c) => this.teamPatch(c)),
      r("DELETE", "/v2/teams/{team}", (c) => this.teamDelete(c)),
      r("POST", "/v2/teams/{team}/transfer", (c) => this.teamTransfer(c)),
      r("POST", "/v2/teams/{team}/members", (c) => this.memberInvite(c)),
      r("PATCH", "/v2/teams/{team}/members/{user}", (c) => this.memberPatch(c)),
      r("DELETE", "/v2/teams/{team}/members/{user}", (c) => this.memberDelete(c)),
      r("GET", "/v2/me/invites", (c) => this.myInvites(c)),
      r("POST", "/v2/me/invites/{team}", (c) => this.myInviteAnswer(c)),
      r("GET", "/v2/teams/{team}/invites", (c) => this.invitesList(c)),
      r("POST", "/v2/teams/{team}/invites", (c) => this.inviteCreate(c)),
      r("DELETE", "/v2/teams/{team}/invites/{id}", (c) => this.inviteDelete(c)),
      r("GET", "/v2/teams/{team}/requests", (c) => this.requestsList(c)),
      r("POST", "/v2/teams/{team}/requests/{user}", (c) => this.requestAnswer(c)),
      r("GET", "/v2/teams/{team}/activity", (c) => this.activityList(c)),
      r("POST", "/v2/teams/{team}/activity", (c) => this.activityPost(c)),
      r("POST", "/v2/teams/{team}/servers", (c) => this.serverAttach(c)),
      r("DELETE", "/v2/teams/{team}/servers/{id}", (c) => this.serverDetach(c)),
      r("PUT", "/v2/me/addr", (c) => this.addrPut(c)),
      r("POST", "/v2/grants", (c) => this.grants(c)),
      r("GET", "/v2/keys", () => this.keys()),
      r("GET", "/v2/invites/{code}", (c) => this.invitePreview(c)),
      r("POST", "/v2/invites/{code}/accept", (c) => this.inviteAccept(c)),
      r("GET", "/v2/ws", (c) => this.liveSocket(c)),
      r("POST", "/v2/crash", (c) => this.crashReport(c)),
      r("GET", "/v2/me/names", (c) => this.namesGet(c)),
      r("PUT", "/v2/me/names/{name}", (c) => this.namePut(c)),
      r("DELETE", "/v2/me/names/{name}", (c) => this.nameDelete(c)),
      r("GET", "/v2/names/{name}", (c) => this.nameCheck(c)),
    ];
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const ip = request.headers.get(IP_HEADER) ?? "0.0.0.0";
    let pathMatched = false;
    for (const [method, pattern, handler] of this.routes) {
      const found = url.pathname.match(pattern);
      if (!found) continue;
      pathMatched = true;
      if (method !== request.method) continue;
      try {
        return await handler({ request, url, ip, params: found.slice(1).map((one) => decodeURIComponent(one)) });
      } catch (error) {
        if (error instanceof ApiError) return json({ error: error.code, ...error.extra }, error.status);
        console.error("[accounts]", error);
        return json({ error: "server" }, 500);
      }
    }
    return pathMatched ? new Response(null, { status: 405 }) : json({ error: "not_found" }, 404);
  }

  private get publicUrl(): string {
    return this.env.PUBLIC_URL.replace(/\/+$/, "");
  }

  private get fakeSignIn(): boolean {
    const url = this.publicUrl;
    return this.env.FAKE_SIGN_IN === "1" && (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost"));
  }

  private get discordReady(): boolean {
    return Boolean(this.env.DISCORD_CLIENT_SECRET);
  }

  private redirectUrl(provider: string): string {
    return `${this.publicUrl}/auth/callback/${provider}`;
  }

  private dns(): Pick<Cloudflare, "point" | "clear"> | null {
    if (this.fakeSignIn && this.env.CLOUDFLARE_TOKEN === "fake") return { point: async () => {}, clear: async () => {} };
    return this.env.CLOUDFLARE_TOKEN && this.env.CLOUDFLARE_ZONE ? new Cloudflare(this.env.CLOUDFLARE_TOKEN, this.env.CLOUDFLARE_ZONE) : null;
  }

  private grantKey(): Promise<GrantKey> {
    if (!this.key) this.key = grantKey(this.env.GRANT_KEY ?? "");
    return this.key;
  }

  private isAdmin(user: User): boolean {
    return (this.env.ADMIN_USERS ?? "")
      .split(",")
      .map((one) => one.trim())
      .filter((one) => one !== "")
      .some((one) => one === user.id || (/^\d+$/.test(one) && Number(one) === user.number && user.number !== 0));
  }

  private async body(ctx: Ctx): Promise<Body> {
    const raw = await ctx.request.text();
    if (raw.length > 16 * 1024) throw new ApiError(413, "too_big");
    try {
      const value = JSON.parse(raw);
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
      return value as Body;
    } catch {
      throw new ApiError(400, "bad_request");
    }
  }

  private async me(ctx: Ctx): Promise<Me> {
    const header = ctx.request.headers.get("authorization") ?? "";
    if (!header.startsWith("Bearer ")) throw new ApiError(401, "signed_out");
    const tokenHash = await sha256Hex(header.slice(7).trim());
    const found = this.store.session(tokenHash, now());
    if (!found) throw new ApiError(401, "signed_out");
    return { user: found.user, device: found.device, tokenHash };
  }

  private roleIn(team: string, me: Me): Role {
    const role = this.store.role(team, me.user.id);
    if (!role) throw notFound();
    return role;
  }

  private managerIn(team: string, me: Me): Role {
    const role = this.roleIn(team, me);
    if (!manages(role)) throw forbidden("forbidden");
    return role;
  }

  private liveSockets(): { ws: WebSocket; tag: LiveTag }[] {
    const out: { ws: WebSocket; tag: LiveTag }[] = [];
    for (const ws of this.ctx.getWebSockets("live")) {
      const tag = ws.deserializeAttachment() as LiveTag | null;
      if (tag?.user && ws.readyState === WebSocket.OPEN) out.push({ ws, tag });
    }
    return out;
  }

  private send(people: string[], message: unknown) {
    const wanted = new Set(people);
    const raw = JSON.stringify(message);
    for (const { ws, tag } of this.liveSockets()) {
      if (tag.user && wanted.has(tag.user)) {
        try {
          ws.send(raw);
        } catch {}
      }
    }
  }

  private isOnline(person: string, except?: WebSocket): boolean {
    return this.liveSockets().some(({ ws, tag }) => tag.user === person && ws !== except);
  }

  private kickDevice(device: string) {
    const users = new Set<string>();
    const closing: WebSocket[] = [];
    for (const { ws, tag } of this.liveSockets()) {
      if (tag.device === device && tag.user) {
        users.add(tag.user);
        closing.push(ws);
      }
    }
    for (const ws of closing) {
      ws.serializeAttachment({ kind: "live", opened: 0 } satisfies LiveTag);
      try {
        ws.close(1000, "signed_out");
      } catch {}
    }
    for (const person of users) {
      if (!this.isOnline(person)) this.send(this.store.teammates(person), { type: "presence", user: person, online: false });
    }
  }

  private teamChanged(team: string, also: string[] = []) {
    const version = this.store.bump(team);
    if (version === null) return;
    const people = this.store.members(team).map((one) => one.user.id).concat(also);
    this.send(people, { type: "team_changed", team, version });
  }

  private teamsChangedFor(user: string) {
    for (const { team } of this.store.teamsOf(user)) this.teamChanged(team.id);
  }

  private notice(people: string[], kind: string, data: unknown) {
    this.send(people, { type: "notice", kind, data });
  }

  private activityJson(item: Activity) {
    const actor = item.actor ? (this.store.user(item.actor)?.handle ?? null) : null;
    let data: unknown = null;
    try {
      data = JSON.parse(item.data);
    } catch {}
    return { id: item.id, actor, kind: item.kind, data, at: item.at };
  }

  private record(team: string, actor: string | null, kind: string, data: unknown, at: number, server: string | null = null) {
    const item = this.store.recordFor(team, server, actor, kind, data, at);
    const people = this.store.members(team).map((one) => one.user.id);
    this.send(people, { type: "activity", team, item: this.activityJson(item) });
  }

  private managers(team: string): string[] {
    return this.store
      .members(team)
      .filter((one) => manages(one.role))
      .map((one) => one.user.id);
  }

  private inviteJson(invite: Invite) {
    return {
      id: invite.code_hash,
      prefix: invite.prefix,
      role: invite.role,
      created_by: this.store.user(invite.created_by)?.handle ?? null,
      created_at: invite.created_at,
      expires: invite.expires,
      max_uses: invite.max_uses,
      uses: invite.uses,
      needs_approval: invite.needs_approval,
    };
  }

  private async newSession(user: string, device: string, at: number): Promise<string | null> {
    const token = newSecret();
    return this.store.openSession(await sha256Hex(token), user, device, at) ? token : null;
  }

  private async authBegin(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`begin:${ctx.ip}`, 10, 60)) throw slow();
    const body = await this.body(ctx);
    const providerText = text(body, "provider");
    const provider = providerText === "discord" && this.discordReady ? "discord" : providerText === "fake" && this.fakeSignIn ? "fake" : null;
    if (!provider) throw bad("bad_provider");
    const port = optNumber(body, "port", 65535);
    if (port === null) throw new ApiError(422, "bad_request");
    if (port < 1024) throw bad("bad_port");
    const at = now();
    const signedAt = optNumber(body, "at");
    if (signedAt === null) throw new ApiError(422, "bad_request");
    if (Math.abs(signedAt - at) > 300) throw bad("clock");
    const key = unhex(text(body, "public_key"));
    if (!key || key.length !== 32) throw bad("bad_key");
    const signature = unhex(text(body, "signature"));
    if (!signature || signature.length !== 64) throw bad("bad_signature");
    if (!(await verify(key, `monolab-login-v1\n${provider}\n${signedAt}`, signature))) throw bad("bad_signature");
    const device = await deviceIdOf(key);
    if (!this.store.deviceSeen(device, hex(key), cleanName(text(body, "device_name")), at)) throw forbidden("device_revoked");
    this.store.sweep(at);
    const loginId = newSecret();
    const pollSecret = newSecret();
    this.store.run(
      "INSERT INTO logins (id, device, provider, poll_hash, state, verifier, created, port, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      loginId, device, provider, await sha256Hex(pollSecret), newSecret(), newSecret(), at, port, newSecret(),
    );
    return json({ login_id: loginId, poll_secret: pollSecret, url: `${this.publicUrl}/auth/${provider}?login=${loginId}` });
  }

  private async authStart(ctx: Ctx): Promise<Response> {
    const provider = ctx.params[0];
    const loginId = ctx.url.searchParams.get("login") ?? "";
    const login = this.store.one("SELECT state, verifier FROM logins WHERE id = ? AND provider = ? AND result IS NULL", loginId, provider);
    if (!login) return html(pages.failed("expired"));
    if (provider === "discord") {
      if (!this.discordReady) return html(pages.failed("server"));
      return redirect(await authorizeUrl(this.env.DISCORD_CLIENT_ID, String(login.state), String(login.verifier), this.redirectUrl("discord")));
    }
    if (provider === "fake" && this.fakeSignIn) {
      const subject = ctx.url.searchParams.get("subject") ?? "1";
      const name = ctx.url.searchParams.get("name") ?? `user${subject}`;
      return this.backToApp(loginId, { subject, name, avatar: null });
    }
    return html(pages.failed("server"));
  }

  private backToApp(loginId: string, identity: Identity): Response {
    const login = this.store.one("SELECT port, proof FROM logins WHERE id = ? AND result IS NULL AND identity IS NULL", loginId);
    if (!login) return html(pages.failed("expired"));
    this.store.run("UPDATE logins SET identity = ? WHERE id = ?", JSON.stringify(identity), loginId);
    return redirect(`http://127.0.0.1:${login.port}/monolab-login?login=${loginId}&proof=${login.proof}`);
  }

  private async authCallback(ctx: Ctx): Promise<Response> {
    if (ctx.params[0] !== "discord" || !this.discordReady) return html(pages.failed("server"));
    const state = ctx.url.searchParams.get("state") ?? "";
    const code = ctx.url.searchParams.get("code");
    const error = ctx.url.searchParams.get("error");
    if (state !== "") {
      const web = this.store.one("SELECT verifier FROM web_logins WHERE state = ?", state);
      if (web) {
        this.store.run("DELETE FROM web_logins WHERE state = ?", state);
        if (!code || error) return html(pages.failed("denied"), 200, true);
        try {
          const identity = await identify(this.env.DISCORD_CLIENT_ID, this.env.DISCORD_CLIENT_SECRET!, code, String(web.verifier), this.redirectUrl("discord"));
          return await this.adminSignedIn("discord", identity);
        } catch (failure) {
          console.error("[accounts] discord (admin):", failure);
          return html(pages.failed("server"), 502, true);
        }
      }
    }
    const login =
      state === "" ? null : this.store.one("SELECT id, verifier FROM logins WHERE state = ? AND result IS NULL AND identity IS NULL", state);
    if (!login) return html(pages.failed("expired"));
    const loginId = String(login.id);
    const fail = (reason: string) => {
      this.store.run("UPDATE logins SET result = ? WHERE id = ?", JSON.stringify({ failed: reason }), loginId);
      return html(pages.failed(reason));
    };
    if (!code || error) return fail("denied");
    try {
      const identity = await identify(this.env.DISCORD_CLIENT_ID, this.env.DISCORD_CLIENT_SECRET!, code, String(login.verifier), this.redirectUrl("discord"));
      return this.backToApp(loginId, identity);
    } catch (failure) {
      console.error("[accounts] discord:", failure);
      return fail("server");
    }
  }

  private async authPoll(ctx: Ctx): Promise<Response> {
    const body = await this.body(ctx);
    const loginId = text(body, "login_id");
    const pollSecret = text(body, "poll_secret");
    const proof = optText(body, "proof") ?? "";
    if (!this.limits.allow(`poll:${loginId}`, 60, 60)) throw slow();
    const login = this.store.one("SELECT * FROM logins WHERE id = ?", loginId);
    if (!login || String(login.poll_hash) !== (await sha256Hex(pollSecret))) return json({ state: "failed", reason: "expired" });
    if (login.result !== null) {
      this.store.run("DELETE FROM logins WHERE id = ?", loginId);
      const result = JSON.parse(String(login.result)) as { failed?: string };
      return json({ state: "failed", reason: result.failed ?? "server" });
    }
    const proven = proof !== "" && proof === String(login.proof);
    if (!proven || login.identity === null) return json({ state: "waiting" });
    const identity = JSON.parse(String(login.identity)) as Identity;
    const at = now();
    const device = String(login.device);
    const provider = String(login.provider);
    this.store.run("DELETE FROM logins WHERE id = ?", loginId);
    const known = this.store.userByIdentity(provider, identity.subject);
    if (known?.disabled) return json({ state: "failed", reason: "disabled" });
    if (known) {
      this.store.setAvatar(known.user.id, identity.avatar);
      const token = await this.newSession(known.user.id, device, at);
      if (!token) return json({ state: "failed", reason: "too_many_devices" });
      return json({ state: "signed_in", token, user: userJson({ ...known.user, avatar: identity.avatar }) });
    }
    const ticket = newSecret();
    this.store.run(
      "INSERT INTO signups (ticket_hash, device, provider, subject, avatar, created) VALUES (?, ?, ?, ?, ?, ?)",
      await sha256Hex(ticket), device, provider, identity.subject, identity.avatar, at,
    );
    return json({ state: "needs_handle", ticket, suggested: suggestHandle(identity.name) });
  }

  private async handleCheck(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`handle:${ctx.ip}`, 60, 60)) throw slow();
    const checked = checkHandle(ctx.params[0]);
    if (!checked.ok) return json({ ok: false, reason: checked.reason });
    if (!this.store.handleFree(checked.value, null, now())) return json({ ok: false, handle: checked.value, reason: "taken" });
    return json({ ok: true, handle: checked.value });
  }

  private async authFinish(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`finish:${ctx.ip}`, 30, 60)) throw slow();
    const body = await this.body(ctx);
    const checked = checkHandle(text(body, "handle"));
    if (!checked.ok) throw bad(checked.reason);
    const at = now();
    this.store.sweep(at);
    const ticketHash = await sha256Hex(text(body, "ticket"));
    const signup = this.store.one("SELECT * FROM signups WHERE ticket_hash = ?", ticketHash);
    if (!signup) throw bad("expired");
    const user = this.store.createUser(checked.value, signup.avatar === null ? null : String(signup.avatar), String(signup.provider), String(signup.subject), at);
    if (!user) throw conflict("taken");
    this.store.run("DELETE FROM signups WHERE ticket_hash = ?", ticketHash);
    const token = await this.newSession(user.id, String(signup.device), at);
    if (!token) throw conflict("too_many_devices");
    return json({ token, user: userJson(user) });
  }

  private async logout(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    this.store.closeSession(me.tokenHash);
    this.kickDevice(me.device);
    return noContent();
  }

  private async meGet(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const teams = this.store.teamsOf(me.user.id).map(({ team, role }) => ({ id: team.id, name: team.name, role, version: team.version }));
    return json({ user: userJson(me.user), device: me.device, teams });
  }

  private async mePatch(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const body = await this.body(ctx);
    const checked = checkHandle(text(body, "handle"));
    if (!checked.ok) throw bad(checked.reason);
    if (checked.value === me.user.handle) return json({ user: userJson(me.user) });
    const at = now();
    const next = me.user.handle_changed_at + HANDLE_COOLDOWN;
    if (at < next) throw conflict("too_soon", { next });
    if (!this.store.changeHandle(me.user, checked.value, at)) throw conflict("taken");
    const user = this.store.user(me.user.id);
    if (!user) throw notFound();
    for (const { team } of this.store.teamsOf(user.id)) {
      this.record(team.id, user.id, "handle_changed", { from: me.user.handle, to: user.handle }, at);
      this.teamChanged(team.id);
    }
    return json({ user: userJson(user) });
  }

  private async meDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const at = now();
    const teams = this.store.teamsOf(me.user.id);
    if (teams.some(({ role }) => role === "owner")) throw conflict("owns_team");
    const devices = this.store.devicesOf(me.user.id);
    for (const { team } of teams) this.record(team.id, null, "member_left", { user: me.user.handle }, at);
    if (!this.store.deleteUser(me.user, at)) throw conflict("owns_team");
    for (const device of devices) this.kickDevice(device.id);
    for (const { team } of teams) this.teamChanged(team.id);
    return noContent();
  }

  private async devicesGet(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const devices = this.store.devicesOf(me.user.id).map((device) => ({ ...device, this: device.id === me.device }));
    return json({ devices });
  }

  private async deviceDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.store.revokeDevice(me.user.id, ctx.params[0], now())) throw notFound();
    this.kickDevice(ctx.params[0]);
    this.teamsChangedFor(me.user.id);
    return noContent();
  }

  private async nodeCode(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.limits.allow(`node-code:${me.user.id}`, 10, 60)) throw slow();
    const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const secret = newSecret();
    let code = "";
    for (let at = 0; at < 10; at++) code += letters[secret.charCodeAt(at) % letters.length];
    const at = now();
    this.store.sweep(at);
    this.store.run("INSERT OR REPLACE INTO node_codes (code_hash, user_id, until) VALUES (?, ?, ?)", await sha256Hex(code), me.user.id, at + NODE_CODE_SECS);
    return json({ code, expires: at + NODE_CODE_SECS });
  }

  private async nodePair(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`node-pair:${ctx.ip}`, 10, 60)) throw slow();
    const body = await this.body(ctx);
    const code = text(body, "code").trim().toUpperCase();
    const key = unhex(text(body, "public_key"));
    if (!key || key.length !== 32) throw bad("bad_key");
    const signature = unhex(text(body, "signature"));
    if (!signature || signature.length !== 64) throw bad("bad_signature");
    if (!(await verify(key, `monolab-node-pair-v1\n${code}`, signature))) throw bad("bad_signature");
    const at = now();
    this.store.sweep(at);
    const codeHash = await sha256Hex(code);
    const found = this.store.one("SELECT user_id FROM node_codes WHERE code_hash = ?", codeHash);
    if (!found) throw bad("expired");
    this.store.run("DELETE FROM node_codes WHERE code_hash = ?", codeHash);
    const user = String(found.user_id);
    const device = await deviceIdOf(key);
    const name = cleanName(text(body, "name"));
    if (!this.store.deviceSeen(device, hex(key), name, at)) throw forbidden("device_revoked");
    const token = await this.newSession(user, device, at);
    if (!token) throw conflict("too_many_devices");
    this.store.setNode(device);
    this.notice([user], "node_paired", { device, name });
    return json({ token, device });
  }

  private teamAnswer(teamId: string, me: Me): Response {
    const role = this.roleIn(teamId, me);
    const team = this.store.team(teamId);
    if (!team) throw notFound();
    const online = new Set(this.liveSockets().map(({ tag }) => tag.user));
    const members = this.store.members(teamId).map((member) => ({ ...userJson(member.user), role: member.role, online: online.has(member.user.id) }));
    const waiting = manages(role) ? this.store.joinRequests(teamId).length : 0;
    const at = now();
    const servers = this.store.teamServers(teamId).map((server) => {
      const host = server.host_user ? this.store.user(server.host_user) : null;
      const node = this.store.isNode(server.host_device);
      const hostOnline = node
        ? this.store.exists("SELECT 1 FROM addrs WHERE device = ? AND at > ?", server.host_device, at - ADDR_FRESH)
        : server.host_user !== null && online.has(server.host_user);
      return {
        id: server.id,
        name: server.name,
        instance_id: server.instance_id,
        host_device: server.host_device,
        host: host?.handle ?? null,
        host_online: hostOnline,
        node,
        mine: server.host_device === me.device,
      };
    });
    return json({ id: team.id, name: team.name, owner: team.owner, version: team.version, role, members, servers, waiting });
  }

  private async teamCreate(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const name = teamName(text(await this.body(ctx), "name"));
    const at = now();
    const team = this.store.createTeam(me.user.id, name, at);
    if (!team) throw conflict("too_many_teams");
    this.record(team.id, me.user.id, "team_created", { name: team.name }, at);
    return this.teamAnswer(team.id, me);
  }

  private async teamGet(ctx: Ctx): Promise<Response> {
    return this.teamAnswer(ctx.params[0], await this.me(ctx));
  }

  private async teamPatch(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    this.managerIn(team, me);
    const name = teamName(text(await this.body(ctx), "name"));
    const old = this.store.team(team);
    if (!old) throw notFound();
    if (old.name !== name) {
      this.store.renameTeam(team, name);
      this.record(team, me.user.id, "team_renamed", { from: old.name, to: name }, now());
      this.teamChanged(team);
    }
    return this.teamAnswer(team, me);
  }

  private async teamDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    if (this.roleIn(team, me) !== "owner") throw forbidden("forbidden");
    const old = this.store.team(team);
    if (!old) throw notFound();
    const people = this.store.members(team).map((one) => one.user.id);
    this.store.deleteTeam(team);
    this.notice(people, "team_deleted", { team, name: old.name });
    return noContent();
  }

  private async teamTransfer(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    if (this.roleIn(team, me) !== "owner") throw forbidden("forbidden");
    const target = text(await this.body(ctx), "user");
    if (this.store.role(team, target) !== "admin") throw conflict("not_admin");
    const to = this.store.user(target);
    if (!to) throw notFound();
    this.store.transfer(team, me.user.id, to.id);
    this.record(team, me.user.id, "owner_changed", { to: to.handle }, now());
    this.teamChanged(team);
    return this.teamAnswer(team, me);
  }

  private async memberPatch(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const [team, user] = ctx.params;
    const actor = this.roleIn(team, me);
    const next = parseRole(text(await this.body(ctx), "role"));
    if (!next) throw bad("bad_role");
    const current = this.store.role(team, user);
    if (!current) throw notFound();
    const refused = maySetRole(actor, current, next, user === me.user.id);
    if (refused) throw forbidden(refused);
    if (next !== current) {
      const target = this.store.user(user);
      if (!target) throw notFound();
      this.store.setRole(team, user, next);
      this.record(team, me.user.id, "role_changed", { user: target.handle, from: current, to: next }, now());
      this.teamChanged(team);
      this.notice([user], "role_changed", { team, role: next });
    }
    return this.teamAnswer(team, me);
  }

  private async memberDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const [team, user] = ctx.params;
    const actor = this.roleIn(team, me);
    const at = now();
    const name = this.store.team(team)?.name ?? "";
    if (user === me.user.id) {
      if (actor === "owner") throw conflict("owner_cannot_leave");
      this.store.removeMember(team, user);
      this.record(team, me.user.id, "member_left", { user: me.user.handle }, at);
      this.teamChanged(team, [user]);
      return noContent();
    }
    const target = this.store.role(team, user);
    if (!target) throw notFound();
    const refused = mayRemove(actor, target);
    if (refused) throw forbidden(refused);
    const handle = this.store.user(user)?.handle ?? "";
    this.store.removeMember(team, user);
    this.record(team, me.user.id, "member_removed", { user: handle }, at);
    this.teamChanged(team, [user]);
    this.notice([user], "removed", { team, name });
    return noContent();
  }

  private async memberInvite(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    const actor = this.managerIn(team, me);
    const body = await this.body(ctx);
    const role = parseRole(text(body, "role"));
    if (!role || role === "owner") throw bad("bad_role");
    if (rank(role) > rank(actor)) throw forbidden("above_you");
    const who = text(body, "who").trim().replace(/^@+/, "").toLowerCase();
    const person = /^\d{8}$/.test(who) ? this.store.userByNumber(Number(who)) : this.store.userByHandle(who);
    if (!person) throw new ApiError(404, "no_such_user");
    if (this.store.role(team, person.id)) throw conflict("already_member");
    const at = now();
    this.store.invitePerson(team, person.id, role, me.user.id, at, at + INVITE_MAX);
    const name = this.store.team(team)?.name ?? "";
    this.record(team, me.user.id, "person_invited", { user: person.handle, role }, at);
    this.notice([person.id], "invited", { team, name, by: me.user.handle, role });
    return json({ user: userJson(person), role });
  }

  private async myInvites(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const invites = this.store.invitesFor(me.user.id, now()).map(({ team, role, by }) => ({
      team: team.id,
      name: team.name,
      role,
      by: this.store.user(by)?.handle ?? null,
    }));
    return json({ invites });
  }

  private async myInviteAnswer(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    const accept = bool(await this.body(ctx), "accept");
    const at = now();
    const role = this.store.answerInvite(team, me.user.id, accept, at);
    if (!role) throw notFound();
    const name = this.store.team(team)?.name ?? "";
    if (accept) {
      this.record(team, me.user.id, "member_joined", { user: me.user.handle, role }, at);
      this.teamChanged(team);
    }
    return json({ state: accept ? "joined" : "declined", team, name });
  }

  private async inviteCreate(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    const actor = this.managerIn(team, me);
    const body = await this.body(ctx);
    const role = parseRole(text(body, "role"));
    if (!role || role === "owner") throw bad("bad_role");
    if (rank(role) > rank(actor)) throw forbidden("above_you");
    const lasts = optNumber(body, "expires_in") ?? INVITE_DEFAULT;
    if (lasts < 60 || lasts > INVITE_MAX) throw bad("bad_expiry");
    const maxUses = optNumber(body, "max_uses", 4_294_967_295);
    if (maxUses !== null && (maxUses < 1 || maxUses > 1000)) throw bad("bad_uses");
    const approval = body.needs_approval;
    if (approval !== undefined && approval !== null && typeof approval !== "boolean") throw new ApiError(422, "bad_request");
    const at = now();
    const code = newInviteCode();
    const invite: Invite = {
      code_hash: await sha256Hex(code),
      prefix: code.slice(0, 4),
      team,
      role,
      created_by: me.user.id,
      created_at: at,
      expires: at + lasts,
      max_uses: maxUses,
      uses: 0,
      needs_approval: typeof approval === "boolean" ? approval : true,
      revoked: false,
    };
    if (!this.store.openInvite(invite, at)) throw conflict("too_many_invites");
    return json({ ...this.inviteJson(invite), code, url: `${this.publicUrl}/invite/${code}` });
  }

  private async invitesList(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    this.managerIn(ctx.params[0], me);
    return json({ invites: this.store.openInvites(ctx.params[0], now()).map((one) => this.inviteJson(one)) });
  }

  private async inviteDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const [team, id] = ctx.params;
    this.managerIn(team, me);
    if (!unhex(id)) throw notFound();
    if (!this.store.revokeInvite(team, id.toLowerCase(), now())) throw notFound();
    return noContent();
  }

  private async findInvite(raw: string): Promise<{ code: string; invite: Invite } | null> {
    const last = raw.trim().replace(/\/+$/, "").split("/").pop() ?? "";
    const code = normalizeCode(last);
    if (!code) return null;
    const invite = this.store.invite(await sha256Hex(code));
    return invite ? { code, invite } : null;
  }

  private async invitePreview(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`preview:${ctx.ip}`, 30, 60)) throw slow();
    const found = await this.findInvite(ctx.params[0]);
    if (!found) return json({ valid: false, reason: "not_found" });
    const reason = inviteUnusable(found.invite, now());
    if (reason) return json({ valid: false, reason });
    const team = this.store.team(found.invite.team);
    if (!team) throw notFound();
    return json({
      valid: true,
      team: { id: team.id, name: team.name, members: this.store.members(team.id).length },
      by: this.store.user(found.invite.created_by)?.handle ?? null,
      role: found.invite.role,
      needs_approval: found.invite.needs_approval,
      expires: found.invite.expires,
    });
  }

  private async inviteAccept(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.limits.allow(`accept:${me.user.id}`, 20, 3600)) throw slow();
    const at = now();
    const found = await this.findInvite(ctx.params[0]);
    if (!found) throw new ApiError(410, "not_found");
    const joined = this.store.useInvite(found.invite.code_hash, me.user.id, at);
    if (!joined) throw new ApiError(410, inviteUnusable(found.invite, at) ?? "not_found");
    const name = this.store.team(found.invite.team)?.name ?? "";
    switch (joined.kind) {
      case "joined":
        this.record(joined.team, me.user.id, "member_joined", { user: me.user.handle, role: joined.role }, at);
        this.teamChanged(joined.team);
        return json({ state: "joined", team: joined.team, name });
      case "requested":
        this.notice(this.managers(joined.team), "join_request", { team: joined.team, name, user: me.user.handle });
        return json({ state: "waiting", team: joined.team, name });
      case "waiting":
        return json({ state: "waiting", team: joined.team, name });
      default:
        return json({ state: "member", team: joined.team, name });
    }
  }

  private async requestsList(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    this.managerIn(ctx.params[0], me);
    const requests = this.store.joinRequests(ctx.params[0]).map((one) => ({ user: userJson(one.user), role: one.role, created_at: one.created_at }));
    return json({ requests });
  }

  private async requestAnswer(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const [team, user] = ctx.params;
    this.managerIn(team, me);
    const accept = bool(await this.body(ctx), "accept");
    const at = now();
    const role = this.store.answerRequest(team, user, accept, me.user.id, at);
    if (!role) throw notFound();
    const name = this.store.team(team)?.name ?? "";
    if (accept) {
      const handle = this.store.user(user)?.handle ?? "";
      this.record(team, me.user.id, "member_joined", { user: handle, role }, at);
      this.teamChanged(team);
      this.notice([user], "joined", { team, name });
    } else {
      this.notice([user], "rejected", { team, name });
    }
    return noContent();
  }

  private async activityList(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    this.roleIn(ctx.params[0], me);
    const raw = ctx.url.searchParams.get("before");
    const before = raw !== null && /^-?\d+$/.test(raw) ? Number(raw) : null;
    return json({ items: this.store.activity(ctx.params[0], before, 50).map((item) => this.activityJson(item)) });
  }

  private async activityPost(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    this.roleIn(team, me);
    const body = await this.body(ctx);
    const serverId = text(body, "server");
    const kind = text(body, "kind");
    if (!HOST_ACTIVITY.includes(kind)) throw bad("bad_kind");
    const data = body.data === undefined || body.data === null ? {} : body.data;
    if (typeof data !== "object" || Array.isArray(data) || JSON.stringify(data).length > 1024) throw bad("too_big");
    if (!this.limits.allow(`activity:${me.device}`, 60, 60)) throw slow();
    const server = this.store.teamServers(team).find((one) => one.id === serverId);
    if (!server) throw notFound();
    if (server.host_device !== me.device) throw forbidden("not_host");
    this.record(team, me.user.id, kind, { ...(data as Record<string, unknown>), server: server.name }, now(), server.id);
    return noContent();
  }

  private async serverAttach(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const team = ctx.params[0];
    this.managerIn(team, me);
    const body = await this.body(ctx);
    const instance = text(body, "instance_id").trim();
    if (instance === "" || new TextEncoder().encode(instance).length > 128 || hasControl(instance)) throw bad("bad_server");
    const name = teamName(text(body, "name"));
    const at = now();
    const wanted = (optText(body, "host") ?? "").trim();
    let host = me.device;
    if (wanted !== "" && wanted !== me.device) {
      if (!this.store.isNodeOf(wanted, me.user.id)) throw forbidden("not_your_node");
      host = wanted;
    }
    const server = this.store.attachServer(team, host, instance, name, at);
    if (!server) throw conflict("already_attached");
    this.record(team, me.user.id, "server_attached", { server: name }, at, server.id);
    this.teamChanged(team);
    return this.teamAnswer(team, me);
  }

  private async serverDetach(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const [team, id] = ctx.params;
    const role = this.roleIn(team, me);
    const server = this.store.teamServers(team).find((one) => one.id === id);
    if (!server) throw notFound();
    if (!manages(role) && server.host_device !== me.device) throw forbidden("forbidden");
    this.store.detachServer(team, id);
    this.record(team, me.user.id, "server_detached", { server: server.name }, now());
    this.teamChanged(team);
    return noContent();
  }

  private async addrPut(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.limits.allow(`addr:${me.device}`, 30, 60)) throw slow();
    const body = await this.body(ctx);
    const addr = body.addr;
    if (addr === undefined) throw new ApiError(422, "bad_request");
    const raw = JSON.stringify(addr);
    if (typeof addr !== "object" || addr === null || Array.isArray(addr) || raw.length > 4096) throw bad("bad_addr");
    this.store.run(
      "INSERT INTO addrs (device, addr, at) VALUES (?, ?, ?) ON CONFLICT (device) DO UPDATE SET addr = excluded.addr, at = excluded.at",
      me.device, raw, now(),
    );
    return noContent();
  }

  private async grants(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    const teamId = text(await this.body(ctx), "team");
    const role = this.roleIn(teamId, me);
    if (!this.limits.allow(`grants:${me.device}`, 30, 60)) throw slow();
    const team = this.store.team(teamId);
    if (!team) throw notFound();
    const device = parseDeviceId(me.device);
    if (!device) throw bad("bad_device");
    const at = now();
    const byHost = new Map<string, ReturnType<Store["teamServers"]>>();
    for (const server of this.store.teamServers(team.id)) {
      if (server.host_device === me.device) continue;
      const list = byHost.get(server.host_device) ?? [];
      list.push(server);
      byHost.set(server.host_device, list);
    }
    const key = await this.grantKey();
    const out = [];
    for (const host of [...byHost.keys()].sort()) {
      const servers = byHost.get(host)!;
      const hostId = parseDeviceId(host);
      if (!hostId) continue;
      const grant = {
        v: 1,
        kid: GRANT_KID,
        user: me.user.id,
        handle: me.user.handle,
        device,
        team: team.id,
        team_version: team.version,
        role,
        host: hostId,
        servers: servers.map((one) => one.instance_id),
        iat: at,
        exp: at + GRANT_LIFE,
      };
      const addrRow = this.store.one("SELECT addr FROM addrs WHERE device = ? AND at > ?", host, at - ADDR_FRESH);
      let addr: unknown = null;
      if (addrRow) {
        try {
          addr = JSON.parse(String(addrRow.addr));
        } catch {}
      }
      const hostUser = servers[0]?.host_user;
      out.push({
        host_device: host,
        host: hostUser ? (this.store.user(hostUser)?.handle ?? null) : null,
        addr,
        grant: await signGrant(grant, key),
        exp: grant.exp,
        servers: servers.map((one) => ({ id: one.id, instance_id: one.instance_id, name: one.name })),
      });
    }
    return json({ team: team.id, version: team.version, role, grants: out });
  }

  private async keys(): Promise<Response> {
    const key = await this.grantKey();
    return json({ keys: [{ kid: GRANT_KID, public_key: key.publicHex }] });
  }

  private async crashReport(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`crash:${ctx.ip}`, 5, 3600)) throw slow();
    const body = await this.body(ctx);
    const version = text(body, "version");
    const os = text(body, "os");
    const kind = text(body, "kind");
    const message = text(body, "message");
    const detail = optText(body, "detail") ?? "";
    const short = (value: string, most: number) => value.trim() !== "" && charCount(value) <= most && !hasControl(value);
    if (!short(version, 32) || !short(os, 64)) throw bad("bad_crash");
    if (kind !== "panic" && kind !== "ui") throw bad("bad_crash");
    if (message.trim() === "" || charCount(message) > 1_000 || charCount(detail) > 12_000) throw bad("crash_too_big");
    const id = this.store.addCrash({ version: version.trim(), os: os.trim(), kind, message, detail }, now());
    return json({ ok: true, id });
  }

  private async namesGet(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    return json({ names: this.store.namesOf(me.user.id).map(nameJson), most: NAMES_PER_USER });
  }

  private async namePut(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.limits.allow(`names:${me.device}`, 30, 60)) throw slow();
    const checked = nameOk(ctx.params[0]);
    if (!checked.ok) throw bad(checked.reason);
    const name = checked.value;
    const body = await this.body(ctx);
    const modeText = text(body, "mode");
    const serverId = text(body, "serverId");
    if (modeText !== "direct" && modeText !== "relay") throw bad("bad_mode");
    const mode: Mode = modeText;
    if (mode === "relay") throw new ApiError(503, "relay_off");
    if (serverId === "" || new TextEncoder().encode(serverId).length > 128) throw bad("bad_server");
    const dns = this.dns();
    if (!dns) throw new ApiError(503, "names_off");
    const port = optNumber(body, "port", 65535) ?? 25565;
    if (port === 0) throw bad("bad_port");
    const given = optText(body, "ip");
    const ip = given !== null && this.fakeSignIn ? given : ctx.ip;
    if (!publicIp(ip) && !this.fakeSignIn) throw bad("no_public_ip");
    const target = ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`;
    const before = this.store.name(name);
    const mine = before && before.user === me.user.id ? before : null;
    const claimed = this.store.claimName(me.user.id, name, serverId, mode, target, now());
    if (typeof claimed === "string") throw conflict(claimed, claimed === "limit" ? { most: NAMES_PER_USER } : {});
    const changed = !mine || mine.mode !== mode || mine.target !== target;
    if (changed) {
      try {
        await dns.point(name, ip, port);
      } catch (error) {
        console.error(`[names] ${name}:`, error);
        this.store.putBackName(mine, me.user.id, name);
        throw new ApiError(502, "dns_failed");
      }
    }
    return json(nameJson(claimed));
  }

  private async nameDelete(ctx: Ctx): Promise<Response> {
    const me = await this.me(ctx);
    if (!this.limits.allow(`names:${me.device}`, 30, 60)) throw slow();
    const checked = nameOk(ctx.params[0]);
    if (!checked.ok) throw bad(checked.reason);
    const held = this.store.name(checked.value);
    if (!held || held.user !== me.user.id) throw notFound();
    const dns = this.dns();
    if (dns && held.mode === "direct") {
      try {
        await dns.clear(checked.value);
      } catch (error) {
        console.error(`[names] ${checked.value}:`, error);
        throw new ApiError(502, "dns_failed");
      }
    }
    this.store.releaseName(me.user.id, checked.value, now());
    return noContent();
  }

  private async nameCheck(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`namecheck:${ctx.ip}`, 60, 60)) throw slow();
    const checked = nameOk(ctx.params[0]);
    if (!checked.ok) return json({ free: false, reason: checked.reason });
    const reason = this.store.nameStatus(checked.value, now());
    return reason ? json({ free: false, name: checked.value, reason }) : json({ free: true, name: checked.value });
  }

  private async invitePage(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`preview:${ctx.ip}`, 30, 60)) return html(pages.inviteUnusable("slow"), 429);
    const found = await this.findInvite(ctx.params[0]);
    if (!found) return html(pages.inviteUnusable("not_found"), 404);
    const reason = inviteUnusable(found.invite, now());
    if (reason) return html(pages.inviteUnusable(reason), 410);
    return html(
      pages.invite({
        code: found.code,
        team: this.store.team(found.invite.team)?.name ?? "",
        by: this.store.user(found.invite.created_by)?.handle ?? "",
        role: found.invite.role,
        members: this.store.members(found.invite.team).length,
        needsApproval: found.invite.needs_approval,
      }),
    );
  }

  private cookieToken(ctx: Ctx): string | null {
    for (const pair of (ctx.request.headers.get("cookie") ?? "").split(";")) {
      const at = pair.indexOf("=");
      if (at < 0) continue;
      if (pair.slice(0, at).trim() !== ADMIN_COOKIE) continue;
      const value = pair.slice(at + 1).trim();
      return value !== "" && value.length <= 128 ? value : null;
    }
    return null;
  }

  private withCookie(response: Response, value: string, maxAge: number): Response {
    const headers = new Headers(response.headers);
    headers.append("set-cookie", `${ADMIN_COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  }

  private async adminPage(ctx: Ctx): Promise<Response> {
    const at = now();
    const token = this.cookieToken(ctx);
    const user = token ? this.store.adminSession(await sha256Hex(token), at) : null;
    if (!user) return html(pages.adminLogin(), 200, true);
    if (!this.isAdmin(user)) return html(pages.adminForbidden(), 403, true);
    const apps = this.ctx.getWebSockets("app").map((ws) => ws.deserializeAttachment() as AppTag | null).filter((tag) => tag?.hello);
    const [addon, fork] = this.updates();
    return html(
      pages.admin({
        handle: user.handle,
        connected: apps.length,
        anonymous: apps.filter((tag) => tag?.install === null).length,
        addon,
        fork,
        stats: this.store.stats(at),
        names: this.store.nameStats(at),
      }),
      200,
      true,
    );
  }

  private async adminLogin(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`admin:${ctx.ip}`, 10, 60)) return html(pages.failed("slow"), 429, true);
    if (!this.discordReady) {
      if (this.fakeSignIn) {
        return this.adminSignedIn("fake", { subject: ctx.url.searchParams.get("subject") ?? "1", name: "", avatar: null });
      }
      return html(pages.failed("server"), 503, true);
    }
    const at = now();
    this.store.sweep(at);
    const waiting = Number(this.store.one("SELECT COUNT(*) AS n FROM web_logins")?.n ?? 0);
    if (waiting >= 1_000) return html(pages.failed("slow"), 429, true);
    const state = newSecret();
    const verifier = newSecret();
    this.store.run("INSERT INTO web_logins (state, verifier, created) VALUES (?, ?, ?)", state, verifier, at);
    return redirect(await authorizeUrl(this.env.DISCORD_CLIENT_ID, state, verifier, this.redirectUrl("discord")));
  }

  private async adminSignedIn(provider: string, identity: Identity): Promise<Response> {
    const known = this.store.userByIdentity(provider, identity.subject);
    const user = known && !known.disabled ? known.user : null;
    if (!user || !this.isAdmin(user)) return html(pages.adminForbidden(), 403, true);
    const token = newSecret();
    this.store.openAdminSession(await sha256Hex(token), user.id, now());
    return this.withCookie(redirect("/admin"), token, ADMIN_SESSION_SECS);
  }

  private async adminLogout(ctx: Ctx): Promise<Response> {
    const token = this.cookieToken(ctx);
    if (token) this.store.closeAdminSession(await sha256Hex(token));
    return this.withCookie(redirect("/admin"), "", 0);
  }

  private operator(ctx: Ctx): boolean {
    const secret = this.env.ADMIN_TOKEN ?? "";
    return secret.length >= 32 && ctx.request.headers.get("authorization") === `Bearer ${secret}`;
  }

  private async notifyUpdates(ctx: Ctx): Promise<Response> {
    if (!this.operator(ctx)) return new Response(null, { status: 404 });
    await this.readUpdates();
    return noContent();
  }

  private async importRows(ctx: Ctx): Promise<Response> {
    if (!this.operator(ctx)) return new Response(null, { status: 404 });
    const raw = await ctx.request.text();
    if (raw.length > 4 * 1024 * 1024) throw new ApiError(413, "too_big");
    let body: { table?: unknown; rows?: unknown };
    try {
      body = JSON.parse(raw);
    } catch {
      throw bad("bad_request");
    }
    const table = typeof body.table === "string" ? body.table : "";
    if (!MOVED_TABLES.includes(table) || !Array.isArray(body.rows)) throw bad("bad_table");
    const columns = new Set(this.store.all(`PRAGMA table_info(${table})`).map((one) => String(one.name)));
    let written = 0;
    this.store.tx(() => {
      for (const row of body.rows as Record<string, SqlStorageValue>[]) {
        const keys = Object.keys(row).filter((key) => columns.has(key));
        if (keys.length === 0) continue;
        this.store.run(
          `INSERT OR REPLACE INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
          ...keys.map((key) => row[key] ?? null),
        );
        written += 1;
      }
    });
    return json({ table, written });
  }

  private async exportRows(ctx: Ctx): Promise<Response> {
    if (!this.operator(ctx)) return new Response(null, { status: 404 });
    if (this.env.PAUSED !== "1") throw new ApiError(409, "not_paused");
    const table = ctx.url.searchParams.get("table") ?? "";
    const from = Number(ctx.url.searchParams.get("from") ?? "0");
    if (!MOVED_TABLES.includes(table) || !Number.isSafeInteger(from) || from < 0) throw bad("bad_table");
    const keys = this.store
      .all(`PRAGMA table_info(${table})`)
      .filter((one) => Number(one.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((one) => String(one.name));
    const rows = this.store.all(`SELECT * FROM ${table} ORDER BY ${keys.join(", ")} LIMIT ? OFFSET ?`, EXPORT_BATCH, from);
    const total = Number(this.store.all(`SELECT COUNT(*) AS total FROM ${table}`)[0].total);
    return json({ table, rows, total });
  }

  private updates(): [number, number] {
    try {
      const value = JSON.parse(this.store.getKv("updates") ?? "[0,0]") as [number, number];
      return [Number(value[0]) || 0, Number(value[1]) || 0];
    } catch {
      return [0, 0];
    }
  }

  private updatesMessage(): string {
    const [addon, fork] = this.updates();
    return JSON.stringify({ type: "updates", addon, fork });
  }

  private async readUpdates() {
    try {
      const answer = await fetch(this.env.UPDATES_URL || UPDATES_URL, {
        headers: { "user-agent": "monolab-accounts" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!answer.ok) throw new Error(`answer ${answer.status}`);
      const raw = await answer.text();
      if (raw.length > 1024 * 1024) throw new Error("too big");
      const before = this.updates();
      const next = manifestNumbers(raw, before);
      if (next[0] === before[0] && next[1] === before[1]) return;
      this.store.setKv("updates", JSON.stringify(next));
      const message = this.updatesMessage();
      for (const ws of this.ctx.getWebSockets("app")) {
        if ((ws.deserializeAttachment() as AppTag | null)?.hello) {
          try {
            ws.send(message);
          } catch {}
        }
      }
    } catch (error) {
      console.error("[accounts] release list:", error);
    }
  }

  async alarm() {
    const at = now();
    this.store.sweep(at);
    const lastPrune = Number(this.store.getKv("pruned") ?? "0");
    if (at - lastPrune >= DAY) {
      this.store.prune(at);
      this.store.setKv("pruned", String(at));
    }
    for (const ws of this.ctx.getWebSockets()) {
      const tag = ws.deserializeAttachment() as LiveTag | AppTag | null;
      const waiting = !tag || (tag.kind === "live" ? !tag.user : !tag.hello);
      if (waiting && at - (tag?.opened ?? 0) > FIRST_MESSAGE_WITHIN) {
        try {
          ws.close(1008, "first message");
        } catch {}
      }
    }
    const lastRead = Number(this.store.getKv("updates_read") ?? "0");
    if (at - lastRead >= UPDATES_EVERY - 5) {
      this.store.setKv("updates_read", String(at));
      await this.readUpdates();
    }
    await this.ctx.storage.setAlarm(Date.now() + UPDATES_EVERY * 1000);
  }

  private upgrade(ctx: Ctx, tags: string[], tag: LiveTag | AppTag): Response {
    if (ctx.request.headers.get("upgrade")?.toLowerCase() !== "websocket") return json({ error: "websocket" }, 426);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(tag);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async liveSocket(ctx: Ctx): Promise<Response> {
    return this.upgrade(ctx, ["live"], { kind: "live", opened: now() });
  }

  private async appSocket(ctx: Ctx): Promise<Response> {
    if (!this.limits.allow(`app:${ctx.ip}`, APP_CONNECTS_PER_MINUTE, 60)) throw slow();
    if (this.ctx.getWebSockets("app").length >= APP_MOST || this.ctx.getWebSockets(`ip:${ctx.ip}`).length >= APP_PER_IP) {
      throw new ApiError(503, "too_many");
    }
    return this.upgrade(ctx, ["app", `ip:${ctx.ip}`], { kind: "app", opened: now(), hello: false, install: null });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const tag = ws.deserializeAttachment() as LiveTag | AppTag | null;
    if (!tag) return;
    const raw = typeof message === "string" ? message : null;
    if (tag.kind === "app") return this.appMessage(ws, tag, raw);
    return this.liveMessage(ws, tag, raw);
  }

  private refuse(ws: WebSocket, code: string) {
    try {
      ws.send(JSON.stringify({ type: "error", code }));
      ws.close(1008, code);
    } catch {}
  }

  private appMessage(ws: WebSocket, tag: AppTag, raw: string | null) {
    if (raw === null || raw.length > 1024) return this.refuse(ws, "too_big");
    if (!tag.hello) {
      const hello = parseHello(raw);
      if (typeof hello === "string") return this.refuse(ws, hello);
      if (hello.install) this.store.installSeen({ id: hello.install, app: hello.app, addon: hello.addon, fork: hello.fork, os: hello.os }, now());
      ws.serializeAttachment({ ...tag, hello: true, install: hello.install } satisfies AppTag);
      ws.send(this.updatesMessage());
      return;
    }
    let value: Record<string, unknown> = {};
    try {
      value = JSON.parse(raw);
    } catch {}
    if (value?.type === "ping") ws.send('{"type":"pong"}');
    else if (value?.type === "tabs" && tag.install) {
      const counts = parseTabs(value);
      if (counts) this.store.tabsSeen(counts, now());
    }
  }

  private async liveMessage(ws: WebSocket, tag: LiveTag, raw: string | null) {
    if (raw === null || raw.length > 4096) return this.refuse(ws, "too_big");
    let value: Record<string, unknown> = {};
    try {
      value = JSON.parse(raw);
    } catch {}
    if (tag.user) {
      if (value?.type === "ping") ws.send('{"type":"pong"}');
      return;
    }
    const token = value?.type === "auth" && typeof value.token === "string" ? value.token : null;
    if (!token) return this.refuse(ws, "sign_in");
    const found = this.store.session(await sha256Hex(token), now());
    if (!found) return this.refuse(ws, "signed_out");
    const user = found.user;
    const mine = this.liveSockets().filter((one) => one.tag.user === user.id);
    if (mine.length >= LIVE_PER_USER) return this.refuse(ws, "too_many");
    ws.serializeAttachment({ kind: "live", opened: tag.opened, user: user.id, device: found.device } satisfies LiveTag);
    const teammates = this.store.teammates(user.id);
    ws.send(JSON.stringify({ type: "ready", user: { id: user.id, handle: user.handle } }));
    const online = new Set(this.liveSockets().map((one) => one.tag.user));
    for (const other of teammates) {
      if (other !== user.id && online.has(other)) ws.send(JSON.stringify({ type: "presence", user: other, online: true }));
    }
    if (mine.length === 0) this.send(teammates, { type: "presence", user: user.id, online: true });
  }

  async webSocketClose(ws: WebSocket) {
    this.left(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.left(ws);
  }

  private left(ws: WebSocket) {
    const tag = ws.deserializeAttachment() as LiveTag | AppTag | null;
    ws.serializeAttachment(null);
    try {
      ws.close(1000, "bye");
    } catch {}
    if (tag?.kind !== "live" || !tag.user) return;
    if (!this.isOnline(tag.user, ws)) this.send(this.store.teammates(tag.user), { type: "presence", user: tag.user, online: false });
  }
}
