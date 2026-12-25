import { describe, expect, it } from "vitest";
import { filmStep, sectionOf } from "./film";

describe("the film", () => {
  it("holds still at both ends and spreads the building evenly", () => {
    expect(filmStep(0, 100)).toBe(0);
    expect(filmStep(0.03, 100)).toBe(0);
    expect(filmStep(0.46, 100)).toBe(50);
    expect(filmStep(0.9, 100)).toBe(100);
    expect(filmStep(1, 100)).toBe(100);
  });

  it("finds the section of a cell", () => {
    expect(sectionOf(0, 40, 40)).toBe("0,0,0");
    expect(sectionOf((17 * 40 + 33) * 40 + 16, 40, 40)).toBe("1,1,2");
  });
});
