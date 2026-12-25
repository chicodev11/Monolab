import { describe, expect, it } from "vitest";
import { drives, steerOf } from "./drive";

const still = { yaw: 90, pitch: 10, hit: false, use: true, close: false };

describe("steerOf", () => {
  it("turns held keys into a direction", () => {
    expect(steerOf(new Set(["KeyW", "KeyA", "Space"]), still)).toEqual({ forward: 1, left: 1, jump: true, yaw: 90, pitch: 10, hit: false, useBlock: true, close: false });
  });

  it("cancels opposite keys", () => {
    expect(steerOf(new Set(["KeyW", "KeyS", "KeyD"]), still)).toMatchObject({ forward: 0, left: -1, jump: false });
  });

  it("takes only the control keys", () => {
    expect(["KeyW", "Space", "KeyT", "ShiftLeft"].map(drives)).toEqual([true, true, false, false]);
  });
});
