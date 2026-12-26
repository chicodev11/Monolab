import { expect, test } from "vitest";
import { dialogOffset, sizeJumps } from "./motion";
import { stretch } from "./pillMarks";

test("a dialog starts a sixteenth of the way towards the pointer", () => {
  expect(dialogOffset(500, 400, 1000, 800)).toEqual({ x: 0, y: 0 });
  expect(dialogOffset(820, 80, 1000, 800)).toEqual({ x: 20, y: -20 });
});

test("a dialog only glides when its size really jumps", () => {
  expect(sizeJumps({ width: 640, height: 500 }, { width: 640, height: 503 })).toBe(false);
  expect(sizeJumps({ width: 640, height: 500 }, { width: 640, height: 420 })).toBe(true);
});

test("the leading edge of a tab mark moves first", () => {
  expect(stretch(10, 90)).toEqual(["100ms", "0ms"]);
  expect(stretch(90, 10)).toEqual(["0ms", "100ms"]);
});
