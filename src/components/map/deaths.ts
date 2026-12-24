import type { Death, PlayerSpot } from "../../lib/bindings";
import { relativeTime } from "../../lib/format";
import { tr } from "../../lib/i18n";
import { worldOfRealm } from "./blockArea";

export type DeathMark = {
  key: string;
  name: string;
  uuid: string;
  dimension: string;
  x: number;
  y: number;
  z: number;
  at: number | null;
  before: number;
  text: string;
};

const KEY = "monolab.map.deaths";

export function deathsShown() {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function keepDeathsShown(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    return;
  }
}

function plain(dimension: string) {
  return (dimension.includes(":") ? dimension : `minecraft:${dimension}`).toLowerCase().replace(/[:/]/g, ".");
}

function sameSpot(a: { dimension: string; x: number; y: number; z: number }, b: { dimension: string; x: number; y: number; z: number }) {
  return plain(a.dimension) === plain(b.dimension) && (["x", "y", "z"] as const).every((axis) => Math.abs(a[axis] - b[axis]) < 1.5);
}

export function mergeDeaths(recorded: Death[], spots: PlayerSpot[]): DeathMark[] {
  const marks: DeathMark[] = recorded.map((one) => ({
    key: `${one.uuid}-${one.at}-${one.x}-${one.z}`,
    name: one.player,
    uuid: one.uuid,
    dimension: one.dimension,
    x: one.x ?? 0,
    y: one.y ?? 0,
    z: one.z ?? 0,
    at: one.at,
    before: 0,
    text: one.text,
  }));
  const known = [...marks];
  for (const { uuid, name, savedAt, lastDeath } of spots) {
    if (!lastDeath) continue;
    const id = uuid.toLowerCase();
    if (known.some((one) => one.uuid === id && sameSpot(one, lastDeath))) continue;
    marks.push({
      key: `${id}-last-${lastDeath.x}-${lastDeath.y}-${lastDeath.z}`,
      name,
      uuid: id,
      dimension: lastDeath.dimension,
      x: lastDeath.x + 0.5,
      y: lastDeath.y,
      z: lastDeath.z + 0.5,
      at: null,
      before: savedAt,
      text: "",
    });
  }
  return marks;
}

export function deathsIn(marks: DeathMark[], realm: string, player = ""): DeathMark[] {
  const world = plain(worldOfRealm(realm));
  return marks
    .filter((one) => plain(one.dimension) === world && (!player || one.uuid === player))
    .sort((a, b) => (b.at ?? b.before) - (a.at ?? a.before));
}

export function whenDied(mark: Pick<DeathMark, "at" | "before">): string {
  if (mark.at !== null) return relativeTime(mark.at);
  return mark.before > 0 ? tr("Before {0}", [relativeTime(mark.before)]) : tr("Time unknown");
}