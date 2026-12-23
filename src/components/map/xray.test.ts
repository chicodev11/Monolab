import { describe, expect, it } from "vitest";
import { XRAY_REACH, XrayView, readPicks, wantedOf, xrayArea } from "./xray";

describe("xray", () => {
  it("starts with diamonds and keeps an emptied list empty", () => {
    expect(readPicks(null)).toEqual(["diamond"]);
    expect(readPicks("")).toEqual([]);
    expect(readPicks("chest,nothing,gold")).toEqual(["gold", "chest"]);
  });

  it("lines colours up with block names", () => {
    const { names, colors } = wantedOf(["diamond", "debris"]);
    expect(names).toEqual(["minecraft:diamond_ore", "minecraft:deepslate_diamond_ore", "minecraft:ancient_debris"]);
    expect(colors[0]).toBe(colors[1]);
    expect(colors[2]).not.toBe(colors[0]);
  });

  it("asks again only after moving far enough", () => {
    expect(xrayArea(1, 1).key).toBe(xrayArea(-10, 12).key);
    expect(xrayArea(1, 1).key).not.toBe(xrayArea(40, 1).key);
    const area = xrayArea(-500, 70);
    expect(area.x1 - area.x0).toBe(XRAY_REACH * 2 - 1);
  });

  it("puts a box on each found block", () => {
    const view = new XrayView({ x: 100, z: -20 });
    view.show([[105, -30, -18, 0]], [0xff0000]);
    expect(view.group.children).toHaveLength(2);
    view.clear();
    expect(view.group.children).toHaveLength(0);
    view.dispose();
  });
});
