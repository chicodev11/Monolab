import type { ArmorSlot } from "./playerModel";

export type Worn = { slot: ArmorSlot; key: string };

const SLOTS: ArmorSlot[] = ["head", "chest", "legs", "feet"];
const HUMAN = /^minecraft:(zombie|husk|drowned|skeleton|stray|bogged|parched|wither_skeleton|zombie_villager|piglin|piglin_brute|zombified_piglin|armor_stand)$/;
const BODIES: [RegExp, ArmorSlot, string][] = [
  [/^minecraft:(horse|zombie_horse|skeleton_horse)$/, "horse", "horse_body"],
  [/^minecraft:wolf$/, "wolf", "wolf_body"],
  [/^minecraft:(trader_)?llama$/, "llama", "llama_body"],
];

export function wornOf(wear: string | null | undefined, kind = ""): Worn[] {
  if (!wear) return [];
  const parts = wear.split(",");
  const out: Worn[] = [];
  if (!kind || HUMAN.test(kind)) {
    SLOTS.forEach((slot, at) => {
      const part = parts[at];
      if (!part) return;
      if (slot === "chest" && /elytra$/.test(part.split("~")[0])) out.push({ slot: "wings", key: `wings|${part}` });
      else out.push({ slot, key: `${slot === "legs" ? "humanoid_leggings" : "humanoid"}|${part}` });
    });
  }
  const body = BODIES.find(([one]) => one.test(kind));
  if (body && parts[4]) out.push({ slot: body[1], key: `${body[2]}|${parts[4]}` });
  return out;
}
