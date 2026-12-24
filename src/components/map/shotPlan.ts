import type { BlockArea, BlockEdit } from "../../lib/bindings";
import { isAir } from "./blockBuild";

export type Side = "top" | "north" | "east" | "south" | "west" | "corner";
export type Size = { width: number; height: number; depth: number };
export type Axis = { name: "x" | "y" | "z"; from: number; count: number; back: boolean };
export type Plan = { side: Side; across: Axis | null; down: Axis | null };

export const SIDES: Side[] = ["top", "north", "east", "corner", "south", "west"];
const STEPS = [1, 2, 4, 5, 8, 10, 16, 20, 32, 50, 64];

export function planOf(side: Side, area: BlockEdit["area"]): Plan {
  const [x0, y0, z0, x1, y1, z1] = area;
  const x = (back: boolean): Axis => ({ name: "x", from: x0, count: x1 - x0 + 1, back });
  const z = (back: boolean): Axis => ({ name: "z", from: z0, count: z1 - z0 + 1, back });
  const y: Axis = { name: "y", from: y0, count: y1 - y0 + 1, back: true };
  if (side === "corner") return { side, across: null, down: null };
  if (side === "top") return { side, across: x(false), down: z(false) };
  if (side === "north" || side === "south") return { side, across: x(side === "north"), down: y };
  return { side, across: z(side === "east"), down: y };
}

export function ticksOf(axis: Axis, scale: number, room: number) {
  const step = STEPS.find((one) => one * scale >= room) ?? 128;
  const out: { value: number; at: number }[] = [];
  for (let one = 0; one < axis.count; one++) {
    const value = axis.from + one;
    if (value % step) continue;
    out.push({ value, at: ((axis.back ? axis.count - 1 - one : one) + 0.5) * scale });
  }
  if (!out.length) out.push({ value: axis.from, at: ((axis.back ? axis.count - 1 : 0) + 0.5) * scale });
  return out;
}

const plain = (name: string) => name.split("[")[0];
const propsOf = (name: string) => (name.includes("[") ? name.slice(name.indexOf("[") + 1, -1).split(",") : []);

export function matches(name: string, only: string) {
  if (plain(name) !== plain(only)) return false;
  const has = propsOf(name);
  return !has.length || propsOf(only).every((one) => has.includes(one));
}

export function cellsOf(box: { x: number; y: number; z: number; width: number; height: number; depth: number; names: string[] }, cells: Uint16Array, area: BlockEdit["area"], edits: BlockEdit[]) {
  const [x0, y0, z0, x1, y1, z1] = area;
  const { width, depth } = box;
  const height = y1 - y0 + 1;
  const out = new Uint16Array(width * height * depth);
  const spot = (x: number, y: number, z: number) => ((y - y0) * depth + z - box.z) * width + x - box.x;
  const air = box.names.map(isAir);
  for (let y = Math.max(y0, box.y); y <= Math.min(y1, box.y + box.height - 1); y++)
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) {
        const id = cells[((y - box.y) * depth + z - box.z) * width + x - box.x];
        out[spot(x, y, z)] = air[id] ? 0 : id;
      }
  for (const one of edits) {
    const id = isAir(one.block) ? 0 : Math.max(0, box.names.indexOf(one.block));
    const taken = one.only ? box.names.map((name) => matches(name, one.only)) : null;
    const empty = !!one.only && isAir(one.only);
    const [ax, ay, az, bx, by, bz] = one.area;
    for (let y = Math.max(ay, y0); y <= Math.min(by, y1); y++)
      for (let z = Math.max(az, z0); z <= Math.min(bz, z1); z++)
        for (let x = Math.max(ax, x0); x <= Math.min(bx, x1); x++) {
          const at = spot(x, y, z);
          if (taken && !(out[at] ? taken[out[at]] : empty)) continue;
          out[at] = id;
        }
  }
  return { cells: out, height, filled: out.some((id) => id !== 0) };
}

export function readArea(world: string, area: BlockEdit["area"], edge: number): BlockArea {
  const [x0, y0, z0, x1, y1, z1] = area;
  return { world, x0: x0 - edge, y0, z0: z0 - edge, x1: x1 + edge, y1, z1: z1 + edge, deep: true, packed: true, past: "" };
}
