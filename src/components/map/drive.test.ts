import { describe, expect, it } from "vitest";
import { deedOf, drives, newDriver, nextInput, nextSlot, steerOf } from "./drive";

const still = { yaw: 90, pitch: 10, hit: false, use: true, close: false };

describe("steerOf", () => {
  it("turns held keys into a direction", () => {
    expect(steerOf(new Set(["KeyW", "KeyA", "Space"]), still)).toEqual({ forward: 1, left: 1, jump: true, yaw: 90, pitch: 10, hit: false, useBlock: true, close: false, hands: null, deeds: [] });
  });

  it("cancels opposite keys", () => {
    expect(steerOf(new Set(["KeyW", "KeyS", "KeyD"]), still)).toMatchObject({ forward: 0, left: -1, jump: false });
  });

  it("takes only the control keys", () => {
    expect(["KeyW", "Space", "KeyT", "ShiftLeft"].map(drives)).toEqual([true, true, false, false]);
  });

  it("tells the hands only when they change", () => {
    const driver = { ...newDriver("u", 0, 0, 0), can: true, left: true };
    driver.deeds.push({ kind: "swap" });
    const first = nextInput(new Set(["ShiftLeft"]), driver);
    expect(first.hands).toEqual({ left: true, right: false, sneak: true, sprint: false });
    expect(first.deeds).toHaveLength(1);
    const second = nextInput(new Set(["ShiftLeft"]), driver);
    expect(second.hands).toBeNull();
    expect(second.deeds).toHaveLength(0);
    expect(nextInput(new Set(), driver).hands?.sneak).toBe(false);
  });

  it("keeps the old way for old add-ons", () => {
    expect(nextInput(new Set(["ControlLeft"]), newDriver("u", 0, 0, 0)).hands).toBeNull();
  });

  it("reads the hotbar keys", () => {
    expect(deedOf("Digit9", false)).toEqual({ kind: "slot", at: 8 });
    expect(deedOf("KeyQ", true)).toEqual({ kind: "drop", all: true });
    expect(deedOf("KeyW", false)).toBeNull();
    expect([nextSlot(8, 1), nextSlot(0, -1)]).toEqual([0, 8]);
  });
});
