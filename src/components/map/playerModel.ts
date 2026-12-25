import * as THREE from "three";
import { piecesOf } from "./mobModels";

export type Dress = { image: HTMLImageElement; slim: boolean };
export type Limbs = Record<"head" | "torso" | "rightArm" | "leftArm" | "rightLeg" | "leftLeg", THREE.Object3D>;
export type Pose = { stride?: number; amount?: number; crouch?: number; look?: number; pitch?: number; hit?: number; holding?: boolean; swim?: number; glide?: number; sit?: number };

export const PX = 0.9375 / 16;
export const STRIDE = 2.665;
export const FASTEST = 5;
const TOP = 24;
const REST = 0.05;
const INSET = 0.02;

export type ArmorSlot = "head" | "chest" | "legs" | "feet" | "wings" | "horse" | "wolf" | "llama";

const ARMOR: Partial<Record<ArmorSlot, [keyof Limbs, number][]>> = {
  head: [["head", 2]],
  chest: [["torso", 2], ["rightArm", 2], ["leftArm", 2]],
  legs: [["torso", 1], ["rightLeg", 0.8], ["leftLeg", 0.8]],
  feet: [["rightLeg", 1.8], ["leftLeg", 1.8]],
};

type Size = [number, number, number];
type Spot = [number, number];
type Shape = { size: Size; at: Spot; over: Spot | null; grow: number; pivot: Size; shift: Size; mirror?: boolean };

function skinBox(material: THREE.Material, { size, mirror }: Shape, at: Spot, high: number, grow = 0) {
  const [w, h, d] = size;
  const [u, v] = at;
  const geometry = new THREE.BoxGeometry((w + grow) * PX, (h + grow) * PX, (d + grow) * PX);
  const left = [u + d + w, v + d, d, h];
  const right = [u, v + d, d, h];
  const rects = [
    mirror ? right : left,
    mirror ? left : right,
    [u + d, v, w, d],
    [u + d + w, v, w, d],
    [u + d, v + d, w, h],
    [u + 2 * d + w, v + d, w, h],
  ];
  const uv = geometry.getAttribute("uv") as THREE.BufferAttribute;
  rects.forEach(([x, y, rw, rh], face) => {
    let [u0, u1, v0, v1] = [(x + INSET) / 64, (x + rw - INSET) / 64, 1 - (y + INSET) / high, 1 - (y + rh - INSET) / high];
    if (mirror) [u0, u1] = [u1, u0];
    if (face === 3) [v0, v1] = [v1, v0];
    uv.setXY(face * 4, u0, v0);
    uv.setXY(face * 4 + 1, u1, v0);
    uv.setXY(face * 4 + 2, u0, v1);
    uv.setXY(face * 4 + 3, u1, v1);
  });
  return new THREE.Mesh(geometry, material);
}

export function shapesOf(slim: boolean, legacy: boolean): Record<keyof Limbs, Shape> {
  const wide = slim ? 3 : 4;
  const out = slim ? 0.5 : 1;
  const over = (at: Spot) => (legacy ? null : at);
  return {
    head: { size: [8, 8, 8], at: [0, 0], over: [32, 0], grow: 1, pivot: [0, 0, 0], shift: [0, 4, 0] },
    torso: { size: [8, 12, 4], at: [16, 16], over: over([16, 32]), grow: 0.5, pivot: [0, 0, 0], shift: [0, -6, 0] },
    rightArm: { size: [wide, 12, 4], at: [40, 16], over: over([40, 32]), grow: 0.5, pivot: [-5, -2, 0], shift: [-out, -4, 0] },
    leftArm: { size: [wide, 12, 4], at: legacy ? [40, 16] : [32, 48], over: over([48, 48]), grow: 0.5, pivot: [5, -2, 0], shift: [out, -4, 0], mirror: legacy },
    rightLeg: { size: [4, 12, 4], at: [0, 16], over: over([0, 32]), grow: 0.5, pivot: [-1.9, -12, 0], shift: [0, -6, 0] },
    leftLeg: { size: [4, 12, 4], at: legacy ? [0, 16] : [16, 48], over: over([0, 48]), grow: 0.5, pivot: [1.9, -12, 0], shift: [0, -6, 0], mirror: legacy },
  };
}

function keepInside(material: THREE.Material) {
  material.onBeforeCompile = (shader) => {
    const sharp = (name: "uv_pars_vertex" | "uv_pars_fragment") => THREE.ShaderChunk[name].replace("varying vec2 vMapUv", "centroid varying vec2 vMapUv");
    shader.vertexShader = shader.vertexShader.replace("#include <uv_pars_vertex>", sharp("uv_pars_vertex"));
    shader.fragmentShader = shader.fragmentShader.replace("#include <uv_pars_fragment>", sharp("uv_pars_fragment"));
  };
  return material;
}

export function dressed(dress: Dress) {
  const texture = new THREE.Texture(dress.image);
  texture.needsUpdate = true;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  const high = dress.image.naturalHeight === dress.image.naturalWidth ? 64 : 32;
  const inner = keepInside(new THREE.MeshLambertMaterial({ map: texture }));
  const outer = keepInside(new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.5, side: THREE.DoubleSide }));
  const figure = new THREE.Group();
  const limbs = Object.fromEntries(
    Object.entries(shapesOf(dress.slim, high === 32)).map(([name, shape]) => {
      const holder = new THREE.Group();
      const pieces = [skinBox(inner, shape, shape.at, high)];
      if (shape.over) pieces.push(skinBox(outer, shape, shape.over, high, shape.grow));
      for (const piece of pieces) {
        piece.position.set(...shape.shift).multiplyScalar(PX);
        holder.add(piece);
      }
      holder.rotation.order = "ZYX";
      holder.userData.pivot = shape.pivot;
      figure.add(holder);
      return [name, holder];
    }),
  ) as Record<string, THREE.Object3D> as Limbs;
  posePlayer(limbs, {});
  figure.userData.limbs = limbs;
  return figure;
}

const LEG_PACE = 0.6662;
const STROKE = 1.8707964;

export function strokeAt(position: number) {
  const at = ((position % 26) + 26) % 26;
  if (at < 14) return { lift: 0, spread: (STROKE * (at * at - 65 * at)) / (14 * 14 - 65 * 14) };
  if (at < 22) return { lift: (Math.PI / 2) * ((at - 14) / 8), spread: STROKE * (1 - (at - 14) / 8) };
  return { lift: (Math.PI / 2) * (1 - (at - 22) / 4), spread: 0 };
}

export function posePlayer(limbs: Limbs, { stride = 0, amount = 0, crouch = 0, look = 0, pitch = 0, hit = 0, holding = false, swim = 0, glide = 0, sit = 0 }: Pose) {
  const { head, torso, rightArm, leftArm, rightLeg, leftLeg } = limbs;
  const step = Math.cos(stride) * amount;
  const twist = hit > 0 ? Math.sin(Math.sqrt(hit) * Math.PI * 2) * 0.2 : 0;
  const lean = 0.4 * crouch;

  head.rotation.set(pitch, -look, 0);
  torso.rotation.set(0.5 * crouch, -twist, 0);
  rightLeg.rotation.set(step * 1.4, 0, 0);
  leftLeg.rotation.set(-step * 1.4, 0, 0);

  let swing = holding ? -step * 0.5 - Math.PI / 10 : -step;
  let turn = twist;
  let roll = REST;
  if (hit > 0) {
    const raise = Math.sin((1 - (1 - hit) ** 4) * Math.PI);
    const reach = Math.sin(hit * Math.PI);
    swing -= raise * 1.2 + reach * (0.7 - pitch) * 0.75;
    turn += twist * 2;
    roll -= reach * 0.4;
  }
  rightArm.rotation.set(swing + lean, -turn, -roll);
  leftArm.rotation.set(step + twist + lean, -twist, REST);

  const mix = THREE.MathUtils.lerp;
  if (sit > 0) {
    rightArm.rotation.x -= (Math.PI / 5) * sit;
    leftArm.rotation.x -= (Math.PI / 5) * sit;
    rightLeg.rotation.set(mix(rightLeg.rotation.x, -1.414, sit), -0.314 * sit, -0.079 * sit);
    leftLeg.rotation.set(mix(leftLeg.rotation.x, -1.414, sit), 0.314 * sit, 0.079 * sit);
  }
  if (glide > 0) head.rotation.x = mix(head.rotation.x, -Math.PI / 4, glide);
  if (swim > 0) {
    head.rotation.x = mix(head.rotation.x, -Math.PI / 4, swim);
    const { lift, spread } = strokeAt(stride / LEG_PACE);
    if (hit <= 0) rightArm.rotation.set(mix(rightArm.rotation.x, lift, swim), mix(rightArm.rotation.y, -Math.PI, swim), mix(rightArm.rotation.z, spread - Math.PI, swim));
    leftArm.rotation.set(mix(leftArm.rotation.x, lift, swim), mix(leftArm.rotation.y, -Math.PI, swim), mix(leftArm.rotation.z, -Math.PI - spread, swim));
    const kick = 0.3 * Math.cos(stride / LEG_PACE / 3);
    rightLeg.rotation.x = mix(rightLeg.rotation.x, kick, swim);
    leftLeg.rotation.x = mix(leftLeg.rotation.x, -kick, swim);
  }
  for (const one of torso.children) if (one.userData.wings) one.visible = (one.userData.wings === "open") === glide > 0.5;

  const put = (one: THREE.Object3D, x: number, y: number, z: number) => {
    const [px, py, pz] = one.userData.pivot as Size;
    one.position.set((px + x) * PX, (TOP + py + y) * PX, (pz + z) * PX);
  };
  const across = 5 * (1 - Math.cos(twist));
  const along = 5 * Math.sin(twist);
  put(head, 0, -4.2 * crouch, 0);
  put(torso, 0, -3.2 * crouch, 0);
  put(rightArm, across, -3.2 * crouch, -along);
  put(leftArm, -across, -3.2 * crouch, along);
  put(rightLeg, 0, -0.2 * crouch, -4 * crouch);
  put(leftLeg, 0, -0.2 * crouch, -4 * crouch);
}

export function armorOn(limbs: Limbs, slot: ArmorSlot, material: THREE.Material, image: { naturalWidth: number; naturalHeight: number }) {
  const high = (64 * image.naturalHeight) / Math.max(1, image.naturalWidth);
  const shapes = shapesOf(false, true);
  const out: THREE.Mesh[] = [];
  const add = (mesh: THREE.Mesh, to: keyof Limbs) => {
    mesh.userData.shared = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    limbs[to].add(mesh);
    out.push(mesh);
  };
  for (const [limb, grow] of ARMOR[slot] ?? []) {
    const shape = shapes[limb];
    for (const [at, more] of [[shape.at, 0], [slot === "head" ? shape.over : null, 1]] as [Spot | null, number][]) {
      if (!at) continue;
      const mesh = skinBox(material, shape, at, high, grow + more);
      mesh.position.set(...shape.shift).multiplyScalar(PX);
      add(mesh, limb);
    }
  }
  if (slot === "wings") {
    for (const [shape, wings] of [["armor_wings", "rest"], ["armor_wings_open", "open"]]) for (const { geometry } of piecesOf(shape, { width: image.naturalWidth, height: image.naturalHeight })) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.wings = wings;
      mesh.visible = wings === "rest";
      mesh.scale.setScalar(PX * 16);
      mesh.position.y = -TOP * PX;
      add(mesh, "torso");
    }
  }
  return out;
}

const TOOL = /_(sword|axe|pickaxe|shovel|hoe|spear)$|:(stick|bone|blaze_rod|breeze_rod|mace|trident|bamboo|fishing_rod|debug_stick)$/;
const rad = THREE.MathUtils.degToRad;

export function gripOf(item: string) {
  const tool = TOOL.test(item);
  const hand = new THREE.Matrix4()
    .makeRotationX(Math.PI)
    .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
    .multiply(new THREE.Matrix4().makeRotationY(Math.PI))
    .multiply(new THREE.Matrix4().makeTranslation(1, 2, -10));
  const show = new THREE.Matrix4().compose(
    new THREE.Vector3(0, tool ? 4 : 3, tool ? 0.5 : 1),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rad(tool ? -90 : 0), rad(tool ? 55 : 0), "XYZ")),
    new THREE.Vector3().setScalar((tool ? 0.85 : 0.55) * 16),
  );
  return new THREE.Matrix4().makeScale(PX, PX, PX).multiply(hand).multiply(show);
}
