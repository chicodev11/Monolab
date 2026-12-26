export const REGION = 512;
export const MOST_FAR = 3000;
export const VOID = -32768;
const SKIRT = 24;
export const PART = 128;
const FINE = 4;

export type Spot = number[];
export type FarWant = { key: string; rx: number; rz: number; step: number; far: number };

export function stepAt(far: number) {
  if (far < 320) return 2;
  if (far < 1024) return 4;
  if (far < 2560) return 8;
  if (far < 5120) return 16;
  if (far < 10240) return 32;
  return 64;
}

export function regionFar(rx: number, rz: number, x: number, z: number) {
  const dx = Math.max(rx * REGION - x, 0, x - (rx + 1) * REGION);
  const dz = Math.max(rz * REGION - z, 0, z - (rz + 1) * REGION);
  return Math.hypot(dx, dz);
}

export function farPlan(spots: Spot[], x: number, z: number, reach: number, high = 0): FarWant[] {
  return spots
    .map(([rx, rz]) => ({ key: `${rx},${rz}`, rx, rz, far: regionFar(rx, rz, x, z) }))
    .filter((one) => one.far <= reach)
    .sort((a, b) => a.far - b.far || a.rx - b.rx || a.rz - b.rz)
    .slice(0, MOST_FAR)
    .map((one) => ({ ...one, step: stepAt(Math.hypot(one.far, high / 2)) }));
}

export function outdated(have: number | undefined, want: number) {
  return have === undefined || have > want || have * 4 <= want;
}

export function spanOf(spots: Spot[]) {
  if (!spots.length) return 0;
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [rx, rz] of spots) {
    x0 = Math.min(x0, rx);
    x1 = Math.max(x1, rx + 1);
    z0 = Math.min(z0, rz);
    z1 = Math.max(z1, rz + 1);
  }
  return Math.max(x1 - x0, z1 - z0) * REGION;
}

function bytesOf(text: string) {
  return Uint8Array.from(atob(text), (one) => one.charCodeAt(0));
}

export function heightsOf(text: string) {
  return new Int16Array(bytesOf(text).buffer);
}

export function coarseTop(heights: Int16Array, step: number, x: number, z: number) {
  const top = heights[Math.floor(z / step) * (REGION / step) + Math.floor(x / step)];
  return top === undefined || top === VOID ? null : top + 1;
}

export type FarPart = { start: number; quads: number; low: number; high: number; x: number; z: number; size: number };
const SPREAD = 4096;

export function columnsOf(step: number, heightText: string, colorText: string) {
  const heights = heightsOf(heightText);
  const colors = bytesOf(colorText);
  const side = REGION / step;
  const cuts = step <= FINE ? REGION / PART : 1;
  const wide = side / cuts;
  const list = new Uint32Array(side * side * 5 * 3);
  const shift = Math.log2(step) << 24;
  const parts: FarPart[] = [];
  let at = 0;
  const put = (x: number, z: number, way: number, top: number, bottom: number, tone: number) => {
    list[at] = x | (z << 8) | (way << 16);
    list[at + 1] = (top + SPREAD) | ((bottom + SPREAD) << 16);
    list[at + 2] = tone;
    at += 3;
  };
  for (let part = 0; part < cuts * cuts; part++) {
    const [px, pz] = [(part % cuts) * wide, Math.floor(part / cuts) * wide];
    const start = at / 3;
    let [low, high] = [Infinity, -Infinity];
    for (let z = pz; z < pz + wide; z++)
      for (let x = px; x < px + wide; x++) {
        const cell = z * side + x;
        const top = heights[cell];
        if (top === VOID) continue;
        const tone = shift | (colors[cell * 3] << 16) | (colors[cell * 3 + 1] << 8) | colors[cell * 3 + 2];
        put(x, z, 0, top + 1, top + 1, tone);
        high = Math.max(high, top + 1);
        low = Math.min(low, top + 1);
        for (let way = 1; way < 5; way++) {
          const nx = x + (way === 1 ? 1 : way === 2 ? -1 : 0);
          const nz = z + (way === 3 ? 1 : way === 4 ? -1 : 0);
          const inside = nx >= 0 && nz >= 0 && nx < side && nz < side;
          const next = inside ? heights[nz * side + nx] : VOID;
          const bottom = next === VOID ? top - SKIRT : next;
          if (bottom >= top) continue;
          put(x, z, way, top + 1, bottom + 1, tone);
          low = Math.min(low, bottom + 1);
        }
      }
    if (at / 3 > start) parts.push({ start, quads: at / 3 - start, low, high, x: px * step, z: pz * step, size: wide * step });
  }
  return { list: list.slice(0, at), parts };
}
