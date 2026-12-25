const PLAIN = 0.5;
const PANES = 15;
const EDGE_ART = /(pane_top|_edge|_end)$/;

export function paneKey(texture: string, mask: number) {
  return `${texture}#pane${mask}`;
}

export function joinsGlass(state: string, texture: string) {
  const plain = state.split("[")[0];
  return plain.slice(plain.indexOf(":") + 1).split(/[_/]/).includes("glass") && !EDGE_ART.test(texture);
}

export function paneLayers(texture: string, layers: Record<string, number>, own: number) {
  if (!layers[paneKey(texture, 1)]) return null;
  return [own, ...Array.from({ length: PANES }, (_, at) => layers[paneKey(texture, at + 1)] ?? own)];
}

function sideOf(way: number[]) {
  let axis = 0;
  for (const one of [1, 2]) if (Math.abs(way[one]) > Math.abs(way[axis])) axis = one;
  return axis * 2 + (way[axis] < 0 ? 1 : 0);
}

export function waysOf(points: number[], uv: number[]) {
  const along = (corner: number) => [0, 1, 2].map((axis) => points[corner * 3 + axis] - points[axis]);
  const way = (part: number) => {
    const across = uv[2 + part] - uv[part];
    const down = uv[4 + part] - uv[part];
    const [corner, sign] = Math.abs(across) > Math.abs(down) ? [1, Math.sign(across)] : [2, Math.sign(down)];
    return sideOf(along(corner).map((one) => one * sign));
  };
  return { up: way(1), right: way(0) };
}

export function joinArt(data: Uint8ClampedArray, size: number, mask: number) {
  const rim = Math.max(1, Math.round(size / 16));
  const inner = (at: number) => at >= rim && at < size - rim;
  const counts = new Map<number, number>();
  let most = 0;
  let plain = 0;
  let total = 0;
  const keyAt = (at: number) => (data[at + 3] < 30 ? 0 : data[at] * 0x1000000 + data[at + 1] * 0x10000 + data[at + 2] * 0x100 + data[at + 3]);
  for (let y = rim; y < size - rim; y++)
    for (let x = rim; x < size - rim; x++) {
      const key = keyAt((y * size + x) * 4);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      total++;
      if (count > most) [most, plain] = [count, key];
    }
  if (most < total * PLAIN) return data;
  const paint = [Math.floor(plain / 0x1000000) & 255, (plain >>> 16) & 255, (plain >>> 8) & 255, plain & 255];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const keep = (!inner(y) && !(mask & (y < rim ? 2 : 1))) || (!inner(x) && !(mask & (x < rim ? 4 : 8)));
      if (!keep) data.set(paint, (y * size + x) * 4);
    }
  return data;
}
