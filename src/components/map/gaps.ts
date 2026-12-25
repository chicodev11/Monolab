export type Gap = [number, number, number];

export function gapsInside(gaps: readonly Gap[], tx: number, tz: number, tile: number) {
  const side = tile / 16;
  return gaps.filter(([x, z]) => Math.floor(x / side) === tx && Math.floor(z / side) === tz);
}

export function tilesOf(spots: readonly [number, number][], tile: number) {
  const side = tile / 16;
  return [...new Set(spots.map(([x, z]) => `${Math.floor(x / side)},${Math.floor(z / side)}`))];
}

export function closestGaps(gaps: readonly Gap[], x: number, z: number, most: number) {
  const far = (one: Gap) => Math.max(Math.abs(one[0] * 16 + 8 - x), Math.abs(one[1] * 16 + 8 - z));
  return [...gaps].sort((a, b) => far(a) - far(b)).slice(0, most);
}
