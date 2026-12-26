import * as THREE from "three";
import type { Mark } from "./motion";

export const SEAT_GAP = 15;
export const CALM_GAP = 30;
export const FAR_GAP = 60;
export const AWAY_GAP = 48;
const FAR = 160;
const NEAR = 64;
const SLACK = 4;

export function gapOf(now: { focused: boolean; seated: boolean; handled: boolean; near: number; weather: boolean }) {
  if (!now.focused) return now.seated ? CALM_GAP : AWAY_GAP;
  if (now.handled) return 0;
  if (now.seated) return SEAT_GAP;
  return now.near > FAR && now.near < Infinity && !now.weather ? FAR_GAP : CALM_GAP;
}

export function shadowGap(near: number) {
  if (near === Infinity) return Infinity;
  return near > FAR ? 400 : near > NEAR ? 100 : 40;
}

export const waitFor = (gap: number, since: number) => Math.max(0, gap - SLACK - since);

export function sameMark(a: Mark, b: Mark) {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.z === b.z &&
    a.yaw === b.yaw &&
    a.pitch === b.pitch &&
    !!a.sneak === !!b.sneak &&
    (a.lie ?? null) === (b.lie ?? null) &&
    (a.bed ?? null) === (b.bed ?? null) &&
    (a.swing ?? 0) === (b.swing ?? 0)
  );
}

export class Sight {
  near = Infinity;
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private ball = new THREE.Sphere();
  private eye = new THREE.Vector3();

  look(camera: THREE.PerspectiveCamera) {
    camera.updateMatrixWorld();
    this.eye.copy(camera.position);
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.near = Infinity;
  }

  sees(at: THREE.Vector3) {
    const away = this.eye.distanceTo(at);
    this.ball.center.copy(at);
    this.ball.radius = 6 + away * 0.08;
    if (!this.frustum.intersectsSphere(this.ball)) return false;
    this.near = Math.min(this.near, away);
    return true;
  }
}
