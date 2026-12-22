import { describe, expect, it } from "vitest";
import type { SavedThing, WatchPlayer, WatchThing } from "../../lib/bindings";
import { byKind, withoutLive } from "./savedPlan";

const thing = (uuid: string, x: number, more: Partial<SavedThing> = {}): SavedThing => ({ uuid, kind: "minecraft:cow", x, y: 64, z: 0, yaw: 0, size: 1, item: null, name: null, ...more });
const player = (x: number, world = "minecraft:overworld") => ({ name: "A", uuid: "p", world, x, y: 64, z: 0 }) as WatchPlayer;

describe("saved things", () => {
  it("shows everything saved when nothing is live", () => {
    const list = [thing("a", 0), thing("b", 5)];
    expect(withoutLive(list, null, "minecraft:overworld")).toBe(list);
  });

  it("does not draw an entity twice", () => {
    const state = { players: [player(1000)], things: [{ uuid: "a" } as WatchThing, { uuid: "" } as WatchThing] };
    expect(withoutLive([thing("a", 0), thing("b", 0), thing("", 0)], state, "minecraft:overworld").map((one) => one.uuid)).toEqual(["b", ""]);
  });

  it("trusts live data around a player in the same world", () => {
    const list = [thing("a", 40), thing("b", 60), thing("c", 40, { y: 0 })];
    expect(withoutLive(list, { players: [player(0)], things: [] }, "minecraft:overworld").map((one) => one.uuid)).toEqual(["b", "c"]);
    expect(withoutLive(list, { players: [player(0, "minecraft:the_end")], things: [] }, "minecraft:overworld").length).toBe(3);
  });

  it("groups by kind and keeps dropped items together", () => {
    const groups = byKind([thing("a", 0), thing("b", 0), thing("c", 0, { kind: "minecraft:item", item: "minecraft:dirt" })]);
    expect([...groups].map(([key, list]) => [key, list.length])).toEqual([["minecraft:cow", 2], ["item", 1]]);
  });
});
