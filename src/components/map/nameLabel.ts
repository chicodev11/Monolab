import * as THREE from "three";
import { stack, type Tag } from "./labelStack";

const HIGH = 22;
const SIDE = 8;
const ROUND = 7;
const FALLBACK = 0.028;

export type LabelRank = "picked" | "person" | "thing";
const RANKS: LabelRank[] = ["picked", "person", "thing"];

type Label = { text: string; width: number; rank: LabelRank; rise: number };

export function nameLabel(text: string, rank: LabelRank, rise = 0) {
  const sharp = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const font = `600 13px ${family}`;
  const canvas = document.createElement("canvas");
  const paint = canvas.getContext("2d");
  if (paint) paint.font = font;
  const width = Math.ceil((paint?.measureText(text).width ?? 60) + SIDE * 2);
  canvas.width = width * sharp;
  canvas.height = HIGH * sharp;
  if (paint) {
    paint.scale(sharp, sharp);
    paint.font = font;
    paint.fillStyle = "rgba(22,22,22,0.78)";
    paint.beginPath();
    paint.roundRect(0, 0, width, HIGH, ROUND);
    paint.fill();
    paint.fillStyle = "#f2f2f2";
    paint.textBaseline = "middle";
    paint.fillText(text, SIDE, HIGH / 2 + 0.5);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, fog: false }));
  sprite.scale.set((width / HIGH) * FALLBACK, FALLBACK, 1);
  sprite.center.set(0.5, -rise / HIGH);
  sprite.renderOrder = rank === "picked" ? 4 : 2;
  sprite.userData.label = { text, width, rank, rise } satisfies Label;
  return sprite;
}

export function arrangeLabels(root: THREE.Object3D, camera: THREE.PerspectiveCamera, wide: number, high: number) {
  camera.updateMatrixWorld();
  const unit = 2 / (high * camera.projectionMatrix.elements[5]);
  const found: { sprite: THREE.Sprite; label: Label; tag: Tag }[] = [];
  const spot = new THREE.Vector3();
  root.traverseVisible((one) => {
    const label = one.userData.label as Label | undefined;
    if (!label || !(one instanceof THREE.Sprite)) return;
    one.updateWorldMatrix(true, false);
    spot.setFromMatrixPosition(one.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    if (spot.z >= 0) return;
    spot.applyMatrix4(camera.projectionMatrix);
    const tag = { x: ((spot.x + 1) / 2) * wide, y: ((1 - spot.y) / 2) * high - label.rise, width: label.width, height: HIGH, stays: label.rank !== "thing" };
    found.push({ sprite: one, label, tag });
  });
  found.sort((a, b) => RANKS.indexOf(a.label.rank) - RANKS.indexOf(b.label.rank) || (a.label.text < b.label.text ? -1 : a.label.text > b.label.text ? 1 : 0));
  const lifts = stack(found.map((one) => one.tag));
  found.forEach(({ sprite, label }, at) => {
    const lift = lifts[at];
    sprite.material.visible = lift !== null;
    sprite.scale.set(label.width * unit, HIGH * unit, 1);
    sprite.center.y = -(label.rise + (lift ?? 0)) / HIGH;
  });
}
