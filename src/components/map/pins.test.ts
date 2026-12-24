import { expect, test } from "vitest";
import type { WatchPlayer } from "../../lib/bindings";
import { pinsAt, type MapPin } from "./pins";

const pin = (label: string, online: boolean): MapPin => ({ key: label, label, online, kind: "player", x: 1, z: 2 });
const spot = (name: string, world: string) => ({ name, world, x: 40.5, y: 64, z: -9.5 }) as WatchPlayer;

test("online players move to where the live feed sees them", () => {
  const got = pinsAt([pin("A", true), pin("B", false)], [spot("A", "minecraft:overworld"), spot("B", "minecraft:overworld")], "overworld");
  expect(got.map((one) => [one.x, one.z])).toEqual([[40.5, -9.5], [1, 2]]);
});

test("a player in another dimension or missing from the feed keeps the saved place", () => {
  const pins = [pin("A", true), pin("C", true)];
  expect(pinsAt(pins, [spot("A", "minecraft:the_nether")], "overworld")).toEqual(pins);
  expect(pinsAt(pins, null, "overworld")).toBe(pins);
});
