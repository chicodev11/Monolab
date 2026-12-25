import type { BlockArea, BlockChange } from "../../lib/bindings";

const SIDE = 128;
const LEAST = 96;
const TALL = 96;
const NEAR = 24;

function squeeze(low: number, high: number, middle: number, most: number, least = 0): [number, number] {
  if (high - low + 1 < least) {
    const start = middle - Math.floor(least / 2);
    return [start, start + least - 1];
  }
  if (high - low + 1 <= most) return [low, high];
  const start = Math.max(low, Math.min(middle - Math.floor(most / 2), high - most + 1));
  return [start, start + most - 1];
}

export function areaAround(changes: BlockChange[], pick: BlockChange): BlockArea {
  const near = changes.filter(
    (one) => one.world === pick.world && Math.abs(one.x - pick.x) <= NEAR && Math.abs(one.z - pick.z) <= NEAR && Math.abs(one.y - pick.y) <= NEAR,
  );
  const xs = near.map((one) => one.x).concat(pick.x);
  const ys = near.map((one) => one.y).concat(pick.y);
  const zs = near.map((one) => one.z).concat(pick.z);
  const [x0, x1] = squeeze(Math.min(...xs) - 16, Math.max(...xs) + 16, pick.x, SIDE, LEAST);
  const [y0, y1] = squeeze(Math.min(...ys) - 16, Math.max(...ys) + 24, pick.y, TALL);
  const [z0, z1] = squeeze(Math.min(...zs) - 16, Math.max(...zs) + 16, pick.z, SIDE, LEAST);
  return { world: pick.world, x0, y0, z0, x1, y1, z1 };
}

export function areaOfRect(world: string, minX: number, minZ: number, maxX: number, maxZ: number, side = SIDE): BlockArea {
  const [x0, x1] = squeeze(minX, maxX, Math.floor((minX + maxX) / 2), side, LEAST);
  const [z0, z1] = squeeze(minZ, maxZ, Math.floor((minZ + maxZ) / 2), side, LEAST);
  return { world, x0, y0: -64, z0, x1, y1: 319, z1 };
}

export function aroundChanges(area: BlockArea, changes: BlockChange[]): BlockArea {
  const fit = (low: number, high: number, at: (one: BlockChange) => number, room: number): [number, number] => {
    let least = high;
    let most = low;
    for (const one of changes) {
      least = Math.min(least, at(one));
      most = Math.max(most, at(one));
    }
    return least > most ? [low, high] : [Math.max(low, least - room), Math.min(high, most + room)];
  };
  const [x0, x1] = fit(area.x0, area.x1, (one) => one.x, 20);
  const [y0, y1] = fit(area.y0, area.y1, (one) => one.y, 16);
  const [z0, z1] = fit(area.z0, area.z1, (one) => one.z, 20);
  return { world: area.world, x0, y0, z0, x1, y1, z1 };
}

export function worldOfRealm(realm: string) {
  if (realm === "overworld") return "minecraft:overworld";
  if (realm === "nether") return "minecraft:the_nether";
  if (realm === "end") return "minecraft:the_end";
  const at = realm.indexOf(".");
  return at < 0 ? `minecraft:${realm}` : `${realm.slice(0, at)}:${realm.slice(at + 1).replace(/\./g, "/")}`;
}
