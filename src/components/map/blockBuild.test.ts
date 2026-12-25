import { describe, expect, it } from "vitest";
import { FIRST_BUILD, MOST_BLOCKS, MOST_EDITS, areaOf, blocksIn, castCells, drawingOf, editsIn, fullName, gives, passes, portionOf, type Cell } from "./blockBuild";

describe("picking a block", () => {
  const floor = (_x: number, y: number) => y === 63;

  it("finds the block and the side that was hit", () => {
    expect(castCells([0.5, 70, 0.5], [0, -1, 0], 50, floor)).toEqual({ cell: [0, 63, 0], face: [0, 1, 0] });
    const wall = castCells([0.5, 64.5, -5.5], [1, 0, 0], 50, (x) => x === 4);
    expect(wall).toEqual({ cell: [4, 64, -6], face: [-1, 0, 0] });
  });

  it("walks every cell of a slanted ray and stops at the far end", () => {
    const hit = castCells([0.5, 70.5, 0.5], [0.6, -0.8, 0], 50, floor);
    expect(hit?.cell[1]).toBe(63);
    expect(hit?.face).toEqual([0, 1, 0]);
    expect(castCells([0.5, 70, 0.5], [0, 1, 0], 50, floor)).toBeNull();
  });

  it("knows what a click goes through and what it replaces", () => {
    expect(passes("minecraft:water[level=0]")).toBe(true);
    expect(passes("minecraft:stone")).toBe(false);
    expect(gives("minecraft:short_grass")).toBe(true);
    expect(gives("minecraft:grass_block[snowy=false]")).toBe(false);
  });
});

describe("area changes", () => {
  const from: Cell = [5, 70, -2];
  const to: Cell = [3, 64, 4];

  it("makes one change from two corners", () => {
    expect(areaOf(from, to)).toEqual([3, 64, -2, 5, 70, 4]);
    const build = { ...FIRST_BUILD, mode: "area" as const, from, to };
    expect(editsIn(build)).toEqual([{ area: [3, 64, -2, 5, 70, 4], block: "minecraft:stone", only: "" }]);
    expect(editsIn({ ...build, act: "clear" })[0].block).toBe("minecraft:air");
    expect(editsIn({ ...build, act: "replace" })).toEqual([]);
    expect(editsIn({ ...build, act: "replace", only: "create:shaft" })[0].only).toBe("create:shaft");
    expect(editsIn({ ...build, to: null })).toEqual([]);
    expect(blocksIn([{ area: areaOf(from, to), block: "", only: "" }])).toBe(3 * 7 * 7);
  });

  it("sends big changes in parts the add-on takes", () => {
    const one = { area: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number], block: "stone", only: "" };
    const big = { ...one, area: [0, 0, 0, MOST_BLOCKS / 2, 0, 0] as [number, number, number, number, number, number] };
    expect(portionOf([])).toBe(0);
    expect(portionOf([one, one])).toBe(2);
    expect(portionOf(Array.from({ length: MOST_EDITS + 5 }, () => one))).toBe(MOST_EDITS);
    expect(portionOf([big, big, one])).toBe(1);
  });

  it("draws small changes with an empty rim and lets later ones win", () => {
    const drawing = drawingOf([
      { area: [0, 0, 0, 1, 0, 0], block: "stone", only: "" },
      { area: [1, 0, 0, 1, 0, 0], block: "minecraft:air", only: "" },
    ]);
    expect(drawing).toMatchObject({ x: -1, y: -1, z: -1, width: 4, height: 3, depth: 3, names: ["minecraft:air", "minecraft:stone"] });
    expect(drawing?.cells.reduce((sum, one) => sum + one, 0)).toBe(1);
    expect(drawingOf([{ area: [0, 0, 0, 99, 0, 0], block: "stone", only: "" }])).toBeNull();
    expect(fullName(" Oak_Log[axis=x] ")).toBe("minecraft:oak_log[axis=x]");
  });
});
