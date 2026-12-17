import { useEffect, useState } from "react";
import { commands, type RelayState } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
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
      return tr("The relay is turned off. Use direct instead.");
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
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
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
    return <p className="names-domain-note">{tr("Your own domain works once the relay gives this name its own port. Try again in a moment.")}</p>;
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
  const [open, setOpen] = useState<string | null>(null);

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
  }, []);

  useEffect(() => {
    let gone = false;
    const read = () => void commands.relayState().then((now) => !gone && setRelay(now), () => {});
    read();
    const timer = window.setInterval(read, 3000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);

  const mine = rows.filter((one) => one.serverId === serverId);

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
          {mine.map((row) => {
            const players = relay?.players[row.name] ?? 0;
            const status =
              row.mode === "direct"
                ? tr("Direct · points to your home IP")
                : !running
                  ? tr("Relay · starts working when the server runs")
                  : relay?.connected
                    ? tr("Relay · connected · {0} of {1} players", [String(players), String(relay.perName || 10)])
                    : relay?.error || tr("Relay · connecting…");
            return (
              <div className="names-entry" key={row.name}>
                <div className="names-row">
                  <button
                    type="button"
                    className="reach-address"
                    data-tip={tr("Click to copy")}
                    onClick={() => {
                      void navigator.clipboard.writeText(row.address);
                      onNotice(tr("Address copied!"));
                    }}
                  >
                    <code>{row.address}</code>
                    <Icon name="copy" />
                  </button>
                  <span className="names-status">{status}</span>
                  <SegmentedControl
                    className="names-mode"
                    value={row.mode}
                    options={[
                      { value: "relay", label: tr("Relay") },
                      { value: "direct", label: tr("Direct") },
                    ]}
                    onChange={(next) => next !== row.mode && !busy && void claim(row.name, next)}
                  />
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
          {mine.some((one) => one.mode === "relay") && relay && relay.daily ? (
            <small className="muted">
              {tr("Relay traffic today: {0} of {1}. Up to {2} players per name, 2 MB/s.", [size(relay.today ?? 0), size(relay.daily), String(relay.perName || 10)])}
            </small>
          ) : null}
          {!full && (
            <div className="names-new">
              <label className="names-input">
                <input
                  value={draft}
                  placeholder="survival"
                  maxLength={20}
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  onKeyDown={(event) => event.key === "Enter" && !blocked && void claim(wanted, mode)}
                />
                <span>.mnlab.cc</span>
              </label>
              <SegmentedControl
                value={mode}
                options={[
                  { value: "relay", label: tr("Relay") },
                  { value: "direct", label: tr("Direct") },
                ]}
                onChange={setMode}
              />
              <button type="button" className="button secondary" disabled={blocked} onClick={() => void claim(wanted, mode)}>
                <Icon name="plus" />
                {tr("Create")}
              </button>
            </div>
          )}
          {check && !check.free && <small className="names-warn">{reasonText(check.reason)}</small>}
          {!full && (
            <small className="muted">
              {mode === "direct"
                ? tr("Direct: needs port forwarding. The name points to your home IP, so friends can see it.")
                : tr("Relay: works without port forwarding through the Monolab relay in Tokyo. Your home IP stays hidden. Limits: {0} players per name, 2 MB/s, 10 GB a day.", ["10"])}
            </small>
          )}
        </>
      )}
    </div>
  );
}
