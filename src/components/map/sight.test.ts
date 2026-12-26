import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { AWAY_GAP, CALM_GAP, FAR_GAP, gapOf, SEAT_GAP, shadowGap, Sight, sameMark, waitFor } from "./sight";

describe("Sight", () => {
  it("notices only what is on screen and how near it is", () => {
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 5000);
    camera.position.set(0, 100, 0);
    camera.lookAt(0, 100, -100);
    const sight = new Sight();
    sight.look(camera);
    expect(sight.sees(new THREE.Vector3(0, 100, 100))).toBe(false);
    expect(sight.near).toBe(Infinity);
    expect(sight.sees(new THREE.Vector3(0, 100, -200))).toBe(true);
    expect(sight.sees(new THREE.Vector3(5, 100, -50))).toBe(true);
    expect(sight.near).toBeLessThan(51);
    expect(sight.sees(new THREE.Vector3(900, 100, -100))).toBe(false);
  });
});

describe("gapOf", () => {
  const calm = { focused: true, seated: false, handled: false, near: 50, weather: false };
  it("draws less often the less there is to see", () => {
    expect(gapOf({ ...calm, handled: true })).toBe(0);
    expect(gapOf({ ...calm, seated: true })).toBe(SEAT_GAP);
    expect(gapOf(calm)).toBe(CALM_GAP);
    expect(gapOf({ ...calm, near: 300 })).toBe(FAR_GAP);
    expect(gapOf({ ...calm, near: 300, weather: true })).toBe(CALM_GAP);
    expect(gapOf({ ...calm, near: Infinity })).toBe(CALM_GAP);
    expect(gapOf({ ...calm, focused: false })).toBe(AWAY_GAP);
  });
  it("redraws shadows only for movers on screen", () => {
    expect(shadowGap(Infinity)).toBe(Infinity);
    expect(shadowGap(10)).toBeLessThan(shadowGap(100));
    expect(shadowGap(100)).toBeLessThan(shadowGap(300));
  });
  it("waits once instead of asking every frame", () => {
    expect(waitFor(30, 6)).toBe(20);
    expect(waitFor(0, 0)).toBe(0);
    expect(waitFor(30, 500)).toBe(0);
  });
});

describe("sameMark", () => {
  it("ignores the time but not the pose", () => {
    const mark = { at: 1, x: 1, y: 2, z: 3, yaw: 4, pitch: 5 };
    expect(sameMark(mark, { ...mark, at: 9, sneak: false, lie: null })).toBe(true);
    expect(sameMark(mark, { ...mark, swing: 1 })).toBe(false);
    expect(sameMark(mark, { ...mark, x: 1.1 })).toBe(false);
  });
});
