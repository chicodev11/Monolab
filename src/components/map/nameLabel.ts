import * as THREE from "three";
import { stack, type Tag } from "./labelStack";
import { FACE, labelFont, labelWidth } from "./pinLayout";

const SIDE = 8;
const ROUND = 6;
const FALLBACK = 0.028;

type Label = { text: string; width: number; person: boolean };

export function nameLabel(text: string, person = false) {
  const sharp = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
  const width = labelWidth(text);
  const canvas = document.createElement("canvas");
  const paint = canvas.getContext("2d");
  canvas.width = width * sharp;
  canvas.height = FACE * sharp;
  if (paint) {
    paint.scale(sharp, sharp);
    paint.font = labelFont();
    paint.fillStyle = "rgba(0,0,0,0.6)";
    paint.beginPath();
    paint.roundRect(0, 0, width, FACE, ROUND);
    paint.fill();
    paint.fillStyle = "#ffffff";
    paint.textBaseline = "middle";
    paint.fillText(text, SIDE, FACE / 2 + 0.5);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, fog: false }));
  sprite.scale.set((width / FACE) * FALLBACK, FALLBACK, 1);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 2;
  sprite.userData.label = { text, width, person } satisfies Label;
  return sprite;
}

const spot = new THREE.Vector3();

export function onScreen(at: THREE.Vector3, camera: THREE.PerspectiveCamera, wide: number, high: number) {
  spot.copy(at).applyMatrix4(camera.matrixWorldInverse);
  if (spot.z >= 0) return null;
  spot.applyMatrix4(camera.projectionMatrix);
  return { x: ((spot.x + 1) / 2) * wide, y: ((1 - spot.y) / 2) * high };
}

export function arrangeLabels(root: THREE.Object3D, camera: THREE.PerspectiveCamera, wide: number, high: number, around: Tag[] = []) {
  camera.updateMatrixWorld();
  const unit = 2 / (high * camera.projectionMatrix.elements[5]);
  const found: { sprite: THREE.Sprite; label: Label; tag: Tag }[] = [];
  const at = new THREE.Vector3();
  root.traverseVisible((one) => {
    const label = one.userData.label as Label | undefined;
    if (!label || !(one instanceof THREE.Sprite)) return;
    one.updateWorldMatrix(true, false);
    const place = onScreen(at.setFromMatrixPosition(one.matrixWorld), camera, wide, high);
    if (place) found.push({ sprite: one, label, tag: { ...place, width: label.width, height: FACE, stays: label.person } });
  });
  found.sort((a, b) => Number(b.label.person) - Number(a.label.person) || (a.label.text < b.label.text ? -1 : a.label.text > b.label.text ? 1 : 0));
  const lifts = stack(found.map((one) => one.tag), around);
  found.forEach(({ sprite, label }, index) => {
    const lift = lifts[index];
    sprite.material.visible = lift !== null;
    sprite.scale.set(label.width * unit, FACE * unit, 1);
    sprite.center.y = -(lift ?? 0) / FACE;
  });
}
