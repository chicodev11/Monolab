import { describe, expect, it } from "vitest";
import { wornOf } from "./armor";

describe("wornOf", () => {
  it("picks a picture for each part a player wears", () => {
    expect(wornOf("minecraft:iron,minecraft:leather~0000ff,minecraft:gold,,")).toEqual([
      { slot: "head", key: "humanoid|minecraft:iron" },
      { slot: "chest", key: "humanoid|minecraft:leather~0000ff" },
      { slot: "legs", key: "humanoid_leggings|minecraft:gold" },
    ]);
    expect(wornOf(",minecraft:elytra,,,")).toEqual([{ slot: "wings", key: "wings|minecraft:elytra" }]);
  });

  it("dresses only mobs that can show it", () => {
    expect(wornOf(",,,,minecraft:diamond", "minecraft:horse")).toEqual([{ slot: "horse", key: "horse_body|minecraft:diamond" }]);
    expect(wornOf("minecraft:iron,,,,", "minecraft:creeper")).toEqual([]);
    expect(wornOf(null)).toEqual([]);
  });
});
