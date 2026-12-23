import { describe, expect, it } from "vitest";
import { liftFor, surfaceAt } from "./standing";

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
  it("moves only when the view is buried or far above", () => {
    expect(liftFor(60, 90)).toBe(30);
    expect(liftFor(89, 90)).toBe(0);
    expect(liftFor(100, 90)).toBe(0);
    expect(liftFor(130, 90)).toBe(-40);
    expect(liftFor(60, null)).toBe(0);
  });
});
