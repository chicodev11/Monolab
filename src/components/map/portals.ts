export type Way = { realm: string; x: number; z: number; reach: number };

const END_PLATFORM = 100;
const REACH_NETHER = 32;
const REACH_WORLD = 136;

export const PORTALS = ["minecraft:nether_portal", "minecraft:end_portal", "minecraft:end_gateway"];
export const NETHER_FLOOR = 70;

export function acrossFrom(world: string, x: number, z: number): Way | null {
  if (world === "minecraft:overworld") return { realm: "nether", x: Math.floor(x / 8), z: Math.floor(z / 8), reach: REACH_NETHER };
  if (world === "minecraft:the_nether") return { realm: "overworld", x: Math.floor(x) * 8, z: Math.floor(z) * 8, reach: REACH_WORLD };
  return world === "minecraft:the_end" ? { realm: "overworld", x: 0, z: 0, reach: 0 } : null;
}

export function portalWay(block: string, world: string, x: number, z: number): Way | null {
  const name = block.split("[")[0];
  if (name === "minecraft:nether_portal") return world === "minecraft:the_end" ? null : acrossFrom(world, x, z);
  if (name !== "minecraft:end_portal") return null;
  return world === "minecraft:the_end" ? acrossFrom(world, x, z) : { realm: "end", x: END_PLATFORM, z: 0, reach: 0 };
}

export function nearestPortal(spots: number[][], x: number, z: number): number[] | null {
  let best: number[] | null = null;
  const far = (one: number[]) => (one[0] - x) ** 2 + (one[2] - z) ** 2;
  for (const one of spots) if (!best || far(one) < far(best) || (far(one) === far(best) && one[1] < best[1])) best = one;
  return best;
}
