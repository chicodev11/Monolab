import { describe, expect, it } from "vitest";
import type { BlockLook } from "../../lib/bindings";
import { buildTile, kindFlags, type TileInput } from "./tileBuild";

const cube: BlockLook = {
  boxes: [{ from: [0, 0, 0], to: [16, 16, 16], spin: null, faces: [0, 1, 2, 3, 4, 5].map((dir) => ({ dir, texture: "block/stone", tint: 0xffffff, uv: [0, 0, 16, 16], turn: 0, biome: 0 })) }],
  quads: [],
  clear: 0,
  cross: "",
  crossTint: 0xffffff,
  crossBiome: 0,
  full: true,
  hidden: false,
};

function input(names: string[], looks: (BlockLook | null)[]): TileInput {
  return { width: 3, height: 3, depth: 3, names, colors: names.map(() => 0xffffff), tints: [], biomes: "", looks, layers: { "block/stone": 1 } };
}

const at = (x: number, y: number, z: number) => (y * 3 + z) * 3 + x;

function faceLit(part: NonNullable<ReturnType<typeof buildTile>["solid"]>, normal: number[], y: number) {
  for (let quad = 0; quad < part.lit.length / 16; quad++) {
    const same = normal.every((one, axis) => part.normal[quad * 12 + axis] === one);
    if (same && part.position[quad * 12 + 1] === y) return [0, 1, 2, 3].map((corner) => [...part.lit.slice(quad * 16 + corner * 4, quad * 16 + corner * 4 + 3)]);
  }
  return null;
}

describe("buildTile", () => {
  it("lights the top fully and the sides like the game", () => {
    const cells = new Uint16Array(27);
    cells[at(1, 0, 1)] = 1;
    const solid = buildTile(input(["minecraft:air", "minecraft:stone"], [null, cube]), cells).solid!;
    expect(faceLit(solid, [0, 1, 0], 1)).toEqual([0, 1, 2, 3].map(() => [255, 255, 0]));
    expect(faceLit(solid, [1, 0, 0], 1)![0][0]).toBe(153);
    expect(faceLit(solid, [0, 0, 1], 1)![0][0]).toBe(204);
  });

  it("darkens the corner beside a wall", () => {
    const cells = new Uint16Array(27);
    cells[at(1, 0, 1)] = 1;
    cells[at(0, 1, 1)] = 1;
    const solid = buildTile(input(["minecraft:air", "minecraft:stone"], [null, cube]), cells).solid!;
    const top = faceLit(solid, [0, 1, 0], 1)!;
    expect(top[0][0]).toBeLessThan(top[1][0]);
  });

  it("reads sky and block light from the cell in front", () => {
    const cells = new Uint16Array(27);
    cells[at(1, 0, 1)] = 1;
    const solid = buildTile(input(["minecraft:air", "minecraft:stone"], [null, cube]), cells, new Uint8Array(27).fill(0x3e)).solid!;
    expect(faceLit(solid, [0, 1, 0], 1)![0].slice(1)).toEqual([51, 238]);
  });

  it("draws model quads", () => {
    const look: BlockLook = { ...cube, boxes: [], full: false, quads: [{ texture: "block/stone", tint: 0xffffff, biome: 0, points: [0, 16, 8, 16, 16, 8, 0, 0, 8, 16, 0, 8], uvs: [0, 0, 1, 0, 0, 1, 1, 1] }] };
    const cells = new Uint16Array(27);
    cells[at(1, 1, 1)] = 1;
    const solid = buildTile(input(["minecraft:air", "create:shaft"], [null, look]), cells).solid!;
    expect(solid.index.length).toBe(6);
    expect([...solid.normal.slice(0, 3)]).toEqual([0, 0, 1]);
  });
});

describe("kindFlags", () => {
  it("does not take ice out of other words", () => {
    expect(kindFlags("mod:rice_block").clear).toBe(false);
    expect(kindFlags("mod:copper_device").thin).toBe(false);
    expect(kindFlags("minecraft:ice").thin).toBe(true);
    expect(kindFlags("minecraft:red_stained_glass").clear).toBe(true);
    expect(kindFlags("minecraft:water[level=0]").water).toBe(true);
  });
});
