import { describe, expect, it } from "vitest";
import type { BlockLook } from "../../lib/bindings";
import { buildTile, decodeCells, decodeLight, dryOf, kindFlags, looksWanted, wideTile, withSea, type TileInput } from "./tileBuild";

const cube: BlockLook = {
  boxes: [{ from: [0, 0, 0], to: [16, 16, 16], spin: null, faces: [0, 1, 2, 3, 4, 5].map((dir) => ({ join: null, dir, texture: "block/stone", tint: 0xffffff, uv: [0, 0, 16, 16], turn: 0, biome: 0 })) }],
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

  it("lights walls at the tile edge from the overlapping cells", () => {
    const cells = new Uint16Array(27);
    for (let y = 0; y < 3; y++) cells[at(1, y, 1)] = 1;
    const solid = buildTile({ ...input(["minecraft:air", "minecraft:stone"], [null, cube]), edge: 1 }, cells, new Uint8Array(27).fill(0xf0)).solid!;
    expect(faceLit(solid, [1, 0, 0], 1)!.every((one) => one[1] === 255)).toBe(true);
  });

  it("never leaves the outermost walls black", () => {
    const cells = new Uint16Array(27);
    for (let y = 0; y < 3; y++) cells[at(2, y, 1)] = 1;
    const solid = buildTile(input(["minecraft:air", "minecraft:stone"], [null, cube]), cells, new Uint8Array(27).fill(0xf0).map((one, spot) => (cells[spot] ? 0 : one))).solid!;
    expect(faceLit(solid, [1, 0, 0], 1)!.every((one) => one[1] === 255)).toBe(true);
  });

  it("blends the colours of neighbouring biomes", () => {
    const cells = new Uint16Array(27);
    cells[at(1, 0, 1)] = 1;
    const tinted: BlockLook = {
      ...cube,
      boxes: [
        {
          ...cube.boxes[0],
          faces: cube.boxes[0].faces.map((face) => ({ ...face, biome: 1 })),
        },
      ],
    };
    const made = (biomes: number[]) =>
      buildTile(
        {
          ...input(["minecraft:air", "minecraft:grass_block"], [null, tinted]),
          tints: [0, 0, 0, 0xff0000, 0, 0],
          biomes: btoa(String.fromCharCode(...biomes)),
        },
        cells,
      ).solid!.color[0];
    expect(made([1, 1, 1, 1, 1, 1, 1, 1, 1])).toBeCloseTo(1);
    expect(made([0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(0);
    const mixed = made([0, 0, 0, 1, 1, 1, 1, 1, 1]);
    expect(mixed).toBeGreaterThan(0.3);
    expect(mixed).toBeLessThan(0.6);
  });

  it("joins the sheets of neighbours", () => {
    const sheets = Array.from({ length: 16 }, (_, mask) => (mask === 8 ? "block/joined" : ""));
    const faces = cube.boxes[0].faces.map((one) => ({ ...one, join: { up: 2, right: 0, open: false, sheets } }));
    const look: BlockLook = { ...cube, boxes: [{ ...cube.boxes[0], faces }] };
    const cells = new Uint16Array(27);
    cells[at(0, 0, 1)] = cells[at(1, 0, 1)] = 1;
    const made = buildTile({ ...input(["minecraft:air", "create:item_vault"], [null, look]), layers: { "block/stone": 1, "block/joined": 2 } }, cells).solid!;
    expect(new Set(made.layer)).toEqual(new Set([1, 2]));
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

  it("gives every casing corner its own picture", () => {
    const corners = [[0, 2, 4], [0, 3, 5], [1, 2, 6], [1, 3, 7]];
    const seen = new Map<number, number>();
    for (let mask = 0; mask < 256; mask++) {
      let plain = mask & 15;
      for (const [first, second, corner] of corners) if (mask & (1 << first) && mask & (1 << second)) plain |= mask & (1 << corner);
      const tile = wideTile(mask);
      expect(seen.get(tile) ?? plain).toBe(plain);
      seen.set(tile, plain);
    }
    expect(seen.size).toBe(47);
    expect([wideTile(0), wideTile(255), wideTile(15), wideTile(1), wideTile(2 | 8)]).toEqual([0, 54, 27, 1, 18]);
  });

  const joinedCube = (open: boolean): BlockLook => {
    const sheets = Array.from({ length: 64 }, (_, tile) => (tile ? `t${tile}` : ""));
    return { ...cube, boxes: [{ ...cube.boxes[0], faces: cube.boxes[0].faces.map((face) => ({ ...face, join: { up: face.dir >> 1 === 1 ? 5 : 2, right: face.dir >> 1 === 1 ? 0 : 4, open, sheets } })) }] };
  };
  const layersOf = (cells: Uint16Array, open: boolean) => {
    const base = input(["minecraft:air", "create:andesite_casing"], [null, joinedCube(open)]);
    const layers = Object.fromEntries(Array.from({ length: 64 }, (_, tile) => [`t${tile}`, 100 + tile]));
    const solid = buildTile({ ...base, layers: { ...base.layers, ...layers } }, cells).solid!;
    const out = new Map<string, number>();
    for (let quad = 0; quad < solid.layer.length / 4; quad++) {
      const spot = [0, 1, 2].map((axis) => Math.min(...[0, 1, 2, 3].map((corner) => solid.position[quad * 12 + corner * 3 + axis])));
      out.set(`${[...solid.normal.slice(quad * 12, quad * 12 + 3)].map((one) => one || 0)}|${spot}`, solid.layer[quad * 4]);
    }
    return out;
  };

  it("joins casings over corners, but not under a covered neighbour", () => {
    const cells = new Uint16Array(27);
    for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) cells[at(x, 0, z)] = 1;
    expect(layersOf(cells, true).get("0,1,0|1,1,1")).toBe(100 + wideTile(255));
    cells[at(1, 1, 0)] = 1;
    expect(layersOf(cells, true).get("0,1,0|1,1,1")).toBe(100 + wideTile(255 & ~1));
    expect(layersOf(cells, false).get("0,1,0|1,1,1")).toBe(100 + wideTile(255));
  });

  it("keeps one look for the wet and the dry block", () => {
    expect(dryOf("minecraft:oak_slab[type=bottom,waterlogged=true]")).toBe("minecraft:oak_slab[type=bottom]");
    expect(dryOf("minecraft:conduit[waterlogged=false]")).toBe("minecraft:conduit");
    expect(looksWanted(["a:b[waterlogged=true]", "a:b"])).toEqual(["a:b", "minecraft:water[level=0]"]);
    expect(looksWanted(["a:b"])).toEqual(["a:b"]);
    expect(withSea(["a:b[waterlogged=true]"], [1]).names.length).toBe(2);
    expect(withSea(["a:b[waterlogged=true]", "minecraft:water[level=3]"], [1, 2]).names.length).toBe(2);
    expect(kindFlags("a:b[waterlogged=true]")).toMatchObject({ wet: true, water: false });
  });

  it("fills a wet slab with water, but not where the slab itself closes the cell", () => {
    const slab: BlockLook = { ...cube, full: false, boxes: [{ ...cube.boxes[0], to: [16, 8, 16] }] };
    const names = ["minecraft:air", "minecraft:oak_slab[type=bottom,waterlogged=true]", "minecraft:oak_slab[type=bottom]", "minecraft:water[level=0]"];
    const cells = new Uint16Array(27);
    cells[at(1, 1, 1)] = 1;
    const wet = buildTile(input(names, [null, slab, slab, cube]), cells);
    expect(wet.clear!.layer.length / 4).toBe(5);
    expect(wet.solid!.layer.length / 4).toBe(6);
    expect(Math.max(...wet.clear!.position.filter((_, spot) => spot % 3 === 1))).toBeCloseTo(1.89, 4);
    cells[at(1, 1, 1)] = 2;
    expect(buildTile(input(names, [null, slab, slab, cube]), cells).clear).toBeNull();
    cells[at(1, 1, 1)] = 1;
    cells[at(0, 1, 1)] = 3;
    const beside = buildTile(input(names, [null, slab, slab, cube]), cells).clear!;
    expect([...beside.position].filter((_, spot) => spot % 3 === 0).every((_, at, all) => !(at % 4 === 0 && all.slice(at, at + 4).every((x) => Math.abs(x - 1) < 0.01)))).toBe(true);
  });
});

describe("packed boxes", () => {
  it("spreads runs back into cells and light", () => {
    const text = (bytes: number[]) => "~" + btoa(String.fromCharCode(...bytes));
    expect([...decodeCells(text([5, 0, 0, 0, 1, 0, 7, 0]))]).toEqual([0, 0, 0, 0, 0, 7]);
    expect([...decodeLight(text([3, 9, 1, 240]))!]).toEqual([9, 9, 9, 240]);
    expect([...decodeCells(btoa(String.fromCharCode(1, 0, 2, 1)))]).toEqual([1, 258]);
  });
});