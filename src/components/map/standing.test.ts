import { describe, expect, it } from "vitest";
import { rayHit, surfaceAt, zoomStep } from "./standing";

const box = { x: 10, y: 60, z: -5, width: 2, height: 4, depth: 2, names: ["minecraft:air", "minecraft:stone", "minecraft:oak_leaves[distance=1]"] };
const cells = new Uint16Array(16);
cells[0] = 1;
cells[4] = 1;
cells[12] = 2;

describe("standing", () => {
  it("finds the ground below the leaves", () => {
    expect(surfaceAt(box, cells, 10.7, -4.2)).toBe(62);
    expect(surfaceAt(box, cells, 11, -5)).toBeNull();
    expect(surfaceAt(box, cells, 12, -5)).toBeNull();
  });
  it("finds where a view ray meets the ground", () => {
    const hill = (x: number) => (x > 20 ? 80 : 60);
    expect(rayHit({ x: 0, y: 100, z: 0 }, { x: 0, y: -1, z: 0 }, hill, 500)).toBeCloseTo(40, 1);
    expect(rayHit({ x: 0, y: 70, z: 0 }, { x: 1, y: 0, z: 0 }, hill, 500)).toBeCloseTo(20, 1);
    expect(rayHit({ x: 0, y: 100, z: 0 }, { x: 0, y: 1, z: 0 }, hill, 500)).toBeNull();
  });
  it("keeps zooming at a useful pace near the ground and never goes through it", () => {
    expect(zoomStep(0.2, 100)).toBeCloseTo(18.1, 1);
    expect(zoomStep(0.2, 8)).toBeCloseTo(2.54, 1);
    expect(zoomStep(0.2, 3)).toBeCloseTo(0.5);
    expect(zoomStep(0.2, 2)).toBe(0);
    expect(zoomStep(-0.2, 2)).toBeCloseTo(-3.1, 1);
  });
});
