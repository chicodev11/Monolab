import { expect, test } from "vitest";
import { chunksOf, closestGaps, gapsInside, tilesOf, type Gap, missedBlocks, spreadGaps } from "./gaps";

test("a tile only waits for its own chunks, not the ones on its edge", () => {
  const gaps: Gap[] = [[-1, 0, 0], [0, 0, 0], [7, 7, 5], [8, 0, 0]];
  expect(gapsInside(gaps, 0, 0, 128)).toEqual([[0, 0, 0], [7, 7, 5]]);
  expect(gapsInside(gaps, -1, 0, 128)).toEqual([[-1, 0, 0]]);
});

test("filled chunks name each tile once", () => {
  expect(tilesOf([[0, 0], [7, 7], [-1, 3]], 128)).toEqual(["0,0", "-1,0"]);
});

test("a filled chunk also redraws the chunks that touch it", () => {
  const gaps: Record<string, Gap[]> = { "0,0": [[0, 0, 0], [1, 0, 0]], "1,0": [[1, 0, 0]], "2,0": [[3, 0, 0]] };
  expect(spreadGaps([[1, 0]], (key) => gaps[key])).toEqual(["0,0", "1,0"]);
});

test("the nearest chunks are asked for first", () => {
  expect(closestGaps([[10, 0, 0], [1, 0, 0], [0, 0, 0]], 0, 0, 2)).toEqual([[0, 0, 0], [1, 0, 0]]);
});

test("lists every chunk of a tile", () => {
  const all = chunksOf(-1, 0, 128);
  expect(all).toHaveLength(64);
  expect(all[0]).toEqual([-8, 0]);
  expect(all[63]).toEqual([-1, 7]);
});

test("notices when block changes were skipped", () => {
  const of = (...all: number[]) => all.map((seq) => ({ seq }));
  expect(missedBlocks(of(4, 5, 6), 4)).toBe(false);
  expect(missedBlocks(of(1, 2, 3), 0)).toBe(false);
  expect(missedBlocks(of(8, 9), 4)).toBe(true);
  expect(missedBlocks(of(5, 6, 9), 4)).toBe(true);
  expect(missedBlocks(of(8, 9), -1)).toBe(false);
  expect(missedBlocks([], 4)).toBe(false);
});
