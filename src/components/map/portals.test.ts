import { describe, expect, it } from "vitest";
import { acrossFrom, nearestPortal, portalWay } from "./portals";

describe("portals", () => {
  it("divides by eight into the Nether and back", () => {
    expect(acrossFrom("minecraft:overworld", -9, 800)).toMatchObject({ realm: "nether", x: -2, z: 100 });
    expect(acrossFrom("minecraft:the_nether", -2, 100)).toMatchObject({ realm: "overworld", x: -16, z: 800 });
    expect(acrossFrom("aether:the_aether", 1, 1)).toBeNull();
  });

  it("follows only blocks that lead somewhere", () => {
    expect(portalWay("minecraft:nether_portal[axis=x]", "minecraft:overworld", 80, 80)?.realm).toBe("nether");
    expect(portalWay("minecraft:end_portal", "minecraft:overworld", 80, 80)).toMatchObject({ realm: "end", x: 100, z: 0 });
    expect(portalWay("minecraft:end_portal", "minecraft:the_end", 0, 0)?.realm).toBe("overworld");
    expect(portalWay("minecraft:obsidian", "minecraft:overworld", 80, 80)).toBeNull();
  });

  it("lands at the closest portal, at its foot", () => {
    expect(nearestPortal([[9, 40, 9, 0], [2, 52, 1, 0], [2, 50, 1, 0]], 0, 0)).toEqual([2, 50, 1, 0]);
    expect(nearestPortal([], 0, 0)).toBeNull();
  });
});
