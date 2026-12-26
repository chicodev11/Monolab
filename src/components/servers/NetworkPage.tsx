import { copyText } from "../../lib/ui/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import { useEffect, useRef, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { addonKind, kindOf } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import { ProxyNetwork } from "../panels/ProxyNetwork";
import { SegmentedControl } from "../primitives";
import { TrafficView } from "./TrafficView";
import { VpsTunnelCard } from "./VpsTunnelCard";
import { NamesCard, nameStatus, size, useNames } from "./NamesCard";
import type { VpsTunnel } from "../../lib/bindings";

type NetworkServer = { id: string; name?: string; core: string; port: number; status?: string; version?: string; remoteHost?: string | null; panelHost?: string | null };

type Check = { label: string; ok: boolean | null; fix?: string };

function homeAddress(host: string) {
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|localhost$)/.test(host) || host.endsWith(".local");
}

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
  const [inviting, setInviting] = useState(false);
  const [checking, setChecking] = useState(false);
  const local = !onWeb && !server.remoteHost && !server.panelHost;
  const overSsh = !onWeb && !!server.remoteHost && !server.panelHost;
  const sshAddress = overSsh ? (sshHosts.find((one) => one.id === server.remoteHost)?.address.trim() ?? "") : "";
  const sshAtHome = homeAddress(sshAddress);
  const names = useNames(local || overSsh);
  const [vps, setVps] = useState<VpsTunnel | null>(null);
  const [view, setView] = useState<"address" | "traffic">("address");
  const measured = !onWeb && !server.panelHost && addonKind(server.core) !== null && !kindOf(server.core).proxy;

  async function testSsh() {
    setChecking(true);
    const out: Check[] = [];
    const show = () => setChecks([...out]);
    const running = server.status === "running";
    out.push({ label: tr("The server is running"), ok: running, fix: running ? undefined : tr("Start the server, then test again.") });
    show();
    if (running) {
      const here = await commands.sshPortOpen(server.id).catch(() => false);
      out.push({ label: tr("It answers on the SSH server"), ok: here, fix: here ? undefined : tr("The server isn't listening on port {0}. Check server-port in Server settings.", [server.port]) });
      show();
      if (sshAddress) {
        const outside = await commands.mapWebProbe(sshAddress, server.port).catch(() => false);
        out.push({
          label: sshAtHome ? tr("Friends on the same network can reach it") : tr("It's reachable from the internet"),
          ok: outside,
          fix: outside ? undefined : tr("Open TCP {0} in the SSH server's firewall, or use a mnlab.cc address above.", [server.port]),
        });
        show();
      }
      out.push({ label: tr("Friends need the same Minecraft version, and to be on the whitelist if it's on."), ok: null });
      show();
    }
    setChecking(false);
  }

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

  async function copyInvite(address: string) {
    setInviting(true);
    try {
      const made = await commands.friendInvite(server.id, address);
      const key = `monolab-invite-${server.id}`;
      const before = localStorage.getItem(key);
      localStorage.setItem(key, made.digest);
      await copyText(made.link);
      flashCopied("invite");
      onNotice(
        made.byHand.length
          ? tr("Invite link copied. {0} mods aren't on Modrinth, so friends have to get them themselves.", [made.byHand.length])
          : before && before !== made.digest
            ? tr("Invite link copied. The mods changed since your last link, so send this one to everyone.")
            : tr("Invite link copied. It shows friends how to join, with the mods if there are any."),
      );
    } catch (cause) {
      onError(String(cause));
    } finally {
      setInviting(false);
    }
  }

  function copy(key: string, value: string) {
    flashCopied(key);
    void copyText(value);
    onNotice(tr("Address copied!"));
  }

        const rows = overSsh ? [{ key: "ssh", label: tr("SSH server"), value: sshAddress ? `${sshAddress}:${server.port}` : "" }] : [
          { key: "local", label: tr("Local"), value: `localhost:${server.port}` },
          { key: "lan", label: tr("Internal IP"), value: lanIp ? `${lanIp}:${server.port}` : "" },
        ];
        const loading = local && publicIp === null;
        const outside = `${publicIp}:${server.port}`;
        const running = server.status === "running";
        const named = names.rows.find((one) => one.serverId === server.id);
        const share = !local && !overSsh
          ? null
          : vps?.running && vps.connected
            ? { address: vps.address, live: true, status: tr("Connected"), how: tr("Through your VPS. Your home IP stays hidden.") }
            : named
              ? (() => {
                  const now = nameStatus(named, running, names.relay);
                  const relay = names.relay;
                  const how =
                    named.mode === "relay"
                      ? tr("Tunnel, {0} of {1} used today", [size(relay?.today ?? 0), size(relay?.daily || 10 * 1024 ** 3)])
                      : tr("Subdomain. The port must be open on your router.");
                  return { address: named.address, live: now.live, status: now.text, how };
                })()
              : overSsh
                ? sshAddress
                  ? {
                      address: `${sshAddress}:${server.port}`,
                      live: running,
                      status: running ? tr("Running") : tr("Starts working when the server runs"),
                      how: sshAtHome
                        ? tr("Only friends on the same network as the SSH server can join with this. For everyone else, make a mnlab.cc address below.")
                        : tr("Friends can join with this if TCP {0} is open in the SSH server's firewall.", [server.port]),
                    }
                  : null
              : lanIp
                ? {
                    address: `${lanIp}:${server.port}`,
                    live: running,
                    status: running ? tr("Running") : tr("Starts working when the server runs"),
                    how: tr("Only friends on the same Wi-Fi can join with this. For everyone else, make a mnlab.cc address below."),
                  }
                : null;
        return (
        <div className="tool-content reach-page">
          <div className="page-body">
          {measured && (
            <SegmentedControl
              className="net-tabs"
              value={view}
              onChange={setView}
              options={[
                { value: "address", label: tr("Addresses") },
                { value: "traffic", label: tr("Traffic") },
              ]}
            />
          )}
          {measured && view === "traffic" ? <TrafficView server={server} /> : <>
          {share && (
            <section className="reach-share" aria-label={tr("Address to share")}>
              <div className="reach-share-main">
                <button type="button" className="reach-share-address" data-tip={tr("Click to copy")} onClick={() => copy("share", share.address)}>
                  {share.address}
                </button>
                <small className="names-status">
                  <i className={`names-dot${share.live ? " on" : ""}`} />
                  {share.status}
                  <span className="reach-share-how">{share.how}</span>
                </small>
              </div>
              <button type="button" className="button secondary" onClick={() => copy("share", share.address)}>
                <CopyIcon done={copied === "share"} />
                {tr("Copy")}
              </button>
              <button type="button" className="button primary" disabled={inviting} data-tip={inviting ? tr("Wait until it finishes.") : tr("A page with the address, the version and the mods for your friends' launcher")} onClick={() => void copyInvite(share.address)}>
                <CopyIcon done={copied === "invite"} />
                {inviting ? tr("Making the link…") : tr("Copy invite link")}
              </button>
            </section>
          )}
          {(local || overSsh) && (
            <NamesCard key={`names-${server.id}`} serverId={server.id} serverPort={server.port} running={running} names={names} overSsh={overSsh} />
          )}
          <section className="ov-list" aria-label={tr("Addresses")}>
            <div className="ov-row reach-one-row">
              <span className="ov-mark" aria-hidden><Icon name="network" /></span>
              <div className="ov-name">
                <strong>{tr("IP address")}</strong>
                <small>{local ? tr("The external IP needs port forwarding.") : tr("Click an address to copy it.")}</small>
              </div>
              <div className="ov-control reach-trio">
                {rows.map((row) => (
                  <div className="reach-one" key={row.key}>
                    <small>{row.label}</small>
                    {row.value ? (
                      <button
                        type="button"
                        className={`reach-address${copied === row.key ? " done" : ""}`}
                        data-tip={tr("Click to copy")}
                        onClick={() => copy(row.key, row.value)}
                      >
                        <code>{row.value}</code>
                        <CopyIcon done={copied === row.key} />
                      </button>
                    ) : (
                      <span className="reach-address empty">{tr("No address yet")}</span>
                    )}
                  </div>
                ))}
                {local && (
                  <div className="reach-one">
                    <small>{tr("External IP")}</small>
                    {loading || publicIp ? (
                      <span className={`reach-address reach-outside${copied === "outside" ? " done" : ""}`}>
                        <button
                          type="button"
                          className={`reach-secret${ipShown && !loading ? " shown" : ""}`}
                          disabled={loading}
                          aria-label={ipShown && !loading ? outside : tr("Hidden. Click to show.")}
                          data-tip={loading ? undefined : ipShown ? tr("Click to hide") : tr("Click to show")}
                          onClick={() => setIpShown(!ipShown)}
                        >
                          <code>{loading ? `000.000.000.000:${server.port}` : ipShown ? outside : outside.replace(/\d/g, "0")}</code>
                        </button>
                        <button type="button" className="reach-copy" disabled={loading} aria-label={tr("Copy")} data-tip={tr("Copy")} onClick={() => copy("outside", outside)}>
                          <CopyIcon done={copied === "outside"} />
                        </button>
                      </span>
                    ) : (
                      <span className="reach-address empty">{tr("No address yet")}</span>
                    )}
                  </div>
                )}
                {(local || overSsh) && (
                  <button type="button" className="button ghost small" disabled={checking} data-tip={checking ? tr("Wait until it finishes.") : undefined} onClick={() => void (overSsh ? testSsh() : testReach())}>
                    <Icon name="network" />
                    {checking ? tr("Testing…") : tr("Test the connection")}
                  </button>
                )}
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
            </div>
          </section>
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
              onState={setVps}
            />
          )}
          </>}
          </div>
        </div>
        );
}
