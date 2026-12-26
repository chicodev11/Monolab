import { expect, test } from "vitest";
import { batches, byHeight, disc, merge } from "./slabs";
import type { PiecePart } from "./tileNative";

const part = (sides: [number, number, number][], x: number): PiecePart => ({
  sides: sides.map(([way, quads, edge]) => ({ way, quads, edge })),
  bounds: [x, 0, 0, x + 16, 10, 16],
  list: Uint32Array.from({ length: sides.reduce((sum, one) => sum + one[1], 0) * 6 }, (_, at) => x * 100 + Math.floor(at / 6)),
});

test("pieces join into one list, kept apart by the side they face", () => {
  const found = merge([part([[0, 1, 0], [1, 2, 5], [2, 1, 3]], 0), part([[1, 1, 21], [2, 1, 19]], 16)]);
  expect(found?.sides).toEqual([{ way: 0, quads: 1, edge: 0 }, { way: 1, quads: 3, edge: 5 }, { way: 2, quads: 2, edge: 19 }]);
  expect([...(found?.list ?? [])].filter((_, at) => at % 6 === 0)).toEqual([0, 1, 2, 1600, 3, 1601]);
  expect(found?.bounds).toEqual([0, 0, 0, 32, 10, 16]);
  expect(merge([])).toBeNull();
});

test("chunks load in a circle, nearest first, in small groups", () => {
  const all = disc(3);
  expect(all[0]).toEqual([0, 0]);
  expect(all).toHaveLength(29);
  expect(all.every(([x, z]) => Math.hypot(x, z) <= 3)).toBe(true);
  const groups = batches([[0, 0], [4, 0], [1, 1], [-1, 0], [5, 3]], 2);
  expect(groups).toEqual([[[0, 0], [1, 1]], [[4, 0], [5, 3]]]);
});

test("see-through quads are drawn from the bottom up across chunks", () => {
  const list = new Uint32Array(24);
  [62, 61, 62, 61].forEach((y, at) => list.set([(y << 16) | at, at], at * 6));
  expect([...byHeight(list)].filter((_, at) => at % 6 === 1)).toEqual([1, 3, 0, 2]);
});
