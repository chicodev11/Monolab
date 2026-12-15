import { useEffect, useRef, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { kindOf } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import { ProxyNetwork } from "../panels/ProxyNetwork";
import { VpsTunnelCard } from "./VpsTunnelCard";
import { NamesCard } from "./NamesCard";

type NetworkServer = { id: string; name?: string; core: string; port: number; status?: string; version?: string; remoteHost?: string | null; panelHost?: string | null };

type Check = { label: string; ok: boolean | null; fix?: string };

export function NetworkPage({
  server,
  sshHosts,
  onHostsChanged,
}: {
  server: NetworkServer;
  sshHosts: Parameters<typeof VpsTunnelCard>[0]["hosts"];
  onHostsChanged: () => void;
}) {
  const { onError, onNotice, onWeb } = useServices();
  const [lanIp, setLanIp] = useState("");
  const [publicIp, setPublicIp] = useState<string | null>(null);
  const [ipShown, setIpShown] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<number | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);
  const local = !onWeb && !server.remoteHost && !server.panelHost;

  async function testReach() {
    setChecking(true);
    const out: Check[] = [];
    const show = () => setChecks([...out]);
    const running = server.status === "running";
    out.push({ label: tr("The server is running"), ok: running, fix: running ? undefined : tr("Start the server, then test again.") });
    show();
    if (running) {
      const here = await commands.mapWebProbe("127.0.0.1", server.port).catch(() => false);
      out.push({ label: tr("It answers on this PC"), ok: here, fix: here ? undefined : tr("The server isn't listening on port {0}. Check server-port in Server settings.", [server.port]) });
      show();
      if (lanIp) {
        const lan = await commands.mapWebProbe(lanIp, server.port).catch(() => false);
        out.push({ label: tr("Friends on your Wi-Fi can reach it"), ok: lan, fix: lan ? undefined : tr("Windows Firewall may be blocking Java. Allow it for private networks.") });
        show();
      }
      const ip = publicIp || (await commands.publicAddress().catch(() => ""));
      if (ip) {
        setPublicIp(ip);
        const outside = await commands.mapWebProbe(ip, server.port).catch(() => false);
        out.push({
          label: tr("It's reachable from the internet"),
          ok: outside,
          fix: outside ? undefined : tr("Forward TCP {0} on your router, or use a mnlab.cc address above. Some routers block this test from inside the house even when it works for friends.", [server.port]),
        });
        show();
      }
      out.push({ label: tr("Friends need the same Minecraft version, and to be on the whitelist if it's on."), ok: null });
      show();
    }
    setChecking(false);
  }

  useEffect(() => {
    void commands.lanIp().then(setLanIp).catch(() => {});
  }, []);
  useEffect(() => {
    if (!local) return;
    let gone = false;
    void commands.publicAddress().then(
      (ip) => !gone && setPublicIp(ip),
      () => !gone && setPublicIp((was) => was ?? ""),
    );
    return () => {
      gone = true;
    };
  }, [local]);
  useEffect(() => () => {
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
  }, []);

  function flashCopied(key: string) {
    setCopied(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1400);
  }



        const rows = [
          { key: "local", icon: "monitor", label: tr("This PC"), who: tr("Only you"), value: `localhost:${server.port}` },
          { key: "lan", icon: "home", label: tr("Same Wi-Fi"), who: tr("Friends on your Wi-Fi"), value: lanIp ? `${lanIp}:${server.port}` : "" },
        ];
        const loading = local && publicIp === null;
        const best = publicIp ? `${publicIp}:${server.port}` : (lanIp ? `${lanIp}:${server.port}` : `localhost:${server.port}`);
        return (
        <div className="tool-content reach-page">
          <div className="page-body">
          {local && (
            <NamesCard key={`names-${server.id}`} serverId={server.id} serverPort={server.port} running={server.status === "running"} />
          )}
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
            <div className="reach-tile reach-best">
              {loading || publicIp ? (
                <button
                  type="button"
                  className={`reach-secret${ipShown && !loading ? " shown" : ""}`}
                  disabled={loading}
                  aria-label={ipShown && !loading ? best : tr("Hidden. Click to show.")}
                  data-tip={loading ? undefined : ipShown ? tr("Click to hide") : tr("Click to show")}
                  onClick={() => setIpShown(!ipShown)}
                >
                  <code>{loading ? `000.000.000.000:${server.port}` : ipShown ? best : best.replace(/\d/g, "0")}</code>
                </button>
              ) : (
                <code>{best}</code>
              )}
              <div className="reach-best-actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={loading}
                  data-tip={loading ? tr("Wait until it finishes.") : undefined}
                  onClick={() => {
                    void navigator.clipboard.writeText(best);
                    flashCopied("hero");
                    onNotice(tr("Address copied!"));
                  }}
                >
                  <Icon name={copied === "hero" ? "check" : "copy"} />
                  {tr("Copy")}
                </button>
                {local && (
                  <button type="button" className="button secondary" disabled={checking} data-tip={checking ? tr("Wait until it finishes.") : undefined} onClick={() => void testReach()}>
                    <Icon name="network" />
                    {checking ? tr("Testing…") : tr("Test the connection")}
                  </button>
                )}
              </div>
            </div>
          </div>
          {checks && (
            <ul className="reach-checks">
              {checks.map((one) => (
                <li key={one.label} className={one.ok === null ? "note" : one.ok ? "ok" : "bad"}>
                  <Icon name={one.ok === null ? "info" : one.ok ? "check" : "alert"} />
                  <span>
                    {one.label}
                    {one.fix && <small>{one.fix}</small>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {kindOf(server.core).proxy && !server.panelHost && <ProxyNetwork key={`proxy-${server.id}`} serverId={server.id} onNotice={onNotice} />}
          {local && (
            <VpsTunnelCard
              key={`vps-${server.id}`}
              serverId={server.id}
              serverPort={server.port}
              hosts={sshHosts}
              onHostsChanged={onHostsChanged}
              onNotice={onNotice}
              onError={onError}
            />
          )}
          </div>
        </div>
        );
}
