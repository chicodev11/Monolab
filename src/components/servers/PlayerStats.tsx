import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { PlayerInfo } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr } from "../../lib/i18n";
import { bareId, plainName } from "../../lib/players/playerData";
import { EmptyState, FilterTabs, List, ListRow, SearchField } from "../primitives";
import { Icon } from "../ui/Icon";
import { distance, playTime, statLabel, statValue } from "./playerText";
import "./PlayerDetail.css";

type Group = "mined" | "used" | "crafted" | "picked_up" | "dropped" | "broken" | "killed" | "killed_by" | "custom";
const ORDER: Group[] = ["mined", "used", "crafted", "killed", "killed_by", "picked_up", "dropped", "broken", "custom"];
const FIRST = 10;
const MOST = 200;

function groupLabel(group: Group): string {
  switch (group) {
    case "mined":
      return tr("Blocks mined");
    case "used":
      return tr("Items used");
    case "crafted":
      return tr("Items crafted");
    case "picked_up":
      return tr("Picked up");
    case "dropped":
      return tr("Dropped");
    case "broken":
      return tr("Worn out");
    case "killed":
      return tr("Mobs killed");
    case "killed_by":
      return tr("Killed by");
    default:
      return tr("General");
  }
}

export function Meter({ part }: { part: number }) {
  return <i className="stat-meter" aria-hidden style={{ "--part": Math.max(0, Math.min(1, part)) } as CSSProperties} />;
}

export function PlayerStats({ info, names, icons, need }: {
  info: Sent<PlayerInfo>;
  names: Record<string, string>;
  icons: Record<string, string>;
  need: (ids: string[]) => void;
}) {
  const groups = useMemo(() => new Map(info.stats.map((one) => [one.id, one.entries.map((entry) => ({ key: entry.key, value: entry.value ?? 0 }))])), [info.stats]);
  const custom = groups.get("custom") ?? [];
  const number = (key: string) => custom.find((one) => bareId(one.key) === key)?.value ?? 0;
  const moves = custom.filter((one) => one.key.endsWith("_one_cm") && bareId(one.key) !== "fall_one_cm");
  const travelled = moves.reduce((sum, one) => sum + one.value, 0);
  const shownGroups = ORDER.filter((one) => groups.get(one)?.length);
  const [picked, setPicked] = useState<Group>("mined");
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const group = shownGroups.includes(picked) ? picked : shownGroups[0];
  const mobs = group === "killed" || group === "killed_by";
  const label = (key: string) => (group === "custom" ? statLabel(key) : mobs ? plainName(key) : names[key] ?? plainName(key));
  const iconId = (key: string) => (group === "custom" ? "" : mobs ? `${key}_spawn_egg` : key);
  const needle = query.trim().toLowerCase();
  const entries = (groups.get(group) ?? []).filter((one) => !needle || label(one.key).toLowerCase().includes(needle) || one.key.includes(needle));
  const shown = entries.slice(0, all || needle ? MOST : FIRST);
  const most = groups.get(group)?.[0]?.value ?? 0;
  const wanted = (groups.get(group) ?? []).slice(0, MOST).map((one) => iconId(one.key)).filter(Boolean).join("|");
  useEffect(() => {
    if (wanted) need(wanted.split("|"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  if (!group)
    return <EmptyState icon="activity" title={tr("No statistics yet")} hint={tr("The server writes them when the player leaves or the world saves.")} />;
  const cards = [
    [tr("Play time"), info.playSeconds != null ? playTime(info.playSeconds) : "—"],
    [tr("Distance"), distance(travelled)],
    [tr("Mobs killed"), statValue("mob_kills", number("mob_kills"))],
    [tr("Deaths"), statValue("deaths", number("deaths"))],
    [tr("Damage dealt"), statValue("damage_dealt", number("damage_dealt"))],
    [tr("Damage taken"), statValue("damage_taken", number("damage_taken"))],
    [tr("Players killed"), statValue("player_kills", number("player_kills"))],
    [tr("Jumps"), statValue("jump", number("jump"))],
  ];
  return (
    <>
      <div className="monitor-grid">
        {cards.map(([name, value]) => (
          <div key={name}>
            <span>{name}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {moves.length > 0 && (
        <section className="stat-moves" aria-label={tr("Movement")}>
          <h4 className="player-files-title">{tr("Movement")}</h4>
          {moves.map((one) => (
            <div className="stat-move" key={one.key}>
              <span>{statLabel(one.key)}</span>
              <Meter part={one.value / moves[0].value} />
              <b>{distance(one.value)}</b>
            </div>
          ))}
        </section>
      )}
      <div className="stat-tools">
        <FilterTabs
          value={group}
          onChange={(next) => {
            setPicked(next);
            setAll(false);
            setQuery("");
          }}
          label={tr("Statistics")}
          options={shownGroups.map((one) => ({ value: one, label: groupLabel(one) }))}
        />
        <SearchField value={query} onChange={setQuery} placeholder={tr("Search")} />
      </div>
      {shown.length ? (
        <List variant="box" density="compact" className="stat-list">
          {shown.map((one) => {
            const id = iconId(one.key);
            return (
              <ListRow
                key={one.key}
                leading={id ? icons[id] ? <img className="stat-icon" src={icons[id]} alt="" /> : <span className="stat-icon"><Icon name={mobs ? "paw" : "box"} /></span> : undefined}
                title={<span title={one.key}>{label(one.key)}</span>}
                meta={group === "custom" ? undefined : <Meter part={one.value / most} />}
                actions={<b className="stat-amount">{group === "custom" ? statValue(one.key, one.value) : Math.round(one.value).toLocaleString()}</b>}
              />
            );
          })}
        </List>
      ) : (
        <p className="muted player-note">{tr("No results.")}</p>
      )}
      {!needle && !all && entries.length > FIRST && (
        <button type="button" className="button ghost small stat-more" onClick={() => setAll(true)}>
          {tr("More")}
        </button>
      )}
    </>
  );
}
