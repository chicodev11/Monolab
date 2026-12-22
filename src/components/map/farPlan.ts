export const REGION = 512;
export const MOST_FAR = 3000;
export const VOID = -32768;
const SKIRT = 24;

export type Spot = number[];
export type FarWant = { key: string; rx: number; rz: number; step: number; far: number };

export function stepAt(far: number) {
  if (far < 384) return 4;
  if (far < 1280) return 8;
  if (far < 3584) return 16;
  if (far < 8192) return 32;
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

export function coarseMesh(step: number, heightText: string, colorText: string) {
  const heights = new Int16Array(bytesOf(heightText).buffer);
  const cells = bytesOf(colorText);
  const side = REGION / step;
  const row = side + 1;
  const position = new Float32Array((row * row + side * 4 * 2) * 3);
  const color = new Uint8Array((row * row + side * 4 * 2) * 3);
  const index: number[] = [];
  const known = (cx: number, cz: number) => cx >= 0 && cz >= 0 && cx < side && cz < side && heights[cz * side + cx] !== VOID;
  for (let z = 0; z < row; z++)
    for (let x = 0; x < row; x++) {
      let high = 0, r = 0, g = 0, b = 0, count = 0;
      for (const [cx, cz] of [[x - 1, z - 1], [x, z - 1], [x - 1, z], [x, z]]) {
        if (!known(cx, cz)) continue;
        const at = cz * side + cx;
        high += heights[at];
        r += cells[at * 3];
        g += cells[at * 3 + 1];
        b += cells[at * 3 + 2];
        count++;
      }
      const at = (z * row + x) * 3;
      const by = count || 1;
      position.set([x * step, count ? high / by + 1 : 0, z * step], at);
      color.set([r / by, g / by, b / by], at);
    }
  const tall = (x: number, z: number) => position[(Math.min(side, Math.max(0, z)) * row + Math.min(side, Math.max(0, x))) * 3 + 1];
  const shades = new Float32Array(row * row);
  for (let z = 0; z < row; z++)
    for (let x = 0; x < row; x++) {
      const dx = (tall(x - 1, z) - tall(x + 1, z)) / (2 * step);
      const dz = (tall(x, z - 1) - tall(x, z + 1)) / (2 * step);
      const size = Math.hypot(dx, 1, dz);
      shades[z * row + x] = Math.min(1.08, Math.max(0.55, ((-0.45 * dx + 0.85 + 0.25 * dz) / size) * 1.17));
    }
  for (let at = 0; at < row * row; at++) for (let part = 0; part < 3; part++) color[at * 3 + part] = Math.min(255, color[at * 3 + part] * shades[at]);
  for (let z = 0; z < side; z++)
    for (let x = 0; x < side; x++) {
      if (!known(x, z)) continue;
      const a = z * row + x;
      index.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
  let next = row * row;
  const edge = (from: number, to: number, cell: boolean) => {
    const start = next;
    next += 2;
    for (const [at, source] of [[start, from], [start + 1, to]]) {
      position.set([position[source * 3], position[source * 3 + 1] - SKIRT, position[source * 3 + 2]], at * 3);
      color.set(color.subarray(source * 3, source * 3 + 3), at * 3);
    }
    if (cell) index.push(from, start, to, to, start, start + 1);
  };
  for (let at = 0; at < side; at++) {
    edge(at, at + 1, known(at, 0));
    edge(side * row + at, side * row + at + 1, known(at, side - 1));
    edge(at * row, (at + 1) * row, known(0, at));
    edge(at * row + side, (at + 1) * row + side, known(side - 1, at));
  }
  return { position, color, index: next < 65536 ? new Uint16Array(index) : new Uint32Array(index) };
}
