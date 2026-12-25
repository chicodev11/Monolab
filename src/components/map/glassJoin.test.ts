import { describe, expect, it } from "vitest";
import type { BlockLook } from "../../lib/bindings";
import { joinArt, joinsGlass, paneKey, waysOf } from "./glassJoin";
import { buildTile, type TileInput } from "./tileBuild";

const SIZE = 16;

function sheet(plainPart = true) {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const rim = x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1;
      data.set(rim ? [255, 255, 255, 255] : plainPart ? (x === y ? [200, 200, 200, 255] : [0, 0, 0, 0]) : [x * 10, y * 10, 5, 255], (y * SIZE + x) * 4);
    }
  return data;
}

const alpha = (data: Uint8ClampedArray, x: number, y: number) => data[(y * SIZE + x) * 4 + 3];

const glass: BlockLook = {
  boxes: [{ from: [0, 0, 0], to: [16, 16, 16], spin: null, faces: [0, 1, 2, 3, 4, 5].map((dir) => ({ join: null, dir, texture: "block/glass", tint: 0xffffff, uv: [0, 0, 16, 16], turn: 0, biome: 0 })) }],
  quads: [],
  clear: 1,
  cross: "",
  crossTint: 0xffffff,
  crossBiome: 0,
  full: true,
  hidden: false,
};

function maskOf(cells: Uint16Array, spot: number[], normal: number[], joined: boolean) {
  const layers: Record<string, number> = { "block/glass": 1 };
  if (joined) for (let mask = 1; mask < 16; mask++) layers[paneKey("block/glass", mask)] = 100 + mask;
  const input: TileInput = { width: 3, height: 3, depth: 3, names: ["minecraft:air", "minecraft:glass", "minecraft:red_stained_glass"], colors: [0, 0, 0], tints: [], biomes: "", looks: [null, glass, glass], layers };
  const part = buildTile(input, cells).clear!;
  for (let quad = 0; quad < part.layer.length / 4; quad++) {
    const low = [0, 1, 2].map((axis) => Math.min(...[0, 1, 2, 3].map((corner) => part.position[quad * 12 + corner * 3 + axis])));
    if (normal.every((one, axis) => part.normal[quad * 12 + axis] === one) && low.every((one, axis) => one === spot[axis])) return part.layer[quad * 4];
  }
  return null;
}

describe("connected glass", () => {
  it("wipes only the joined rims", () => {
    const art = joinArt(sheet(), SIZE, 1 | 8);
    expect(alpha(art, 8, 15)).toBe(0);
    expect(alpha(art, 15, 8)).toBe(0);
    expect(alpha(art, 15, 15)).toBe(0);
    expect(alpha(art, 8, 0)).toBe(255);
    expect(alpha(art, 0, 8)).toBe(255);
    expect(alpha(art, 0, 15)).toBe(255);
    expect(alpha(art, 5, 5)).toBe(0);
  });

  it("leaves a patterned glass alone", () => {
    expect(joinArt(sheet(false), SIZE, 15)).toEqual(sheet(false));
  });

  it("knows glass from the edge of a pane", () => {
    expect(joinsGlass("minecraft:glass_pane[east=true]", "block/glass")).toBe(true);
    expect(joinsGlass("minecraft:glass_pane[east=true]", "block/glass_pane_top")).toBe(false);
    expect(joinsGlass("minecraft:stone", "block/stone")).toBe(false);
  });

  it("follows a mirrored picture", () => {
    const points = [1, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0];
    expect(waysOf(points, [0, 1, 1, 1, 0, 0, 1, 0])).toEqual({ up: 2, right: 1 });
    expect(waysOf(points, [1, 1, 0, 1, 1, 0, 0, 0])).toEqual({ up: 2, right: 0 });
  });

  it("joins the same glass on every side and nothing else", () => {
    const at = (x: number, y: number, z: number) => (y * 3 + z) * 3 + x;
    const cells = new Uint16Array(27);
    cells[at(1, 1, 1)] = 1;
    cells[at(2, 1, 1)] = 1;
    cells[at(1, 2, 1)] = 1;
    cells[at(0, 1, 1)] = 2;
    expect(maskOf(cells, [1, 1, 2], [0, 0, 1], true)).toBe(100 + 1 + 8);
    expect(maskOf(cells, [1, 1, 1], [0, 0, -1], true)).toBe(100 + 1 + 4);
    expect(maskOf(cells, [1, 1, 2], [0, 0, 1], false)).toBe(1);
    cells[at(2, 1, 2)] = 1;
    expect(maskOf(cells, [1, 1, 2], [0, 0, 1], true)).toBe(100 + 1);
  });
});
