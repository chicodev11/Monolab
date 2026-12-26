import type { CSSProperties } from "react";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { bytes, used } from "../lib/format";
import { tr } from "../lib/i18n";
import { has } from "../lib/kinds";
import { isLive, summarize } from "../lib/listSummary";
import { useStats } from "../lib/liveStats";
import type { Instance } from "./shared";

export function ListSummary({ here, openPlayer }: { here: Instance[]; openPlayer: (server: Instance, name: string) => void }) {
  const { loads, seats } = useStats();
  const { all, live, cpu, online, names, memory, memoryTop } = summarize(here, loads, seats, (core) => has(core, "java"));
  const quiet = !live.length;
  if (!all) return null;
  return (
    <div className="home-summary">
      <div className="monitor-grid list-summary">
        <div>
          <span>{tr("Server")}</span>
          <strong>{all}</strong>
        </div>
        <div>
          <span>{tr("Running")}</span>
          <strong className={quiet ? "quiet" : "on"}>{live.length}</strong>
          {all <= 40 && (
            <span className="summary-seats" aria-hidden="true">
              {here.map((one) => (
                <i key={one.id} className={isLive(one) ? "on" : undefined} />
              ))}
            </span>
          )}
        </div>
        <div>
          <span>CPU</span>
          <strong className={quiet ? "quiet" : undefined}>{Math.round(cpu)}%</strong>
          {!quiet && (
            <span className="summary-bar" aria-hidden="true">
              <i style={{ "--part": Math.min(100, Math.max(0, cpu)) } as CSSProperties} />
            </span>
          )}
        </div>
        <div className="player-peek-host">
          <span>{tr("Players")}</span>
          <strong className={quiet ? "quiet" : undefined}>{online}</strong>
          <PlayerPeek names={names} online={online} onPick={(name) => {
            const at = live.find((one) => seats[one.id]?.names?.includes(name));
            if (at) openPlayer(at, name);
          }} />
        </div>
        <div>
          <span>{tr("Memory use")}</span>
          <strong className={quiet ? "quiet" : undefined}>{quiet ? "0" : used(memory)} {memoryTop > 0 && <small>/ {bytes(memoryTop)}</small>}</strong>
          {!quiet && (
            <span className="summary-bar" aria-hidden="true">
              <i style={{ "--part": memoryTop > 0 ? Math.min(100, (memory / memoryTop) * 100) : 0 } as CSSProperties} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
