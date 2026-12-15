import { DAY, newId, parseRole, random, type Role } from "./util";

export const SESSION_SECS = 30 * DAY;
export const HANDLE_COOLDOWN = 30 * DAY;
export const TEAMS_PER_OWNER = 10;
export const DEVICES_PER_USER = 10;
export const INVITES_PER_TEAM = 50;
export const ACTIVITY_KEEP = 90 * DAY;
export const SERVERS_PER_TEAM = 50;
export const CRASH_KEEP = 90 * DAY;
export const CRASH_MOST = 20_000;
export const INSTALL_KEEP_DAYS = 400;
export const ADMIN_SESSION_SECS = 12 * 3600;
export const NAMES_PER_USER = 3;
export const NAME_HOLD = 7 * DAY;

export interface User {
  id: string;
  handle: string;
  avatar: string | null;
  handle_changed_at: number;
  number: number;
}

export interface Device {
  id: string;
  name: string;
  created_at: number;
  last_seen: number;
  kind: string;
}

export interface Team {
  id: string;
  name: string;
  owner: string;
  version: number;
}

export interface Member {
  user: User;
  role: Role;
}

export interface Invite {
  code_hash: string;
  prefix: string;
  team: string;
  role: Role;
  created_by: string;
  created_at: number;
  expires: number;
  max_uses: number | null;
  uses: number;
  needs_approval: boolean;
  revoked: boolean;
}

export function inviteUnusable(invite: Invite, at: number): string | null {
  if (invite.revoked) return "revoked";
  if (at >= invite.expires) return "expired";
  if (invite.max_uses !== null && invite.uses >= invite.max_uses) return "used_up";
  return null;
}

export interface JoinRequest {
  user: User;
  role: Role;
  created_at: number;
}

export interface Activity {
  id: number;
  actor: string | null;
  kind: string;
  data: string;
  at: number;
}

export interface TeamServer {
  id: string;
  host_device: string;
  host_user: string | null;
  instance_id: string;
  name: string;
}

export interface CrashReport {
  version: string;
  os: string;
  kind: string;
  message: string;
  detail: string;
}

export interface InstallSeen {
  id: string;
  app: string;
  addon: number;
  fork: number;
  os: string;
}

export type Mode = "direct" | "relay";

export interface Name {
  name: string;
  user: string;
  server_id: string;
  mode: Mode;
  target: string;
  created_at: number;
}

export interface Stats {
  today: number;
  week: number;
  month: number;
  installs: number;
  accounts: number;
  devices: number;
  by_app: [string, number][];
  by_addon: [string, number][];
  by_fork: [string, number][];
  by_os: [string, number][];
  by_tab: [string, number][];
}

export interface NameStats {
  relay: number;
  direct: number;
  held: number;
  users: number;
}

export type Joined =
  | { kind: "joined"; team: string; role: Role }
  | { kind: "requested"; team: string }
  | { kind: "waiting"; team: string }
  | { kind: "already"; team: string };

type Row = Record<string, SqlStorageValue>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  avatar_url TEXT,
  handle_changed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER,
  number INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS users_number ON users (number);
CREATE TABLE IF NOT EXISTS oauth_identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE TABLE IF NOT EXISTS handle_holds (
  handle TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'app'
);
CREATE INDEX IF NOT EXISTS devices_user ON devices (user_id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_device ON sessions (device_id);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','developer','viewer')),
  added_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_user ON members (user_id);
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  host_device TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (host_device, instance_id)
);
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  prefix TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','developer','viewer')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  needs_approval INTEGER NOT NULL DEFAULT 1,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS invites_team ON invites (team_id);
CREATE TABLE IF NOT EXISTS join_requests (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  server_id TEXT,
  actor_id TEXT,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_team ON activity (team_id, id);
CREATE TABLE IF NOT EXISTS direct_invites (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','developer','viewer')),
  invited_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS direct_invites_user ON direct_invites (user_id);
CREATE TABLE IF NOT EXISTS installs (
  id TEXT PRIMARY KEY,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  app TEXT NOT NULL,
  addon INTEGER NOT NULL,
  fork INTEGER NOT NULL,
  os TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS install_days (
  day INTEGER NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (day, id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tab_days (
  day INTEGER NOT NULL,
  tab TEXT NOT NULL,
  opens INTEGER NOT NULL,
  PRIMARY KEY (day, tab)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS crash_reports (
  id INTEGER PRIMARY KEY,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  detail TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS names (
  name TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  server_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  released_at INTEGER
);
CREATE INDEX IF NOT EXISTS names_user ON names (user);
CREATE TABLE IF NOT EXISTS logins (
  id TEXT PRIMARY KEY,
  device TEXT NOT NULL,
  provider TEXT NOT NULL,
  poll_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  verifier TEXT NOT NULL,
  created INTEGER NOT NULL,
  result TEXT,
  port INTEGER NOT NULL,
  proof TEXT NOT NULL,
  identity TEXT
);
CREATE INDEX IF NOT EXISTS logins_state ON logins (state);
CREATE TABLE IF NOT EXISTS signups (
  ticket_hash TEXT PRIMARY KEY,
  device TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  avatar TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_logins (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS node_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS addrs (
  device TEXT PRIMARY KEY,
  addr TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const USER_COLS = "users.id AS id, users.handle AS handle, users.avatar_url AS avatar, users.handle_changed_at AS handle_changed_at, users.number AS number";
const INVITE_COLS = "code_hash, prefix, team_id, role, created_by, created_at, expires, max_uses, uses, needs_approval, revoked_at";
const NAME_COLS = "name, user, server_id, mode, target, created_at";

function num(value: SqlStorageValue): number {
  return typeof value === "number" ? value : value === null ? 0 : Number(value);
}

function str(value: SqlStorageValue): string {
  return value === null ? "" : String(value);
}

function opt(value: SqlStorageValue): string | null {
  return value === null ? null : String(value);
}

function userOf(row: Row): User {
  return { id: str(row.id), handle: str(row.handle), avatar: opt(row.avatar), handle_changed_at: num(row.handle_changed_at), number: num(row.number) };
}

function roleOf(value: SqlStorageValue): Role {
  return parseRole(value) ?? "viewer";
}

function inviteOf(row: Row): Invite {
  return {
    code_hash: str(row.code_hash),
    prefix: str(row.prefix),
    team: str(row.team_id),
    role: roleOf(row.role),
    created_by: str(row.created_by),
    created_at: num(row.created_at),
    expires: num(row.expires),
    max_uses: row.max_uses === null ? null : num(row.max_uses),
    uses: num(row.uses),
    needs_approval: num(row.needs_approval) !== 0,
    revoked: row.revoked_at !== null,
  };
}

function nameOf(row: Row): Name {
  return {
    name: str(row.name),
    user: str(row.user),
    server_id: str(row.server_id),
    mode: row.mode === "relay" ? "relay" : "direct",
    target: str(row.target),
    created_at: num(row.created_at),
  };
}

function teamOf(row: Row): Team {
  return { id: str(row.id), name: str(row.name), owner: str(row.owner_id), version: num(row.version) };
}

export class Store {
  private sql: SqlStorage;

  constructor(private storage: DurableObjectStorage) {
    this.sql = storage.sql;
    this.sql.exec(SCHEMA);
    for (const row of this.all("SELECT id FROM users WHERE number IS NULL ORDER BY created_at")) {
      this.sql.exec("UPDATE users SET number = ? WHERE id = ?", this.freeNumber(), str(row.id));
    }
  }

  all(query: string, ...args: SqlStorageValue[]): Row[] {
    return this.sql.exec(query, ...args).toArray() as Row[];
  }

  one(query: string, ...args: SqlStorageValue[]): Row | null {
    return this.all(query, ...args)[0] ?? null;
  }

  run(query: string, ...args: SqlStorageValue[]): number {
    return this.sql.exec(query, ...args).rowsWritten;
  }

  tx<T>(work: () => T): T {
    return this.storage.transactionSync(work);
  }

  exists(query: string, ...args: SqlStorageValue[]): boolean {
    return this.one(`SELECT EXISTS (${query}) AS yes`, ...args)?.yes === 1;
  }

  private freeNumber(): number {
    for (;;) {
      const bytes = random(4);
      const raw = ((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3];
      const number = 10_000_000 + (raw % 90_000_000);
      if (!this.exists("SELECT 1 FROM users WHERE number = ?", number)) return number;
    }
  }

  getKv(key: string): string | null {
    const row = this.one("SELECT value FROM kv WHERE key = ?", key);
    return row ? str(row.value) : null;
  }

  setKv(key: string, value: string) {
    this.run("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  deviceSeen(id: string, publicKey: string, name: string, at: number): boolean {
    const row = this.one("SELECT revoked_at FROM devices WHERE id = ?", id);
    if (row && row.revoked_at !== null) return false;
    this.run(
      `INSERT INTO devices (id, public_key, name, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?4)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`,
      id, publicKey, name, at,
    );
    return true;
  }

  devicesOf(user: string): Device[] {
    return this.all(
      "SELECT id, name, created_at, last_seen, kind FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen DESC",
      user,
    ).map((row) => ({ id: str(row.id), name: str(row.name), created_at: num(row.created_at), last_seen: num(row.last_seen), kind: str(row.kind) }));
  }

  setNode(device: string) {
    this.run("UPDATE devices SET kind = 'node' WHERE id = ?", device);
  }

  deviceActive(device: string): boolean {
    return this.exists("SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL", device);
  }

  isNode(device: string): boolean {
    return this.exists("SELECT 1 FROM devices WHERE id = ? AND kind = 'node' AND revoked_at IS NULL", device);
  }

  isNodeOf(device: string, user: string): boolean {
    return this.exists("SELECT 1 FROM devices WHERE id = ? AND user_id = ? AND kind = 'node' AND revoked_at IS NULL", device, user);
  }

  revokeDevice(user: string, device: string, at: number): boolean {
    return this.tx(() => {
      const changed = this.run("UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL", at, device, user);
      this.run("DELETE FROM sessions WHERE device_id = ?", device);
      if (changed > 0) this.run("DELETE FROM servers WHERE host_device = ?", device);
      return changed > 0;
    });
  }

  userByIdentity(provider: string, subject: string): { user: User; disabled: boolean } | null {
    const row = this.one(
      `SELECT ${USER_COLS}, users.disabled_at IS NOT NULL AS disabled FROM oauth_identities
       JOIN users ON users.id = oauth_identities.user_id WHERE provider = ? AND subject = ?`,
      provider, subject,
    );
    return row ? { user: userOf(row), disabled: num(row.disabled) !== 0 } : null;
  }

  user(id: string): User | null {
    const row = this.one(`SELECT ${USER_COLS} FROM users WHERE id = ?`, id);
    return row ? userOf(row) : null;
  }

  userByHandle(handle: string): User | null {
    const row = this.one(`SELECT ${USER_COLS} FROM users WHERE handle = ?`, handle);
    return row ? userOf(row) : null;
  }

  userByNumber(number: number): User | null {
    const row = this.one(`SELECT ${USER_COLS} FROM users WHERE number = ?`, number);
    return row ? userOf(row) : null;
  }

  invitePerson(team: string, user: string, role: Role, by: string, at: number, expires: number) {
    this.run(
      `INSERT INTO direct_invites (team_id, user_id, role, invited_by, created_at, expires) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by,
         created_at = excluded.created_at, expires = excluded.expires`,
      team, user, role, by, at, expires,
    );
  }

  invitesFor(user: string, at: number): { team: Team; role: Role; by: string }[] {
    return this.all(
      `SELECT teams.id AS id, teams.name AS name, teams.owner_id AS owner_id, teams.version AS version,
              direct_invites.role AS role, direct_invites.invited_by AS invited_by FROM direct_invites
       JOIN teams ON teams.id = direct_invites.team_id WHERE direct_invites.user_id = ? AND direct_invites.expires > ?
       ORDER BY direct_invites.created_at`,
      user, at,
    ).map((row) => ({ team: teamOf(row), role: roleOf(row.role), by: str(row.invited_by) }));
  }

  answerInvite(team: string, user: string, accept: boolean, at: number): Role | null {
    return this.tx(() => {
      const found = this.one("SELECT role, invited_by FROM direct_invites WHERE team_id = ? AND user_id = ? AND expires > ?", team, user, at);
      this.run("DELETE FROM direct_invites WHERE team_id = ? AND user_id = ?", team, user);
      const role = found ? parseRole(found.role) : null;
      if (accept && role && found) {
        this.run(
          "INSERT OR IGNORE INTO members (team_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)",
          team, user, role, str(found.invited_by), at,
        );
        this.run("DELETE FROM join_requests WHERE team_id = ? AND user_id = ?", team, user);
      }
      return role;
    });
  }

  handleFree(handle: string, user: string | null, at: number): boolean {
    if (this.one("SELECT id FROM users WHERE handle = ?", handle)) return false;
    const held = this.one("SELECT user_id FROM handle_holds WHERE handle = ? AND until > ?", handle, at);
    return !held || (user !== null && str(held.user_id) === user);
  }

  createUser(handle: string, avatar: string | null, provider: string, subject: string, at: number): User | null {
    return this.tx(() => {
      const busy =
        this.exists("SELECT 1 FROM users WHERE handle = ?", handle) ||
        this.exists("SELECT 1 FROM handle_holds WHERE handle = ? AND until > ?", handle, at);
      const known = this.exists("SELECT 1 FROM oauth_identities WHERE provider = ? AND subject = ?", provider, subject);
      if (busy || known) return null;
      const id = newId();
      const number = this.freeNumber();
      this.run(
        "INSERT INTO users (id, handle, avatar_url, handle_changed_at, created_at, number) VALUES (?1, ?2, ?3, ?4, ?4, ?5)",
        id, handle, avatar, at, number,
      );
      this.run("INSERT INTO oauth_identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)", provider, subject, id, at);
      return { id, handle, avatar, handle_changed_at: at, number };
    });
  }

  setAvatar(user: string, avatar: string | null) {
    this.run("UPDATE users SET avatar_url = ? WHERE id = ?", avatar, user);
  }

  changeHandle(user: User, handle: string, at: number): boolean {
    return this.tx(() => {
      const busy =
        this.exists("SELECT 1 FROM users WHERE handle = ?", handle) ||
        this.exists("SELECT 1 FROM handle_holds WHERE handle = ? AND until > ? AND user_id <> ?", handle, at, user.id);
      if (busy) return false;
      this.run("DELETE FROM handle_holds WHERE until <= ? OR handle = ?", at, handle);
      this.run("INSERT OR REPLACE INTO handle_holds (handle, user_id, until) VALUES (?, ?, ?)", user.handle, user.id, at + HANDLE_COOLDOWN);
      this.run("UPDATE users SET handle = ?, handle_changed_at = ? WHERE id = ?", handle, at, user.id);
      return true;
    });
  }

  deleteUser(user: User, at: number): boolean {
    return this.tx(() => {
      if (this.exists("SELECT 1 FROM teams WHERE owner_id = ?", user.id)) return false;
      this.run("INSERT OR REPLACE INTO handle_holds (handle, user_id, until) VALUES (?, ?, ?)", user.handle, user.id, at + HANDLE_COOLDOWN);
      this.run("UPDATE devices SET user_id = NULL WHERE user_id = ?", user.id);
      this.run("DELETE FROM sessions WHERE user_id = ?", user.id);
      this.run("DELETE FROM oauth_identities WHERE user_id = ?", user.id);
      this.run("DELETE FROM members WHERE user_id = ?", user.id);
      this.run("DELETE FROM join_requests WHERE user_id = ?", user.id);
      this.run("DELETE FROM direct_invites WHERE user_id = ?", user.id);
      this.run("DELETE FROM admin_sessions WHERE user_id = ?", user.id);
      this.run("DELETE FROM users WHERE id = ?", user.id);
      return true;
    });
  }

  openSession(tokenHash: string, user: string, device: string, at: number): boolean {
    return this.tx(() => {
      const owner = this.one("SELECT user_id FROM devices WHERE id = ?", device);
      if (!owner || opt(owner.user_id) !== user) {
        const count = num(this.one("SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND revoked_at IS NULL", user)?.n ?? 0);
        if (count >= DEVICES_PER_USER) return false;
        this.run("DELETE FROM sessions WHERE device_id = ?", device);
        this.run("UPDATE devices SET user_id = ? WHERE id = ?", user, device);
      }
      this.run(
        "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires) VALUES (?, ?, ?, ?, ?)",
        tokenHash, user, device, at, at + SESSION_SECS,
      );
      return true;
    });
  }

  session(tokenHash: string, at: number): { user: User; device: string } | null {
    const row = this.one(
      `SELECT ${USER_COLS}, sessions.device_id AS device_id, sessions.expires AS expires FROM sessions
       JOIN users ON users.id = sessions.user_id
       JOIN devices ON devices.id = sessions.device_id
       WHERE sessions.token_hash = ? AND sessions.expires > ?
         AND users.disabled_at IS NULL AND devices.revoked_at IS NULL AND devices.user_id = users.id`,
      tokenHash, at,
    );
    if (!row) return null;
    const device = str(row.device_id);
    if (num(row.expires) < at + SESSION_SECS - DAY) {
      this.run("UPDATE sessions SET expires = ? WHERE token_hash = ?", at + SESSION_SECS, tokenHash);
      this.run("UPDATE devices SET last_seen = ? WHERE id = ?", at, device);
    }
    return { user: userOf(row), device };
  }

  closeSession(tokenHash: string) {
    this.run("DELETE FROM sessions WHERE token_hash = ?", tokenHash);
  }

  createTeam(owner: string, name: string, at: number): Team | null {
    return this.tx(() => {
      const owned = num(this.one("SELECT COUNT(*) AS n FROM teams WHERE owner_id = ?", owner)?.n ?? 0);
      if (owned >= TEAMS_PER_OWNER) return null;
      const id = newId();
      this.run("INSERT INTO teams (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)", id, name, owner, at);
      this.run("INSERT INTO members (team_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)", id, owner, at);
      return { id, name, owner, version: 1 };
    });
  }

  team(id: string): Team | null {
    const row = this.one("SELECT id, name, owner_id, version FROM teams WHERE id = ?", id);
    return row ? teamOf(row) : null;
  }

  teamsOf(user: string): { team: Team; role: Role }[] {
    return this.all(
      `SELECT teams.id AS id, teams.name AS name, teams.owner_id AS owner_id, teams.version AS version, members.role AS role FROM members
       JOIN teams ON teams.id = members.team_id WHERE members.user_id = ? ORDER BY teams.created_at`,
      user,
    ).map((row) => ({ team: teamOf(row), role: roleOf(row.role) }));
  }

  role(team: string, user: string): Role | null {
    const row = this.one("SELECT role FROM members WHERE team_id = ? AND user_id = ?", team, user);
    return row ? parseRole(row.role) : null;
  }

  members(team: string): Member[] {
    return this.all(
      `SELECT ${USER_COLS}, members.role AS role FROM members JOIN users ON users.id = members.user_id
       WHERE members.team_id = ? ORDER BY members.created_at`,
      team,
    ).map((row) => ({ user: userOf(row), role: roleOf(row.role) }));
  }

  teammates(user: string): string[] {
    return this.all(
      "SELECT DISTINCT other.user_id AS id FROM members mine JOIN members other ON other.team_id = mine.team_id WHERE mine.user_id = ?",
      user,
    ).map((row) => str(row.id));
  }

  bump(team: string): number | null {
    const row = this.one("UPDATE teams SET version = version + 1 WHERE id = ? RETURNING version", team);
    return row ? num(row.version) : null;
  }

  renameTeam(team: string, name: string) {
    this.run("UPDATE teams SET name = ? WHERE id = ?", name, team);
  }

  deleteTeam(team: string) {
    this.tx(() => {
      for (const table of ["members", "servers", "invites", "join_requests", "activity", "direct_invites"]) {
        this.run(`DELETE FROM ${table} WHERE team_id = ?`, team);
      }
      this.run("DELETE FROM teams WHERE id = ?", team);
    });
  }

  setRole(team: string, user: string, role: Role) {
    this.run("UPDATE members SET role = ? WHERE team_id = ? AND user_id = ?", role, team, user);
  }

  removeMember(team: string, user: string) {
    this.tx(() => {
      this.run("DELETE FROM members WHERE team_id = ? AND user_id = ?", team, user);
      this.run("DELETE FROM servers WHERE team_id = ? AND host_device IN (SELECT id FROM devices WHERE user_id = ?)", team, user);
    });
  }

  attachServer(team: string, host: string, instance: string, name: string, at: number): TeamServer | null {
    const count = num(this.one("SELECT COUNT(*) AS n FROM servers WHERE team_id = ?", team)?.n ?? 0);
    if (count >= SERVERS_PER_TEAM) return null;
    const id = newId();
    const added = this.run(
      "INSERT OR IGNORE INTO servers (id, team_id, host_device, instance_id, name, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id, team, host, instance, name, at,
    );
    return added > 0 ? { id, host_device: host, host_user: null, instance_id: instance, name } : null;
  }

  detachServer(team: string, id: string): boolean {
    return this.run("DELETE FROM servers WHERE team_id = ? AND id = ?", team, id) > 0;
  }

  teamServers(team: string): TeamServer[] {
    return this.all(
      `SELECT s.id AS id, s.host_device AS host_device, d.user_id AS host_user, s.instance_id AS instance_id, s.name AS name FROM servers s
       JOIN devices d ON d.id = s.host_device AND d.revoked_at IS NULL
       JOIN members m ON m.team_id = s.team_id AND m.user_id = d.user_id
       WHERE s.team_id = ? ORDER BY s.created_at`,
      team,
    ).map((row) => ({
      id: str(row.id),
      host_device: str(row.host_device),
      host_user: opt(row.host_user),
      instance_id: str(row.instance_id),
      name: str(row.name),
    }));
  }

  transfer(team: string, from: string, to: string) {
    this.tx(() => {
      this.run("UPDATE teams SET owner_id = ? WHERE id = ?", to, team);
      this.run("UPDATE members SET role = 'admin' WHERE team_id = ? AND user_id = ?", team, from);
      this.run("UPDATE members SET role = 'owner' WHERE team_id = ? AND user_id = ?", team, to);
    });
  }

  openInvite(invite: Invite, at: number): boolean {
    const open = num(
      this.one(
        "SELECT COUNT(*) AS n FROM invites WHERE team_id = ? AND revoked_at IS NULL AND expires > ? AND (max_uses IS NULL OR uses < max_uses)",
        invite.team, at,
      )?.n ?? 0,
    );
    if (open >= INVITES_PER_TEAM) return false;
    this.run(
      `INSERT INTO invites (code_hash, prefix, team_id, role, created_by, created_at, expires, max_uses, needs_approval)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      invite.code_hash, invite.prefix, invite.team, invite.role, invite.created_by, invite.created_at, invite.expires, invite.max_uses,
      invite.needs_approval ? 1 : 0,
    );
    return true;
  }

  invite(codeHash: string): Invite | null {
    const row = this.one(`SELECT ${INVITE_COLS} FROM invites WHERE code_hash = ?`, codeHash);
    return row ? inviteOf(row) : null;
  }

  openInvites(team: string, at: number): Invite[] {
    return this.all(
      `SELECT ${INVITE_COLS} FROM invites WHERE team_id = ? AND revoked_at IS NULL AND expires > ?
       AND (max_uses IS NULL OR uses < max_uses) ORDER BY created_at DESC`,
      team, at,
    ).map(inviteOf);
  }

  revokeInvite(team: string, codeHash: string, at: number): boolean {
    return this.run("UPDATE invites SET revoked_at = ? WHERE team_id = ? AND code_hash = ? AND revoked_at IS NULL", at, team, codeHash) > 0;
  }

  useInvite(codeHash: string, user: string, at: number): Joined | null {
    return this.tx(() => {
      const row = this.one(`SELECT ${INVITE_COLS} FROM invites WHERE code_hash = ?`, codeHash);
      if (!row) return null;
      const invite = inviteOf(row);
      if (inviteUnusable(invite, at)) return null;
      if (this.exists("SELECT 1 FROM members WHERE team_id = ? AND user_id = ?", invite.team, user)) return { kind: "already", team: invite.team };
      if (this.exists("SELECT 1 FROM join_requests WHERE team_id = ? AND user_id = ?", invite.team, user)) {
        return { kind: "waiting", team: invite.team };
      }
      this.run("UPDATE invites SET uses = uses + 1 WHERE code_hash = ?", codeHash);
      if (invite.needs_approval) {
        this.run(
          "INSERT INTO join_requests (team_id, user_id, code_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
          invite.team, user, codeHash, invite.role, at,
        );
        return { kind: "requested", team: invite.team };
      }
      this.run(
        "INSERT INTO members (team_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)",
        invite.team, user, invite.role, invite.created_by, at,
      );
      return { kind: "joined", team: invite.team, role: invite.role };
    });
  }

  joinRequests(team: string): JoinRequest[] {
    return this.all(
      `SELECT ${USER_COLS}, join_requests.role AS role, join_requests.created_at AS created_at FROM join_requests
       JOIN users ON users.id = join_requests.user_id WHERE join_requests.team_id = ? ORDER BY join_requests.created_at`,
      team,
    ).map((row) => ({ user: userOf(row), role: roleOf(row.role), created_at: num(row.created_at) }));
  }

  answerRequest(team: string, user: string, accept: boolean, by: string, at: number): Role | null {
    return this.tx(() => {
      const row = this.one("SELECT role FROM join_requests WHERE team_id = ? AND user_id = ?", team, user);
      const role = row ? parseRole(row.role) : null;
      if (!role) return null;
      this.run("DELETE FROM join_requests WHERE team_id = ? AND user_id = ?", team, user);
      if (accept) {
        this.run("INSERT OR IGNORE INTO members (team_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)", team, user, role, by, at);
      }
      return role;
    });
  }

  recordFor(team: string, server: string | null, actor: string | null, kind: string, data: unknown, at: number): Activity {
    this.run("DELETE FROM activity WHERE at < ?", Math.max(0, at - ACTIVITY_KEEP));
    const text = JSON.stringify(data);
    const row = this.one(
      "INSERT INTO activity (team_id, server_id, actor_id, kind, data, at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      team, server, actor, kind, text, at,
    );
    return { id: num(row?.id ?? 0), actor, kind, data: text, at };
  }

  activity(team: string, before: number | null, most: number): Activity[] {
    return this.all(
      "SELECT id, actor_id, kind, data, at FROM activity WHERE team_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
      team, before ?? Number.MAX_SAFE_INTEGER, most,
    ).map((row) => ({ id: num(row.id), actor: opt(row.actor_id), kind: str(row.kind), data: str(row.data), at: num(row.at) }));
  }

  addCrash(report: CrashReport, at: number): number {
    this.run("DELETE FROM crash_reports WHERE at < ?", Math.max(0, at - CRASH_KEEP));
    this.run("DELETE FROM crash_reports WHERE id IN (SELECT id FROM crash_reports ORDER BY id DESC LIMIT -1 OFFSET ?)", CRASH_MOST - 1);
    const row = this.one(
      "INSERT INTO crash_reports (version, os, kind, message, detail, at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      report.version, report.os, report.kind, report.message, report.detail, at,
    );
    return num(row?.id ?? 0);
  }

  installSeen(seen: InstallSeen, at: number) {
    this.run(
      `INSERT INTO installs (id, first_seen, last_seen, app, addon, fork, os) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (id) DO UPDATE SET last_seen = excluded.last_seen, app = excluded.app, addon = excluded.addon,
       fork = excluded.fork, os = excluded.os`,
      seen.id, at, seen.app, seen.addon, seen.fork, seen.os,
    );
    this.run("INSERT OR IGNORE INTO install_days (day, id) VALUES (?, ?)", Math.floor(at / DAY), seen.id);
  }

  tabsSeen(counts: [string, number][], at: number) {
    const day = Math.floor(at / DAY);
    for (const [tab, opens] of counts) {
      this.run(
        `INSERT INTO tab_days (day, tab, opens) VALUES (?, ?, ?)
         ON CONFLICT (day, tab) DO UPDATE SET opens = opens + excluded.opens`,
        day, tab, opens,
      );
    }
  }

  prune(at: number) {
    const firstDay = Math.max(0, Math.floor(at / DAY) - INSTALL_KEEP_DAYS);
    this.run("DELETE FROM install_days WHERE day < ?", firstDay);
    this.run("DELETE FROM tab_days WHERE day < ?", firstDay);
    this.run("DELETE FROM installs WHERE last_seen < ?", Math.max(0, at - INSTALL_KEEP_DAYS * DAY));
    this.run("DELETE FROM admin_sessions WHERE expires <= ?", at);
    this.run("DELETE FROM sessions WHERE expires <= ?", at);
  }

  sweep(at: number) {
    this.run("DELETE FROM logins WHERE created <= ?", at - 10 * 60);
    this.run("DELETE FROM signups WHERE created <= ?", at - 30 * 60);
    this.run("DELETE FROM web_logins WHERE created <= ?", at - 10 * 60);
    this.run("DELETE FROM node_codes WHERE until <= ?", at);
    this.run("DELETE FROM addrs WHERE at <= ?", at - 15 * 60);
  }

  stats(at: number): Stats {
    const today = Math.floor(at / DAY);
    const recent = Math.max(0, at - 30 * DAY);
    const count = (query: string, ...args: SqlStorageValue[]) => num(this.one(query, ...args)?.n ?? 0);
    const usersSince = "SELECT COUNT(DISTINCT id) AS n FROM install_days WHERE day >= ?";
    const group = (column: string): [string, number][] =>
      this.all(
        `SELECT CAST(${column} AS TEXT) AS v, COUNT(*) AS n FROM installs WHERE last_seen >= ? GROUP BY ${column} ORDER BY COUNT(*) DESC, ${column} DESC LIMIT 50`,
        recent,
      ).map((row) => [str(row.v), num(row.n)]);
    return {
      today: count(usersSince, today),
      week: count(usersSince, today - 6),
      month: count(usersSince, today - 29),
      installs: count("SELECT COUNT(*) AS n FROM installs WHERE last_seen >= ?", recent),
      accounts: count("SELECT COUNT(*) AS n FROM users WHERE disabled_at IS NULL"),
      devices: count("SELECT COUNT(*) AS n FROM devices WHERE user_id IS NOT NULL AND revoked_at IS NULL"),
      by_app: group("app"),
      by_addon: group("addon"),
      by_fork: group("fork"),
      by_os: group("os"),
      by_tab: this.all("SELECT tab, SUM(opens) AS n FROM tab_days WHERE day >= ? GROUP BY tab ORDER BY SUM(opens) DESC, tab LIMIT 100", today - 29).map(
        (row) => [str(row.tab), num(row.n)],
      ),
    };
  }

  openAdminSession(tokenHash: string, user: string, at: number) {
    this.run("DELETE FROM admin_sessions WHERE expires <= ?", at);
    this.run("INSERT INTO admin_sessions (token_hash, user_id, expires) VALUES (?, ?, ?)", tokenHash, user, at + ADMIN_SESSION_SECS);
  }

  adminSession(tokenHash: string, at: number): User | null {
    const row = this.one(
      `SELECT ${USER_COLS} FROM admin_sessions JOIN users ON users.id = admin_sessions.user_id
       WHERE admin_sessions.token_hash = ? AND admin_sessions.expires > ? AND users.disabled_at IS NULL`,
      tokenHash, at,
    );
    return row ? userOf(row) : null;
  }

  closeAdminSession(tokenHash: string) {
    this.run("DELETE FROM admin_sessions WHERE token_hash = ?", tokenHash);
  }

  claimName(user: string, name: string, serverId: string, mode: Mode, target: string, at: number): Name | string {
    return this.tx(() => {
      const row = this.one("SELECT user, released_at, created_at FROM names WHERE name = ?", name);
      let createdAt = at;
      let renewing = false;
      if (row) {
        const owner = str(row.user);
        const released = row.released_at === null ? null : num(row.released_at);
        if (released === null && owner !== user) return "taken";
        if (released !== null && owner !== user && at < released + NAME_HOLD) return "held";
        if (released === null && owner === user) {
          createdAt = num(row.created_at);
          renewing = true;
        }
      }
      if (!renewing) {
        const count = num(this.one("SELECT COUNT(*) AS n FROM names WHERE user = ? AND released_at IS NULL", user)?.n ?? 0);
        if (count >= NAMES_PER_USER) return "limit";
      }
      this.run(
        `INSERT INTO names (name, user, server_id, mode, target, created_at, released_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
         ON CONFLICT(name) DO UPDATE SET user = ?2, server_id = ?3, mode = ?4, target = ?5, created_at = ?6, released_at = NULL`,
        name, user, serverId, mode, target, createdAt,
      );
      return { name, user, server_id: serverId, mode, target, created_at: createdAt };
    });
  }

  putBackName(before: Name | null, user: string, name: string) {
    if (before) {
      this.run("UPDATE names SET server_id = ?, mode = ?, target = ? WHERE name = ? AND user = ?", before.server_id, before.mode, before.target, before.name, before.user);
    } else {
      this.run("DELETE FROM names WHERE name = ? AND user = ?", name, user);
    }
  }

  namesOf(user: string): Name[] {
    return this.all(`SELECT ${NAME_COLS} FROM names WHERE user = ? AND released_at IS NULL ORDER BY created_at, name`, user).map(nameOf);
  }

  name(name: string): Name | null {
    const row = this.one(`SELECT ${NAME_COLS} FROM names WHERE name = ? AND released_at IS NULL`, name);
    return row ? nameOf(row) : null;
  }

  nameStatus(name: string, at: number): string | null {
    const row = this.one("SELECT released_at FROM names WHERE name = ?", name);
    if (!row) return null;
    if (row.released_at === null) return "taken";
    return at < num(row.released_at) + NAME_HOLD ? "held" : null;
  }

  releaseName(user: string, name: string, at: number): boolean {
    return this.run("UPDATE names SET released_at = ?, server_id = '', target = '' WHERE name = ? AND user = ? AND released_at IS NULL", at, name, user) > 0;
  }

  nameStats(at: number): NameStats {
    const row = this.one(
      `SELECT COUNT(*) FILTER (WHERE released_at IS NULL AND mode = 'relay') AS relay,
              COUNT(*) FILTER (WHERE released_at IS NULL AND mode = 'direct') AS direct,
              COUNT(DISTINCT user) FILTER (WHERE released_at IS NULL) AS users,
              COUNT(*) FILTER (WHERE released_at IS NOT NULL AND released_at + ? > ?) AS held
       FROM names`,
      NAME_HOLD, at,
    );
    return { relay: num(row?.relay ?? 0), direct: num(row?.direct ?? 0), users: num(row?.users ?? 0), held: num(row?.held ?? 0) };
  }
}
