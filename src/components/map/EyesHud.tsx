import { useEffect, useMemo, useState } from "react";
import type { WatchItem, WatchView } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { GameArtProvider, GameText, Piece, SCALE, useArt } from "../studio/gameArt";
import "../studio/Studio.css";
import "./EyesHud.css";

const HUD = [
  "crosshair",
  "hotbar",
  "hotbar_selection",
  "hotbar_offhand_left",
  "experience_bar_background",
  "experience_bar_progress",
  "food_empty",
  "food_half",
  "food_full",
  "armor_empty",
  "armor_half",
  "armor_full",
  "air",
  "effect_background",
  "heart/container",
  "heart/full",
  "heart/half",
  "heart/poisoned_full",
  "heart/poisoned_half",
  "heart/withered_full",
  "heart/withered_half",
  "heart/frozen_full",
  "heart/frozen_half",
  "heart/absorbing_full",
  "heart/absorbing_half",
];
const spriteOf = (name: string) => `gui/sprites/hud/${name}.png`;
const HUD_FILES = HUD.map(spriteOf);
const ROMAN = ["", "", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const MOST_HEARTS = 40;
const seen = new Map<string, Record<string, string>>();

type Files = Record<string, string>;

const effectFile = (id: string) => `mob_effect/${id.replace(/^minecraft:/, "")}.png`;

function useHudFiles(version: string, effects: string[]): Files {
  const [files, setFiles] = useState<Files>(() => seen.get(version) ?? {});
  const key = effects.join(",");
  useEffect(() => {
    if (!version) return;
    const have = seen.get(version) ?? {};
    const missing = [...HUD_FILES, ...key.split(",").filter(Boolean).map(effectFile)].filter((one) => !(one in have));
    if (!missing.length) {
      setFiles(have);
      return;
    }
    let alive = true;
    void commands
      .gameFiles(version, missing)
      .then((got) => {
        const next = { ...(seen.get(version) ?? {}), ...Object.fromEntries(missing.map((one) => [one, got.files[one] ?? ""])) };
        seen.set(version, next);
        if (alive) setFiles(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [version, key]);
  return files;
}

const place = (x: number, y: number) => ({ left: x * SCALE, top: y * SCALE });

function Text({ text, color = "#ffffff", shadow = true }: { text: string; color?: string; shadow?: boolean }) {
  const { font } = useArt();
  const lines = useMemo(() => [[{ text }]], [text]);
  return font ? <GameText lines={lines} base={color} shadow={shadow} font={font} /> : <span className="eyes-plain" style={{ color }}>{text}</span>;
}

function Slot({ item }: { item: WatchItem | null | undefined }) {
  const { icons } = useArt();
  if (!item) return null;
  const id = item.id.replace(/^minecraft:/, "");
  const url = icons[id];
  const left = item.left;
  return (
    <span className={`eyes-item${item.glint ? " glint" : ""}`} aria-label={item.name || id}>
      {url ? <img src={url} alt="" /> : <span className="eyes-unknown">{id.slice(0, 2)}</span>}
      {left !== null && (
        <span className="eyes-wear">
          <span style={{ width: `${left}%`, background: `hsl(${left * 1.2} 100% 50%)` }} />
        </span>
      )}
      {(item.count ?? 0) > 1 && (
        <span className="eyes-count">
          <Text text={String(item.count)} />
        </span>
      )}
    </span>
  );
}

function Row({ files, kind, value, most = 20, right = false, y, empty = true }: { files: Files; kind: string; value: number; most?: number; right?: boolean; y: number; empty?: boolean }) {
  const count = Math.min(MOST_HEARTS, Math.ceil(most / 2));
  const heart = kind.startsWith("heart/");
  const name = (part: string) => files[spriteOf(heart ? `${kind}${part}` : `${kind}_${part}`)];
  const back = files[spriteOf(heart ? "heart/container" : `${kind}_empty`)];
  return (
    <>
      {Array.from({ length: count }, (_, at) => {
        const points = Math.ceil(value) - at * 2;
        const url = points >= 2 ? name("full") : points === 1 ? name("half") : "";
        const x = right ? 182 - 9 - (at % 10) * 8 : (at % 10) * 8;
        const style = place(x, y - Math.floor(at / 10) * 10);
        return (
          <span key={at} className="eyes-at" style={style}>
            {empty && back && <Piece url={back} size={[9, 9]} sheet={9} className="eyes-over" />}
            {url && <Piece url={url} size={[9, 9]} sheet={9} className="eyes-over" />}
          </span>
        );
      })}
    </>
  );
}

function heartKind(view: WatchView): string {
  const has = (id: string) => view.effects.some((one) => one.id === `minecraft:${id}`);
  return has("poison") ? "heart/poisoned_" : has("wither") ? "heart/withered_" : "heart/";
}

function Bars({ view, files }: { view: WatchView; files: Files }) {
  const survival = view.mode === "survival" || view.mode === "adventure";
  const most = Math.max(2, view.maxHealth ?? 20);
  const extra = view.absorption ?? 0;
  const heartRows = Math.ceil(Math.min(MOST_HEARTS, Math.ceil(most / 2)) / 10);
  const extraRows = Math.ceil(Math.ceil(extra / 2) / 10);
  const bubbles = Math.ceil((Math.max(0, view.air ?? 0) * 10) / Math.max(1, view.maxAir ?? 300));
  const level = Math.round(view.level ?? 0);
  return (
    <div className="eyes-bars" style={{ width: 182 * SCALE, height: 39 * SCALE }}>
      {survival && (
        <>
          <Row files={files} kind={heartKind(view)} value={view.health ?? 0} most={most} y={0} />
          {extra > 0 && <Row files={files} kind="heart/absorbing_" value={extra} most={extra} y={-10 * heartRows} />}
          {(view.armor ?? 0) > 0 && <Row files={files} kind="armor" value={view.armor ?? 0} y={-10 * (heartRows + extraRows)} />}
          <Row files={files} kind="food" value={view.food ?? 0} right y={0} />
          {(view.air ?? 0) < (view.maxAir ?? 300) &&
            files[spriteOf("air")] &&
            Array.from({ length: bubbles }, (_, at) => (
              <span key={at} className="eyes-at" style={place(182 - 9 - at * 8, -10)}>
                <Piece url={files[spriteOf("air")]} size={[9, 9]} sheet={9} />
              </span>
            ))}
          {files[spriteOf("experience_bar_background")] && (
            <span className="eyes-at" style={place(0, 10)}>
              <Piece url={files[spriteOf("experience_bar_background")]} size={[182, 5]} sheet={182} />
              <span className="eyes-xp" style={{ width: `${view.xp ?? 0}%` }}>
                <Piece url={files[spriteOf("experience_bar_progress")]} size={[182, 5]} sheet={182} />
              </span>
            </span>
          )}
          {level > 0 && (
            <span className="eyes-level">
              <Text text={String(level)} color="#80ff20" />
            </span>
          )}
        </>
      )}
      {view.mode !== "spectator" && (
        <span className="eyes-at" style={place(0, 17)}>
          {files[spriteOf("hotbar")] && <Piece url={files[spriteOf("hotbar")]} size={[182, 22]} sheet={182} />}
          {files[spriteOf("hotbar_selection")] && (
            <span className="eyes-at" style={place(-1 + (view.selected ?? 0) * 20, -1)}>
              <Piece url={files[spriteOf("hotbar_selection")]} size={[24, 23]} sheet={24} />
            </span>
          )}
          {view.slots.map((item, at) => (
            <span key={at} className="eyes-at" style={place(3 + at * 20, 3)}>
              <Slot item={item} />
            </span>
          ))}
          {view.offhand && (
            <span className="eyes-at" style={place(-29, -1)}>
              {files[spriteOf("hotbar_offhand_left")] && <Piece url={files[spriteOf("hotbar_offhand_left")]} size={[29, 24]} sheet={29} />}
              <span className="eyes-at" style={place(3, 4)}>
                <Slot item={view.offhand} />
              </span>
            </span>
          )}
        </span>
      )}
    </div>
  );
}

function clock(seconds: number) {
  if (seconds < 0) return "∞";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export type SlotPress = (own: boolean, at: number, right: boolean, shift: boolean) => void;

function Grid({ items, cols, onPress }: { items: (WatchItem | null)[]; cols: number; onPress?: (at: number, right: boolean, shift: boolean) => void }) {
  const { files } = useArt();
  const url = files["gui/sprites/container/slot.png"];
  return (
    <div className="eyes-grid" style={{ gridTemplateColumns: `repeat(${cols}, ${18 * SCALE}px)` }}>
      {items.map((item, at) => {
        const look = { className: `eyes-slot${url ? "" : " bare"}`, style: url ? { backgroundImage: `url(${url})` } : undefined };
        return onPress ? (
          <button
            key={at}
            type="button"
            {...look}
            aria-label={item ? item.name || item.id.replace(/^minecraft:/, "") : tr("Empty slot")}
            data-tip={item ? item.name || item.id.replace(/^minecraft:/, "") : undefined}
            onClick={(event) => onPress(at, false, event.shiftKey)}
            onContextMenu={(event) => {
              event.preventDefault();
              onPress(at, true, event.shiftKey);
            }}
          >
            <Slot item={item} />
          </button>
        ) : (
          <span key={at} {...look}>
            <Slot item={item} />
          </span>
        );
      })}
    </div>
  );
}

function Window({ view, onSlot }: { view: WatchView; onSlot?: SlotPress }) {
  const screen = view.screen;
  if (!screen) return null;
  const count = screen.slots.length;
  const cols = count % 9 === 0 ? 9 : count === 9 ? 3 : Math.min(9, count);
  return (
    <div className={`eyes-window${onSlot ? " can" : ""}`}>
      <Text text={screen.title || (screen.kind === "inventory" ? tr("Inventory") : screen.kind)} color="#404040" shadow={false} />
      {count > 0 && <Grid items={screen.slots} cols={cols} onPress={onSlot && ((at, right, shift) => onSlot(false, at, right, shift))} />}
      <div className="eyes-own">
        <Grid items={screen.own} cols={9} onPress={onSlot && ((at, right, shift) => onSlot(true, at + 9, right, shift))} />
        <Grid items={view.slots} cols={9} onPress={onSlot && ((at, right, shift) => onSlot(true, at, right, shift))} />
      </div>
      {screen.cursor && (
        <span className="eyes-cursor">
          <Slot item={screen.cursor} />
        </span>
      )}
    </div>
  );
}

function Layers({ view, version, onSlot }: { view: WatchView; version: string; onSlot?: SlotPress }) {
  const files = useHudFiles(version, view.effects.map((one) => one.id));
  const { files: art } = useArt();
  return (
    <div className="eyes-hud" role="group" aria-label={tr("First person")}>
      {!view.screen && files[spriteOf("crosshair")] && (
        <span className="eyes-cross">
          <Piece url={files[spriteOf("crosshair")]} size={[15, 15]} sheet={15} />
        </span>
      )}
      <div className="eyes-bosses">
        {view.bosses.map((one, at) => {
          const back = art[`gui/sprites/boss_bar/${one.color}_background.png`];
          const front = art[`gui/sprites/boss_bar/${one.color}_progress.png`];
          return (
            <span key={at} className="eyes-boss">
              <Text text={one.name} />
              {back && front && (
                <span className="eyes-boss-bar">
                  <Piece url={back} size={[182, 5]} sheet={182} />
                  <span className="eyes-xp" style={{ width: `${one.progress ?? 0}%` }}>
                    <Piece url={front} size={[182, 5]} sheet={182} />
                  </span>
                </span>
              )}
            </span>
          );
        })}
      </div>
      <div className="eyes-effects">
        {view.effects.map((one) => (
          <span key={one.id} className="eyes-effect" aria-label={`${one.id.replace(/^minecraft:/, "")} ${one.level}`}>
            {files[spriteOf("effect_background")] && <Piece url={files[spriteOf("effect_background")]} size={[24, 24]} sheet={24} />}
            {files[effectFile(one.id)] && (
              <span className="eyes-at" style={place(3, 3)}>
                <Piece url={files[effectFile(one.id)]} size={[18, 18]} sheet={18} />
              </span>
            )}
            <span className="eyes-effect-text">
              <Text text={[ROMAN[one.level ?? 1] ?? String(one.level), clock(one.seconds ?? 0)].filter(Boolean).join(" ")} />
            </span>
          </span>
        ))}
      </div>
      {(view.title || view.subtitle) && !view.screen && (
        <div className="eyes-titles">
          {view.title && (
            <span className="eyes-title">
              <Text text={view.title} />
            </span>
          )}
          {view.subtitle && <Text text={view.subtitle} />}
        </div>
      )}
      {view.action && !view.screen && (
        <span className="eyes-action">
          <Text text={view.action} />
        </span>
      )}
      <Bars view={view} files={files} />
      {view.screen && <Window view={view} onSlot={onSlot} />}
    </div>
  );
}

export function EyesHud({ view, version, server, onSlot }: { view: WatchView; version: string; server: string; onSlot?: SlotPress }) {
  const items = [...view.slots, view.offhand, ...(view.screen ? [...view.screen.slots, ...view.screen.own, view.screen.cursor] : [])].flatMap((one) => (one ? [one.id] : []));
  return (
    <GameArtProvider version={version || null} items={items} server={server}>
      <Layers view={view} version={version} onSlot={onSlot} />
    </GameArtProvider>
  );
}
