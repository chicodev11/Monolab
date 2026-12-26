import { describe, expect, it } from "vitest";
import type { BlockChange } from "../../lib/bindings";
import { groupChanges } from "./blockGroups";

const change = (more: Partial<BlockChange>): BlockChange => ({ at: 1_000_000, player: "bison", uuid: "", world: "minecraft:overworld", x: 0, y: 64, z: 0, action: "break", from: "minecraft:snow", to: "minecraft:air", ...more });

describe("groups in the block log", () => {
  it("joins one player's digging even when others work in between", () => {
    const groups = groupChanges([change({ x: 2, at: 1_002_000 }), change({ player: "tusklin", at: 1_001_500 }), change({ x: 1, from: "minecraft:dirt", at: 1_001_000 }), change({ x: 0 })]);
    expect(groups.map((one) => one.changes.length)).toEqual([3, 1]);
    expect(groups[0].kinds).toEqual([{ name: "snow", count: 2 }, { name: "dirt", count: 1 }]);
    expect(groups[0].box).toEqual([0, 64, 0, 2, 64, 0]);
    expect([groups[0].from, groups[0].to]).toEqual([1_000_000, 1_002_000]);
  });

  it("starts over after a pause, far away, or when blocks are placed instead", () => {
    expect(groupChanges([change({ at: 1_100_000 }), change({})])).toHaveLength(2);
    expect(groupChanges([change({ x: 200 }), change({})])).toHaveLength(2);
    expect(groupChanges([change({ action: "place", from: "minecraft:air", to: "minecraft:snow" }), change({})])).toHaveLength(2);
    expect(groupChanges([change({ world: "minecraft:the_nether" }), change({})])).toHaveLength(2);
  });

  it("gives every group its own key", () => {
    const groups = groupChanges([change({ x: 200 }), change({}), change({ player: "a" }), change({ at: 1 })]);
    expect(new Set(groups.map((one) => one.key)).size).toBe(4);
  });
});
