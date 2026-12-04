import { useEffect, useRef, useState, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { kindOf } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import { ProxyNetwork } from "../panels/ProxyNetwork";
import { VpsTunnelCard } from "./VpsTunnelCard";

export type NetworkServer = { id: string; name?: string; core: string; port: number; status?: string; version?: string; remoteHost?: string | null; panelHost?: string | null };

type Check = { label: string; ok: boolean | null; fix?: string };

const LOADER = /^(fabric|quilt|neoforge|forge)/i;

/** The friend invite page link (F6, site/join.html): everything rides after #, so mnlab.cc never sees it. */
async function inviteLink(server: NetworkServer, address: string): Promise<string> {
  const loader = server.core.match(LOADER)?.[1]?.toLowerCase();
  const mods = loader
    ? (await commands.marketInstalled(server.id).catch(() => [])).filter((one) => /\.jar$/i.test(one.fileName)).map((one) => [one.fileName, one.projectId])
    : [];
  const data = { n: server.name, a: address, v: server.version, l: loader, m: mods.length ? mods : undefined };
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return `https://mnlab.cc/join#${btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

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
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);

  /** "Can friends get in?" (F1): the server, this PC, the home network and the public address, each with what to do. */
  async function testReach() {
    setChecking(true);
    const out: Check[] = [];
    const show = () => setChecks([...out]);
    const running = server.status === "running";
    out.push({ label: tr("The server is running"), ok: running, fix: running ? undefined : tr("Start the server, then test again.") });
    show();
    if (running) {
      const local = await commands.mapWebProbe("127.0.0.1", server.port).catch(() => false);
      out.push({ label: tr("It answers on this PC"), ok: local, fix: local ? undefined : tr("The server isn't listening on port {0}. Check server-port in Server settings.", [server.port]) });
      show();
      if (lanIp) {
        const lan = await commands.mapWebProbe(lanIp, server.port).catch(() => false);
        out.push({ label: tr("Friends on your Wi-Fi can reach it"), ok: lan, fix: lan ? undefined : tr("Windows Firewall may be blocking Java. Allow it for private networks.") });
        show();
      }
      let ip = publicIp?.ip ?? "";
      if (!ip) ip = await commands.publicAddress().catch(() => "");
      if (ip) {
        if (!publicIp) setPublicIp({ ip, shown: false });
        const outside = await commands.mapWebProbe(ip, server.port).catch(() => false);
        out.push({
          label: tr("It's reachable from the internet"),
          ok: outside,
          fix: outside ? undefined : tunnel ? tr("Friends can still join with the playit.gg address above.") : tr("Forward TCP {0} on your router, or use playit.gg below. Some routers block this test from inside the house even when it works for friends.", [server.port]),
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
  useEffect(() => () => {
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
  }, []);

  function flashCopied(key: string) {
    setCopied(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1400);
  }

  const tunnel = playit?.tunnels.find((one) => one.localPort === server.port);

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
        const rows = [
          { key: "local", icon: "monitor", label: tr("This PC"), who: tr("Only you"), value: `localhost:${server.port}` },
          { key: "lan", icon: "home", label: tr("Same Wi-Fi"), who: tr("Friends on your Wi-Fi"), value: lanIp ? `${lanIp}:${server.port}` : "" },
          { key: "playit", icon: "cloud", label: "playit.gg", who: tr("Friends anywhere"), value: tunnel?.address ?? "" },
        ];
        return (
        <div className="tool-content reach-page">
          <div className="page-body">
          {/* The one address to send friends (T26): playit.gg when there is a tunnel, else the home network one. */}
          {(() => {
            const best = tunnel?.address || (lanIp ? `${lanIp}:${server.port}` : `localhost:${server.port}`);
            const outside = !!tunnel?.address;
            return (
              <section className="reach-hero">
                <span className="reach-hero-label">{tr("Address to send friends")}</span>
                <div className="reach-hero-row">
                  <code>{best}</code>
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => {
                      void navigator.clipboard.writeText(best);
                      flashCopied("hero");
                      onNotice(tr("Address copied!"));
                    }}
                  >
                    <Icon name={copied === "hero" ? "check" : "copy"} />
                    {tr("Copy")}
                  </button>
                  {/* An invite to paste in a chat (F6): the address and the game version friends need. */}
                  <button
                    type="button"
                    className="button secondary"
                    onClick={async () => {
                      const text = server.version ? tr("Join my Minecraft server! Address: {0} · Version: {1}", [best, server.version]) : tr("Join my Minecraft server! Address: {0}", [best]);
                      const link = await inviteLink(server, best);
                      void navigator.clipboard.writeText(`${text}\n${tr("Steps and mods: {0}", [link])}`);
                      flashCopied("invite");
                      onNotice(tr("Invite copied. Paste it in a chat."));
                    }}
                  >
                    <Icon name={copied === "invite" ? "check" : "message"} />
                    {tr("Copy an invite")}
                  </button>
                  {!onWeb && !server.remoteHost && !server.panelHost && (
                    <button type="button" className="button secondary" disabled={checking} data-tip={(checking) ? tr("Wait until it finishes.") : undefined} onClick={() => void testReach()}>
                      <Icon name="network" />
                      {checking ? tr("Testing…") : tr("Test the connection")}
                    </button>
                  )}
                </div>
                {!outside && <small className="muted">{tr("Only friends on the same Wi-Fi can join with this. For friends elsewhere, set up one of the other ways below.")}</small>}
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
              </section>
            );
          })()}
          <details className="reach-more" open={!tunnel && !lanIp}>
            <summary>{tr("Other ways")}</summary>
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
                  <button type="button" className="button secondary small" disabled={publicIpBusy} data-tip={(publicIpBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void lookUpPublicIp()}>
                    {publicIpBusy ? tr("Looking up…") : tr("Look up")}
                  </button>
                )}
              </div>
            )}
          </div>
          </details>
          </div>
        </div>
        );
}
