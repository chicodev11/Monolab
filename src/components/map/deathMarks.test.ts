import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { DeathMarks, visibleDeaths } from "./deathMarks";

const mark = (key: string, y: number) => ({ key, name: key, uuid: key, dimension: "minecraft:overworld", x: 110, y, z: 60, at: 1, before: 0, text: "", icon: "" });

describe("DeathMarks", () => {
  it("shows what is under the cut and builds only on a change", () => {
    const marks = new DeathMarks({ x: 100, z: 50 }, document.createElement("div"), new THREE.PerspectiveCamera(), vi.fn());
    expect(marks.update(null)).toBe(false);
    marks.set([mark("a", 70), mark("b", 10)]);
    expect(marks.update(null)).toBe(true);
    expect(marks.update(null)).toBe(false);
    expect(marks.group.children.map((one) => one.position.toArray())).toEqual([[10, 71, 10], [10, 11, 10]]);
    expect(marks.update(40)).toBe(true);
    expect(marks.group.children).toHaveLength(1);
    marks.set([]);
    marks.update(null);
    expect(marks.group.children).toHaveLength(0);
    marks.dispose();
  });
  it("keeps every mark on the surface view", () => {
    expect(visibleDeaths([{ y: 5 }, { y: 300 }], null)).toHaveLength(2);
    expect(visibleDeaths([{ y: 5 }, { y: 300 }], 300)).toEqual([{ y: 5 }]);
  });
});
