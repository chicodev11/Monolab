import { expect, test } from "vitest";
import { gridPoints } from "./chunkGrid";

test("chunk lines follow the ground and skip land that is not loaded", () => {
  const flat = gridPoints({ grid: true, loaded: [], forced: [] }, 5, 5, () => 64);
  expect(flat.spots.length).toBeGreaterThan(0);
  expect(flat.spots.filter((_, at) => at % 3 === 1).every((y) => y > 64 && y < 64.2)).toBe(true);
  expect(flat.colors.length / 4).toBe(flat.spots.length / 3);
  expect(gridPoints({ grid: true, loaded: [], forced: [] }, 5, 5, () => null).spots).toEqual([]);
});

test("every loaded chunk is outlined, the distant ones with fewer lines", () => {
  const near = gridPoints({ grid: false, loaded: [0, 0], forced: [] }, 5, 5, () => 0);
  const far = gridPoints({ grid: false, loaded: [90, 0], forced: [] }, 5, 5, () => 0);
  expect(near.spots.length).toBeGreaterThan(0);
  expect(far.spots.length).toBeGreaterThan(0);
  expect(far.spots.length).toBeLessThan(near.spots.length);
});
