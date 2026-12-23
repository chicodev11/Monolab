import { describe, expect, it } from "vitest";
import { fall, makeFlake, snowSeason } from "./snow";

describe("snow", () => {
  it("only falls in winter", () => {
    expect(snowSeason(new Date(2026, 11, 23))).toBe(true);
    expect(snowSeason(new Date(2027, 1, 28))).toBe(true);
    expect(snowSeason(new Date(2027, 6, 1))).toBe(false);
  });
  it("starts again from the top", () => {
    const flake = { ...makeFlake(() => 0.5), y: 0.99, speed: 20 };
    fall(flake, 1, 100);
    expect(flake.y).toBeCloseTo(0.19);
  });
});
