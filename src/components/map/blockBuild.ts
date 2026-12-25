import type { BlockEdit } from "../../lib/bindings";
import { shapeAreas, type Shape } from "./placing";

export type Cell = [number, number, number];
export type BuildMode = "place" | "break" | "area" | "pick" | "paste";
export type AreaAct = "fill" | "replace" | "clear";
export type Build = { mode: BuildMode; act: AreaAct; block: string; only: string; from: Cell | null; to: Cell | null; turn: number; clear: boolean; shape: Shape };
export type Hit = { cell: Cell; face: Cell };

export const AIR = "minecraft:air";
export const MOST_BLOCKS = 200_000;
export const FIRST_BUILD: Build = { mode: "place", act: "fill", block: "stone", only: "", from: null, to: null, turn: 0, clear: false, shape: "box" };
export const PICKED = "minecraft:structure_void";
export const MOST_EDITS = 2000;
const DRAWN_SIDE = 96;
const REPLACED = /^minecraft:(cave_air|void_air|air|water|lava|short_grass|tall_grass|fern|large_fern|dead_bush|vine|snow|fire|seagrass|tall_seagrass)(\[|$)/;

export const isAir = (name: string) => /^(minecraft:)?(cave_|void_)?air$/.test(name.split("[")[0]);
export function undressed(state: string) {
  if (!/wears=|deco=/.test(state)) return state;
  const [name, inner = ""] = state.replace(/\]$/, "").split("[");
  const rest = inner.split(",").filter((one) => one && !/^(wears|deco)=/.test(one));
  return rest.length ? `${name}[${rest.join(",")}]` : name;
}
export const passes = (name: string) => /^minecraft:(water|lava|bubble_column)(\[|$)/.test(name) || isAir(name);
export const gives = (name: string) => REPLACED.test(name) && !name.startsWith("minecraft:snow[layers=8");

export function fullName(name: string) {
  const text = name.trim().toLowerCase();
  return !text || text.split("[")[0].includes(":") ? text : `minecraft:${text}`;
}

export function castCells(from: Cell, way: Cell, far: number, solid: (x: number, y: number, z: number) => boolean): Hit | null {
  const cell = from.map(Math.floor) as Cell;
  const step = way.map(Math.sign) as Cell;
  const every = way.map((one) => (one ? Math.abs(1 / one) : Infinity));
  const next = way.map((one, axis) => (one > 0 ? (cell[axis] + 1 - from[axis]) / one : one < 0 ? (cell[axis] - from[axis]) / one : Infinity));
  let face: Cell = [0, 0, 0];
  for (let along = 0; along <= far; ) {
    if ((face[0] || face[1] || face[2]) && solid(...cell)) return { cell, face };
    const axis = next[0] <= next[1] && next[0] <= next[2] ? 0 : next[1] <= next[2] ? 1 : 2;
    along = next[axis];
    next[axis] += every[axis];
    cell[axis] += step[axis];
    face = [0, 0, 0];
    face[axis] = -step[axis];
  }
  return null;
}

export function areaOf(a: Cell, b: Cell): BlockEdit["area"] {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
}

export function sidesOf(area: BlockEdit["area"]): Cell {
  return [area[3] - area[0] + 1, area[4] - area[1] + 1, area[5] - area[2] + 1];
}

export function blocksIn(edits: BlockEdit[]) {
  return edits.reduce((sum, one) => sum + sidesOf(one.area).reduce((size, side) => size * side, 1), 0);
}

export function portionOf(edits: BlockEdit[]) {
  let blocks = 0;
  let count = 0;
  for (const one of edits) {
    blocks += blocksIn([one]);
    if (count && (blocks > MOST_BLOCKS || count >= MOST_EDITS)) break;
    count++;
  }
  return count;
}

export function editsIn(build: Build): BlockEdit[] {
  if (build.mode !== "area" || !build.from || !build.to) return [];
  const block = build.act === "clear" ? AIR : fullName(build.block);
  const only = build.act === "replace" ? fullName(build.only) : "";
  if (!block || (build.act === "replace" && !only)) return [];
  return shapeAreas(build.from, build.to, build.shape).map((area) => ({ area, block, only }));
}

export type Drawing = { x: number; y: number; z: number; width: number; height: number; depth: number; names: string[]; cells: Uint16Array };

export function drawingOf(edits: BlockEdit[]): Drawing | null {
  const shown = edits.filter((one) => !one.only && !isAir(one.block));
  if (!shown.length) return null;
  const low = [0, 1, 2].map((axis) => Math.min(...shown.map((one) => one.area[axis])) - 1);
  const high = [0, 1, 2].map((axis) => Math.max(...shown.map((one) => one.area[axis + 3])) + 1);
  const [width, height, depth] = low.map((one, axis) => high[axis] - one + 1);
  if (Math.max(width, height, depth) > DRAWN_SIDE + 2) return null;
  const names = [AIR];
  const cells = new Uint16Array(width * height * depth);
  for (const one of edits) {
    if (one.only) continue;
    const block = fullName(one.block);
    let id = 0;
    if (!isAir(block)) {
      id = names.indexOf(block);
      if (id < 0) id = names.push(block) - 1;
    }
    const [x0, y0, z0, x1, y1, z1] = one.area;
    for (let y = Math.max(y0, low[1]); y <= Math.min(y1, high[1]); y++)
      for (let z = Math.max(z0, low[2]); z <= Math.min(z1, high[2]); z++)
        for (let x = Math.max(x0, low[0]); x <= Math.min(x1, high[0]); x++) cells[((y - low[1]) * depth + z - low[2]) * width + x - low[0]] = id;
  }
  return { x: low[0], y: low[1], z: low[2], width, height, depth, names, cells };
}
