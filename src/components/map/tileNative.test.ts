import { expect, test } from "vitest";
import { ShapeBook } from "./quadShapes";
import { openPiece, seesSide } from "./tileNative";

test("a piece from the engine opens with its quads and blocks", () => {
  const quads = new Uint32Array([1, 2, 3, 4, 5, 6]);
  const head = { box: { width: 2, height: 1, depth: 2 }, ground: 1, parts: [{ quads: 1, sides: [{ way: 0, quads: 1, edge: 0 }], bounds: [0, 0, 0, 1, 1, 1], at: 0 }, null], wide: false, cells: 24, light: 28, lit: true };
  let text = JSON.stringify(head);
  while (text.length % 4) text += " ";
  const bytes = new Uint8Array(8 + text.length + 32);
  new DataView(bytes.buffer).setUint32(4, text.length, true);
  bytes.set(new TextEncoder().encode(text), 8);
  const body = 8 + text.length;
  bytes.set(new Uint8Array(quads.buffer), body);
  bytes.set([0, 1, 0, 1], body + 24);
  bytes.set([240, 0, 0, 240], body + 28);
  const piece = openPiece(bytes.buffer, 4);
  expect([...(piece.parts[0]?.list ?? [])]).toEqual([1, 2, 3, 4, 5, 6]);
  expect(piece.parts[1]).toBeNull();
  expect([...piece.cells]).toEqual([0, 1, 0, 1]);
  expect([...(piece.light ?? [])]).toEqual([240, 0, 0, 240]);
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
