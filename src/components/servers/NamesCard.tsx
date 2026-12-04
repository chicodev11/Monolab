import { useEffect, useRef, useState } from "react";
import { commands, type RelayState } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { SegmentedControl } from "../primitives";
import { Icon } from "../ui/Icon";

type Mode = "direct" | "relay";
type NameRow = { name: string; address: string; serverId: string; mode: Mode; target: string; createdAt: number };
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

function errorCode(cause: unknown): string | undefined {
  try {
    return (JSON.parse(String(cause)) as { error?: string }).error;
  } catch {
    return undefined;
  }
}

function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function NamesCard({
  serverId,
  serverPort,
  running,
  onAddress,
}: {
  serverId: string;
  serverPort: number;
  running: boolean;
  onAddress: (address: string | null) => void;
}) {
  const { onError, onNotice, confirm } = useServices();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [rows, setRows] = useState<NameRow[]>([]);
  const [most, setMost] = useState(3);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<Mode>("relay");
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [relay, setRelay] = useState<RelayState | null>(null);
  const addressRef = useRef(onAddress);
  addressRef.current = onAddress;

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
  const elsewhere = rows.length - mine.length;
  const usable = mine.find((one) => one.mode === "direct" || (relay?.connected && running));

  useEffect(() => {
    addressRef.current(usable?.address ?? null);
  }, [usable?.address]);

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
      <span className="setting-title reach-card-title">
        <span className="reach-icon">
          <Icon name="globe" />
        </span>
        {tr("mnlab.cc address")}
        {signedIn && <small className="names-count">{tr("{0} / {1} in use", [String(rows.length), String(most)])}</small>}
      </span>
      {signedIn === false ? (
        <p className="reach-note">{tr("Sign in to Monolab from the account menu to give this server a name like survival.mnlab.cc.")}</p>
      ) : (
        <>
          <p className="reach-note">{tr("Friends join with a name instead of an IP and port.")}</p>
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
              <div className="names-row" key={row.name}>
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
                    { value: "direct", label: tr("Direct") },
                    { value: "relay", label: tr("Relay") },
                  ]}
                  onChange={(next) => next !== row.mode && void claim(row.name, next)}
                />
                <button type="button" className="icon-button" aria-label={tr("Delete")} data-tip={tr("Delete")} disabled={busy} onClick={() => void remove(row)}>
                  <Icon name="trash" />
                </button>
              </div>
            );
          })}
          {mine.some((one) => one.mode === "relay") && relay && relay.daily ? (
            <small className="muted">{tr("Relay traffic today: {0} of {1}. Up to {2} players per name, 2 MB/s.", [size(relay.today ?? 0), size(relay.daily), String(relay.perName || 10)])}</small>
          ) : null}
          {elsewhere > 0 && <small className="muted">{tr("{0} more used by your other servers.", [String(elsewhere)])}</small>}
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
                  { value: "direct", label: tr("Direct") },
                  { value: "relay", label: tr("Relay") },
                ]}
                onChange={setMode}
              />
              <button type="button" className="button primary" disabled={blocked} onClick={() => void claim(wanted, mode)}>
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
                : tr("Relay: works without port forwarding through the Monolab relay in Singapore. Limits: {0} players per name, 2 MB/s, 10 GB a day.", ["10"])}
            </small>
          )}
        </>
      )}
    </div>
  );
}
