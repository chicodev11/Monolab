import { stack, type Tag } from "./labelStack";
import type { MapPin } from "./pins";

export const FACE = 22;
const GAP = 4;
const PAD = 16;
const ORDER = ["spawn", "mark", "player"];
const widths = new Map<string, number>();
let pen: CanvasRenderingContext2D | null = null;

export function labelFont() {
  return `600 13px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
}

export function labelWidth(text: string) {
  const had = widths.get(text);
  if (had !== undefined) return had;
  pen ??= document.createElement("canvas").getContext("2d");
  if (pen) pen.font = labelFont();
  const width = Math.ceil(pen?.measureText(text).width ?? text.length * 7) + PAD;
  if (widths.size > 2000) widths.clear();
  widths.set(text, width);
  return width;
}

export type PlacedPin = { pin: Pick<MapPin, "key" | "kind" | "label" | "online">; x: number; y: number };

export function layoutPins(placed: PlacedPin[], widthOf = labelWidth): { lifts: Map<string, number | null>; tags: Tag[] } {
  const rank = (one: PlacedPin) => ORDER.indexOf(one.pin.kind) + (one.pin.kind === "player" && !one.pin.online ? 1 : 0);
  const list = placed
    .filter((one) => one.pin.kind !== "death")
    .sort((a, b) => rank(a) - rank(b) || (a.pin.label < b.pin.label ? -1 : a.pin.label > b.pin.label ? 1 : 0));
  const tags = list.map(({ pin, x, y }): Tag => {
    const width = widthOf(pin.label);
    const side = (FACE + width) / 2 + GAP;
    return { x: x + (pin.kind === "spawn" ? -side : side), y: y + FACE / 2, width, height: FACE, stays: true };
  });
  const lifts = stack(tags);
  return {
    lifts: new Map(list.map((one, at) => [one.pin.key, lifts[at]])),
    tags: tags.flatMap((tag, at) => (lifts[at] === null ? [] : [{ ...tag, y: tag.y - (lifts[at] ?? 0) }])),
  };
}
