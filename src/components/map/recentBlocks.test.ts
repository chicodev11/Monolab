import { expect, test } from "vitest";
import { RecentBlocks } from "./recentBlocks";

const box = { x: 0, y: 0, z: 0, width: 16, height: 16, depth: 16 };

test("keeps the last change of each block inside the box", () => {
  const recent = new RecentBlocks();
  recent.note({ x: 1, y: 2, z: 3, to: "minecraft:stone", place: true }, 0);
  recent.note({ x: 1, y: 2, z: 3, to: "", place: false }, 10);
  recent.note({ x: 16, y: 2, z: 3, to: "minecraft:dirt", place: true }, 10);
  expect(recent.within(box, 20)).toEqual([
    { x: 1, y: 2, z: 3, to: "", place: false, at: 10 },
  ]);
});

test("forgets changes the world file has caught up with", () => {
  const recent = new RecentBlocks();
  recent.note({ x: 1, y: 2, z: 3, to: "", place: false }, 0);
  expect(recent.within(box, 16 * 60_000)).toEqual([]);
});
