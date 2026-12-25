import { useSyncExternalStore } from "react";
import type { BlockBox, BlockEdit } from "../../lib/bindings";
import { AIR, isAir, undressed, type Cell } from "./blockBuild";

export type BlockClip = { server: string; width: number; height: number; depth: number; names: string[]; cells: Uint16Array; blocks: number };

export const MOST_SIDE = 128;
const WAYS = ["north", "east", "south", "west"];
const AROUND = new Set(WAYS);

let held: BlockClip | null = null;
const listeners = new Set<() => void>();

export function holdClip(next: BlockClip) {
  held = next;
  for (const one of listeners) one();
}

export function useBlockClip() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => held,
  );
}

export function decodeCells(cells: string) {
  const raw = atob(cells);
  const out = new Uint16Array(raw.length >> 1);
  for (let at = 0; at < out.length; at++) out[at] = raw.charCodeAt(at * 2) | (raw.charCodeAt(at * 2 + 1) << 8);
  return out;
}

export function topOf(box: Pick<BlockBox, "y" | "width" | "height" | "depth" | "names">, cells: Uint16Array) {
  const layer = box.width * box.depth;
  for (let at = cells.length - 1; at >= 0; at--) if (!isAir(box.names[cells[at]] ?? AIR)) return box.y + Math.floor(at / layer);
  return box.y;
}

export function clipOf(server: string, box: Pick<BlockBox, "x" | "y" | "z" | "width" | "height" | "depth" | "names">, cells: Uint16Array, area: BlockEdit["area"]): BlockClip {
  const [x0, y0, z0, x1, y1, z1] = area;
  const [width, height, depth] = [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1];
  const out = new Uint16Array(width * height * depth);
  const names = [AIR];
  const ids = new Map<number, number>();
  let blocks = 0;
  for (let y = 0; y < height; y++)
    for (let z = 0; z < depth; z++)
      for (let x = 0; x < width; x++) {
        const [bx, by, bz] = [x + x0 - box.x, y + y0 - box.y, z + z0 - box.z];
        if (bx < 0 || by < 0 || bz < 0 || bx >= box.width || by >= box.height || bz >= box.depth) continue;
        const was = cells[(by * box.depth + bz) * box.width + bx];
        let id = ids.get(was);
        if (id === undefined) {
          const name = undressed(box.names[was] ?? AIR);
          id = isAir(name) ? 0 : names.push(name) - 1;
          ids.set(was, id);
        }
        if (id) blocks++;
        out[(y * depth + z) * width + x] = id;
      }
  return { server, width, height, depth, names, cells: out, blocks };
}

const turnWord = (word: string, turns: number) => (AROUND.has(word) ? WAYS[(WAYS.indexOf(word) + turns) % 4] : word);

function turnShape(shape: string, turns: number) {
  const words = shape.split("_").map((word) => turnWord(word, turns));
  const last = words.length - 1;
  if (last === 1 && AROUND.has(words[0]) && AROUND.has(words[1])) {
    const upright = (word: string) => word === "north" || word === "south";
    if (upright(words[0]) && upright(words[1])) return "north_south";
    if (!upright(words[0]) && !upright(words[1])) return "east_west";
    if (!upright(words[0])) words.reverse();
  }
  return words.join("_");
}

export function turnState(state: string, turn: number) {
  const turns = ((turn % 4) + 4) % 4;
  const at = state.indexOf("[");
  if (!turns || at < 0) return state;
  const props = state
    .slice(at + 1, -1)
    .split(",")
    .map((one) => one.split("=") as [string, string])
    .map(([key, value]): [string, string] => {
      if (AROUND.has(key)) return [turnWord(key, turns), value];
      if (key === "facing" || key === "orientation") return [key, value.split("_").map((word) => turnWord(word, turns)).join("_")];
      if (key === "axis" && turns % 2 && value !== "y") return [key, value === "x" ? "z" : "x"];
      if (key === "rotation") return [key, String((Number(value) + turns * 4) % 16)];
      if (key === "shape") return [key, turnShape(value, turns)];
      return [key, value];
    })
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `${state.slice(0, at)}[${props.map((one) => one.join("=")).join(",")}]`;
}

export function kept(state: string) {
  const [name, rest] = state.split("[");
  if (!name.endsWith("_leaves")) return state;
  return rest ? `${name}[persistent=true,${rest}` : `${name}[persistent=true]`;
}

export function sizeOf(clip: BlockClip, turn: number): Cell {
  return turn % 2 ? [clip.depth, clip.height, clip.width] : [clip.width, clip.height, clip.depth];
}

export function placedArea(clip: BlockClip, at: Cell, turn: number): BlockEdit["area"] {
  const [width, height, depth] = sizeOf(clip, turn);
  return [at[0], at[1], at[2], at[0] + width - 1, at[1] + height - 1, at[2] + depth - 1];
}

function turned(clip: BlockClip, turn: number) {
  const turns = ((turn % 4) + 4) % 4;
  const [width, height, depth] = sizeOf(clip, turns);
  if (!turns) return { width, height, depth, cells: clip.cells };
  const cells = new Uint16Array(clip.cells.length);
  for (let y = 0; y < height; y++)
    for (let z = 0; z < clip.depth; z++)
      for (let x = 0; x < clip.width; x++) {
        const [nx, nz] = turns === 1 ? [clip.depth - 1 - z, x] : turns === 2 ? [clip.width - 1 - x, clip.depth - 1 - z] : [z, clip.width - 1 - x];
        cells[(y * depth + nz) * width + nx] = clip.cells[(y * clip.depth + z) * clip.width + x];
      }
  return { width, height, depth, cells };
}

export function editsOf(clip: BlockClip, at: Cell, turn: number, clear: boolean): BlockEdit[] {
  const { width, height, depth, cells } = turned(clip, turn);
  const names = clip.names.map((one) => kept(turnState(one, turn)));
  const taken = new Uint8Array(cells.length);
  const spot = (x: number, y: number, z: number) => (y * depth + z) * width + x;
  const row = (id: number, x0: number, x1: number, y: number, z: number) => {
    for (let x = x0; x <= x1; x++) if (cells[spot(x, y, z)] !== id || taken[spot(x, y, z)]) return false;
    return true;
  };
  const out: BlockEdit[] = [];
  for (let y = 0; y < height; y++)
    for (let z = 0; z < depth; z++)
      for (let x = 0; x < width; x++) {
        const id = cells[spot(x, y, z)];
        if (taken[spot(x, y, z)] || (!id && !clear)) continue;
        let x1 = x;
        while (x1 + 1 < width && row(id, x1 + 1, x1 + 1, y, z)) x1++;
        let z1 = z;
        while (z1 + 1 < depth && row(id, x, x1, y, z1 + 1)) z1++;
        let y1 = y;
        const floor = (level: number) => {
          for (let one = z; one <= z1; one++) if (!row(id, x, x1, level, one)) return false;
          return true;
        };
        while (y1 + 1 < height && floor(y1 + 1)) y1++;
        for (let cy = y; cy <= y1; cy++) for (let cz = z; cz <= z1; cz++) taken.fill(1, spot(x, cy, cz), spot(x1, cy, cz) + 1);
        out.push({ area: [at[0] + x, at[1] + y, at[2] + z, at[0] + x1, at[1] + y1, at[2] + z1], block: names[id], only: "" });
      }
  return out;
}
