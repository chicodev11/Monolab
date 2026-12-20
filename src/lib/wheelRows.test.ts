import { describe, expect, it } from "vitest";
import { clampLeft, glideStep, thumbOf } from "./wheelRows";

describe("wheelRows", () => {
  it("keeps the place inside the row", () => {
    expect(clampLeft(-20, 300, 500)).toBe(0);
    expect(clampLeft(900, 300, 500)).toBe(200);
    expect(clampLeft(80, 300, 500)).toBe(80);
  });
  it("glides toward the goal and lands on it", () => {
    let at = 0;
    const seen: number[] = [];
    for (let i = 0; i < 60 && at !== 100; i += 1) seen.push((at = glideStep(at, 100, 16)));
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[0]).toBeLessThan(50);
    expect(at).toBe(100);
  });
  it("puts the thumb at both ends", () => {
    const start = thumbOf(300, 600, 0);
    const end = thumbOf(300, 600, 300);
    expect(start.x).toBe(16);
    expect(end.x + end.width).toBeCloseTo(284);
  });
});
