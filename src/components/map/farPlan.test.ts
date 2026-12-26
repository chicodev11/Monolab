import { describe, expect, it } from "vitest";
import { coarseTop, columnsOf, farPlan, MOST_FAR, outdated, REGION, spanOf, stepAt, VOID } from "./farPlan";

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
    expect(plan[0]).toMatchObject({ key: "0,0", step: 2, far: 0 });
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
    const bytes = farPlan(world, 0, 0, Infinity).reduce((sum, one) => sum + (REGION / one.step) ** 2 * 3 * 12, 0);
    expect(bytes).toBeLessThan(80 * 1024 * 1024);
  });
});

describe("columnsOf", () => {
  const tops = (list: Uint32Array) => list.filter((_, at) => at % 3 === 1).map((one) => (one & 0xffff) - 4096);
  const ways = (list: Uint32Array) => list.filter((_, at) => at % 3 === 0).map((one) => (one >> 16) & 7);

  it("draws flat ground one block above the read height", () => {
    const made = columnsOf(64, ...text(64, () => 70));
    expect(made.list.length / 3).toBe(8 * 8 + 4 * 8);
    expect(new Set(tops(made.list))).toEqual(new Set([71]));
    expect(made.parts).toEqual([{ start: 0, quads: 96, low: 47, high: 71, x: 0, z: 0, size: 512 }]);
    expect(made.list[2] >>> 24).toBe(6);
    expect(made.list[2] & 0xffffff).toBe((100 << 16) | (120 << 8) | 80);
  });

  it("leaves holes where nothing was generated", () => {
    const made = columnsOf(64, ...text(64, (x) => (x < 4 ? 70 : VOID)));
    expect(made.list.length / 3).toBe(4 * 8 + 4 + 4 + 8 + 8);
    expect(columnsOf(64, ...text(64, () => VOID)).parts).toEqual([]);
  });

  it("puts a wall only on the lower side of a step", () => {
    const made = columnsOf(256, ...text(256, (x) => (x ? 60 : 80)));
    expect([...ways(made.list)].filter((one) => one === 1)).toHaveLength(4);
    const wall = [...ways(made.list)].findIndex((one) => one === 1);
    expect(made.list[wall * 3 + 1] >>> 16).toBe(61 + 4096);
  });

  it("cuts near regions into parts that can be hidden", () => {
    const made = columnsOf(4, ...text(4, () => 0));
    expect(made.parts).toHaveLength(16);
    expect(made.parts[5]).toMatchObject({ x: 128, z: 128, size: 128 });
    expect(made.parts.reduce((sum, one) => sum + one.quads, 0)).toBe(made.list.length / 3);
  });
});

it("the coarse ground gives a height for any spot and nothing where there is no land", () => {
  const heights = new Int16Array(16 * 16).fill(70);
  heights[17] = VOID;
  expect(coarseTop(heights, 32, 0, 0)).toBe(71);
  expect(coarseTop(heights, 32, 40, 40)).toBeNull();
});
