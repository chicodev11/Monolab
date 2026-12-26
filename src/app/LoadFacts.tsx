import { Icon } from "../components/ui/Icon";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { bytes, used } from "../lib/format";
import { tr } from "../lib/i18n";
import { has } from "../lib/kinds";
import { useLoad, useSeats } from "../lib/liveStats";
import { type Instance, type Tool, orDash } from "./shared";

export function HeroFacts({ server, open }: { server: Instance; open: (tool: Tool) => void }) {
  const load = useLoad(server.id);
  const seats = useSeats(server.id);
  return (
    <>
      {load?.cpuPercent != null && (
        <button type="button" className="srv-hero-fact" data-tip="CPU" onClick={() => open("monitor")}><Icon name="cpu" />{Math.round(load.cpuPercent)}%</button>
      )}
      {load && (
        <button type="button" className="srv-hero-fact" data-tip={tr("Memory")} onClick={() => open("monitor")}>
          <Icon name="memory" />{used(load.memoryMib)}{has(server.core, "java") && ` / ${bytes(server.maxMemoryMib)}`}
        </button>
      )}
      {seats && has(server.core, "ping") && (
        <button type="button" className="srv-hero-fact" data-tip={tr("Players")} onClick={() => open("players")}><Icon name="users" />{seats.online} / {seats.max}</button>
      )}
    </>
  );
}

export function CardFacts({ server, open, openPlayer }: { server: Instance; open: (tool: Tool) => void; openPlayer: (server: Instance, name: string) => void }) {
  const load = useLoad(server.id);
  const seats = useSeats(server.id);
  return (
    <>
      <div className="sc-link" onClick={(event) => { event.stopPropagation(); open("monitor"); }}>
        <span>CPU</span>
        <strong>{load ? orDash(load.cpuPercent ?? 0, (v) => `${Math.round(v)}%`) : "—"}</strong>
      </div>
      <div className="sc-link" onClick={(event) => { event.stopPropagation(); open("monitor"); }}>
        <span>{tr("Memory")}</span>
        <strong>
          {load ? used(load.memoryMib) : "—"}
          {has(server.core, "java") && <small> / {bytes(server.maxMemoryMib)}</small>}
        </strong>
      </div>
      {has(server.core, "ping") && (
        <div className="player-peek-host sc-link" onClick={(event) => { event.stopPropagation(); open("players"); }}>
          <span>{tr("Players")}</span>
          <strong>
            {seats ? (
              <>
                {seats.online}
                <small> / {seats.max}</small>
              </>
            ) : (
              "—"
            )}
          </strong>
          {seats && <PlayerPeek names={seats.names} online={seats.online} onPick={(name) => openPlayer(server, name)} />}
        </div>
      )}
    </>
  );
}
