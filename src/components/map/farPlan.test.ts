import { describe, expect, it } from "vitest";
import { coarseMesh, farPlan, MOST_FAR, outdated, REGION, spanOf, stepAt, VOID } from "./farPlan";

function text(step: number, height: (x: number, z: number) => number, color: [number, number, number] = [100, 120, 80]) {
  const side = REGION / step;
  const heights = new Int16Array(side * side);
  const colors = new Uint8Array(side * side * 3);
  for (let at = 0; at < side * side; at++) {
    heights[at] = height(at % side, Math.floor(at / side));
    colors.set(color, at * 3);
  }
  const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, (one) => String.fromCharCode(one)).join(""));
  return [encode(new Uint8Array(heights.buffer)), encode(colors)] as const;
}

describe("farPlan", () => {
  const world = Array.from({ length: 30 * 26 }, (_, at) => [(at % 30) - 15, Math.floor(at / 30) - 13]);

  it("goes from near to far and gets coarser", () => {
    const plan = farPlan(world, 100, 100, Infinity);
    expect(plan).toHaveLength(world.length);
    expect(plan[0]).toMatchObject({ key: "0,0", step: 4, far: 0 });
    for (let at = 1; at < plan.length; at++) {
      expect(plan[at].far).toBeGreaterThanOrEqual(plan[at - 1].far);
      expect(plan[at].step).toBeGreaterThanOrEqual(plan[at - 1].step);
    }
    expect(plan[plan.length - 1].step).toBeGreaterThanOrEqual(32);
  });

  it("leaves out what is out of reach and keeps a limit", () => {
    expect(farPlan(world, 100, 100, 600).every((one) => one.far <= 600)).toBe(true);
    const huge = Array.from({ length: 100 * 100 }, (_, at) => [at % 100, Math.floor(at / 100)]);
    expect(farPlan(huge, 0, 0, Infinity)).toHaveLength(MOST_FAR);
  });

  it("loads coarser tiles when looking from high up", () => {
    expect(farPlan(world, 100, 100, Infinity, 12000)[0].step).toBe(stepAt(6000));
  });

  it("does not reload for a small change", () => {
    expect(outdated(undefined, 8)).toBe(true);
    expect(outdated(16, 8)).toBe(true);
    expect(outdated(8, 16)).toBe(false);
    expect(outdated(4, 16)).toBe(true);
  });

  it("knows the size of the world", () => {
    expect(spanOf(world)).toBe(30 * REGION);
    expect(spanOf([])).toBe(0);
  });

  it("stays inside the memory budget for a large world", () => {
    const bytes = farPlan(world, 0, 0, Infinity).reduce((sum, one) => sum + ((REGION / one.step + 1) ** 2 + (REGION / one.step) * 8) * 15 + (REGION / one.step) ** 2 * 12, 0);
    expect(bytes).toBeLessThan(24 * 1024 * 1024);
  });
});

describe("coarseMesh", () => {
  it("draws flat ground one block above the read height", () => {
    const made = coarseMesh(64, ...text(64, () => 70));
    expect(made.index.length).toBe((8 * 8 + 4 * 8) * 6);
    expect(new Set(made.position.filter((_, at) => at % 3 === 1))).toEqual(new Set([71, 47]));
    expect(Math.max(...made.position.filter((_, at) => at % 3 === 0))).toBe(REGION);
  });

  it("leaves holes where nothing was generated", () => {
    const made = coarseMesh(64, ...text(64, (x) => (x < 4 ? 70 : VOID)));
    expect(made.index.length).toBe((4 * 8 + 4 + 4 + 8) * 6);
    for (const at of made.index) expect(made.position[at * 3]).toBeLessThanOrEqual(256);
    expect(coarseMesh(64, ...text(64, () => VOID)).index.length).toBe(0);
  });

  it("shades slopes", () => {
    const flat = coarseMesh(32, ...text(32, () => 70));
    const slope = coarseMesh(32, ...text(32, (x) => 70 - x * 20));
    const middle = (8 * 17 + 8) * 3;
    expect(slope.color[middle]).toBeLessThan(flat.color[middle]);
  });
});
