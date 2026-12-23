import { describe, expect, it } from "vitest";
import { downloadPercent } from "./updateProgress";

describe("downloadPercent", () => {
  it("counts up to 100 and never past it", () => {
    expect(downloadPercent(0, 200)).toBe(0);
    expect(downloadPercent(199, 200)).toBe(99);
    expect(downloadPercent(200, 200)).toBe(100);
    expect(downloadPercent(260, 200)).toBe(100);
  });

  it("is unknown when the size is unknown", () => {
    expect(downloadPercent(50, null)).toBeUndefined();
    expect(downloadPercent(50, 0)).toBeUndefined();
  });
});
