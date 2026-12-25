import * as THREE from "three";

const UP = new THREE.Vector3(0, 1, 0);
const SIDE = new THREE.Vector3(1, 0, 0);
const AHEAD = new THREE.Vector3(0, 0, 1);
const BED_REACH = 1.52;
const SPIN = 75 / 50;
const EASE_MS = 110;

export const FLAT_EYE = 0.4;
export const BED_EYE = 0.2;

const around = (axis: THREE.Vector3, degrees: number) => new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(degrees));

export const isFlat = (pose: string | null | undefined) => pose === "glide" || pose === "swim" || pose === "crawl" || pose === "spin" || pose === "sleep";

export function ease(was: number, on: boolean, ms: number, still: boolean) {
  const want = on ? 1 : 0;
  if (still || Math.abs(want - was) < 0.005) return want;
  return was + (want - was) * (1 - Math.exp(-Math.min(ms, 100) / EASE_MS));
}

export function asleep(way: number) {
  const angle = THREE.MathUtils.degToRad(way);
  return {
    turn: around(UP, 90 - way).multiply(around(AHEAD, 90)).multiply(around(UP, 90)),
    shift: new THREE.Vector3(Math.sin(angle) * BED_REACH, 0, -Math.cos(angle) * BED_REACH),
  };
}

export function lieDown(pose: string | null | undefined, { yaw, pitch, bed, flat, now }: { yaw: number; pitch: number; bed: number | null | undefined; flat: number; now: number }) {
  if (pose === "sleep" && flat > 0) return asleep(bed ?? yaw);
  const turn = around(UP, -yaw);
  const shift = new THREE.Vector3();
  if (!isFlat(pose) || flat <= 0) return { turn, shift };
  turn.multiply(around(SIDE, flat * (pose === "crawl" ? 90 : 90 + pitch)));
  if (pose === "spin") turn.multiply(around(UP, -((now * SPIN) % 360) * flat));
  if (pose === "swim" || pose === "crawl") shift.set(0, -flat, -0.3 * flat).applyQuaternion(turn);
  return { turn, shift };
}
