import * as THREE from "three";

export const FALL_MS = 1000;
const RED = new THREE.Color(1, 0.4, 0.4);

export function tiltAt(ms: number) {
  return (Math.min(1, Math.sqrt((Math.max(0, ms) / 1000) * 1.6)) * Math.PI) / 2;
}

function dyed(material: THREE.Material) {
  const copy = material.clone();
  copy.onBeforeCompile = material.onBeforeCompile;
  (copy as THREE.MeshLambertMaterial).color?.multiply(RED);
  return copy;
}

export function redden(root: THREE.Object3D, on: boolean) {
  if (!!root.userData.reddened === on) return;
  root.userData.reddened = on;
  const copies = new Map<THREE.Material, THREE.Material>();
  root.traverse((one) => {
    if (!(one instanceof THREE.Mesh)) return;
    if (on) {
      const plain = one.material as THREE.Material;
      const copy = copies.get(plain) ?? dyed(plain);
      copies.set(plain, copy);
      one.userData.plain = plain;
      one.material = copy;
    } else if (one.userData.plain) {
      (one.material as THREE.Material).dispose();
      one.material = one.userData.plain as THREE.Material;
      delete one.userData.plain;
    }
  });
}
