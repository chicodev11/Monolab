import { describe, expect, it } from "vitest";
import { HIGHEST, LOWEST, actorName, areaFor, blockName, filled } from "./rollback";

describe("rollback area", () => {
  const spot = { x: 10, y: 64, z: -5 };

  it("reaches the same way in every direction", () => {
    expect(areaFor({ world: "w", spot }, "8")).toEqual([2, 56, -13, 18, 72, 3]);
  });

  it("covers every height of a map selection", () => {
    expect(areaFor({ world: "w", box: { minX: 0, minZ: 16, maxX: 15, maxZ: 31 } }, "box")).toEqual([0, LOWEST, 16, 15, HIGHEST, 31]);
  });

  it("keeps to the box of a group", () => {
    expect(areaFor({ world: "w", cube: [1, 60, 2, 5, 70, 9] }, "cube")).toEqual([1, 60, 2, 5, 70, 9]);
  });

  it("is the whole dimension otherwise", () => {
    expect(areaFor({ world: "w", spot }, "all")).toBeNull();
    expect(areaFor({ world: "w" }, "box")).toBeNull();
  });
});

describe("names in the block log", () => {
  it("are short", () => {
    expect(blockName("minecraft:oak_stairs[facing=east]")).toBe("oak_stairs");
    expect(blockName("mod:thing")).toBe("mod:thing");
    expect(actorName("#creeper")).toBe("creeper");
  });

  it("tell a filled spot from an emptied one", () => {
    expect(filled({ to: "minecraft:air" })).toBe(false);
    expect(filled({ to: "minecraft:stone" })).toBe(true);
  });
});
