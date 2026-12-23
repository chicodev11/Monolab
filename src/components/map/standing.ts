type Ground = { x: number; y: number; z: number; width: number; height: number; depth: number; names: string[] };

const SOFT = /leaves|_log$|_log\[|_wood|vine|mushroom_block|snow$/;
const NEAREST = 2.5;
const REACH = 14;

export function surfaceAt(box: Ground, cells: ArrayLike<number>, x: number, z: number): number | null {
  const lx = Math.floor(x) - box.x;
  const lz = Math.floor(z) - box.z;
  if (lx < 0 || lz < 0 || lx >= box.width || lz >= box.depth) return null;
  for (let ly = box.height - 1; ly >= 0; ly--) {
    const id = cells[(ly * box.depth + lz) * box.width + lx];
    if (id && !SOFT.test(box.names[id] ?? "")) return box.y + ly + 1;
  }
  return null;
}

type Spot = { x: number; y: number; z: number };

export function rayHit(from: Spot, way: Spot, topAt: (x: number, z: number) => number, far: number): number | null {
  let was = 0;
  let along = 0;
  const under = (at: number) => {
    const x = from.x + way.x * at;
    const z = from.z + way.z * at;
    return from.y + way.y * at <= topAt(x, z);
  };
  while (along < far) {
    if (under(along)) {
      let low = was;
      let high = along;
      for (let turn = 0; turn < 8; turn++) {
        const mid = (low + high) / 2;
        if (under(mid)) high = mid;
        else low = mid;
      }
      return high;
    }
    was = along;
    along += Math.max(0.5, along * 0.02);
  }
  return null;
}

export function zoomStep(amount: number, away: number): number {
  const base = Math.max(away, REACH);
  if (amount < 0) return -base * (Math.exp(-amount) - 1);
  return Math.max(0, Math.min(base * (1 - Math.exp(-amount)), away - NEAREST));
}
