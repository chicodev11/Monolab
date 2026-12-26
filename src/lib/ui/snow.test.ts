import { describe, expect, it } from "vitest";
import { blow, fall, makeFlake, pushAt, snowSeason } from "./snow";

describe("snow", () => {
  it("only falls from December 20 to January 1", () => {
    expect(snowSeason(new Date(2026, 11, 19, 23, 59))).toBe(false);
    expect(snowSeason(new Date(2026, 11, 20))).toBe(true);
    expect(snowSeason(new Date(2027, 0, 1, 23, 59))).toBe(true);
    expect(snowSeason(new Date(2027, 0, 2))).toBe(false);
    expect(snowSeason(new Date(2027, 6, 1))).toBe(false);
  });
  it("starts again from the top", () => {
    const flake = { ...makeFlake(() => 0.5), y: 0.99, speed: 20 };
    fall(flake, 1, 100, 100);
    expect(flake.y).toBeCloseTo(0.19);
  });
  it("is blown only near the pointer, then settles", () => {
    const near = makeFlake(() => 0.5);
    const far = makeFlake(() => 0.5);
    for (let at = 0; at < 10; at += 1) blow(near, 20, 2000, 0, 16);
    blow(far, 500, 2000, 0, 16);
    fall(near, 0.1, 1000, 1000);
    fall(far, 0.1, 1000, 1000);
    expect(near.x).toBeGreaterThan(0.51);
    expect(far.x).toBe(0.5);
    expect(pushAt(200)).toBeLessThan(0);
    fall(near, 6, 1000, 1000);
    expect(near.vx).toBeLessThan(1);
  });
});
