import { useEffect, useState } from "react";
import { commands } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { useServices } from "../../lib/services";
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

function errorCode(cause: unknown): string | undefined {
  try {
    return (JSON.parse(String(cause)) as { error?: string }).error;
  } catch {
    return undefined;
  }
}

export function NamesCard({ serverId, serverPort }: { serverId: string; serverPort: number }) {
  const { onError, onNotice, confirm } = useServices();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [rows, setRows] = useState<NameRow[]>([]);
  const [most, setMost] = useState(3);
  const [draft, setDraft] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);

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

  const mine = rows.filter((one) => one.serverId === serverId);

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
            const status = row.mode === "direct" ? tr("Direct · points to your home IP") : tr("Relay is off · switch to direct to keep this address");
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
                {row.mode === "relay" && (
                  <button type="button" className="button" disabled={busy} onClick={() => void claim(row.name, "direct")}>
                    {tr("Use direct")}
                  </button>
                )}
                <button type="button" className="icon-button" aria-label={tr("Delete")} data-tip={tr("Delete")} disabled={busy} onClick={() => void remove(row)}>
                  <Icon name="trash" />
                </button>
              </div>
            );
          })}
          {!full && (
            <div className="names-new">
              <label className="names-input">
                <input
                  value={draft}
                  placeholder="survival"
                  maxLength={20}
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  onKeyDown={(event) => event.key === "Enter" && !blocked && void claim(wanted, "direct")}
                />
                <span>.mnlab.cc</span>
              </label>
              <button type="button" className="button secondary" disabled={blocked} onClick={() => void claim(wanted, "direct")}>
                <Icon name="plus" />
                {tr("Create")}
              </button>
            </div>
          )}
          {check && !check.free && <small className="names-warn">{reasonText(check.reason)}</small>}
          {!full && (
            <small className="muted">{tr("Direct: needs port forwarding. The name points to your home IP, so friends can see it.")}</small>
          )}
        </>
      )}
    </div>
  );
}
