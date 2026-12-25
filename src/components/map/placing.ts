import type { BlockEdit, BlockProp } from "../../lib/bindings";
import { areaOf, fullName, sidesOf, type Cell } from "./blockBuild";

export type Shape = "box" | "walls" | "hollow" | "cylinder" | "sphere" | "line";
export const SHAPES: Shape[] = ["box", "walls", "hollow", "cylinder", "sphere", "line"];
export type Way = [number, number, number];

const SIDES: Record<string, Cell> = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const sideOf = (way: Cell) => Object.keys(SIDES).find((name) => SIDES[name].every((one, axis) => one === way[axis])) ?? "north";
const opposite = (side: string) => sideOf(SIDES[side].map((one) => (one ? -one : 0)) as Cell);

const LOOKS_AWAY = /(_stairs|_door|_bed|_fence_gate|observer)$/;
const POINTS_OUT = /(end_rod|lightning_rod|amethyst_cluster|amethyst_bud|shulker_box|_wall_torch|wall_torch|ladder|_wall_sign|_wall_banner|_wall_fan|_wall_head|_wall_skull|tripwire_hook|funnel)$/;
const ON_WALL: [RegExp, string][] = [
  [/redstone_torch$/, "redstone_wall_torch"],
  [/(?<!wall_)torch$/, "wall_torch"],
  [/(?<!wall_)(?<!hanging_)sign$/, "wall_sign"],
  [/(?<!wall_)banner$/, "wall_banner"],
];

export function stateOf(text: string): { name: string; props: Record<string, string> } {
  const full = fullName(text);
  const [name, inner = ""] = full.replace(/\]$/, "").split("[");
  return { name, props: Object.fromEntries(inner.split(",").flatMap((one) => (one.includes("=") ? [one.split("=") as [string, string]] : []))) };
}

export function stateText(name: string, props: Record<string, string>) {
  const inner = Object.keys(props).sort().map((key) => `${key}=${props[key]}`).join(",");
  return inner ? `${name}[${inner}]` : name;
}

export function withProp(text: string, key: string, value: string) {
  const { name, props } = stateOf(text);
  const { [key]: _, ...rest } = props;
  return stateText(name.replace(/^minecraft:/, ""), value ? { ...rest, [key]: value } : rest);
}

function levelLook(way: Way): string {
  return Math.abs(way[0]) > Math.abs(way[2]) ? (way[0] > 0 ? "east" : "west") : way[2] > 0 ? "south" : "north";
}

function lookOf(way: Way): string {
  return Math.abs(way[1]) > Math.max(Math.abs(way[0]), Math.abs(way[2])) ? (way[1] > 0 ? "up" : "down") : levelLook(way);
}

export function onWall(text: string, face: Cell) {
  const { name, props } = stateOf(text);
  if (face[1] || !(face[0] || face[2])) return text;
  const swap = ON_WALL.find(([from]) => from.test(name));
  return swap ? stateText(name.replace(swap[0], swap[1]), props) : text;
}

export function turned(text: string, options: BlockProp[], face: Cell, way: Way, high = 0): string {
  const { name, props } = stateOf(text);
  const can = (key: string, value: string) => !(key in props) && !!options.find((one) => one.name === key)?.values.includes(value);
  const next: Record<string, string> = {};
  const set = (key: string, value: string) => {
    if (can(key, value)) next[key] = value;
  };
  const side = sideOf(face);
  const level = levelLook(way);
  set("axis", side === "up" || side === "down" ? "y" : side === "east" || side === "west" ? "x" : "z");
  set("face", side === "up" ? "floor" : side === "down" ? "ceiling" : "wall");
  const facings = options.find((one) => one.name === "facing")?.values ?? [];
  if (facings.length) {
    const all = facings.includes("up") && facings.includes("down");
    const out = POINTS_OUT.test(name) || (next.face === "wall" && can("facing", side)) || (/trapdoor$/.test(name) && side !== "up" && side !== "down");
    const away = LOOKS_AWAY.test(name);
    const look = all ? lookOf(way) : level;
    set("facing", out && facings.includes(side) ? side : away || next.face ? look : opposite(look));
  }
  const upper = side === "down" || (side !== "up" && high > 0.5);
  set("half", upper ? "top" : "bottom");
  set("type", upper ? "top" : "bottom");
  if (side === "down") set("hanging", "true");
  if (/_(sign|banner|head|skull)$/.test(name) && !("rotation" in props) && !/_wall_/.test(name)) {
    const yaw = (Math.atan2(-way[0], way[2]) * 180) / Math.PI;
    next.rotation = String(Math.floor(((180 + yaw) * 16) / 360 + 0.5) & 15);
  }
  return stateText(name, { ...props, ...next });
}

export function piecesAt(state: string, options: BlockProp[], cell: Cell): BlockEdit[] {
  const { name, props } = stateOf(state);
  const at = (spot: Cell, block: string): BlockEdit => ({ area: [...spot, ...spot], block, only: "" });
  const has = (key: string, value: string) => options.find((one) => one.name === key)?.values.includes(value);
  if (has("half", "lower") && !props.half)
    return [at(cell, stateText(name, { ...props, half: "lower" })), at([cell[0], cell[1] + 1, cell[2]], stateText(name, { ...props, half: "upper" }))];
  if (/_bed$/.test(name) && !props.part && SIDES[props.facing]) {
    const [x, , z] = SIDES[props.facing];
    return [at(cell, stateText(name, { ...props, part: "foot" })), at([cell[0] + x, cell[1], cell[2] + z], stateText(name, { ...props, part: "head" }))];
  }
  return [at(cell, state)];
}

export function nextTurn(text: string, options: BlockProp[]): string {
  const key = ["facing", "axis", "rotation"].find((one) => options.some((option) => option.name === one));
  if (!key) return text;
  const values = options.find((one) => one.name === key)?.values ?? [];
  const now = values.indexOf(stateOf(text).props[key] ?? "");
  return withProp(text, key, values[now + 1] ?? "");
}

export function plainBlock(state: string): string {
  return stateOf(state).name.replace(/^minecraft:/, "").replace(/(^|_)wall_(torch|sign|banner|head|skull|fan|hanging_sign)$/, "$1$2");
}

function lineCells(from: Cell, to: Cell): Cell[] {
  const gap = to.map((one, axis) => one - from[axis]);
  const steps = Math.max(1, ...gap.map(Math.abs));
  return Array.from({ length: steps + 1 }, (_, at) => from.map((one, axis) => Math.round(one + (gap[axis] * at) / steps)) as Cell);
}

function rounds(size: number) {
  const half = size / 2;
  return (at: number) => ((at + 0.5 - half) / half) ** 2;
}

export function shapeAreas(from: Cell, to: Cell, shape: Shape): BlockEdit["area"][] {
  const area = areaOf(from, to);
  const [x0, y0, z0, x1, y1, z1] = area;
  const [width, height, depth] = sidesOf(area);
  if (shape === "line") return lineCells(from, to).map((one) => [...one, ...one] as BlockEdit["area"]);
  if (shape === "box") return [area];
  if (shape === "walls" || shape === "hollow") {
    const out: BlockEdit["area"][] = [];
    const lids = shape === "hollow" && height > 2;
    if (shape === "hollow" && (height <= 2 || width <= 2 || depth <= 2)) return [area];
    if (lids) out.push([x0, y0, z0, x1, y0, z1], [x0, y1, z0, x1, y1, z1]);
    const [low, high] = lids ? [y0 + 1, y1 - 1] : [y0, y1];
    if (width <= 2 || depth <= 2) return [...out, [x0, low, z0, x1, high, z1]];
    return [...out, [x0, low, z0, x1, high, z0], [x0, low, z1, x1, high, z1], [x0, low, z0 + 1, x0, high, z1 - 1], [x1, low, z0 + 1, x1, high, z1 - 1]];
  }
  const [across, up, along] = [rounds(width), rounds(height), rounds(depth)];
  const out: BlockEdit["area"][] = [];
  const row = (y: number, top: number, z: number, used: number) => {
    let first = -1;
    for (let x = 0; x < width && first < 0; x++) if (across(x) + used <= 1.0001) first = x;
    if (first >= 0) out.push([x0 + first, y, z0 + z, x1 - first, top, z0 + z]);
  };
  for (let z = 0; z < depth; z++) {
    if (shape === "cylinder") row(y0, y1, z, along(z));
    else for (let y = 0; y < height; y++) row(y0 + y, y0 + y, z, along(z) + up(y));
  }
  return out;
}
