import { describe, expect, it } from "vitest";
import type { BlockChange } from "../../lib/bindings";
import { aroundChanges } from "./blockArea";

const at = (x: number, y: number, z: number) => ({ x, y, z }) as BlockChange;
const area = { world: "minecraft:overworld", x0: 0, y0: -64, z0: 0, x1: 191, y1: 319, z1: 191 };

describe("aroundChanges", () => {
  it("frames the changes with some room", () => {
    expect(aroundChanges(area, [at(100, 70, 90), at(110, 80, 95)])).toEqual({ world: area.world, x0: 80, y0: 54, z0: 70, x1: 130, y1: 96, z1: 115 });
  });
  it("stays inside the area and keeps it when nothing changed", () => {
    expect(aroundChanges(area, [at(1, 318, 190)])).toEqual({ world: area.world, x0: 0, y0: 302, z0: 170, x1: 21, y1: 319, z1: 191 });
    expect(aroundChanges(area, [])).toEqual(area);
  });
});
