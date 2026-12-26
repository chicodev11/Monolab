import { copyText as writeCopy } from "../../lib/ui/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import { useEffect, useState, type ReactNode } from "react";
import { commands, type RelayState } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { SegmentedControl } from "../primitives";
import { Icon } from "../ui/Icon";
import { relativeTime } from "../../lib/format";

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

export function size(bytes: number): string {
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

function Usage({ relay, players, history }: { relay: RelayState | null; players: number; history: number[] }) {
  const live = !!relay?.connected;
  const perName = relay?.perName || 10;
  const daily = relay?.daily || 10 * 1024 ** 3;
  const limit = relay?.rateLimit || 2 * 1024 ** 2;
  const rate = live ? (relay?.rate ?? 0) : 0;
  const today = relay?.today ?? 0;
  const stat = (label: string, value: string, of: string, fill: number, extra?: ReactNode) => (
    <div className="names-stat">
      <small>{label}</small>
      <strong>
        {value} <span>/ {of}</span>
      </strong>
      {extra}
      <span className="names-stat-bar" aria-hidden="true">
        <span style={{ width: `${Math.round(Math.min(1, fill) * 100)}%` }} />
      </span>
    </div>
  );
  return (
    <div className="ov-row names-usage-row">
      <span className="ov-mark" aria-hidden>
        <Icon name="gauge" />
      </span>
      <div className="ov-name">
        <strong>{tr("Tunnel use")}</strong>
        <small>{live ? tr("Live, updates every second.") : tr("Shows live numbers while a tunnel is connected.")}</small>
      </div>
      <div className={`names-usage${live ? "" : " idle"}`} aria-label={tr("Tunnel use now")}>
        {stat(tr("Players now"), live ? String(players) : "—", String(perName), players / perName)}
        {stat(tr("Speed now"), live ? speed(rate) : "—", speed(limit), rate / limit, live ? <Spark points={history} /> : undefined)}
        {stat(tr("Used today"), size(today), size(daily), today / daily)}
      </div>
    </div>
  );
}

function OwnDomain({ row, onCopy }: { row: NameRow; onCopy: (text: string) => void }) {
  const [domain, setDomain] = useState("");
  const records = recordsFor(row, cleanDomain(domain));
  const address = (text: string) => (
    <button type="button" className="reach-address" data-tip={tr("Click to copy")} onClick={() => onCopy(text)}>
      <code>{text}</code>
      <CopyIcon />
    </button>
  );
  if (row.mode === "relay" && !row.relayPort) {
    return <p className="names-domain-note">{tr("Your own domain works once the tunnel gives this name its own port. Try again in a moment.")}</p>;
  }
  return (
    <div className="names-domain">
      {row.mode === "relay" && (
        <div className="names-domain-line">
          <span>{tr("Address with port")}</span>
          <div className="names-domain-values">
            {address(`${row.relayHost}:${row.relayPort}`)}
            {row.relayIp && address(`${row.relayIp}:${row.relayPort}`)}
          </div>
        </div>
      )}
      <div className="names-domain-line">
        <span>{tr("Your domain")}</span>
        <label className="names-input names-domain-input">
          <input value={domain} placeholder="play.example.com" spellCheck={false} onChange={(event) => setDomain(event.target.value)} />
        </label>
      </div>
      <div className="names-domain-line top">
        <span>{tr("DNS records")}</span>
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
              <button type="button" className="icon-button" aria-label={tr("Copy")} data-tip={tr("Copy")} onClick={() => onCopy(one.value)}>
                <CopyIcon />
              </button>
            </div>
          ))}
        </div>
      </div>
      <small className="names-domain-help">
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

export function useNames(enabled = true) {
  const { onError, confirm } = useServices();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [rows, setRows] = useState<NameRow[]>([]);
  const [most, setMost] = useState(3);
  const [busy, setBusy] = useState(false);
  const [relay, setRelay] = useState<RelayState | null>(null);
  const [history, setHistory] = useState<number[]>([]);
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
    if (!enabled) return;
    void load();
    void commands.listInstances().then(
      (list) => setServerNames(Object.fromEntries(list.map((one) => [one.id, one.name]))),
      () => {},
    );
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);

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

  const tunnels = rows.filter((one) => one.mode === "relay");
  const players = tunnels.reduce((sum, one) => sum + (relay?.players[one.name] ?? 0), 0);
  return { signedIn, rows, most, busy, setBusy, relay, history, serverNames, load, remove, tunnels, players };
}

export type Names = ReturnType<typeof useNames>;
export type { NameRow };

export function nameStatus(row: NameRow, running: boolean, relay: RelayState | null): { text: string; live: boolean } {
  if (row.mode !== "relay") return { text: tr("Points to your home IP"), live: true };
  if (!running) return { text: tr("Starts working when the server runs"), live: false };
  if (relay?.connected) return { text: tr("Connected"), live: true };
  return { text: relay?.error ? trBack(relay.error) : tr("Connecting…"), live: false };
}

export function NamesCard({ serverId, serverPort, running, names, overSsh = false }: { serverId: string; serverPort: number; running: boolean; names: Names; overSsh?: boolean }) {
  const { onError, onNotice, openAccount } = useServices();
  const { signedIn, rows, most, busy, setBusy, relay, load, remove } = names;
  const [draft, setDraft] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const mine = rows.filter((one) => one.serverId === serverId);
  const others = rows.length - mine.length;

  function copyText(text: string) {
    void writeCopy(text);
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
      onNotice(tr("{0}.mnlab.cc is ready.", [name]));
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
    <section className="ov-list names-list" aria-label={tr("mnlab.cc address")}>
      <div className="ov-row names-head">
        <span className="ov-mark" aria-hidden>
          <Icon name="globe" />
        </span>
        <div className="ov-name">
          <strong>{tr("mnlab.cc address")}</strong>
          <small>
            {signedIn === false
              ? tr("Sign in to Monolab from the account menu to give this server a name like survival.mnlab.cc.")
              : full && !mine.length
                ? tr("You already use all 3 names. Delete one first.")
                : tr("Friends join with a name instead of an IP and port.")}
            {signedIn && openAccount && rows.length > 0 && (
              <>
                {" "}
                <button type="button" className="link-button" onClick={openAccount}>
                  {others > 0 ? tr("All my addresses") : tr("Manage addresses")}
                </button>
              </>
            )}
          </small>
        </div>
      </div>
      {mine.map((row) => {
        const tunnel = row.mode === "relay";
        const { text: status, live } = nameStatus(row, running, relay);
        const opened = open === row.name;
        return (
          <div className="ov-row names-row" key={row.name}>
            <span className="ov-mark" aria-hidden>
              <Icon name={tunnel ? "cloud" : "home"} />
            </span>
            <div className="ov-name">
              <button type="button" className="names-address" data-tip={tr("Click to copy")} onClick={() => copyText(row.address)}>
                <code>{row.address}</code>
                <CopyIcon />
              </button>
              <small className="names-status">
                <i className={`names-dot${live ? " on" : ""}`} />
                {status}
              </small>
            </div>
            <div className="ov-control">
              {(!overSsh || !tunnel) && <SegmentedControl
                className="names-mode"
                value={row.mode}
                options={[
                  { value: "relay", label: tr("Tunnel") },
                  { value: "direct", label: tr("Subdomain") },
                ]}
                onChange={(next) => next !== row.mode && !busy && void claim(row.name, next)}
              />}
              <button
                type="button"
                className={`icon-button${opened ? " on" : ""}`}
                aria-expanded={opened}
                aria-label={tr("Own domain")}
                data-tip={tr("Own domain")}
                onClick={() => setOpen((was) => (was === row.name ? null : row.name))}
              >
                <Icon name="link" />
              </button>
              <button type="button" className="icon-button" aria-label={tr("Delete")} data-tip={tr("Delete")} disabled={busy} onClick={() => void remove(row)}>
                <Icon name="trash" />
              </button>
            </div>
            {opened && <OwnDomain row={row} onCopy={copyText} />}
          </div>
        );
      })}
      {signedIn && !full && (
        <div className="ov-row names-new-row">
          <span className="ov-mark" aria-hidden>
            <Icon name="plus" />
          </span>
          <div className="ov-name">
            <strong>{tr("New address")}</strong>
            <small className={check && !check.free ? "warn" : undefined}>
              {check && !check.free ? reasonText(check.reason) : overSsh ? tr("Made as a tunnel: no open port needed. Players pass through this PC, so Monolab has to stay open.") : tr("Made as a tunnel: no router setup, and your home IP stays hidden. You can switch it to a subdomain afterwards.")}
            </small>
          </div>
          <div className="ov-control names-new">
            <label className="names-input">
              <input
                value={draft}
                placeholder="survival"
                maxLength={20}
                spellCheck={false}
                aria-label={tr("New name")}
                onChange={(event) => setDraft(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !blocked) void claim(wanted, "relay");
                }}
              />
              <span>.mnlab.cc</span>
            </label>
            <button type="button" className="button secondary small" disabled={blocked} onClick={() => void claim(wanted, "relay")}>
              {tr("Create")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function NamesSettings() {
  const { onNotice } = useServices();
  const { signedIn, rows, busy, relay, history, serverNames, remove, tunnels, players } = useNames();
  if (!signedIn) return null;
  return (
    <section className="ov-list names-board" aria-label={tr("mnlab.cc address")}>
      <div className="ov-row">
        <span className="ov-mark" aria-hidden>
          <Icon name="globe" />
        </span>
        <div className="ov-name">
          <strong>{tr("mnlab.cc address")}</strong>
          <small>{tr("Change the connection and your own domain in each server's Network tab.")}</small>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="names-board-empty">{tr("No addresses yet. Make one from a server's Network tab.")}</p>
      ) : (
        <div className="names-table" role="table" aria-label={tr("mnlab.cc address")}>
          <div className="names-table-row head" role="row">
            <span role="columnheader">{tr("My subdomains")}</span>
            <span role="columnheader">{tr("Server")}</span>
            <span role="columnheader">{tr("Connection")}</span>
            <span role="columnheader">{tr("Created")}</span>
            <span />
          </div>
          {rows.map((row) => {
            const tunnel = row.mode === "relay";
            const server = serverNames[row.serverId];
            return (
              <div className="names-table-row" role="row" key={row.name}>
                <span role="cell">
                  <button
                    type="button"
                    className="names-address"
                    data-tip={tr("Click to copy")}
                    onClick={() => {
                      void writeCopy(row.address);
                      onNotice(tr("Copied"));
                    }}
                  >
                    <code>{row.address}</code>
                    <CopyIcon />
                  </button>
                </span>
                <span role="cell" className={server ? "" : "muted"}>
                  {server || tr("a server on another device")}
                </span>
                <span role="cell" className="names-table-kind">
                  <Icon name={tunnel ? "cloud" : "home"} />
                  {tunnel ? tr("Tunnel") : tr("Subdomain")}
                  {tunnel && relay?.players[row.name] ? <small>{tr("{0} players", [String(relay.players[row.name])])}</small> : null}
                </span>
                <span role="cell" className="muted">
                  {relativeTime(row.createdAt)}
                </span>
                <span role="cell">
                  <button type="button" className="icon-button" aria-label={tr("Delete")} data-tip={tr("Delete")} disabled={busy} onClick={() => void remove(row)}>
                    <Icon name="trash" />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {tunnels.length > 0 && <Usage relay={relay} history={history} players={players} />}
    </section>
  );
}
