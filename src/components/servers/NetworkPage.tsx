import { useEffect, useRef, useState, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { kindOf } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import { ProxyNetwork } from "../panels/ProxyNetwork";
import { VpsTunnelCard } from "./VpsTunnelCard";

export type NetworkServer = { id: string; core: string; port: number; remoteHost?: string | null; panelHost?: string | null };

/** A server's Network tool: the addresses friends join with, playit, a VPS tunnel and port forwarding. */
export function NetworkPage({
  server,
  playit,
  playitCard,
  sshHosts,
}: {
  server: NetworkServer;
  playit: { tunnels: { localPort: number; address: string }[] } | null;
  /** The playit card, drawn by the app that owns playit's state. */
  playitCard: ReactNode;
  sshHosts: Parameters<typeof VpsTunnelCard>[0]["hosts"];
}) {
  const { onError, onNotice, onWeb } = useServices();
  const [lanIp, setLanIp] = useState("");
  const [publicIp, setPublicIp] = useState<{ ip: string; shown: boolean } | null>(null);
  const [publicIpBusy, setPublicIpBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<number | null>(null);

  useEffect(() => {
    void commands.lanIp().then(setLanIp).catch(() => {});
  }, []);
  useEffect(() => () => {
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
  }, []);

  function flashCopied(key: string) {
    setCopied(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1400);
  }

  async function lookUpPublicIp() {
    setPublicIpBusy(true);
    try {
      setPublicIp({ ip: await commands.publicAddress(), shown: true });
    } catch (cause) {
      onError(String(cause));
    }
    setPublicIpBusy(false);
  }

        const span = String(server.port);
        const proto = "TCP";
        const tunnel = playit?.tunnels.find((one) => one.localPort === server.port);
        const rows = [
          { key: "local", icon: "monitor", label: tr("This PC"), who: tr("Only you"), value: `localhost:${server.port}` },
          { key: "lan", icon: "home", label: tr("Same Wi-Fi"), who: tr("Friends on your Wi-Fi"), value: lanIp ? `${lanIp}:${server.port}` : "" },
          { key: "playit", icon: "cloud", label: "playit.gg", who: tr("Friends anywhere"), value: tunnel?.address ?? "" },
        ];
        return (
        <div className="tool-content reach-page">
          <div className="page-body">
          <div className="reach-tiles">
            {rows.map((row) => (
              <div className={`reach-tile${row.value ? "" : " off"}`} key={row.key}>
                <div className="reach-tile-head">
                  <span className="reach-icon"><Icon name={row.icon} /></span>
                  <div>
                    <strong>{row.label}</strong>
                    <small>{row.who}</small>
                  </div>
                </div>
                {row.value ? (
                  <button
                    className={`reach-address${copied === "reach-" + row.key ? " done" : ""}`}
                    data-tip={tr("Click to copy")}
                    onClick={() => {
                      flashCopied("reach-" + row.key);
                      void navigator.clipboard.writeText(row.value);
                      onNotice(tr("Address copied!"));
                    }}
                  >
                    <code>{row.value}</code>
                    <Icon name={copied === "reach-" + row.key ? "check" : "copy"} />
                  </button>
                ) : (
                  <span className="reach-address empty">{tr("No address yet")}</span>
                )}
              </div>
            ))}
          </div>
          {kindOf(server.core).proxy && !server.panelHost && <ProxyNetwork key={server.id} serverId={server.id} onNotice={onNotice} />}
          {playitCard}
          {!onWeb && !server.remoteHost && !server.panelHost && (
            <VpsTunnelCard
              key={server.id}
              serverId={server.id}
              serverPort={server.port}
              hosts={sshHosts}
              onNotice={onNotice}
              onError={onError}
            />
          )}
          <div className="setting-card">
            <span className="setting-title reach-card-title">
              <span className="reach-icon">
                <Icon name="plug" />
              </span>
              {tr("Port forwarding")} <span className="reach-port">{proto} {span}</span>
            </span>
            <p className="reach-note">
              {tr("In your router, forward {0} {1} to {2}. Friends then join with your public IP.", [proto, span, lanIp || tr("this PC")])}
            </p>
            <small className="muted">{tr("Your home IP is visible to friends.")}</small>
            {!onWeb && !server.remoteHost && !server.panelHost && (
              <div className="reach-public">
                <span>{tr("My public IP")}</span>
                {publicIp ? (
                  <>
                    <code>{publicIp.shown ? `${publicIp.ip}:${server.port}` : "•••.•••.•••.•••"}</code>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={publicIp.shown ? tr("Hide") : tr("Show")}
                      data-tip={publicIp.shown ? tr("Hide") : tr("Show")}
                      onClick={() => setPublicIp({ ...publicIp, shown: !publicIp.shown })}
                    >
                      <Icon name={publicIp.shown ? "eye-off" : "eye"} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={tr("Copy")}
                      data-tip={tr("Copy")}
                      onClick={() => {
                        void navigator.clipboard.writeText(`${publicIp.ip}:${server.port}`);
                        onNotice(tr("Address copied!"));
                      }}
                    >
                      <Icon name="copy" />
                    </button>
                  </>
                ) : (
                  <button type="button" className="button secondary small" disabled={publicIpBusy} onClick={() => void lookUpPublicIp()}>
                    {publicIpBusy ? tr("Looking up…") : tr("Look up")}
                  </button>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
        );
}
