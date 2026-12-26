export const SLICE = 16;
export const BELOW = 64;

export function slicesFor(cut: number, bottom: number, height: number, ground = Infinity) {
  const top = Math.min(height, cut - bottom);
  if (top <= 0) return [];
  const first = Math.max(0, Math.floor(Math.min(top - BELOW, ground - bottom) / SLICE));
  return Array.from({ length: Math.ceil(top / SLICE) - first }, (_, at) => first + at);
}

export function sliceRange(index: number, height: number) {
  return { from: index * SLICE, to: Math.min(height, (index + 1) * SLICE) };
}

export function slicesTouched(y: number, height: number) {
  const last = Math.floor((height - 1) / SLICE);
  const found = [y - 1, y, y + 1].map((one) => Math.floor(one / SLICE)).filter((one) => one >= 0 && one <= last);
  return [...new Set(found)];
}

export function nearTiles(x: number, z: number, tile: number, ring = 1) {
  const tx = Math.floor(x / tile);
  const tz = Math.floor(z / tile);
  const out: { key: string; tx: number; tz: number; far: number }[] = [];
  for (let ax = tx - ring; ax <= tx + ring; ax++)
    for (let az = tz - ring; az <= tz + ring; az++) out.push({ key: `${ax},${az}`, tx: ax, tz: az, far: Math.hypot((ax + 0.5) * tile - x, (az + 0.5) * tile - z) });
  return out.sort((a, b) => a.far - b.far);
}

export function taller(box: { width: number; height: number; depth: number }, cells: Uint16Array | Uint8Array, light: Uint8Array | null, height: number) {
  const layer = box.width * box.depth;
  const more = new Uint16Array(layer * height);
  more.set(cells);
  let lit: Uint8Array | null = null;
  if (light) {
    lit = new Uint8Array(layer * height).fill(0xf0);
    lit.set(light);
  }
  return { cells: more, light: lit };
}

export function putCell(box: { width: number; height: number; depth: number }, cells: Uint16Array | Uint8Array, light: Uint8Array | null, spot: number, id: number) {
  cells[spot] = id;
  if (id || !light) return;
  const layer = box.width * box.depth;
  const lx = spot % box.width;
  const lz = Math.floor((spot % layer) / box.width);
  const near = [
    lx > 0 ? spot - 1 : -1,
    lx < box.width - 1 ? spot + 1 : -1,
    lz > 0 ? spot - box.width : -1,
    lz < box.depth - 1 ? spot + box.width : -1,
    spot - layer,
  ].map((one) => (one < 0 ? 0 : light[one]));
  const above = spot + layer < cells.length ? light[spot + layer] : 0xf0;
  const sky = above >> 4 === 15 ? 15 : Math.max(0, Math.max(above >> 4, ...near.map((one) => one >> 4)) - 1);
  const glow = Math.max(0, Math.max(above & 15, ...near.map((one) => one & 15)) - 1);
  light[spot] = (sky << 4) | glow;
}
