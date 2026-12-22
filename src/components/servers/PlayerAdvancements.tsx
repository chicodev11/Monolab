import { useEffect, useMemo, useState } from "react";
import { commands } from "../../lib/ipc";
import type { GameAdvancement, PlayerInfo } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr } from "../../lib/i18n";
import { gameTime, plainName, rootOf, treeSpots } from "../../lib/playerData";
import { EmptyState, ErrorState, FilterTabs, List, ListRow, Skeleton } from "../primitives";
import { Icon } from "../ui/Icon";
import { Meter } from "./PlayerStats";
import "./PlayerDetail.css";

type Known = Sent<GameAdvancement>;
const STEP_X = 76;
const STEP_Y = 58;
const SIZE = 44;
const EDGE = 20;
const OTHER = "other";

export function PlayerAdvancements({ serverId, info, icons, need }: {
  serverId: string;
  info: Sent<PlayerInfo>;
  icons: Record<string, string>;
  need: (ids: string[]) => void;
}) {
  const [known, setKnown] = useState<Known[] | null>(null);
  const [failed, setFailed] = useState("");
  const [turn, setTurn] = useState(0);
  const [tab, setTab] = useState("");
  const [picked, setPicked] = useState("");
  useEffect(() => {
    let live = true;
    setFailed("");
    commands.playerAdvancements(serverId).then(
      (found) => {
        if (!live) return;
        setKnown(found);
        need(found.map((one) => one.icon).filter(Boolean));
      },
      (cause) => live && setFailed(String(cause)),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, turn]);

  const states = useMemo(() => new Map((info.advancements ?? []).map((one) => [one.id, one])), [info.advancements]);
  const board = useMemo(() => {
    const byId = new Map((known ?? []).map((one) => [one.id, one]));
    const trees = new Map<string, Known[]>();
    for (const one of known ?? []) {
      const root = rootOf(one.id, byId);
      trees.set(root, [...(trees.get(root) ?? []), one]);
    }
    const first = ["story", "nether", "end", "adventure", "husbandry"].map((one) => `minecraft:${one}/root`);
    const rank = (id: string) => (first.includes(id) ? first.indexOf(id) : first.length);
    const roots = [...trees.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return { byId, trees, roots };
  }, [known]);
  const strays = [...states.values()].filter((one) => one.done && !board.byId.has(one.id));
  const doneAt = (id: string) => gameTime(states.get(id)?.at ?? "");

  if (failed) return <ErrorState title={tr("Couldn't read the game's advancements.")} detail={failed} retry={() => setTurn((now) => now + 1)} />;
  if (!known) return <Skeleton height={320} />;
  const tabs = [
    ...board.roots.map((id) => ({ value: id, label: board.byId.get(id)?.title || plainName(id) })),
    ...(strays.length ? [{ value: OTHER, label: tr("Other") }] : []),
  ];
  const at = tabs.some((one) => one.value === tab) ? tab : tabs[0]?.value;
  if (!at) return <EmptyState icon="shield-check" title={tr("No advancements")} />;
  const nodes = board.trees.get(at) ?? [];
  const finished = nodes.filter((one) => states.get(one.id)?.done);
  const latest = [...finished].sort((a, b) => doneAt(b.id) - doneAt(a.id))[0];
  const chosen = nodes.find((one) => one.id === picked) ?? latest ?? nodes.find((one) => one.id === at);
  const { spots, columns, rows } = treeSpots(at, nodes);
  const left = (x: number) => EDGE + x * STEP_X;
  const top = (y: number) => EDGE + y * STEP_Y;
  const wide = EDGE * 2 + (columns - 1) * STEP_X + SIZE;
  const tall = EDGE * 2 + (rows - 1) * STEP_Y + SIZE;
  const detail = () => {
    if (!chosen) return null;
    const state = states.get(chosen.id);
    const got = new Set(state?.got ?? []);
    const missing = state?.done ? [] : chosen.needs.filter((group) => !group.some((one) => got.has(one)));
    const when = doneAt(chosen.id);
    return (
      <div className="adv-detail">
        <div className="adv-detail-head">
          <strong>{chosen.title || plainName(chosen.id)}</strong>
          <span>{state?.done ? (when ? tr("Completed {0}", [new Date(when).toLocaleString()]) : tr("Completed")) : tr("Not completed")}</span>
        </div>
        {chosen.description && <p>{chosen.description}</p>}
        {chosen.needs.length > 1 && !state?.done && <Meter part={(chosen.needs.length - missing.length) / chosen.needs.length} />}
        {missing.length > 0 && chosen.needs.length > 1 && (
          <p className="adv-left">
            <b>{tr("Still needed")}</b> {missing.map((group) => group.map(plainName).join(" / ")).join(", ")}
          </p>
        )}
      </div>
    );
  };
  return (
    <>
      <FilterTabs value={at} onChange={setTab} label={tr("Advancements")} options={tabs} className="adv-tabs" />
      {at === OTHER ? (
        <List variant="box" density="compact">
          {strays.map((one) => (
            <ListRow key={one.id} leading={<Icon name="shield-check" />} title={one.id} subtitle={gameTime(one.at) ? new Date(gameTime(one.at)).toLocaleString() : undefined} />
          ))}
        </List>
      ) : (
        <>
          <div className="adv-progress">
            <Meter part={finished.length / nodes.length} />
            <b>{`${finished.length} / ${nodes.length}`}</b>
          </div>
          <div
            className="adv-board"
            key={at}
            ref={(box) => {
              const spot = chosen && spots.get(chosen.id);
              if (!box || !spot || box.dataset.placed) return;
              box.dataset.placed = "yes";
              box.scrollTo(left(spot.x) + SIZE / 2 - box.clientWidth / 2, top(spot.y) + SIZE / 2 - box.clientHeight / 2);
            }}
          >
            <div className="adv-tree" style={{ width: wide, height: tall }}>
              <svg style={{ width: wide, height: tall }} aria-hidden>
                {nodes.map((one) => {
                  const to = spots.get(one.id);
                  const from = spots.get(one.parent);
                  if (!to || !from) return null;
                  const middle = left(to.x) - (STEP_X - SIZE) / 2;
                  return (
                    <path
                      key={one.id}
                      className={states.get(one.id)?.done ? "done" : undefined}
                      d={`M${left(from.x) + SIZE} ${top(from.y) + SIZE / 2}H${middle}V${top(to.y) + SIZE / 2}H${left(to.x)}`}
                    />
                  );
                })}
              </svg>
              {nodes.map((one) => {
                const spot = spots.get(one.id);
                if (!spot) return null;
                const done = Boolean(states.get(one.id)?.done);
                const name = one.title || plainName(one.id);
                return (
                  <button
                    key={one.id}
                    type="button"
                    className={`adv-node ${one.frame}${done ? " done" : ""}${one.id === chosen?.id ? " on" : ""}`}
                    style={{ left: left(spot.x), top: top(spot.y) }}
                    aria-label={done ? tr("{0}, completed", [name]) : name}
                    aria-pressed={one.id === chosen?.id}
                    data-tip={[name, one.description].filter(Boolean).join("\n")}
                    onClick={() => setPicked(one.id)}
                  >
                    {icons[one.icon] ? <img src={icons[one.icon]} alt="" /> : <Icon name="shield-check" />}
                  </button>
                );
              })}
            </div>
          </div>
          {detail()}
        </>
      )}
    </>
  );
}
