import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { redden, tiltAt } from "./deathFall";

describe("death fall", () => {
  it("tips over to a right angle and stays there", () => {
    expect(tiltAt(0)).toBe(0);
    expect(tiltAt(200)).toBeGreaterThan(tiltAt(100));
    expect(tiltAt(700)).toBeCloseTo(Math.PI / 2);
    expect(tiltAt(Infinity)).toBeCloseTo(Math.PI / 2);
  });
  it("turns red without touching the shared material, and back", () => {
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const root = new THREE.Group();
    const meshes = [0, 1].map(() => new THREE.Mesh(new THREE.BoxGeometry(), material));
    root.add(...meshes);
    redden(root, true);
    redden(root, true);
    expect(meshes[0].material).not.toBe(material);
    expect(meshes[0].material).toBe(meshes[1].material);
    expect(meshes[0].material.color.g).toBeCloseTo(0.4);
    expect(material.color.g).toBe(1);
    redden(root, false);
    expect(meshes.every((one) => one.material === material)).toBe(true);
  });
});
