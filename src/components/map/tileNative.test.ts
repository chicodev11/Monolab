import { expect, test } from "vitest";
import { ShapeBook } from "./quadShapes";
import { openTile, seesSide } from "./tileNative";

test("a tile from the engine opens with its quads and blocks", () => {
  const shapes = new Float32Array(24).fill(0.5);
  const quads = new Uint32Array([1, 2, 3, 4, 5, 6]);
  const head = { box: { width: 2, height: 1, depth: 2 }, textures: ["block/stone"], ground: 1, parts: [{ quads: 1, sides: [], sphere: [0, 0, 0, 1], at: 96 }, null, null], shapes: 0, shaped: 1, wide: false, cells: 120, light: 124 };
  let text = JSON.stringify(head);
  while (text.length % 4) text += " ";
  const bytes = new Uint8Array(4 + text.length + 128);
  new DataView(bytes.buffer).setUint32(0, text.length, true);
  bytes.set(new TextEncoder().encode(text), 4);
  const body = 4 + text.length;
  bytes.set(new Uint8Array(shapes.buffer), body);
  bytes.set(new Uint8Array(quads.buffer), body + 96);
  bytes.set([0, 1, 0, 1], body + 120);
  bytes.set([240, 0, 0, 240], body + 124);
  const tile = openTile(bytes.buffer);
  expect([...(tile.parts[0]?.list ?? [])]).toEqual([1, 2, 3, 4, 5, 6]);
  expect(tile.parts[1]).toBeNull();
  expect([...tile.cells]).toEqual([0, 1, 0, 1]);
  expect([...(tile.light ?? [])]).toEqual([240, 0, 0, 240]);
  expect(tile.shapes).toHaveLength(24);
});

test("the same shape is kept once, and the book grows", () => {
  const book = new ShapeBook();
  const two = new Float32Array(48).fill(1, 24);
  expect([...book.take(two)]).toEqual([0, 1]);
  expect([...book.take(two)]).toEqual([0, 1]);
  const many = Float32Array.from({ length: 24 * 5000 }, (_, at) => (at % 24 ? 0 : 2 + at));
  const found = book.take(many);
  expect(found[4999]).toBe(5001);
  expect(book.texture.value.image.height * 256).toBeGreaterThanOrEqual(5002);
});

test("a side is drawn only from where it can be seen", () => {
  const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const tile = at(100, 0, 0);
  const east = { way: 1, quads: 1, edge: 4 };
  const west = { way: 2, quads: 1, edge: 60 };
  const under = { way: 4, quads: 1, edge: 90 };
  expect([90, 103, 105, 200].map((x) => seesSide(east, at(x, 0, 0), tile))).toEqual([false, false, true, true]);
  expect([90, 159, 161].map((x) => seesSide(west, at(x, 0, 0), tile))).toEqual([true, true, false]);
  expect([seesSide(under, at(0, 80, 0), tile), seesSide(under, at(0, 120, 0), tile)]).toEqual([true, false]);
  expect(seesSide({ way: 0, quads: 1, edge: 0 }, at(0, 0, 0), tile)).toBe(true);
});
