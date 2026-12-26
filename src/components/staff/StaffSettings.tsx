import { useCallback, useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import { instanceNav } from "../../app/shared";
import { tr } from "../../lib/i18n";
import { fileSize, relativeTime } from "../../lib/format";
import { NO_SERVICE, staffApi, staffError, type ServiceState } from "../../lib/team/service";
import { Badge, EmptyState, IconButton, Input, SearchField, SegmentedControl, Switch } from "../primitives";
import "./staff.css";

type Confirm = (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
type Pairs = [string, number][];

type Overview = {
  active: { today: number; week: number; month: number };
  installs: number;
  accounts: number;
  devices: number;
  connected: number;
  anonymous: number;
  latest: { addon: number; fork: number };
  by_app: Pairs;
  by_addon: Pairs;
  by_fork: Pairs;
  by_os: Pairs;
  by_tab: Pairs;
  names: { relay: number; direct: number; held: number; users: number };
  relay_days: number[];
  relay_today: number;
  proxy: { apps: number; players: number; paused: boolean } | null;
};

type Person = { id: string; handle: string; number: number; avatar: string | null; created_at: number; disabled: boolean; staff: boolean };
type Limits = { rate: number | null; daily: number | null; per_name: number | null };
type Detail = {
  user: Person;
  devices: { id: string; name: string; kind: string; created_at: number; last_seen: number }[];
  names: { name: string; mode: string; port: number | null; created_at: number }[];
  teams: { id: string; name: string; role: string }[];
  limits: Limits;
  defaults: { rate: number; daily: number; per_name: number };
  today: number;
};
type LogItem = { at: number; actor: string; action: string; target: string; detail: string };
type View = "stats" | "users" | "service" | "log";

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

type Props = { onError: (message: string) => void; onNotice: (message: string) => void; confirm: Confirm };

export function StaffSettings({ onError, onNotice, confirm }: Props) {
  const [view, setView] = useState<View>("stats");
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  return (
    <div className="staff-page">
      <div className="staff-head">
        <SegmentedControl
          value={view}
          onChange={setView}
          options={[
            { value: "stats", label: tr("Stats") },
            { value: "users", label: tr("Users") },
            { value: "service", label: tr("Service") },
            { value: "log", label: tr("Staff log") },
          ]}
        />
        <IconButton icon="refresh" label={tr("Refresh")} aria-busy={busy} disabled={busy} onClick={() => setRound((one) => one + 1)} />
      </div>
      {view === "stats" && <Stats round={round} setBusy={setBusy} onError={onError} />}
      {view === "users" && <Users round={round} setBusy={setBusy} onError={onError} onNotice={onNotice} confirm={confirm} />}
      {view === "service" && <Service round={round} setBusy={setBusy} onError={onError} onNotice={onNotice} confirm={confirm} />}
      {view === "log" && <Log round={round} setBusy={setBusy} onError={onError} />}
    </div>
  );
}

function useLoad<T>(path: string | null, round: number, setBusy: (on: boolean) => void, onError: (message: string) => void) {
  const [data, setData] = useState<T | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let gone = false;
    setBusy(true);
    staffApi<T>("GET", path)
      .then((value) => {
        if (!gone) setData(value);
      })
      .catch((cause) => {
        if (!gone) onError(staffError(cause));
      })
      .finally(() => {
        if (!gone) setBusy(false);
      });
    return () => {
      gone = true;
      setBusy(false);
    };
  }, [path, round, tick, setBusy, onError]);
  const reload = useCallback(() => setTick((one) => one + 1), []);
  return [data, reload] as const;
}

function compareVersions(one: string, two: string): number {
  const left = one.split(/[.-]/).map((part) => Number(part) || 0);
  const right = two.split(/[.-]/).map((part) => Number(part) || 0);
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const gap = (left[at] ?? 0) - (right[at] ?? 0);
    if (gap) return gap;
  }
  return 0;
}

function newest(rows: Pairs, known = 0): string | null {
  if (known > 0) return String(known);
  const keys = rows.map(([key]) => key).filter((key) => /\d/.test(key) && key !== "0");
  if (!keys.length) return null;
  return keys.reduce((best, key) => (compareVersions(key, best) > 0 ? key : best));
}

function Bars({ title, icon, rows, latest, label }: { title: string; icon: string; rows: Pairs; latest?: string | null; label?: (key: string) => string }) {
  const top = Math.max(1, ...rows.map(([, value]) => value));
  return (
    <section className="settings-group">
      <h3 className="settings-group-title">
        <Icon name={icon} />
        {title}
      </h3>
      <div className="staff-card staff-bars">
        {rows.length === 0 ? (
          <p className="staff-none">{tr("Nothing yet")}</p>
        ) : (
          rows.map(([key, value], at) => {
            const old = latest != null && /\d/.test(key) && key !== "0" && compareVersions(key, latest) < 0;
            return (
              <div className={`staff-bar${old ? " old" : ""}`} key={`${key}-${at}`}>
                <span className="staff-bar-key" title={key}>
                  {label ? label(key) : key}
                  {latest != null && key === latest && <small>{tr("Latest")}</small>}
                </span>
                <span className="staff-bar-track" aria-hidden>
                  <span style={{ width: `${Math.max(2, Math.round((value / top) * 100))}%` }} />
                </span>
                <span className="staff-bar-value">{value}</span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

function dayLabel(back: number): string {
  if (back === 0) return tr("Today");
  const day = new Date(Date.now() - back * 86_400_000);
  return day.toLocaleDateString(undefined, { month: "numeric", day: "numeric", timeZone: "UTC" });
}

function tabNames(): Record<string, string> {
  const names: Record<string, string> = Object.fromEntries(instanceNav().map((one) => [one.id, one.label]));
  names.console = tr("Console");
  names.shell = tr("Terminal");
  names.config = names.properties;
  names["home-servers"] = tr("My servers");
  names["home-agent"] = tr("Agent");
  names["home-client"] = tr("Client");
  return names;
}

function mergeTabs(rows: Pairs, names: Record<string, string>): Pairs {
  const sums = new Map<string, number>();
  for (const [key, value] of rows) {
    const name = names[key] ?? key;
    sums.set(name, (sums.get(name) ?? 0) + value);
  }
  return [...sums.entries()].sort((one, two) => two[1] - one[1]).slice(0, 16);
}

function Stats({ round, setBusy, onError }: { round: number; setBusy: (on: boolean) => void; onError: (message: string) => void }) {
  const [data] = useLoad<Overview>("/v2/staff/overview", round, setBusy, onError);
  const [service] = useLoad<{ service: ServiceState }>("/v2/staff/service", round, setBusy, onError);
  if (!data) return null;
  const proxy = data.proxy;
  const state = service?.service.maintenance
    ? { dot: "crashed", text: tr("Maintenance mode is on") }
    : proxy?.paused || service?.service.relay_paused
      ? { dot: "starting", text: tr("The relay is paused") }
      : !proxy
        ? { dot: "stopped", text: tr("The relay isn't running") }
        : { dot: "running", text: tr("Running normally") };
  const days = [...data.relay_days].map((bytes, back) => ({ bytes, back })).reverse();
  const most = Math.max(1, ...days.map((one) => one.bytes));
  const names = tabNames();
  const none = (key: string) => (key === "0" ? tr("None") : key);
  return (
    <>
      <div className="staff-status">
        <div className="staff-status-state">
          <span className={`status-dot status-${state.dot}`} />
          <strong>{state.text}</strong>
        </div>
        <dl className="staff-now">
          <div>
            <dt>{tr("Apps connected now")}</dt>
            <dd>{data.connected}</dd>
          </div>
          <div>
            <dt>{tr("Relay players now")}</dt>
            <dd>{proxy ? proxy.players : "—"}</dd>
          </div>
          <div>
            <dt>{tr("Servers on the relay now")}</dt>
            <dd>{proxy ? proxy.apps : "—"}</dd>
          </div>
          <div>
            <dt>{tr("Relay traffic today")}</dt>
            <dd>{fileSize(data.relay_today)}</dd>
          </div>
        </dl>
      </div>
      <div className="staff-pair">
        <section className="settings-group">
          <h3 className="settings-group-title">
            <Icon name="users" />
            {tr("People")}
          </h3>
          <div className="staff-card">
            <dl className="staff-big">
              <div>
                <dt>{tr("Active today")}</dt>
                <dd>{data.active.today}</dd>
              </div>
              <div>
                <dt>{tr("Active in 7 days")}</dt>
                <dd>{data.active.week}</dd>
              </div>
              <div>
                <dt>{tr("Active in 30 days")}</dt>
                <dd>{data.active.month}</dd>
              </div>
            </dl>
            <dl className="staff-small">
              <div>
                <dt>{tr("Installs seen in 30 days")}</dt>
                <dd>{data.installs}</dd>
              </div>
              <div>
                <dt>{tr("Accounts")}</dt>
                <dd>{data.accounts}</dd>
              </div>
              <div>
                <dt>{tr("Signed-in devices")}</dt>
                <dd>{data.devices}</dd>
              </div>
              <div>
                <dt>{tr("mnlab.cc addresses")}</dt>
                <dd>{data.names.relay + data.names.direct}</dd>
              </div>
              <div>
                <dt>{tr("Addresses on 7-day hold")}</dt>
                <dd>{data.names.held}</dd>
              </div>
            </dl>
          </div>
        </section>
        <section className="settings-group">
          <h3 className="settings-group-title">
            <Icon name="activity" />
            {tr("Relay traffic by day")}
          </h3>
          <div className="staff-card staff-days">
            {days.map((one) => (
              <div className="staff-day" key={one.back} data-tip={fileSize(one.bytes)}>
                <span className="staff-day-bar" aria-hidden>
                  <span style={{ height: `${one.bytes ? Math.max(4, Math.round((one.bytes / most) * 100)) : 0}%` }} />
                </span>
                <small>{dayLabel(one.back)}</small>
                <strong>{fileSize(one.bytes)}</strong>
              </div>
            ))}
          </div>
        </section>
      </div>
      <div className="staff-quad">
        <Bars title={tr("App version")} icon="package" rows={data.by_app} latest={newest(data.by_app)} />
        <Bars title={tr("Add-on version")} icon="puzzle" rows={data.by_addon} latest={newest(data.by_addon, data.latest.addon)} label={none} />
        <Bars title={tr("Pumpkin fork build")} icon="layers" rows={data.by_fork} latest={newest(data.by_fork, data.latest.fork)} label={none} />
        <Bars title={tr("OS")} icon="monitor" rows={data.by_os} />
      </div>
      <Bars title={tr("Tabs opened in 30 days")} icon="grid" rows={mergeTabs(data.by_tab, names)} />
      <p className="staff-foot">{tr("Counts come from apps that send anonymous usage counts. Days are UTC.")}</p>
    </>
  );
}

function Avatar({ person }: { person: Person }) {
  return person.avatar ? <img className="staff-avatar" src={person.avatar} alt="" /> : <span className="staff-avatar"><Icon name="user" /></span>;
}

function PersonBadges({ person }: { person: Person }) {
  return (
    <>
      {person.staff && <Badge tone="subtle">{tr("Staff")}</Badge>}
      {person.disabled && <Badge tone="danger">{tr("Account suspended")}</Badge>}
    </>
  );
}

function Users({ round, setBusy, onError, onNotice, confirm }: Props & { round: number; setBusy: (on: boolean) => void }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    const wait = window.setTimeout(() => setQuery(text.trim()), 250);
    return () => window.clearTimeout(wait);
  }, [text]);
  const [found] = useLoad<{ users: Person[] }>(picked ? null : `/v2/staff/users?q=${encodeURIComponent(query)}`, round, setBusy, onError);
  if (picked) {
    return <PersonView id={picked} round={round} setBusy={setBusy} onBack={() => setPicked(null)} onError={onError} onNotice={onNotice} confirm={confirm} />;
  }
  const people = found?.users ?? [];
  return (
    <>
      <SearchField value={text} onChange={setText} placeholder={tr("Search by handle or number")} autoFocus />
      {found && people.length === 0 ? (
        <EmptyState icon="users" title={tr("No one found")} />
      ) : (
        <div className="ov-list">
          {people.map((person) => (
            <button type="button" className="ov-row staff-person" key={person.id} onClick={() => setPicked(person.id)}>
              <Avatar person={person} />
              <span className="ov-name">
                <strong>@{person.handle}</strong>
                <small>
                  #{person.number} · {tr("Joined {0}", [relativeTime(person.created_at)])}
                </small>
              </span>
              <span className="ov-control">
                <PersonBadges person={person} />
                <Icon name="chevron-right" />
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function numberText(value: number | null, unit: number): string {
  if (value == null) return "";
  const shown = value / unit;
  return Number.isInteger(shown) ? String(shown) : shown.toFixed(2);
}

function readNumber(text: string, unit: number): number | null | "bad" {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return "bad";
  return Math.max(1, Math.round(value * unit));
}

function PersonView({ id, round, setBusy, onBack, onError, onNotice, confirm }: Props & { id: string; round: number; setBusy: (on: boolean) => void; onBack: () => void }) {
  const [data, reload] = useLoad<Detail>(`/v2/staff/users/${encodeURIComponent(id)}`, round, setBusy, onError);
  const [rate, setRate] = useState("");
  const [daily, setDaily] = useState("");
  const [players, setPlayers] = useState("");
  useEffect(() => {
    if (!data) return;
    setRate(numberText(data.limits.rate, MB));
    setDaily(numberText(data.limits.daily, GB));
    setPlayers(numberText(data.limits.per_name, 1));
  }, [data]);
  if (!data) return null;
  const person = data.user;
  const base = data.defaults;
  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      onNotice(done);
      reload();
    } catch (cause) {
      onError(staffError(cause));
    }
  };
  const saveLimits = () => {
    const next = { rate: readNumber(rate, MB), daily: readNumber(daily, GB), per_name: readNumber(players, 1) };
    if (next.rate === "bad" || next.daily === "bad" || next.per_name === "bad") {
      onError(tr("Enter a number above 0."));
      return;
    }
    void run(() => staffApi("PUT", `/v2/staff/users/${encodeURIComponent(id)}/limits`, next), tr("Relay limits saved."));
  };
  const suspend = async (on: boolean) => {
    if (on && !(await confirm(tr("Suspend @{0}?", [person.handle]), tr("They're signed out everywhere and can't sign in, use teams or use mnlab.cc addresses until you turn this off."), tr("Suspend account"), true))) return;
    void run(
      () => staffApi("PUT", `/v2/staff/users/${encodeURIComponent(id)}/disabled`, { disabled: on }),
      on ? tr("@{0} is suspended.", [person.handle]) : tr("@{0} can sign in again.", [person.handle]),
    );
  };
  return (
    <>
      <div className="staff-back">
        <button type="button" className="button ghost small" onClick={onBack}>
          <Icon name="arrow-left" />
          {tr("All users")}
        </button>
      </div>
      <div className="ov-list">
        <div className="ov-row">
          <Avatar person={person} />
          <div className="ov-name">
            <strong>@{person.handle}</strong>
            <small>
              #{person.number} · {tr("Joined {0}", [relativeTime(person.created_at)])}
            </small>
          </div>
          <div className="ov-control">
            <PersonBadges person={person} />
          </div>
        </div>
        <div className="ov-row">
          <div className="ov-name">
            <strong>{tr("Suspend account")}</strong>
            <small>{tr("Signs them out everywhere. They can't sign in, use teams or use mnlab.cc addresses.")}</small>
          </div>
          <div className="ov-control">
            <Switch checked={person.disabled} disabled={person.staff} why={tr("Staff accounts can't be suspended here.")} onChange={(event) => void suspend(event.target.checked)} />
          </div>
        </div>
        <div className="ov-row">
          <div className="ov-name">
            <strong>{tr("Relay limits")}</strong>
            <small>
              {tr("Leave a box empty to use the default. Used today: {0}.", [fileSize(data.today)])}
            </small>
          </div>
          <div className="ov-control staff-limits">
            <label>
              <small>{tr("Speed (MB/s)")}</small>
              <Input inputMode="decimal" value={rate} placeholder={numberText(base.rate, MB)} onChange={(event) => setRate(event.target.value)} />
            </label>
            <label>
              <small>{tr("Per day (GB)")}</small>
              <Input inputMode="decimal" value={daily} placeholder={numberText(base.daily, GB)} onChange={(event) => setDaily(event.target.value)} />
            </label>
            <label>
              <small>{tr("Players per address")}</small>
              <Input inputMode="numeric" value={players} placeholder={String(base.per_name)} onChange={(event) => setPlayers(event.target.value)} />
            </label>
            <button type="button" className="button secondary" onClick={saveLimits}>
              {tr("Save")}
            </button>
          </div>
        </div>
      </div>
      <section className="settings-group">
      <h3 className="settings-group-title">
        <Icon name="monitor" />
        {tr("Devices")}
      </h3>
      <div className="ov-list">
        {data.devices.length === 0 ? (
          <p className="staff-none">{tr("No signed-in devices")}</p>
        ) : (
          data.devices.map((device) => (
            <div className="ov-row" key={device.id}>
              <span className="ov-mark" aria-hidden>
                <Icon name={device.kind === "node" ? "server" : "monitor"} />
              </span>
              <div className="ov-name">
                <strong>{device.name}</strong>
                <small>{tr("Last seen {0}", [relativeTime(device.last_seen)])}</small>
              </div>
              <div className="ov-control">
                <IconButton
                  icon="power-off"
                  label={tr("Sign out this device")}
                  className="danger"
                  onClick={async () => {
                    if (!(await confirm(tr("Sign out {0}?", [device.name]), tr("This device has to sign in again. Its servers leave every team."), tr("Sign out"), true))) return;
                    void run(() => staffApi("DELETE", `/v2/staff/users/${encodeURIComponent(id)}/devices/${encodeURIComponent(device.id)}`), tr("Signed out {0}.", [device.name]));
                  }}
                />
              </div>
            </div>
          ))
        )}
      </div>
      </section>
      <section className="settings-group">
      <h3 className="settings-group-title">
        <Icon name="globe" />
        {tr("mnlab.cc addresses")}
      </h3>
      <div className="ov-list">
        {data.names.length === 0 ? (
          <p className="staff-none">{tr("No addresses")}</p>
        ) : (
          data.names.map((name) => (
            <div className="ov-row" key={name.name}>
              <span className="ov-mark" aria-hidden>
                <Icon name="globe" />
              </span>
              <div className="ov-name">
                <strong>{name.name}.mnlab.cc</strong>
                <small>
                  {name.mode === "relay" ? tr("Tunnel") : tr("Subdomain")}
                  {name.port ? ` · ${name.port}` : ""} · {tr("Made {0}", [relativeTime(name.created_at)])}
                </small>
              </div>
              <div className="ov-control">
                <IconButton
                  icon="trash"
                  label={tr("Take back this address")}
                  className="danger"
                  onClick={async () => {
                    if (!(await confirm(tr("Take back {0}.mnlab.cc?", [name.name]), tr("Friends can't join with this address any more. Nobody else can take it for 7 days."), tr("Take back"), true))) return;
                    void run(() => staffApi("DELETE", `/v2/staff/users/${encodeURIComponent(id)}/names/${encodeURIComponent(name.name)}`), tr("Took back {0}.mnlab.cc.", [name.name]));
                  }}
                />
              </div>
            </div>
          ))
        )}
      </div>
      </section>
      <section className="settings-group">
      <h3 className="settings-group-title">
        <Icon name="users" />
        {tr("Teams")}
      </h3>
      <div className="ov-list">
        {data.teams.length === 0 ? (
          <p className="staff-none">{tr("Not in any team")}</p>
        ) : (
          data.teams.map((team) => (
            <div className="ov-row" key={team.id}>
              <span className="ov-mark" aria-hidden>
                <Icon name="users" />
              </span>
              <div className="ov-name">
                <strong>{team.name}</strong>
                <small>{team.role}</small>
              </div>
            </div>
          ))
        )}
      </div>
      </section>
    </>
  );
}

function Service({ round, setBusy, onError, onNotice, confirm }: Props & { round: number; setBusy: (on: boolean) => void }) {
  const [data, reload] = useLoad<{ service: ServiceState }>("/v2/staff/service", round, setBusy, onError);
  const [draft, setDraft] = useState<ServiceState>(NO_SERVICE);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    if (data) setDraft(data.service);
  }, [data]);
  if (!data) return null;
  const saved = data.service;
  const changed = draft.message !== saved.message || draft.notice !== saved.notice || draft.min_app !== saved.min_app;
  const put = (patch: Partial<ServiceState>) => setDraft((one) => ({ ...one, ...patch }));
  const send = async (next: ServiceState, done: string) => {
    setWorking(true);
    try {
      await staffApi("PUT", "/v2/staff/service", next);
      onNotice(done);
      reload();
    } catch (cause) {
      onError(staffError(cause));
    } finally {
      setWorking(false);
    }
  };
  const maintenance = async (on: boolean) => {
    if (on && !(await confirm(tr("Start maintenance?"), tr("Teams, sign-in, addresses and invites stop for everyone except staff until you turn it off."), tr("Start"), true))) return;
    put({ maintenance: on });
    void send({ ...saved, maintenance: on }, on ? tr("Maintenance mode is on.") : tr("Maintenance mode is off."));
  };
  const pause = async (on: boolean) => {
    if (on && !(await confirm(tr("Pause the relay?"), tr("New players can't join through tunnel addresses. Players already in stay connected."), tr("Pause"), true))) return;
    put({ relay_paused: on });
    void send({ ...saved, relay_paused: on }, on ? tr("The relay is paused.") : tr("The relay takes new players again."));
  };
  const dropAll = async () => {
    if (!(await confirm(tr("Disconnect everyone from the relay?"), tr("Every player joined through a tunnel address is kicked out right now. Servers reconnect by themselves."), tr("Disconnect"), true))) return;
    try {
      await staffApi("POST", "/v2/staff/relay/drop");
      onNotice(tr("Everyone was disconnected from the relay."));
    } catch (cause) {
      onError(staffError(cause));
    }
  };
  return (
    <>
      <section className="settings-group">
        <h3 className="settings-group-title">
          <Icon name="power" />
          {tr("Takes effect right away")}
        </h3>
        <div className="ov-list">
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Maintenance mode")}</strong>
              <small>{tr("Teams, sign-in, addresses and invites stop for everyone except staff. Apps show the maintenance message.")}</small>
            </div>
            <div className="ov-control">
              <Switch checked={saved.maintenance} disabled={working} why={tr("Wait until it finishes.")} aria-label={tr("Maintenance mode")} onChange={(event) => void maintenance(event.target.checked)} />
            </div>
          </div>
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Pause the relay")}</strong>
              <small>{tr("New players can't join through tunnel addresses. Players already in stay connected.")}</small>
            </div>
            <div className="ov-control">
              <Switch checked={saved.relay_paused} disabled={working} why={tr("Wait until it finishes.")} aria-label={tr("Pause the relay")} onChange={(event) => void pause(event.target.checked)} />
            </div>
          </div>
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Disconnect everyone")}</strong>
              <small>{tr("Kicks every player joined through a tunnel address. Servers reconnect by themselves.")}</small>
            </div>
            <div className="ov-control">
              <button type="button" className="button secondary small" onClick={() => void dropAll()}>
                {tr("Disconnect")}
              </button>
            </div>
          </div>
        </div>
      </section>
      <section className="settings-group">
        <h3 className="settings-group-title">
          <Icon name="message" />
          {tr("Messages to apps")}
        </h3>
        <div className="ov-list">
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Maintenance message")}</strong>
              <small>{tr("Leave empty for the usual message.")}</small>
            </div>
            <div className="ov-control staff-wide">
              <textarea className="staff-text" maxLength={300} value={draft.message} placeholder={tr("Monolink is under maintenance. Teams, sign-in and addresses will be back soon.")} onChange={(event) => put({ message: event.target.value })} />
            </div>
          </div>
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Notice for every app")}</strong>
              <small>{tr("Shown at the top of the app until each person closes it. Leave empty for none.")}</small>
            </div>
            <div className="ov-control staff-wide">
              <textarea className="staff-text" maxLength={500} value={draft.notice} onChange={(event) => put({ notice: event.target.value })} />
            </div>
          </div>
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Minimum app version")}</strong>
              <small>{tr("Older apps can't use Monolink and are told to update. Leave empty for none.")}</small>
            </div>
            <div className="ov-control">
              <Input className="staff-version" value={draft.min_app} placeholder="1.2.0" onChange={(event) => put({ min_app: event.target.value })} />
            </div>
          </div>
          <div className="ov-row staff-save">
            <button type="button" className="button primary" disabled={!changed || working} data-tip={!changed ? tr("Nothing has changed yet.") : undefined} onClick={() => void send({ ...saved, message: draft.message, notice: draft.notice, min_app: draft.min_app }, tr("Service settings saved."))}>
              {tr("Save")}
            </button>
          </div>
        </div>
      </section>
    </>
  );
}

function logLine(item: LogItem): string {
  const who = item.target ? `@${item.target}` : "";
  switch (item.action) {
    case "disable":
      return tr("Suspended {0}", [who]);
    case "enable":
      return tr("Lifted the suspension of {0}", [who]);
    case "limits":
      return tr("Changed relay limits for {0}", [who]);
    case "revoke_device":
      return tr("Signed out a device of {0}", [who]);
    case "release_name":
      return tr("Took back an address from {0}", [who]);
    case "service":
      return tr("Changed service settings");
    case "relay_drop":
      return tr("Disconnected everyone from the relay");
    default:
      return item.action;
  }
}

function Log({ round, setBusy, onError }: { round: number; setBusy: (on: boolean) => void; onError: (message: string) => void }) {
  const [data] = useLoad<{ items: LogItem[] }>("/v2/staff/log", round, setBusy, onError);
  if (!data) return null;
  if (data.items.length === 0) return <EmptyState icon="history" title={tr("No staff actions yet")} />;
  return (
    <div className="ov-list">
      {data.items.map((item, at) => (
        <div className="ov-row" key={`${item.at}-${at}`}>
          <div className="ov-name">
            <strong>{logLine(item)}</strong>
            <small>
              @{item.actor} · {relativeTime(item.at)}
              {item.detail ? ` · ${item.detail}` : ""}
            </small>
          </div>
        </div>
      ))}
    </div>
  );
}
