export type Gap = [number, number, number];

export function gapsInside(gaps: readonly Gap[], tx: number, tz: number, tile: number) {
  const side = tile / 16;
  return gaps.filter(([x, z]) => Math.floor(x / side) === tx && Math.floor(z / side) === tz);
}

export function tilesOf(spots: readonly [number, number][], tile: number) {
  const side = tile / 16;
  return [...new Set(spots.map(([x, z]) => `${Math.floor(x / side)},${Math.floor(z / side)}`))];
}

export function spreadGaps(spots: readonly [number, number][], gapsOf: (key: string) => readonly Gap[] | undefined) {
  const out = new Set<string>();
  for (const [x, z] of spots)
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const key = `${x + dx},${z + dz}`;
        if (gapsOf(key)?.some((one) => one[0] === x && one[1] === z)) out.add(key);
      }
  return [...out];
}

export function closestGaps(gaps: readonly Gap[], x: number, z: number, most: number) {
  const far = (one: Gap) => Math.max(Math.abs(one[0] * 16 + 8 - x), Math.abs(one[1] * 16 + 8 - z));
  return [...gaps].sort((a, b) => far(a) - far(b)).slice(0, most);
}

export function chunksOf(tx: number, tz: number, tile: number) {
  const side = tile / 16;
  return Array.from({ length: side * side }, (_, at): [number, number] => [tx * side + (at % side), tz * side + Math.floor(at / side)]);
}

export function missedBlocks(blocks: readonly { seq: number | null }[], last: number) {
  if (last < 0) return false;
  let before = last;
  for (const { seq } of blocks) {
    if (seq === null || seq <= last) continue;
    if (seq > before + 1) return true;
    before = seq;
  }
  return false;
}
