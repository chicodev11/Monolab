type Ground = { x: number; y: number; z: number; width: number; height: number; depth: number; names: string[] };

const SOFT = /leaves|_log$|_log\[|_wood|vine|mushroom_block|snow$/;
const SUNK = 2;
const FLOATING = 24;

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

export function liftFor(target: number, surface: number | null): number {
  if (surface === null) return 0;
  const gap = surface - target;
  return gap > SUNK || gap < -FLOATING ? gap : 0;
}
