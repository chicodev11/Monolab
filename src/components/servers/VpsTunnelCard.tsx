import { useEffect, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands, type HostKey, type VpsTunnel } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { SegmentedControl } from "../primitives";

type NewHost = { address: string; port: string; username: string; auth: "password" | "key"; keyPath: string; secret: string };

const emptyHost = (): NewHost => ({ address: "", port: "22", username: "root", auth: "password", keyPath: "", secret: "" });

function VpsFoot({ children }: { children?: ReactNode }) {
  return (
    <div className="vps-foot">
      <small className="muted">
        {tr("The VPS needs \"GatewayPorts yes\" (or clientspecified) in sshd_config and the port open in its firewall. Java players only (TCP).")}
      </small>
      {children && <div className="vps-actions">{children}</div>}
    </div>
  );
}

function AddVps({ onAdded, onCancel, onError }: { onAdded: (id: string) => void; onCancel?: () => void; onError: (message: string) => void }) {
  const [draft, setDraft] = useState<NewHost>(emptyHost);
  const [key, setKey] = useState<HostKey | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<NewHost>) => {
    setDraft((was) => ({ ...was, ...change }));
    if ("address" in change || "port" in change) setKey(null);
  };
  const sshPort = Number(draft.port);
  const ready = draft.address.trim() && draft.username.trim() && Number.isInteger(sshPort) && sshPort > 0 && sshPort < 65536 && (draft.auth === "password" ? draft.secret : draft.keyPath);
  async function connect() {
    setBusy(true);
    try {
      if (!key) {
        setKey(await commands.probeSshHost(draft.address.trim(), sshPort));
        return;
      }
      const id = `host-${Date.now().toString(36)}`;
      await commands.saveSshHost(
        {
          id,
          name: draft.address.trim(),
          address: draft.address.trim(),
          port: sshPort,
          username: draft.username.trim(),
          auth: draft.auth,
          keyPath: draft.auth === "key" ? draft.keyPath : "",
          fingerprint: key.fingerprint,
          root: "",
        },
        draft.secret || null,
      );
      onAdded(id);
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="vps-grid">
        <label className="vps-address">
          <span>{tr("VPS address")}</span>
          <input value={draft.address} placeholder="203.0.113.5" onChange={(event) => set({ address: event.target.value })} />
        </label>
        <label className="vps-port">
          <span>{tr("SSH port")}</span>
          <input type="number" min={1} max={65535} value={draft.port} onChange={(event) => set({ port: event.target.value })} />
        </label>
        <label className="vps-user">
          <span>{tr("User")}</span>
          <input value={draft.username} onChange={(event) => set({ username: event.target.value })} />
        </label>
        <div>
          <span>{tr("Sign-in method")}</span>
          <SegmentedControl
            value={draft.auth}
            onChange={(auth) => set({ auth, secret: "" })}
            options={[
              { value: "password", label: tr("Password") },
              { value: "key", label: tr("Key file") },
            ]}
          />
        </div>
        {draft.auth === "key" && (
          <div>
            <span>{tr("Key file")}</span>
            <button
              type="button"
              className="button secondary"
              onClick={() => void open({ multiple: false, directory: false }).then((picked) => typeof picked === "string" && set({ keyPath: picked }))}
            >
              <Icon name="file" />
              {draft.keyPath ? draft.keyPath.split(/[\\/]/).pop() : tr("Choose a key file")}
            </button>
          </div>
        )}
        <label className="vps-secret">
          <span>{draft.auth === "key" ? tr("Key passphrase (leave empty if none)") : tr("Password")}</span>
          <input type="password" value={draft.secret} onChange={(event) => set({ secret: event.target.value })} />
        </label>
        <div className="vps-actions">
          {onCancel && (
            <button type="button" className="button ghost" disabled={busy} onClick={onCancel}>
              {tr("Cancel")}
            </button>
          )}
          <button type="button" className="button secondary" disabled={!ready || busy} data-tip={!ready ? tr("Fill in the address, user and password or key first.") : undefined} onClick={() => void connect()}>
            <Icon name={key ? "check" : "server"} />
            {busy ? tr("One moment…") : key ? tr("Trust and connect") : tr("Connect")}
          </button>
        </div>
      </div>
      {key && (
        <p className="vps-add-key">
          <Icon name="key" />
          <span>
            {tr("The server's key fingerprint. Connect only if it matches what your VPS host shows.")}
            <code>{key.algorithm} {key.fingerprint}</code>
          </span>
        </p>
      )}
      <VpsFoot />
    </>
  );
}

type Host = { id: string; name: string; address: string };

export function VpsTunnelCard({
  serverId,
  serverPort,
  hosts,
  onHostsChanged,
  onNotice,
  onError,
}: {
  serverId: string;
  serverPort: number;
  hosts: Host[];
  onHostsChanged: () => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [state, setState] = useState<VpsTunnel | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let gone = false;
    let first = true;
    const read = () =>
      void commands.vpsTunnelState(serverId).then((now) => {
        if (gone) return;
        setState(now);
        if (first) {
          first = false;
          setHost(now.host || hosts[0]?.id || "");
          setPort(String(now.port || serverPort));
        }
      }, () => {});
    read();
    const timer = window.setInterval(read, 3000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [serverId, serverPort, hosts]);

  async function start() {
    const wanted = Number(port);
    if (!host || !Number.isInteger(wanted) || wanted < 1024 || wanted > 65535) {
      onError(tr("Pick an SSH server and a port from 1024 to 65535."));
      return;
    }
    setBusy(true);
    try {
      setState(await commands.vpsTunnelStart(serverId, host, wanted));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    try {
      setState(await commands.vpsTunnelStop(serverId, false));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  const running = !!state?.running;
  return (
    <div className="setting-card vps-tunnel">
      <div className="reach-tile-head">
        <span className="reach-icon">
          <Icon name="server" />
        </span>
        <div>
          <strong>{tr("VPS connection")}</strong>
          <small>{tr("Players join your VPS's address and the traffic comes here over SSH, so your home IP stays hidden. Works while this app is open.")}</small>
        </div>
      </div>
      {hosts.length === 0 || adding ? (
        <AddVps
          onError={onError}
          onCancel={hosts.length ? () => setAdding(false) : undefined}
          onAdded={(id) => {
            setAdding(false);
            setHost(id);
            onHostsChanged();
            onNotice(tr("VPS connected. Pick a port and start."));
          }}
        />
      ) : running ? (
        <>
          <div className="vps-live">
            <button
              type="button"
              className="reach-address"
              disabled={!state?.connected}
              data-tip={tr("Click to copy")}
              onClick={() => {
                if (!state) return;
                void navigator.clipboard.writeText(state.address);
                onNotice(tr("Address copied!"));
              }}
            >
              <code>{state?.address}</code>
              <Icon name="copy" />
            </button>
            <small className={state?.error ? "warn" : "muted"}>{state?.connected ? tr("Connected") : state?.error || tr("Connecting…")}</small>
          </div>
          <VpsFoot>
            <button type="button" className="button secondary" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void stop()}>
              <Icon name="stop" />
              {tr("Stop")}
            </button>
          </VpsFoot>
        </>
      ) : (
        <>
          <div className="vps-grid">
            <div className="vps-host">
              <span>{tr("SSH server")}</span>
              <Dropdown
                value={host}
                onChange={(next) => (next === "+add" ? setAdding(true) : setHost(next))}
                options={[...hosts.map((one) => ({ value: one.id, label: one.name, hint: one.address })), { value: "+add", label: tr("Add another VPS") }]}
              />
            </div>
            <label className="vps-port">
              <span>{tr("Port on the VPS")}</span>
              <input type="number" min={1024} max={65535} value={port} onChange={(event) => setPort(event.target.value)} />
            </label>
            <div className="vps-actions">
              <button type="button" className="button secondary" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void start()}>
                <Icon name="cloud" />
                {busy ? tr("One moment…") : tr("Start")}
              </button>
            </div>
          </div>
          {state?.error && <small className="warn">{state.error}</small>}
          <VpsFoot />
        </>
      )}
    </div>
  );
}
