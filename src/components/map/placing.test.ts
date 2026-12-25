import { describe, expect, it } from "vitest";
import type { BlockProp } from "../../lib/bindings";
import { nextTurn, onWall, piecesAt, plainBlock, shapeAreas, turned, withProp } from "./placing";
import type { Cell } from "./blockBuild";

const level = ["north", "east", "south", "west"];
const option = (name: string, ...values: string[]): BlockProp => ({ name, values });
const UP: Cell = [0, 1, 0];
const NORTH: Cell = [0, 0, -1];
const cellsOf = (from: Cell, to: Cell, shape: Parameters<typeof shapeAreas>[2]) => {
  const found = new Set<string>();
  let total = 0;
  for (const [x0, y0, z0, x1, y1, z1] of shapeAreas(from, to, shape))
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          found.add([x, y, z].join());
          total++;
        }
  expect(found.size).toBe(total);
  return found;
};

describe("turning a placed block", () => {
  it("faces the way the game would", () => {
    const stairs = [option("facing", ...level), option("half", "bottom", "top"), option("shape", "straight")];
    expect(turned("oak_stairs", stairs, UP, [0, -0.5, -1])).toBe("minecraft:oak_stairs[facing=north,half=bottom]");
    expect(turned("oak_stairs", stairs, [0, -1, 0], [1, 0.5, 0])).toBe("minecraft:oak_stairs[facing=east,half=top]");
    expect(turned("oak_stairs", stairs, NORTH, [0, 0, 1], 0.8)).toContain("half=top");
    expect(turned("furnace", [option("facing", ...level)], UP, [0, -0.5, -1])).toBe("minecraft:furnace[facing=south]");
    expect(turned("oak_log", [option("axis", "x", "y", "z")], NORTH, [0, 0, 1])).toBe("minecraft:oak_log[axis=z]");
    expect(turned("piston", [option("facing", ...level, "up", "down")], UP, [0, -1, 0.1])).toBe("minecraft:piston[facing=up]");
  });

  it("keeps what was picked by hand", () => {
    expect(turned("oak_stairs[facing=west]", [option("facing", ...level)], UP, [0, 0, -1])).toBe("minecraft:oak_stairs[facing=west]");
    expect(withProp("oak_stairs[facing=west]", "facing", "")).toBe("oak_stairs");
  });

  it("hangs torches and signs on walls", () => {
    expect(onWall("torch", NORTH)).toBe("minecraft:wall_torch");
    expect(onWall("redstone_torch", NORTH)).toBe("minecraft:redstone_wall_torch");
    expect(onWall("oak_sign", NORTH)).toBe("minecraft:oak_wall_sign");
    expect(onWall("oak_hanging_sign", NORTH)).toBe("oak_hanging_sign");
    expect(onWall("torch", UP)).toBe("torch");
    expect(turned("minecraft:wall_torch", [option("facing", ...level)], NORTH, [0, 0, 1])).toBe("minecraft:wall_torch[facing=north]");
  });

  it("names the block that was picked up", () => {
    expect(plainBlock("minecraft:wall_torch[facing=north]")).toBe("torch");
    expect(plainBlock("minecraft:redstone_wall_torch[lit=true]")).toBe("redstone_torch");
    expect(plainBlock("minecraft:oak_wall_sign")).toBe("oak_sign");
    expect(plainBlock("minecraft:brick_wall[up=true]")).toBe("brick_wall");
    expect(plainBlock("create:shaft[axis=x]")).toBe("create:shaft");
  });

  it("goes round every side and back to automatic", () => {
    const props = [option("facing", ...level)];
    let block = "furnace";
    const seen = Array.from({ length: 5 }, () => (block = nextTurn(block, props)));
    expect(seen).toEqual([...level.map((side) => `furnace[facing=${side}]`), "furnace"]);
    expect(nextTurn("stone", [])).toBe("stone");
  });

  it("places both halves of doors and beds", () => {
    expect(piecesAt("minecraft:oak_door[facing=east]", [option("half", "lower", "upper")], [1, 2, 3]).map((one) => [one.area[1], one.block])).toEqual([
      [2, "minecraft:oak_door[facing=east,half=lower]"],
      [3, "minecraft:oak_door[facing=east,half=upper]"],
    ]);
    expect(piecesAt("minecraft:red_bed[facing=east]", [], [1, 2, 3]).map((one) => [one.area[0], one.block])).toEqual([
      [1, "minecraft:red_bed[facing=east,part=foot]"],
      [2, "minecraft:red_bed[facing=east,part=head]"],
    ]);
  });
});

describe("shapes", () => {
  it("leaves the inside out", () => {
    expect(cellsOf([0, 0, 0], [4, 4, 4], "box").size).toBe(125);
    expect(cellsOf([0, 0, 0], [4, 4, 4], "hollow").size).toBe(125 - 27);
    expect(cellsOf([0, 0, 0], [4, 4, 4], "walls").size).toBe(125 - 45);
    expect(cellsOf([0, 0, 0], [1, 4, 4], "walls").size).toBe(50);
  });

  it("rounds cylinders and spheres evenly", () => {
    const ball = cellsOf([0, 0, 0], [8, 8, 8], "sphere");
    for (const spot of ball) expect(ball.has(spot.split(",").map((one) => 8 - Number(one)).join())).toBe(true);
    expect(ball.has("4,4,0")).toBe(true);
    expect(ball.has("0,0,0")).toBe(false);
    expect(cellsOf([0, 0, 0], [4, 2, 4], "cylinder").size).toBe(21 * 3);
  });

  it("joins two corners with a line", () => {
    expect([...cellsOf([0, 0, 0], [3, 3, 0], "line")]).toEqual(["0,0,0", "1,1,0", "2,2,0", "3,3,0"]);
  });
});
