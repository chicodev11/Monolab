import { useEffect, useState } from "react";
import { commands, type RelayState } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { SegmentedControl } from "../primitives";
import { Icon } from "../ui/Icon";

type Mode = "direct" | "relay";
type NameRow = {
  name: string;
  address: string;
  serverId: string;
  mode: Mode;
  target: string;
  createdAt: number;
  relayPort?: number | null;
  relayHost?: string | null;
  relayIp?: string | null;
};
type DnsRecord = { kind: string; host: string; value: string; port?: number };
type Check = { free: boolean; name?: string; reason?: string };

function reasonText(code: string | undefined): string {
  switch (code) {
    case "bad_name":
      return tr("Use 3 to 20 lowercase letters, numbers or dashes.");
    case "reserved_name":
      return tr("This name is reserved.");
    case "taken":
      return tr("Someone else already uses this name.");
    case "held":
      return tr("This name was just let go. It frees up 7 days later.");
    case "limit":
      return tr("You already use all 3 names. Delete one first.");
    case "no_public_ip":
      return tr("Couldn't find your public IP. Check the internet connection.");
    case "dns_failed":
      return tr("Couldn't update the address. Try again later.");
    case "relay_off":
      return tr("The tunnel is turned off. Use direct instead.");
    case "names_off":
      return tr("Names aren't available right now.");
    case "signed_out":
      return tr("Sign in to use names.");
    case "slow_down":
      return tr("Too many changes. Wait a minute and try again.");
    default:
      return tr("Something went wrong. Try again.");
  }
}

function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(1))} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

function cleanDomain(text: string) {
  return text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/\.$/, "");
}

function recordsFor(row: NameRow, domain: string): DnsRecord[] {
  const host = domain || "play.example.com";
  if (row.mode === "relay") {
    if (!row.relayPort || !row.relayHost) return [];
    return [{ kind: "SRV", host: `_minecraft._tcp.${host}`, value: `0 5 ${row.relayPort} ${row.relayHost}`, port: row.relayPort }];
  }
  const port = Number(row.target.split(":").pop()) || 25565;
  const out: DnsRecord[] = [{ kind: "CNAME", host, value: row.address }];
  if (port !== 25565) out.push({ kind: "SRV", host: `_minecraft._tcp.${host}`, value: `0 5 ${port} ${row.address}`, port });
  return out;
}

function Route({ tunnel }: { tunnel: boolean }) {
  const step = (icon: string, label: string) => (
    <span className="names-route-step">
      <Icon name={icon} />
      {label}
    </span>
  );
  return (
    <span className="names-route" aria-hidden="true">
      {step("users", tr("Friends"))}
      <i />
      {tunnel ? step("cloud", tr("Tokyo server")) : step("home", tr("Router"))}
      <i />
      {step("monitor", tr("This PC"))}
    </span>
  );
}

function speed(bytes: number): string {
  if (bytes >= 1024 ** 2) return `${Number((bytes / 1024 ** 2).toFixed(1))} MB/s`;
  if (bytes >= 1024) return `${Number((bytes / 1024).toFixed(1))} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const top = Math.max(1024, ...points);
  const width = 120;
  const height = 28;
  const step = width / (points.length - 1);
  const line = points.map((one, at) => `${(at * step).toFixed(1)},${(height - Math.min(1, one / top) * (height - 2) - 1).toFixed(1)}`).join(" ");
  return (
    <svg className="names-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={line} />
    </svg>
  );
}

function TunnelLimits({ relay, players, history, live }: { relay: RelayState | null; players: number; history: number[]; live: boolean }) {
  const perName = relay?.perName || 10;
  const daily = relay?.daily || 10 * 1024 ** 3;
  const limit = relay?.rateLimit || 2 * 1024 ** 2;
  const today = relay?.today ?? 0;
  const rate = live ? (relay?.rate ?? 0) : 0;
  const meter = (fill: number) => (
    <span className="names-limit-bar" aria-hidden="true">
      <span style={{ width: `${Math.round(Math.min(1, fill) * 100)}%` }} />
    </span>
  );
  if (!live) {
    return (
      <div className="names-limits" aria-label={tr("Tunnel limits")}>
        <div className="names-limit">
          <Icon name="users" />
          <span className="names-limit-text">
            <strong>{tr("{0} players", [String(perName)])}</strong>
            <small>{tr("per name at once")}</small>
          </span>
        </div>
        <div className="names-limit">
          <Icon name="gauge" />
          <span className="names-limit-text">
            <strong>{speed(limit)}</strong>
            <small>{tr("speed per account")}</small>
          </span>
        </div>
        <div className="names-limit">
          <Icon name="activity" />
          <span className="names-limit-text">
            <strong>{size(daily)}</strong>
            <small>{tr("a day, resets at midnight UTC")}</small>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="names-limits live" aria-label={tr("Tunnel use now")}>
      <div className="names-limit">
        <span className="names-limit-text">
          <small>{tr("Players now")}</small>
          <strong>
            {players} <span>/ {perName}</span>
          </strong>
        </span>
        {meter(players / perName)}
      </div>
      <div className="names-limit">
        <span className="names-limit-text">
          <small>{tr("Speed now")}</small>
          <strong>
            {speed(rate)} <span>/ {speed(limit)}</span>
          </strong>
        </span>
        <Spark points={history} />
        {meter(rate / limit)}
      </div>
      <div className="names-limit">
        <span className="names-limit-text">
          <small>{tr("Used today")}</small>
          <strong>
            {size(today)} <span>/ {size(daily)}</span>
          </strong>
        </span>
        {meter(today / daily)}
      </div>
    </div>
  );
}

function OwnDomain({ row, onCopy }: { row: NameRow; onCopy: (text: string) => void }) {
  const [domain, setDomain] = useState("");
  const clean = cleanDomain(domain);
  const records = recordsFor(row, clean);
  const copy = (text: string) => (
    <button type="button" className="icon-button" aria-label={tr("Copy")} data-tip={tr("Copy")} onClick={() => onCopy(text)}>
      <Icon name="copy" />
    </button>
  );
  if (row.mode === "relay" && !row.relayPort) {
    return <p className="names-domain-note">{tr("Your own domain works once the tunnel gives this name its own port. Try again in a moment.")}</p>;
  }
  return (
    <div className="names-domain">
      {row.mode === "relay" && (
        <div className="names-domain-direct">
          <span>{tr("Address with port")}</span>
          <code>
            {row.relayHost}:{row.relayPort}
          </code>
          {copy(`${row.relayHost}:${row.relayPort}`)}
          {row.relayIp && (
            <>
              <code>
                {row.relayIp}:{row.relayPort}
              </code>
              {copy(`${row.relayIp}:${row.relayPort}`)}
            </>
          )}
        </div>
      )}
      <label className="names-input names-domain-input">
        <input value={domain} placeholder="play.example.com" spellCheck={false} onChange={(event) => setDomain(event.target.value)} />
      </label>
      <div className="names-records" role="table" aria-label={tr("DNS records")}>
        <div className="names-record head" role="row">
          <span role="columnheader">{tr("Type")}</span>
          <span role="columnheader">{tr("Name")}</span>
          <span role="columnheader">{tr("Value")}</span>
          <span />
        </div>
        {records.map((one) => (
          <div className="names-record" role="row" key={one.kind + one.host}>
            <code role="cell">{one.kind}</code>
            <code role="cell">{one.host}</code>
            <code role="cell">{one.value}</code>
            {copy(one.value)}
          </div>
        ))}
      </div>
      <small className="muted">
        {row.mode === "relay"
          ? tr("Add this SRV record at your domain's DNS. Priority 0, weight 5, then the port and target shown. Players type only your domain.")
          : tr("The CNAME follows your home IP through {0}. Some DNS hosts can't put a CNAME on the bare domain; use a subdomain like play.", [row.address])}
      </small>
    </div>
  );
}

function errorCode(cause: unknown): string | undefined {
  try {
    return (JSON.parse(String(cause)) as { error?: string }).error;
  } catch {
    return undefined;
  }
}

export function NamesCard({ serverId, serverPort, running }: { serverId: string; serverPort: number; running: boolean }) {
  const { onError, onNotice, confirm } = useServices();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [rows, setRows] = useState<NameRow[]>([]);
  const [most, setMost] = useState(3);
  const [draft, setDraft] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>("relay");
  const [relay, setRelay] = useState<RelayState | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [serverNames, setServerNames] = useState<Record<string, string>>({});

  async function load() {
    const account = await commands.accountState().catch(() => null);
    const inNow = !!account?.user;
    setSignedIn(inNow);
    if (!inNow) {
      setRows([]);
      return;
    }
    try {
      const answer = JSON.parse(await commands.accountApi("GET", "/v2/me/names", null)) as { names: NameRow[]; most: number };
      setRows(answer.names);
      setMost(answer.most);
    } catch {
      setRows([]);
    }
  }

  useEffect(() => {
    void load();
    void commands.listInstances().then(
      (list) => setServerNames(Object.fromEntries(list.map((one) => [one.id, one.name]))),
      () => {},
    );
  }, []);

  useEffect(() => {
    let gone = false;
    const read = () =>
      void commands.relayState().then(
        (now) => {
          if (gone) return;
          setRelay(now);
          setHistory((was) => [...was, now.connected ? (now.rate ?? 0) : 0].slice(-60));
        },
        () => {},
      );
    read();
    const timer = window.setInterval(read, 1000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);

  const mine = rows.filter((one) => one.serverId === serverId);
  const shown = [...mine, ...rows.filter((one) => one.serverId !== serverId)];

  function copyText(text: string) {
    void navigator.clipboard.writeText(text);
    onNotice(tr("Copied"));
  }

  useEffect(() => {
    const wanted = draft.trim().toLowerCase();
    if (!wanted || !signedIn) {
      setCheck(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void commands
        .accountApi("GET", `/v2/names/${encodeURIComponent(wanted)}`, null)
        .then((text) => setCheck(JSON.parse(text) as Check), () => setCheck(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draft, signedIn]);

  async function claim(name: string, how: Mode) {
    setBusy(true);
    try {
      await commands.accountApi("PUT", `/v2/me/names/${encodeURIComponent(name)}`, JSON.stringify({ serverId, mode: how, port: serverPort }));
      setDraft("");
      setCheck(null);
      setAdding(false);
      onNotice(tr("{0}.mnlab.cc is ready.", [name]));
      await load();
      await commands.namesRefresh();
    } catch (cause) {
      onError(reasonText(errorCode(cause)));
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: NameRow) {
    const ok = await confirm(tr("Delete {0}?", [row.address]), tr("Friends can't join with this address any more. Nobody else can take it for 7 days."), tr("Delete"), true);
    if (!ok) return;
    setBusy(true);
    try {
      await commands.accountApi("DELETE", `/v2/me/names/${encodeURIComponent(row.name)}`, null);
      await load();
      await commands.namesRefresh();
    } catch (cause) {
      onError(reasonText(errorCode(cause)));
    } finally {
      setBusy(false);
    }
  }

  const full = rows.length >= most;
  const wanted = draft.trim().toLowerCase();
  const blocked = !wanted || busy || full || (check !== null && !check.free);

  return (
    <div className="setting-card names-card">
      <div className="reach-tile-head">
        <span className="reach-icon">
          <Icon name="globe" />
        </span>
        <div>
          <strong>{tr("mnlab.cc address")}</strong>
          <small>{tr("Friends join with a name instead of an IP and port.")}</small>
        </div>
        {signedIn && <small className="names-count">{tr("{0} / {1} in use", [String(rows.length), String(most)])}</small>}
      </div>
      {signedIn === false ? (
        <p className="reach-note">{tr("Sign in to Monolab from the account menu to give this server a name like survival.mnlab.cc.")}</p>
      ) : (
        <>
          {shown.length > 0 && (
            <div className="names-list">
              {shown.map((row) => {
                const tunnel = row.mode === "relay";
                const here = row.serverId === serverId;
                const status = !here
                  ? tr("Used by {0}", [serverNames[row.serverId] || tr("a server on another device")])
                  : !tunnel
                    ? tr("Port forward · points to your home IP")
                    : !running
                      ? tr("Tunnel · starts working when the server runs")
                      : relay?.connected
                        ? tr("Tunnel · connected")
                        : relay?.error
                          ? trBack(relay.error)
                          : tr("Tunnel · connecting…");
                const live = here && (tunnel ? running && !!relay?.connected : true);
                return (
                  <div className={`names-entry${here ? "" : " elsewhere"}`} key={row.name}>
                    <div className="names-row">
                      <span className="names-row-icon">
                        <Icon name={tunnel ? "cloud" : "home"} />
                      </span>
                      <div className="names-row-main">
                        <button
                          type="button"
                          className="names-address"
                          data-tip={tr("Click to copy")}
                          onClick={() => {
                            void navigator.clipboard.writeText(row.address);
                            onNotice(tr("Address copied!"));
                          }}
                        >
                          <code>{row.address}</code>
                          <Icon name="copy" />
                        </button>
                        <span className="names-status">
                          {here && <i className={`names-dot${live ? " on" : ""}`} />}
                          {status}
                        </span>
                      </div>
                      <Route tunnel={tunnel} />
                      {here ? (
                        <SegmentedControl
                          className="names-mode"
                          value={row.mode}
                          options={[
                            { value: "relay", label: tr("Tunnel") },
                            { value: "direct", label: tr("Port forward") },
                          ]}
                          onChange={(next) => next !== row.mode && !busy && void claim(row.name, next)}
                        />
                      ) : (
                        <span className="names-kind">{tunnel ? tr("Tunnel") : tr("Port forward")}</span>
                      )}
                      <button
                        type="button"
                        className={`button ghost small${open === row.name ? " on" : ""}`}
                        aria-expanded={open === row.name}
                        onClick={() => setOpen((was) => (was === row.name ? null : row.name))}
                      >
                        <Icon name="link" />
                        {tr("Own domain")}
                      </button>
                      <button type="button" className="icon-button" aria-label={tr("Delete")} data-tip={tr("Delete")} disabled={busy} onClick={() => void remove(row)}>
                        <Icon name="trash" />
                      </button>
                    </div>
                    {open === row.name && <OwnDomain row={row} onCopy={copyText} />}
                  </div>
                );
              })}
              {rows.some((one) => one.mode === "relay") && (
                <TunnelLimits
                  relay={relay}
                  live={!!relay?.connected}
                  history={history}
                  players={rows.filter((one) => one.mode === "relay").reduce((sum, one) => sum + (relay?.players[one.name] ?? 0), 0)}
                />
              )}
            </div>
          )}
          {!full && !adding && (
            <div className="names-new-foot start">
              <button type="button" className="button secondary" onClick={() => setAdding(true)}>
                <Icon name="plus" />
                {tr("New address")}
              </button>
            </div>
          )}
          {!full && adding && (
            <div className="names-new">
              <label className="names-input">
                <input
                  value={draft}
                  placeholder="survival"
                  maxLength={20}
                  spellCheck={false}
                  autoFocus
                  aria-label={tr("New name")}
                  onChange={(event) => setDraft(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  onKeyDown={(event) => event.key === "Enter" && !blocked && void claim(wanted, mode)}
                />
                <span>.mnlab.cc</span>
              </label>
              {check && !check.free && <small className="names-warn">{reasonText(check.reason)}</small>}
              <div className="names-choices" role="radiogroup" aria-label={tr("How friends reach this server")}>
                {(["relay", "direct"] as const).map((one) => {
                  const tunnel = one === "relay";
                  const picked = mode === one;
                  return (
                    <button key={one} type="button" role="radio" aria-checked={picked} className={`names-choice${picked ? " on" : ""}`} onClick={() => setMode(one)}>
                      <span className="names-choice-mark">{picked && <Icon name="check" />}</span>
                      <Icon name={tunnel ? "cloud" : "home"} />
                      <span className="names-choice-text">
                        <strong>{tunnel ? tr("Tunnel") : tr("Port forward")}</strong>
                        <small>
                          {tunnel
                            ? tr("No router setup. Goes through the Monolab server in Tokyo, and your home IP stays hidden.")
                            : tr("Open the port on your router. Friends connect straight to your home IP, with no limits.")}
                        </small>
                      </span>
                    </button>
                  );
                })}
              </div>
              {mode === "relay" && !rows.some((one) => one.mode === "relay") && <TunnelLimits relay={relay} players={0} history={[]} live={false} />}
              <div className="names-new-foot">
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setAdding(false);
                    setDraft("");
                  }}
                >
                  {tr("Cancel")}
                </button>
                <button type="button" className="button secondary" disabled={blocked} onClick={() => void claim(wanted, mode)}>
                  <Icon name="plus" />
                  {wanted ? tr("Create {0}.mnlab.cc", [wanted]) : tr("Create")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
