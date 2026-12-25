import { describe, expect, it } from "vitest";
import type { BlockLook } from "../../lib/bindings";
import { nearTiles, putCell, sliceRange, slicesFor, slicesTouched, taller } from "./deepSlices";
import { buildTile, type TileInput } from "./tileBuild";

const stone: BlockLook = {
  boxes: [{ from: [0, 0, 0], to: [16, 16, 16], spin: null, faces: [0, 1, 2, 3, 4, 5].map((dir) => ({ join: null, dir, texture: "s", tint: 0xffffff, uv: [0, 0, 16, 16], turn: 0, biome: 0 })) }],
  quads: [],
  clear: 0,
  cross: "",
  crossTint: 0,
  crossBiome: 0,
  full: true,
  hidden: false,
};
const HIGH = 64;
const input: TileInput = { width: 4, height: HIGH, depth: 4, names: ["minecraft:air", "minecraft:stone"], colors: [0, 0xffffff], tints: [], biomes: "", looks: [null, stone], layers: { s: 1 } };
const cell = (x: number, y: number, z: number) => (y * 4 + z) * 4 + x;

function rock() {
  const cells = new Uint16Array(4 * 4 * HIGH).fill(1);
  for (let y = 20; y < 24; y++) cells[cell(1, y, 1)] = 0;
  return { cells, light: new Uint8Array(cells.length) };
}

describe("room above a tile", () => {
  it("keeps what is there and adds lit air", () => {
    const { cells, light } = rock();
    const more = taller({ width: 4, height: HIGH, depth: 4 }, cells, light, HIGH + 8);
    expect(more.cells.length).toBe(4 * 4 * (HIGH + 8));
    expect(more.cells.slice(0, cells.length)).toEqual(cells);
    expect(more.cells[cell(0, HIGH, 0)]).toBe(0);
    expect(more.light?.[cell(0, HIGH, 0)]).toBe(0xf0);
    expect(taller({ width: 4, height: HIGH, depth: 4 }, cells, null, HIGH + 8).light).toBeNull();
  });
});

describe("slices", () => {
  it("covers what can be seen below the cut", () => {
    expect(slicesFor(0, -64, 200)).toEqual([0, 1, 2, 3]);
    expect(slicesFor(37, -64, 200)).toEqual([2, 3, 4, 5, 6]);
    expect(slicesFor(400, -64, 100)).toEqual([2, 3, 4, 5, 6]);
    expect(slicesFor(-64, -64, 200)).toEqual([]);
    expect(slicesFor(37, -64, 200, -60)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(slicesFor(37, -64, 200, 90)).toEqual([2, 3, 4, 5, 6]);
    expect(sliceRange(6, 100)).toEqual({ from: 96, to: 100 });
  });

  it("only asks for one more slice when the slider moves a step", () => {
    const now = new Set(slicesFor(16, -64, 384));
    expect(slicesFor(17, -64, 384).filter((one) => !now.has(one))).toEqual([5]);
    expect(slicesFor(15, -64, 384).filter((one) => !now.has(one))).toEqual([0]);
  });

  it("rebuilds the neighbours of an edited layer", () => {
    expect(slicesTouched(15, 100)).toEqual([0, 1]);
    expect(slicesTouched(20, 100)).toEqual([1]);
    expect(slicesTouched(0, 100)).toEqual([0]);
    expect(slicesTouched(99, 100)).toEqual([6]);
  });

  it("picks the nine tiles around a spot, nearest first", () => {
    const found = nearTiles(-10, 70, 128);
    expect(found).toHaveLength(9);
    expect(found[0].key).toBe("-1,0");
    expect(found.map((one) => one.key)).toContain("-2,-1");
  });

  it("puts slices together to the whole mesh", () => {
    const { cells, light } = rock();
    const count = (from: number, to: number) => buildTile(input, cells, light, { from, to }).solid?.index.length ?? 0;
    const whole = buildTile(input, cells, light).solid!.index.length;
    expect([0, 1, 2, 3].reduce((sum, at) => sum + count(at * 16, at * 16 + 16), 0)).toBe(whole);
    expect(count(16, 32)).toBe((4 * 4 * 16 + 4 * 4 + 2) * 6);
  });

  it("closes the cut with lit tops and leaves caves open", () => {
    const { cells, light } = rock();
    const cap = buildTile(input, cells, light, { from: 21, to: 22, cap: true }).solid!;
    expect(cap.index.length).toBe(15 * 6);
    expect(new Set(cap.position.filter((_, at) => at % 3 === 1))).toEqual(new Set([22]));
    for (let at = 0; at < cap.lit.length; at += 4) expect([...cap.lit.slice(at, at + 3)]).toEqual([255, 255, 0]);
  });

  it("lights a dug cell from its neighbours", () => {
    const { cells, light } = rock();
    light[cell(1, 22, 1)] = 0x07;
    putCell(input, cells, light, cell(2, 22, 1), 0);
    expect(cells[cell(2, 22, 1)]).toBe(0);
    expect(light[cell(2, 22, 1)]).toBe(0x06);
    light[cell(1, HIGH - 1, 1)] = 0;
    putCell(input, cells, light, cell(1, HIGH - 1, 1), 0);
    expect(light[cell(1, HIGH - 1, 1)]).toBe(0xf0);
  });
});
