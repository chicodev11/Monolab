import { describe, expect, it } from "vitest";
import { QUICKEST, SLOWEST, anglesOf, facing, glideTo, layerFor, pace, roofFor, wish } from "./flight";

describe("wish", () => {
  it("goes where the camera faces and no faster on a diagonal", () => {
    const south = wish(new Set(["KeyW"]), 0, 10);
    expect(south.z).toBeCloseTo(10);
    expect(south.x).toBeCloseTo(0);
    const both = wish(new Set(["KeyW", "KeyD"]), 30, 10);
    expect(Math.hypot(both.x, both.z)).toBeCloseTo(10);
  });

  it("steps to the right hand side", () => {
    expect(wish(new Set(["KeyD"]), 0, 10).x).toBeCloseTo(-10);
  });

  it("rises and sinks straight, and opposite keys cancel out", () => {
    expect(wish(new Set(["Space"]), 77, 10)).toMatchObject({ y: 10 });
    expect(wish(new Set(["ShiftLeft"]), 77, 10)).toMatchObject({ y: -10 });
    expect(Math.hypot(...Object.values(wish(new Set(["KeyW", "KeyS"]), 0, 10)))).toBeCloseTo(0);
  });
});

describe("glideTo", () => {
  it("comes to a full stop", () => {
    let now = { x: 20, y: 0, z: 0 };
    for (let at = 0; at < 80; at++) now = glideTo(now, { x: 0, y: 0, z: 0 }, 16, false);
    expect(now).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("stops at once with reduced motion", () => {
    expect(glideTo({ x: 20, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 16, true)).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe("angles", () => {
  it("round trip", () => {
    const found = anglesOf(facing(-120, 35));
    expect(found.yaw).toBeCloseTo(-120);
    expect(found.pitch).toBeCloseTo(35);
  });
});

describe("pace", () => {
  it("stays in range", () => {
    expect(pace(SLOWEST, 1)).toBe(SLOWEST);
    expect(pace(QUICKEST, -1)).toBe(QUICKEST);
    expect(pace(10, -1)).toBeCloseTo(12);
  });
});

describe("roofFor", () => {
  it("opens the roof over someone deep underground and leaves houses closed", () => {
    expect(roofFor(66, 70, null)).toBeNull();
    expect(roofFor(20.2, 70, null)).toBe(24);
    expect(roofFor(66, 70, 40)).toBeNull();
  });

  it("does not move for every step", () => {
    expect(roofFor(21, 70, 24)).toBe(24);
    expect(roofFor(17, 70, 24)).toBe(24);
    expect(roofFor(22, 70, 24)).toBe(26);
    expect(roofFor(10, 70, 24)).toBe(14);
    expect(roofFor(10, null, 24)).toBe(24);
  });
});

describe("layerFor", () => {
  it("opens the ground only once the camera is inside it", () => {
    expect(layerFor(80, 70, null)).toBeNull();
    expect(layerFor(69.5, 70, null)).toBeNull();
    expect(layerFor(60, 70, null)).toBe(96);
  });

  it("keeps the layer while there is room and closes above the ground", () => {
    expect(layerFor(66, 90, 96)).toBe(96);
    expect(layerFor(40, 90, 96)).toBe(64);
    expect(layerFor(90.5, 90, 96)).not.toBeNull();
    expect(layerFor(92, 90, 96)).toBeNull();
  });

  it("keeps what it had where nothing is loaded", () => {
    expect(layerFor(10, null, 48)).toBe(48);
  });
});
