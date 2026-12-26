import { useEffect, useState } from "react";
import type { NetTrouble, NetView as GenNetView } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { canBlock, hideIp, pingVerdict, SLOW_PING, speed } from "../../lib/net";
import { period, useAttention } from "../../lib/polling";
import type { Sent } from "../../lib/sent";
import { useServices } from "../../lib/services";
import { Banner, Button, EmptyState, Skeleton } from "../primitives";
import { Sparkline } from "../ui/Sparkline";
import "./TrafficView.css";

type NetView = Sent<GenNetView>;

function troubleText(one: NetTrouble) {
  if (one.kind === "address" || (one.kind === "flood" && one.sources === 1)) return tr("One address opened {0} connections in the last minute. Normal players open one or two.", [one.count]);
  if (one.kind === "crowd") return tr("{0} new players joined from one address in the last minute. They may be bots.", [one.count]);
  if (one.kind === "bots") return tr("{0} players who were never here before joined within 30 seconds. They may be bots. Turning on the whitelist stops them.", [one.count]);
  return tr("{0} connections came from {1} addresses in the last minute. If the internet itself slows down, only your internet provider or a protected address can stop it.", [one.count, one.sources]);
}

function pingText(view: NetView) {
  const { kind, names } = pingVerdict(view.state.players);
  if (kind === "none") return tr("No one is online.");
  if (kind === "good") return tr("Everyone's connection is fine.");
  if (kind === "few") return tr("{0} is slow, but there are too few players to tell whose side it is.", [names.join(", ")]);
  if (kind === "all") return tr("Most players are slow, so the server's internet is the likely cause.");
  return tr("Only {0} is slow. The others are fine, so it's that player's own connection.", [names.slice(0, 3).join(", ")]);
}

export function TrafficView({ server }: { server: { id: string; status?: string; remoteHost?: string | null } }) {
  const { call, confirm } = useServices();
  const attention = useAttention();
  const [view, setView] = useState<NetView | null | undefined>(undefined);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState("");
  const running = server.status === "running";
  const every = period(server.remoteHost ? 3_000 : 1_000, attention);

  useEffect(() => {
    if (!running) return;
    let gone = false;
    const read = () =>
      void commands.readNet(server.id).then(
        (next) => !gone && setView(next as NetView | null),
        () => !gone && setView(null),
      );
    read();
    if (every === null) return () => {
      gone = true;
    };
    const timer = window.setInterval(read, every);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [server.id, running, every]);

  if (!running) return <EmptyState icon="network" title={tr("Start the server to see its network.")} />;
  if (view === undefined) return <Skeleton height={140} />;
  if (view === null) return <EmptyState icon="network" title={tr("No network data yet")} hint={tr("This needs the newest Monolab add-on on the server. Update it on the Add-on tab and restart the server.")} />;

  const { state, troubles, computer } = view;
  const at = Math.round(state.at / 1000);
  const readings = (side: 0 | 1) => state.history.map((one, index) => ({ at: at - (state.history.length - 1 - index), value: one[side] }));
  const namesOf = (ip: string) => [...new Set([...state.players, ...state.joins].filter((one) => one.ip === ip).map((one) => one.name))];

  async function block(ip: string, on: boolean) {
    if (!/^[0-9a-fA-F.:]{2,45}$/.test(ip) || (on && !canBlock(ip))) return;
    if (on) {
      const names = namesOf(ip);
      const body = names.length
        ? tr("No one can join from {0} any more, and {1} is kicked. Everyone in the same home shares an address.", [ip, names.join(", ")])
        : tr("No one can join from {0} any more. Everyone in the same home shares an address.", [ip]);
      if (!(await confirm(tr("Block this address?"), body, tr("Block address"), true))) return;
    }
    setBusy(ip);
    await call(() => commands.sendConsoleCommand(server.id, `${on ? "ban-ip" : "pardon-ip"} ${ip}`), on ? tr("Address blocked.") : tr("Address unblocked."));
    window.setTimeout(() => setBusy(""), 1_500);
  }

  return (
    <div className="net-view">
      {troubles.map((one) => (
        <Banner
          key={`${one.kind}${one.ip}`}
          tone="warn"
          action={one.ip && canBlock(one.ip) ? <Button size="sm" disabled={busy === one.ip} onClick={() => void block(one.ip, true)}>{tr("Block address")}</Button> : undefined}
        >
          {troubleText(one)}
        </Banner>
      ))}
      <div className="net-charts">
        <Sparkline label={tr("Sent to players")} unit="" format={speed} samples={readings(1)} />
        <Sparkline label={tr("Received from players")} unit="" format={speed} samples={readings(0)} />
      </div>
      {computer && (
        <p className="net-note">{tr("This whole PC: {0} out, {1} in", [speed(computer.out), speed(computer.in)])}</p>
      )}
      <section className="ov-list" aria-label={tr("Players")}>
        <div className="ov-row">
          <div className="ov-name">
            <strong>{tr("Players")}</strong>
            <small>{pingText(view)}</small>
          </div>
        </div>
        {state.players.length > 0 && (
          <div className="net-table">
            <div className="net-line head">
              <span>{tr("Name")}</span>
              <span>{tr("Ping")}</span>
              <span>{tr("Sent")}</span>
              <span>{tr("Received")}</span>
            </div>
            {[...state.players].sort((a, b) => b.ping - a.ping || a.name.localeCompare(b.name)).map((one) => (
              <div className="net-line" key={one.name}>
                <span>{one.name}</span>
                <span className={one.ping >= SLOW_PING ? "warn" : ""}>{one.ping} ms</span>
                <span>{speed(one.out)}</span>
                <span>{speed(one.in)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="ov-list" aria-label={tr("Connections in the last minute")}>
        <div className="ov-row">
          <div className="ov-name">
            <strong>{tr("Connections in the last minute")}</strong>
            <small>{state.visits.top.length ? tr("Refreshing the server list counts too.") : tr("No one connected.")}</small>
          </div>
          {state.visits.top.length + state.banned.length > 0 && (
            <div className="ov-control">
              <Button size="sm" variant="ghost" onClick={() => setShown(!shown)}>{shown ? tr("Hide addresses") : tr("Show addresses")}</Button>
            </div>
          )}
        </div>
        {state.visits.top.length > 0 && (
          <div className="net-table">
            {state.visits.top.map((one) => (
              <div className="net-line visit" key={one.ip}>
                <span><code>{shown ? one.ip : hideIp(one.ip)}</code></span>
                <span>{tr("{0} times", [one.opened])}</span>
                <span className="net-names">{namesOf(one.ip).join(", ")}</span>
                <span className="net-act">
                  {canBlock(one.ip) && (
                    <Button size="sm" variant="ghost" disabled={busy === one.ip} onClick={() => void block(one.ip, !one.blocked)}>
                      {one.blocked ? tr("Unblock address") : tr("Block address")}
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
      {state.banned.length > 0 && (
        <section className="ov-list" aria-label={tr("Blocked addresses")}>
          <div className="ov-row">
            <div className="ov-name">
              <strong>{tr("Blocked addresses")}</strong>
              <small>{tr("No one can join from these.")}</small>
            </div>
          </div>
          <div className="net-table">
            {state.banned.map((ip) => (
              <div className="net-line visit" key={ip}>
                <span><code>{shown ? ip : hideIp(ip)}</code></span>
                <span />
                <span />
                <span className="net-act">
                  <Button size="sm" variant="ghost" disabled={busy === ip} onClick={() => void block(ip, false)}>{tr("Unblock address")}</Button>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
