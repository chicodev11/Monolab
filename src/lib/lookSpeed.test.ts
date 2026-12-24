import { describe, expect, it } from "vitest";
import { fitLookSpeed } from "./lookSpeed";

describe("fitLookSpeed", () => {
  it("falls back to the usual speed", () => {
    expect(fitLookSpeed(null)).toBe(100);
    expect(fitLookSpeed("fast")).toBe(100);
  });
  it("keeps the speed inside the slider", () => {
    expect(fitLookSpeed("5")).toBe(20);
    expect(fitLookSpeed("900")).toBe(300);
    expect(fitLookSpeed("154")).toBe(150);
  });
});
