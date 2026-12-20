import { expect, it } from "vitest";
import { memoryMarks, snapMemory } from "./memoryMarks";

const gb = (list: number[]) => list.map((one) => one / 1024);

it("puts marks where there is room", () => {
  expect(gb(memoryMarks(16384))).toEqual([2, 4, 8, 12]);
  expect(gb(memoryMarks(128 * 1024))).toEqual([8, 16, 24, 32, 48, 64, 96]);
});

it("snaps only close to a mark", () => {
  expect(snapMemory(65024, 128 * 1024)).toBe(65536);
  expect(snapMemory(60000, 128 * 1024)).toBe(60000);
  expect(snapMemory(7680, 16384)).toBe(7680);
});
