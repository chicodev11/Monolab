import { useCallback, useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import { tr } from "../../lib/i18n";
import { fileSize, relativeTime } from "../../lib/format";
import { NO_SERVICE, staffApi, staffError, type ServiceState } from "../../lib/service";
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

function Tile({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="staff-tile">
      <strong>{value}</strong>
      <small>{label}</small>
    </div>
  );
}

function Table({ title, rows }: { title: string; rows: [string, string | number][] }) {
  return (
    <div className="staff-table">
      <h4>{title}</h4>
      {rows.length === 0 ? (
        <p className="staff-none">{tr("Nothing yet")}</p>
      ) : (
        rows.map(([key, value], at) => (
          <div key={`${key}-${at}`}>
            <span title={key}>{key}</span>
            <span>{value}</span>
          </div>
        ))
      )}
    </div>
  );
}

function dayLabel(back: number): string {
  if (back === 0) return tr("Today");
  const day = new Date(Date.now() - back * 86_400_000);
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function Stats({ round, setBusy, onError }: { round: number; setBusy: (on: boolean) => void; onError: (message: string) => void }) {
  const [data] = useLoad<Overview>("/v2/admin/overview", round, setBusy, onError);
  if (!data) return null;
  const proxy = data.proxy;
  return (
    <>
      <div className="staff-tiles">
        <Tile value={data.active.today} label={tr("Active today")} />
        <Tile value={data.active.week} label={tr("Active in 7 days")} />
        <Tile value={data.active.month} label={tr("Active in 30 days")} />
        <Tile value={data.installs} label={tr("Installs seen in 30 days")} />
        <Tile value={data.accounts} label={tr("Accounts")} />
        <Tile value={data.devices} label={tr("Signed-in devices")} />
        <Tile value={data.connected} label={tr("Apps connected now")} />
        <Tile value={proxy ? proxy.players : "—"} label={tr("Relay players now")} />
        <Tile value={proxy ? proxy.apps : "—"} label={tr("Servers on the relay now")} />
        <Tile value={fileSize(data.relay_today)} label={tr("Relay traffic today")} />
        <Tile value={data.names.relay + data.names.direct} label={tr("mnlab.cc addresses")} />
        <Tile value={data.names.held} label={tr("Addresses on 7-day hold")} />
      </div>
      <div className="staff-tables">
        <Table title={tr("App version")} rows={data.by_app} />
        <Table title={tr("OS")} rows={data.by_os} />
        <Table title={tr("Add-on version")} rows={data.by_addon} />
        <Table title={tr("Pumpkin fork build")} rows={data.by_fork} />
        <Table title={tr("Relay traffic by day")} rows={data.relay_days.map((bytes, back) => [dayLabel(back), fileSize(bytes)])} />
        <Table title={tr("Tabs opened in 30 days")} rows={data.by_tab.slice(0, 20)} />
      </div>
      <p className="staff-foot">
        {tr("Counts come from apps that send anonymous usage counts. Days are UTC. Latest add-on {0}, fork build {1}.", [data.latest.addon, data.latest.fork])}
      </p>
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
  const [found] = useLoad<{ users: Person[] }>(picked ? null : `/v2/admin/users?q=${encodeURIComponent(query)}`, round, setBusy, onError);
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
  const [data, reload] = useLoad<Detail>(`/v2/admin/users/${encodeURIComponent(id)}`, round, setBusy, onError);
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
    void run(() => staffApi("PUT", `/v2/admin/users/${encodeURIComponent(id)}/limits`, next), tr("Relay limits saved."));
  };
  const suspend = async (on: boolean) => {
    if (on && !(await confirm(tr("Suspend @{0}?", [person.handle]), tr("They're signed out everywhere and can't sign in, use teams or use mnlab.cc addresses until you turn this off."), tr("Suspend account"), true))) return;
    void run(
      () => staffApi("PUT", `/v2/admin/users/${encodeURIComponent(id)}/disabled`, { disabled: on }),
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
      <h4 className="settings-subhead">{tr("Devices")}</h4>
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
                    void run(() => staffApi("DELETE", `/v2/admin/users/${encodeURIComponent(id)}/devices/${encodeURIComponent(device.id)}`), tr("Signed out {0}.", [device.name]));
                  }}
                />
              </div>
            </div>
          ))
        )}
      </div>
      <h4 className="settings-subhead">{tr("mnlab.cc addresses")}</h4>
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
                    void run(() => staffApi("DELETE", `/v2/admin/users/${encodeURIComponent(id)}/names/${encodeURIComponent(name.name)}`), tr("Took back {0}.mnlab.cc.", [name.name]));
                  }}
                />
              </div>
            </div>
          ))
        )}
      </div>
      <h4 className="settings-subhead">{tr("Teams")}</h4>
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
    </>
  );
}

function Service({ round, setBusy, onError, onNotice, confirm }: Props & { round: number; setBusy: (on: boolean) => void }) {
  const [data, reload] = useLoad<{ service: ServiceState }>("/v2/admin/service", round, setBusy, onError);
  const [draft, setDraft] = useState<ServiceState>(NO_SERVICE);
  useEffect(() => {
    if (data) setDraft(data.service);
  }, [data]);
  if (!data) return null;
  const changed = JSON.stringify(draft) !== JSON.stringify(data.service);
  const put = (patch: Partial<ServiceState>) => setDraft((one) => ({ ...one, ...patch }));
  const save = async () => {
    if (draft.maintenance && !data.service.maintenance && !(await confirm(tr("Start maintenance?"), tr("Teams, sign-in, addresses and invites stop for everyone except staff until you turn it off."), tr("Start"), true))) return;
    try {
      await staffApi("PUT", "/v2/admin/service", draft);
      onNotice(tr("Service settings saved."));
      reload();
    } catch (cause) {
      onError(staffError(cause));
    }
  };
  const dropAll = async () => {
    if (!(await confirm(tr("Disconnect everyone from the relay?"), tr("Every player joined through a tunnel address is kicked out right now. Servers reconnect by themselves."), tr("Disconnect"), true))) return;
    try {
      await staffApi("POST", "/v2/admin/relay/drop");
      onNotice(tr("Everyone was disconnected from the relay."));
    } catch (cause) {
      onError(staffError(cause));
    }
  };
  return (
    <div className="ov-list">
      <div className="ov-row">
        <div className="ov-name">
          <strong>{tr("Maintenance mode")}</strong>
          <small>{tr("Teams, sign-in, addresses and invites stop for everyone except staff. Apps show the message below.")}</small>
        </div>
        <div className="ov-control">
          <Switch checked={draft.maintenance} onChange={(event) => put({ maintenance: event.target.checked })} />
        </div>
      </div>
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
          <strong>{tr("Pause the relay")}</strong>
          <small>{tr("New players can't join through tunnel addresses. Players already in stay connected.")}</small>
        </div>
        <div className="ov-control">
          <button type="button" className="button secondary danger" onClick={() => void dropAll()}>
            {tr("Disconnect everyone")}
          </button>
          <Switch checked={draft.relay_paused} onChange={(event) => put({ relay_paused: event.target.checked })} />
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
      <div className="ov-row">
        <div className="ov-name">
          <strong>{tr("Notice for every app")}</strong>
          <small>{tr("Shown at the top of the app until each person closes it. Leave empty for none.")}</small>
        </div>
        <div className="ov-control staff-wide">
          <textarea className="staff-text" maxLength={500} value={draft.notice} onChange={(event) => put({ notice: event.target.value })} />
        </div>
      </div>
      <div className="ov-row staff-save">
        <button type="button" className="button primary" disabled={!changed} onClick={() => void save()}>
          {tr("Save")}
        </button>
      </div>
    </div>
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
  const [data] = useLoad<{ items: LogItem[] }>("/v2/admin/log", round, setBusy, onError);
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
