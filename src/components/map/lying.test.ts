import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { asleep, ease, isFlat, lieDown } from "./lying";

const head = (turn: THREE.Quaternion) => new THREE.Vector3(0, 1, 0).applyQuaternion(turn);
const near = (found: THREE.Vector3, want: [number, number, number]) => found.toArray().forEach((one, at) => expect(one).toBeCloseTo(want[at], 5));
const at = { yaw: 0, pitch: 0, bed: null, flat: 1, now: 0 };

describe("lieDown", () => {
  it("keeps standing players upright", () => {
    near(head(lieDown(null, { ...at, yaw: 90 }).turn), [0, 1, 0]);
    near(head(lieDown("ride", at).turn), [0, 1, 0]);
  });

  it("points the head where a gliding player looks", () => {
    near(head(lieDown("glide", at).turn), [0, 0, 1]);
    near(head(lieDown("glide", { ...at, yaw: 90 }).turn), [-1, 0, 0]);
    near(head(lieDown("glide", { ...at, pitch: 90 }).turn), [0, -1, 0]);
  });

  it("keeps a crawling player level whatever they look at", () => {
    near(head(lieDown("crawl", { ...at, pitch: 60 }).turn), [0, 0, 1]);
  });

  it("lays a sleeping player face up along the bed", () => {
    for (const [way, x, z] of [[0, 0, 1], [90, -1, 0], [180, 0, -1], [270, 1, 0]]) {
      const { turn, shift } = asleep(way);
      near(head(turn), [x, 0, z]);
      expect(new THREE.Vector3(0, 0, 1).applyQuaternion(turn).y).toBeCloseTo(1, 5);
      expect(shift.dot(new THREE.Vector3(x, 0, z))).toBeCloseTo(-1.52, 5);
    }
  });

  it("eases in and jumps at once when motion is reduced", () => {
    expect(ease(0, true, 16, false)).toBeGreaterThan(0);
    expect(ease(0, true, 16, false)).toBeLessThan(0.3);
    expect(ease(0, true, 16, true)).toBe(1);
    expect(["glide", "swim", "crawl", "spin", "sleep", "ride", null].map(isFlat)).toEqual([true, true, true, true, true, false, false]);
  });
});
