import { expect, test } from "vitest";
import { heightOf } from "./heightOf";

test("the top of the range is the surface and the bottom holds", () => {
  expect(heightOf(12, -63, 80)).toBe(12);
  expect(heightOf(80, -63, 80)).toBeNull();
  expect(heightOf(500, -63, 80)).toBeNull();
  expect(heightOf(-900, -63, 80)).toBe(-63);
});
