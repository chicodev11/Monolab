import { describe, expect, it } from "vitest";
import { cellsOf, matches, planOf, ticksOf } from "./shotPlan";

const box = { x: -1, y: 0, z: -1, width: 4, height: 1, depth: 4, names: ["minecraft:air", "minecraft:stone", "minecraft:glass"] };

describe("shot plan", () => {
  it("mirrors the axes the way each side is seen", () => {
    const area: [number, number, number, number, number, number] = [10, 60, 20, 14, 63, 29];
    expect(planOf("north", area).across).toEqual({ name: "x", from: 10, count: 5, back: true });
    expect(planOf("south", area).across?.back).toBe(false);
    expect(planOf("east", area).across).toEqual({ name: "z", from: 20, count: 10, back: true });
    expect(planOf("west", area).across?.back).toBe(false);
    expect(planOf("top", area).down).toEqual({ name: "z", from: 20, count: 10, back: false });
  });
  it("labels the middle of whole blocks", () => {
    expect(ticksOf({ name: "x", from: -2, count: 5, back: false }, 20, 40)).toEqual([{ value: -2, at: 10 }, { value: 0, at: 50 }, { value: 2, at: 90 }]);
    expect(ticksOf({ name: "y", from: 60, count: 2, back: true }, 40, 40)).toEqual([{ value: 60, at: 60 }, { value: 61, at: 20 }]);
    expect(ticksOf({ name: "x", from: 3, count: 1, back: false }, 10, 40)).toEqual([{ value: 3, at: 5 }]);
  });
  it("keeps only the asked area and lays the changes over it", () => {
    const cells = new Uint16Array(16).fill(1);
    const { cells: out, height, filled } = cellsOf(box, cells, [0, 0, 0, 1, 1, 1], [
      { area: [0, 1, 0, 0, 1, 0], block: "minecraft:glass", only: "" },
      { area: [0, 0, 0, 9, 0, 0], block: "minecraft:air", only: "minecraft:stone" },
    ]);
    expect([height, filled]).toEqual([2, true]);
    expect([out[0], out[5], out[6], out[9], out[10], out[21]]).toEqual([0, 0, 0, 1, 1, 2]);
  });
  it("matches a block by name and the states given", () => {
    expect(matches("minecraft:oak_stairs[facing=east,half=top]", "minecraft:oak_stairs[facing=east]")).toBe(true);
    expect(matches("minecraft:oak_stairs[facing=west]", "minecraft:oak_stairs[facing=east]")).toBe(false);
    expect(matches("minecraft:stone_bricks", "minecraft:stone")).toBe(false);
  });
});
