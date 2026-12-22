import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import type { PlayerRank } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr } from "../../lib/i18n";
import { EmptyState, ErrorState, FilterTabs, List, ListRow, Skeleton } from "../primitives";
import { Meter } from "./PlayerStats";
import { distance, playTime } from "./playerText";
import "./PlayerDetail.css";

type Rank = Sent<PlayerRank>;
type Metric = "playSeconds" | "mined" | "mobKills" | "playerKills" | "deaths" | "distance";
const MOST = 100;

function shownValue(metric: Metric, value: number): string {
  if (metric === "playSeconds") return playTime(value);
  if (metric === "distance") return distance(value);
  return Math.round(value).toLocaleString();
}

export function PlayerRanks({ serverId, players, heads, query, turn, onOpen, onNeedHeads }: {
  serverId: string;
  players: { name: string; uuid: string }[];
  heads: Record<string, string>;
  query: string;
  turn: number;
  onOpen: (uuid: string) => void;
  onNeedHeads: (uuids: string[]) => void;
}) {
  const [ranks, setRanks] = useState<Rank[] | null>(null);
  const [failed, setFailed] = useState("");
  const [metric, setMetric] = useState<Metric>("playSeconds");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed("");
    commands.playerRanks(serverId).then(
      (found) => live && setRanks(found),
      (cause) => live && setFailed(String(cause)),
    );
    return () => {
      live = false;
    };
  }, [serverId, turn, again]);
  const names = new Map(players.map((one) => [one.uuid.toLowerCase(), one]));
  const needle = query.trim().toLowerCase();
  const order = (ranks ?? [])
    .map((one) => ({ uuid: one.uuid, value: one[metric] ?? 0, player: names.get(one.uuid) }))
    .filter((one) => one.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, MOST)
    .map((one, at) => ({ ...one, place: at + 1 }));
  const wanted = order.filter((one) => !heads[one.player?.uuid ?? one.uuid]).map((one) => one.player?.uuid ?? one.uuid).join("|");
  useEffect(() => {
    if (wanted) onNeedHeads(wanted.split("|"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  if (failed) return <ErrorState title={tr("Couldn't read the statistics.")} detail={failed} retry={() => setAgain((now) => now + 1)} />;
  if (!ranks) return <Skeleton height={240} />;
  const shown = order.filter((one) => !needle || (one.player?.name ?? one.uuid).toLowerCase().includes(needle));
  const most = order[0]?.value ?? 0;
  return (
    <>
      <FilterTabs
        value={metric}
        onChange={setMetric}
        label={tr("Rank by")}
        className="rank-tabs"
        options={[
          { value: "playSeconds", label: tr("Play time") },
          { value: "mined", label: tr("Blocks mined") },
          { value: "mobKills", label: tr("Mobs killed") },
          { value: "playerKills", label: tr("Players killed") },
          { value: "deaths", label: tr("Deaths") },
          { value: "distance", label: tr("Distance") },
        ]}
      />
      {shown.length ? (
        <List className="rank-list" label={tr("Rankings")}>
          {shown.map((one) => {
            const head = heads[one.player?.uuid ?? one.uuid];
            return (
              <ListRow
                key={one.uuid}
                onClick={one.player ? () => onOpen(one.uuid) : undefined}
                leading={
                  <>
                    <b className="rank-place">{one.place}</b>
                    {head ? <img className="player-head" src={head} alt="" /> : <span className="player-head empty" />}
                  </>
                }
                title={one.player?.name ?? one.uuid}
                meta={<Meter part={one.value / most} />}
                actions={<b className="stat-amount">{shownValue(metric, one.value)}</b>}
              />
            );
          })}
        </List>
      ) : (
        <EmptyState icon="activity" title={needle ? tr("No matching players.") : tr("No statistics yet")} hint={needle ? undefined : tr("The server writes them when the player leaves or the world saves.")} />
      )}
    </>
  );
}
