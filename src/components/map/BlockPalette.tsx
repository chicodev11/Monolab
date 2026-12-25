import { useEffect, useMemo, useState } from "react";
import type { BlockProp } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { Select } from "../primitives";
import { ItemCell, itemName } from "../studio/StudioPreview";
import { stateOf, withProp } from "./placing";

const KEPT_KEY = "monolab-build-blocks";
export const FIRST_BLOCKS = ["stone_bricks", "stone", "oak_planks", "oak_log", "glass", "oak_stairs", "smooth_stone_slab", "torch", "lantern"];
const DULL = new Set(["waterlogged", "power", "distance", "persistent", "powered", "signal_fire", "in_wall", "instrument", "note", "age", "stage", "occupied", "triggered", "north", "south", "east", "west", "up", "down"]);
const MOST_SHOWN = 5;

export type Palette = { blocks: string[]; at: number };

export function savedPalette(): Palette {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "null");
    if (Array.isArray(kept) && kept.length === FIRST_BLOCKS.length && kept.every((one) => typeof one === "string")) return { blocks: kept, at: 0 };
  } catch {
    return { blocks: FIRST_BLOCKS, at: 0 };
  }
  return { blocks: FIRST_BLOCKS, at: 0 };
}

export function savePalette(blocks: string[]) {
  try {
    localStorage.setItem(KEPT_KEY, JSON.stringify(blocks));
  } catch {
    return;
  }
}

const known = new Map<string, Promise<BlockProp[]>>();

export function askProps(serverId: string, block: string): Promise<BlockProp[]> {
  const { name } = stateOf(block);
  const key = `${serverId} ${name}`;
  let asked = known.get(key);
  if (!asked) {
    asked = commands.blockProps(serverId, name).catch(() => {
      known.delete(key);
      return [];
    });
    known.set(key, asked);
  }
  return asked;
}

const ready = new Map<string, BlockProp[]>();

export function propsNow(serverId: string, block: string): BlockProp[] {
  const key = `${serverId} ${stateOf(block).name}`;
  const found = ready.get(key);
  if (!found) void askProps(serverId, block).then((props) => ready.set(key, props));
  return found ?? [];
}

export function useProps(serverId: string, block: string): BlockProp[] {
  const { name } = useMemo(() => stateOf(block), [block]);
  const [found, setFound] = useState<{ name: string; props: BlockProp[] }>({ name: "", props: [] });
  useEffect(() => {
    let gone = false;
    void askProps(serverId, name).then((props) => !gone && setFound({ name, props }));
    return () => {
      gone = true;
    };
  }, [serverId, name]);
  return found.name === name ? found.props : [];
}

export function PaletteRow({ palette, onPick }: { palette: Palette; onPick: (at: number) => void }) {
  return (
    <div className="build-palette" role="radiogroup" aria-label={tr("Blocks to place")}>
      {palette.blocks.map((block, at) => (
        <button key={at} type="button" role="radio" aria-checked={at === palette.at} className={`build-pick${at === palette.at ? " on" : ""}`} data-tip={`${at + 1}  ${itemName(block.split("[")[0])}`} aria-label={itemName(block.split("[")[0])} onClick={() => onPick(at)}>
          <ItemCell name={block.split("[")[0]} bare />
        </button>
      ))}
    </div>
  );
}

export function StateRows({ block, props, auto, onChange }: { block: string; props: BlockProp[]; auto: boolean; onChange: (next: string) => void }) {
  const chosen = stateOf(block).props;
  const shown = props.filter((one) => one.values.length > 1 && !DULL.has(one.name) && !one.values.includes("inner_left")).slice(0, MOST_SHOWN);
  if (!shown.length) return null;
  return (
    <div className="build-states">
      {shown.map((one) => (
          <Select
            key={one.name}
            value={chosen[one.name] ?? ""}
            label={one.name}
            align="end"
            options={[{ value: "", label: auto ? tr("Automatic") : tr("Default") }, ...one.values.map((value) => ({ value, label: value }))]}
            onChange={(value) => onChange(withProp(block, one.name, value))}
          />
      ))}
    </div>
  );
}
