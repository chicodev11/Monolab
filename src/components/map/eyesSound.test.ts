import { describe, expect, it } from "vitest";
import { heardAt } from "./eyesSound";

describe("first-person sounds", () => {
  const ear = { x: 0, y: 0, z: 0, yaw: 0 };
  it("fades with distance", () => {
    expect(heardAt(ear, [0, 0, 8], 1).gain).toBeCloseTo(0.5);
    expect(heardAt(ear, [0, 0, 20], 1).gain).toBe(0);
    expect(heardAt(ear, [0, 0, 20], 4).gain).toBeGreaterThan(0.6);
    expect(heardAt(ear, null, 0.3)).toEqual({ gain: 0.3, pan: 0 });
  });
  it("puts west on the right when looking south", () => {
    expect(heardAt(ear, [-5, 0, 0], 1).pan).toBeGreaterThan(0.5);
    expect(heardAt(ear, [5, 0, 0], 1).pan).toBeLessThan(-0.5);
    expect(heardAt({ ...ear, yaw: 180 }, [5, 0, 0], 1).pan).toBeGreaterThan(0.5);
  });
});
