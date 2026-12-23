import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PX, dressed, posePlayer, shapesOf, type Limbs } from "./playerModel";

const made = (slim = false) => {
  const figure = dressed({ image: Object.assign(new Image(), {}), slim });
  return { figure, limbs: figure.userData.limbs as Limbs };
};
const box = (one: THREE.Object3D) => {
  one.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(one.children[0], true);
};
const tip = (one: THREE.Object3D, x: number, y: number, z: number) => {
  one.updateWorldMatrix(true, true);
  return one.localToWorld(new THREE.Vector3(x, y, z).multiplyScalar(PX)).divideScalar(PX);
};

describe("player model", () => {
  it("stands on the ground at the height of the game", () => {
    const { figure } = made();
    figure.updateWorldMatrix(true, true);
    const all = new THREE.Box3().setFromObject(figure.children[0].children[0]).union(box((figure.userData.limbs as Limbs).leftLeg));
    expect(all.min.y).toBeCloseTo(0);
    expect(all.max.y).toBeCloseTo(1.875);
  });
  it("keeps the head level when it turns and nods at once", () => {
    const { limbs } = made();
    posePlayer(limbs, { look: 1.2, pitch: 0.8 });
    const side = new THREE.Vector3(1, 0, 0).applyEuler(limbs.head.rotation);
    expect(side.y).toBeCloseTo(0);
    const ahead = new THREE.Vector3(0, 0, 1).applyEuler(limbs.head.rotation);
    expect(ahead.y).toBeCloseTo(-Math.sin(0.8));
    expect(ahead.x).toBeLessThan(0);
  });
  it("leans forward with the hips over the legs while crouching", () => {
    const { limbs } = made();
    posePlayer(limbs, { crouch: 1 });
    const hips = tip(limbs.torso, 0, -12, 0);
    const legs = tip(limbs.rightLeg, 0, 0, 0);
    expect(Math.abs(hips.z - legs.z)).toBeLessThan(2);
    expect(Math.abs(hips.y - legs.y)).toBeLessThan(2);
    expect(tip(limbs.rightArm, 0, -10, 0).z).toBeLessThan(0);
  });
  it("moves each arm against its leg and swings the hand forward", () => {
    const { limbs } = made();
    posePlayer(limbs, { amount: 1 });
    expect(Math.sign(limbs.rightArm.rotation.x)).toBe(-Math.sign(limbs.rightLeg.rotation.x));
    posePlayer(limbs, { hit: 0.3 });
    expect(tip(limbs.rightArm, 0, -10, 0).z).toBeGreaterThan(4);
  });
  it("narrows slim arms toward the body", () => {
    const { rightArm } = shapesOf(true, false);
    expect(rightArm.pivot[0] + rightArm.shift[0] + rightArm.size[0] / 2).toBe(-4);
  });
});
