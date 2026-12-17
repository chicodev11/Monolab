import { useEffect, useRef } from "react";
import type { BlockChange, BlockLogPage } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { Dropdown } from "../ui/Dropdown";
import { List, ListRow } from "../primitives";

const SHOWN = 300;

export function blockName(state: string) {
  const bare = state.split("[")[0];
  return bare.startsWith("minecraft:") ? bare.slice("minecraft:".length) : bare;
}

function clock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function BlockLogPanel({
  page,
  busy,
  error,
  player,
  onDay,
  onPlayer,
  onRefresh,
  onFocus,
  onView3d,
  onShown,
}: {
  page: BlockLogPage | null;
  busy: boolean;
  error: string;
  player: string;
  onDay: (day: string) => void;
  onPlayer: (player: string) => void;
  onRefresh: () => void;
  onFocus: (change: BlockChange) => void;
  onView3d: (change: BlockChange) => void;
  onShown: (shown: boolean) => void;
}) {
  const shown = useRef(onShown);
  useEffect(() => {
    shown.current = onShown;
  });
  useEffect(() => {
    const tell = shown.current;
    tell(true);
    return () => shown.current(false);
  }, []);
  const changes = page?.changes ?? [];
  return (
    <>
      <header>
        <strong>{tr("Block log")}</strong>
        <button className="world-side-icon" data-tip={tr("Refresh")} aria-label={tr("Refresh")} disabled={busy} onClick={onRefresh}>
          <Icon name="refresh" />
        </button>
      </header>
      {page && page.days.length > 0 && (
        <div className="block-log-filters">
          <Dropdown value={page.day} options={page.days.map((day) => ({ value: day, label: day }))} onChange={onDay} />
          <Dropdown
            value={player}
            options={[{ value: "", label: tr("All players") }, ...page.players.map((name) => ({ value: name, label: name }))]}
            onChange={onPlayer}
          />
        </div>
      )}
      {error ? (
        <p className="world-side-empty">{error}</p>
      ) : busy && !page ? (
        <p className="world-side-empty">{tr("Loading…")}</p>
      ) : !changes.length ? (
        <p className="world-side-empty">
          {page?.days.length ? tr("Nothing changed on this day") : tr("Block changes show up here once players break or place blocks")}
        </p>
      ) : (
        <List variant="plain" density="compact" className="world-side-list block-log-list">
          {changes.slice(0, SHOWN).map((one, index) => (
            <ListRow
              key={`${one.at}-${index}`}
              onClick={() => onFocus(one)}
              actions={
                <button className="world-side-icon" data-tip={tr("View in 3D")} aria-label={tr("View in 3D")} onClick={() => onView3d(one)}>
                  <Icon name="box" />
                </button>
              }
              leading={<span className={`block-log-mark ${one.action}`}><Icon name={one.action === "place" ? "blocks" : "pickaxe"} /></span>}
              title={one.action === "place" ? blockName(one.to) : blockName(one.from)}
              subtitle={
                <>
                  {one.player} · {one.x}, {one.y}, {one.z} · {clock(one.at)}
                </>
              }
            />
          ))}
        </List>
      )}
      {changes.length > SHOWN && <p className="world-side-empty">{tr("Showing the newest {0}. Pick a player to narrow it down.", [SHOWN])}</p>}
    </>
  );
}
