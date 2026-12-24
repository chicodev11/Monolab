import { expect, it } from "vitest";
import { heightMarks } from "./heightMarks";

it("puts round heights along the slider", () => {
  const marks = heightMarks(-63, 120);
  expect(marks.map((one) => one.y)).toEqual([-32, 0, 32, 64, 96]);
  expect(marks[1].at).toBeCloseTo(63 / 183);
});

it("widens the step for tall worlds and stays empty without a span", () => {
  expect(heightMarks(-64, 320).length).toBeLessThanOrEqual(8);
  expect(heightMarks(5, 5)).toEqual([]);
});
