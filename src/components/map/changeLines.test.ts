import { describe, expect, it } from "vitest";
import { ChangeLines, outlineOf } from "./changeLines";

const lines = (cells: [number, number, number][]) => outlineOf(cells).length / 6;

describe("outlineOf", () => {
  it("draws the twelve edges of one block, a little outside it", () => {
    const points = outlineOf([[0, 0, 0]]);
    expect(points.length / 6).toBe(12);
    expect(Math.min(...points)).toBeCloseTo(-0.03);
    expect(Math.max(...points)).toBeCloseTo(1.03);
  });

  it("joins blocks side by side without a line between them", () => {
    expect(lines([[0, 0, 0], [1, 0, 0]])).toBe(16);
    expect(lines([[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]])).toBe(20);
  });

  it("keeps blocks apart that only touch at an edge or not at all", () => {
    expect(lines([[0, 0, 0], [1, 1, 0]])).toBe(23);
    expect(lines([[0, 0, 0], [3, 0, 0]])).toBe(24);
  });
});

describe("ChangeLines", () => {
  it("keeps a growing row until the last change fades", () => {
    const made = new ChangeLines({ x: 0, z: 0 });
    made.add(0, 0, 0, true, 0);
    made.add(1, 0, 0, true, 1000);
    expect(made.step(2000)).toBe(true);
    expect(made.group.children).toHaveLength(1);
    expect(made.step(2600)).toBe(false);
    expect(made.group.children).toHaveLength(0);
  });

  it("shows placed and broken blocks apart and the latest change wins", () => {
    const made = new ChangeLines({ x: 0, z: 0 });
    made.add(0, 0, 0, true, 0);
    made.add(1, 0, 0, false, 0);
    made.step(10);
    expect(made.group.children).toHaveLength(2);
    made.add(0, 0, 0, false, 20);
    made.step(30);
    expect(made.group.children).toHaveLength(1);
  });
});
