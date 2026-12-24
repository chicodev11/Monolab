import { useCallback, useEffect, useRef, useState } from "react";
import type { BlockChange, BlockLogPage, ItemLogPage } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { Dropdown } from "../ui/Dropdown";
import { List, ListRow, SegmentedControl } from "../primitives";
import { actorName, blockName, filled, type RollbackStart } from "./rollback";

const SHOWN = 300;

function clock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function markIcon(change: BlockChange) {
  if (change.action === "rollback") return "history";
  if (change.action === "explode" || change.action === "burn") return "flame";
  return filled(change) ? "blocks" : "pickaxe";
}

export function BlockLogPanel({
  serverId,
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
  onRollback,
}: {
  serverId: string;
  page: BlockLogPage | null;
  busy: boolean;
  error: string;
  player: string;
  onDay: (day: string) => void;
  onPlayer: (player: string) => void;
  onRefresh: () => void;
  onFocus: (spot: { world: string; x: number; z: number }) => void;
  onView3d: (change: BlockChange) => void;
  onShown: (shown: boolean) => void;
  onRollback: (start: RollbackStart | null) => void;
}) {
  const [kind, setKind] = useState<"blocks" | "items">("blocks");
  const [itemPage, setItemPage] = useState<ItemLogPage | null>(null);
  const [itemPlayer, setItemPlayer] = useState("");
  const [itemError, setItemError] = useState("");
  const loadItems = useCallback(
    (day: string, who: string) => {
      commands.itemLog(serverId, day, who).then(
        (got) => {
          setItemPage(got);
          setItemError("");
        },
        (cause) => setItemError(trBack(String(cause))),
      );
    },
    [serverId],
  );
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
        <button className="world-side-icon" data-tip={tr("Refresh")} aria-label={tr("Refresh")} disabled={busy} onClick={() => (kind === "blocks" ? onRefresh() : loadItems(itemPage?.day ?? "", itemPlayer))}>
          <Icon name="refresh" />
        </button>
      </header>
      <div className="block-log-top">
        <SegmentedControl
          value={kind}
          options={[
            { value: "blocks", label: tr("Blocks") },
            { value: "items", label: tr("Chest items") },
          ]}
          onChange={(next) => {
            setKind(next);
            if (next === "items" && !itemPage) loadItems("", "");
          }}
        />
        <button className="button secondary small" onClick={() => onRollback(null)}>
          <Icon name="history" />
          {tr("Roll back blocks")}
        </button>
      </div>
      {kind === "items" ? (
        <>
          {itemPage && itemPage.days.length > 0 && (
            <div className="block-log-filters">
              <Dropdown value={itemPage.day} options={itemPage.days.map((day) => ({ value: day, label: day }))} onChange={(day) => loadItems(day, itemPlayer)} />
              <Dropdown
                value={itemPlayer}
                options={[{ value: "", label: tr("All players") }, ...itemPage.players.map((name) => ({ value: name, label: name }))]}
                onChange={(who) => {
                  setItemPlayer(who);
                  loadItems(itemPage.day, who);
                }}
              />
            </div>
          )}
          {itemError ? (
            <p className="world-side-empty">{itemError}</p>
          ) : !itemPage ? (
            <p className="world-side-empty">{tr("Loading…")}</p>
          ) : !itemPage.moves.length ? (
            <p className="world-side-empty">{tr("Items players take from or put into chests show up here")}</p>
          ) : (
            <List variant="plain" density="compact" className="world-side-list block-log-list">
              {itemPage.moves.slice(0, SHOWN).map((one, index) => (
                <ListRow
                  key={`${one.at}-${index}`}
                  onClick={() => onFocus(one)}
                  leading={<span className={`block-log-mark ${one.taken ? "break" : "place"}`}><Icon name={one.taken ? "upload" : "import"} /></span>}
                  title={<>{blockName(one.item)} × {one.count} <small className="block-log-who">{one.player}</small></>}
                  subtitle={
                    <>
                      {one.x}, {one.y}, {one.z} · {clock(one.at)}
                    </>
                  }
                />
              ))}
            </List>
          )}
        </>
      ) : (
        <>
      {page && page.days.length > 0 && (
        <div className="block-log-filters">
          <Dropdown value={page.day} options={page.days.map((day) => ({ value: day, label: day }))} onChange={onDay} />
          <Dropdown
            value={player}
            options={[{ value: "", label: tr("All players") }, ...page.players.map((name) => ({ value: name, label: actorName(name) }))]}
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
                <>
                  <button
                    className="world-side-icon"
                    data-tip={tr("Roll back from here")}
                    aria-label={tr("Roll back from here")}
                    onClick={() => onRollback({ world: one.world, player: one.action === "rollback" ? "" : one.player, since: one.at, spot: { x: one.x, y: one.y, z: one.z } })}
                  >
                    <Icon name="history" />
                  </button>
                  <button className="world-side-icon" data-tip={tr("Replay this change in 3D")} aria-label={tr("Replay this change in 3D")} onClick={() => onView3d(one)}>
                    <Icon name="box" />
                  </button>
                </>
              }
              leading={<span className={`block-log-mark ${filled(one) ? "place" : "break"}`}><Icon name={markIcon(one)} /></span>}
              title={<>{blockName(filled(one) ? one.to : one.from)} <small className="block-log-who">{actorName(one.player)}</small></>}
              subtitle={
                <>
                  {one.x}, {one.y}, {one.z} · {clock(one.at)}
                </>
              }
            />
          ))}
        </List>
      )}
      {changes.length > SHOWN && <p className="world-side-empty">{tr("Showing the newest {0}. Pick a player to narrow it down.", [SHOWN])}</p>}
        </>
      )}
    </>
  );
}
