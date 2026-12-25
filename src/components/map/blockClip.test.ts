import { describe, expect, it } from "vitest";
import { clipOf, editsOf, kept, placedArea, topOf, turnState, type BlockClip } from "./blockClip";
import { blocksIn, type Cell } from "./blockBuild";

const at = (edits: ReturnType<typeof editsOf>, x: number, y: number, z: number) => edits.find(({ area }) => x >= area[0] && y >= area[1] && z >= area[2] && x <= area[3] && y <= area[4] && z <= area[5])?.block;

describe("turning a block", () => {
  it("turns everything that points somewhere", () => {
    expect(turnState("minecraft:oak_stairs[facing=north,half=bottom,shape=inner_left]", 1)).toBe("minecraft:oak_stairs[facing=east,half=bottom,shape=inner_left]");
    expect(turnState("minecraft:oak_log[axis=x]", 1)).toBe("minecraft:oak_log[axis=z]");
    expect(turnState("minecraft:oak_log[axis=x]", 2)).toBe("minecraft:oak_log[axis=x]");
    expect(turnState("minecraft:oak_fence[east=true,north=false,south=false,west=false]", 1)).toBe("minecraft:oak_fence[east=false,north=false,south=true,west=false]");
    expect(turnState("minecraft:oak_sign[rotation=14]", 1)).toBe("minecraft:oak_sign[rotation=2]");
    expect(turnState("minecraft:crafter[orientation=north_up]", 3)).toBe("minecraft:crafter[orientation=west_up]");
    expect(turnState("minecraft:hopper[facing=down]", 1)).toBe("minecraft:hopper[facing=down]");
    expect(turnState("minecraft:stone", 1)).toBe("minecraft:stone");
  });

  it("turns rails", () => {
    const rail = (shape: string, turn: number) => turnState(`minecraft:rail[shape=${shape}]`, turn);
    expect(rail("north_south", 1)).toBe("minecraft:rail[shape=east_west]");
    expect(rail("east_west", 1)).toBe("minecraft:rail[shape=north_south]");
    expect(rail("south_east", 1)).toBe("minecraft:rail[shape=south_west]");
    expect(rail("south_west", 1)).toBe("minecraft:rail[shape=north_west]");
    expect(rail("ascending_north", 2)).toBe("minecraft:rail[shape=ascending_south]");
  });

  it("keeps copied leaves from withering", () => {
    expect(kept("minecraft:oak_leaves")).toBe("minecraft:oak_leaves[persistent=true]");
    expect(kept("minecraft:oak_leaves[waterlogged=true]")).toBe("minecraft:oak_leaves[persistent=true,waterlogged=true]");
  });
});

describe("pasting", () => {
  const names = ["minecraft:air", "minecraft:stone", "minecraft:furnace[facing=north]"];
  const clip: BlockClip = { server: "a", width: 3, height: 1, depth: 2, names, cells: new Uint16Array([1, 1, 2, 1, 1, 0]), blocks: 5 };
  const spot: Cell = [10, 64, 20];

  it("joins same blocks and leaves gaps alone", () => {
    const edits = editsOf(clip, spot, 0, false);
    expect(edits).toHaveLength(2);
    expect(blocksIn(edits)).toBe(5);
    expect(at(edits, 12, 64, 21)).toBeUndefined();
    expect(blocksIn(editsOf(clip, spot, 0, true))).toBe(6);
  });

  it("moves blocks round with the turn", () => {
    const edits = editsOf(clip, spot, 1, false);
    expect(placedArea(clip, spot, 1)).toEqual([10, 64, 20, 11, 64, 22]);
    expect(at(edits, 11, 64, 22)).toBe("minecraft:furnace[facing=east]");
    expect(at(edits, 10, 64, 22)).toBeUndefined();
    for (const turn of [0, 1, 2, 3]) expect(blocksIn(editsOf(clip, spot, turn, false))).toBe(5);
  });

  it("cuts the picked area out of what was read", () => {
    const box = { x: 0, y: 60, z: 0, width: 2, height: 3, depth: 1, names: ["minecraft:air", "minecraft:dirt", "minecraft:cave_air"] };
    const cells = new Uint16Array([1, 1, 2, 1, 0, 0]);
    expect(topOf(box, cells)).toBe(61);
    expect(clipOf("a", box, cells, [1, 60, 0, 2, 61, 0])).toMatchObject({ width: 2, height: 2, depth: 1, blocks: 2, names: ["minecraft:air", "minecraft:dirt"] });
  });

  it("copies a copycat without what it wears", () => {
    const box = { x: 0, y: 0, z: 0, width: 2, height: 1, depth: 1, names: ["minecraft:air", "create:copycat_panel[facing=up,wears=minecraft:oak_log..axis.y]", "create:copycat[wears=minecraft:stone]"] };
    expect(clipOf("a", box, new Uint16Array([1, 2]), [0, 0, 0, 1, 0, 0]).names).toEqual(["minecraft:air", "create:copycat_panel[facing=up]", "create:copycat"]);
  });

  it("copies a banner without its drawn picture", () => {
    const box = { x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1, names: ["minecraft:air", "minecraft:red_banner[rotation=3,deco=creeper.white]"] };
    expect(clipOf("a", box, new Uint16Array([1]), [0, 0, 0, 0, 0, 0]).names).toEqual(["minecraft:air", "minecraft:red_banner[rotation=3]"]);
  });
});
