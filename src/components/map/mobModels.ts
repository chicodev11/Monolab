import * as THREE from "three";
import shapes from "./mobShapes.json";

type Node = { at?: number[]; turn?: number[]; size?: number; swing?: number; cubes?: number[][]; kids?: Node[] };
type Shape = { wide: number; root: Node };
type Kind = { shape: string; high: number; wide: number; over?: string; clear?: boolean; quarter?: boolean; lift?: number; reach?: boolean; own?: boolean };
export type Piece = { geometry: THREE.BufferGeometry; at: THREE.Vector3; swing: number };

const SHAPES = shapes as Record<string, Shape>;
const TALL = 24;

const kind = (shape: string, high: number, wide: number, more: Partial<Kind> = {}): Kind => ({ shape, high, wide, ...more });

const LEARNED = new Map<string, Kind>();
const REACH = { reach: true };
const BOAT = { quarter: true, lift: 0.375 };
const HORSE = kind("horse", 1.6, 1.4);
const DONKEY = kind("donkey", 1.5, 1.4);

export const MOBS: Record<string, Kind> = {
  "minecraft:zombie": kind("zombie", 1.95, 0.6, REACH),
  "minecraft:husk": kind("husk", 2.07, 0.6, REACH),
  "minecraft:drowned": kind("drowned", 1.95, 0.6, REACH),
  "minecraft:skeleton": kind("skeleton", 1.99, 0.6),
  "minecraft:stray": kind("skeleton", 1.99, 0.6),
  "minecraft:bogged": kind("bogged", 1.99, 0.6),
  "minecraft:parched": kind("parched", 1.99, 0.6),
  "minecraft:wither_skeleton": kind("wither_skeleton", 2.4, 0.7),
  "minecraft:cow": kind("cow", 1.4, 0.9),
  "minecraft:mooshroom": kind("cow", 1.4, 0.9),
  "minecraft:pig": kind("pig", 0.9, 0.9),
  "minecraft:sheep": kind("sheep", 1.3, 0.9, { over: "wool" }),
  "minecraft:chicken": kind("chicken", 0.7, 0.4),
  "minecraft:villager": kind("villager", 1.95, 0.6),
  "minecraft:wandering_trader": kind("villager", 1.95, 0.6),
  "minecraft:zombie_villager": kind("zombie_villager", 1.95, 0.6),
  "minecraft:witch": kind("witch", 1.95, 0.6),
  "minecraft:pillager": kind("pillager", 1.95, 0.6),
  "minecraft:vindicator": kind("vindicator", 1.95, 0.6),
  "minecraft:evoker": kind("vindicator", 1.95, 0.6),
  "minecraft:piglin": kind("piglin", 1.95, 0.6),
  "minecraft:piglin_brute": kind("piglin", 1.95, 0.6),
  "minecraft:zombified_piglin": kind("piglin", 1.95, 0.6),
  "minecraft:creeper": kind("creeper", 1.7, 0.6),
  "minecraft:spider": kind("spider", 0.9, 1.4),
  "minecraft:cave_spider": kind("spider", 0.72, 1),
  "minecraft:enderman": kind("enderman", 2.9, 0.6),
  "minecraft:horse": HORSE,
  "minecraft:skeleton_horse": HORSE,
  "minecraft:zombie_horse": HORSE,
  "minecraft:donkey": DONKEY,
  "minecraft:mule": kind("donkey", 1.42, 1.4),
  "minecraft:wolf": kind("wolf", 0.85, 0.6),
  "minecraft:cat": kind("cat", 0.7, 0.6),
  "minecraft:ocelot": kind("cat", 0.6, 0.6),
  "minecraft:iron_golem": kind("iron_golem", 2.7, 1.4),
  "minecraft:snow_golem": kind("snow_golem", 1.9, 0.7),
  "minecraft:slime": kind("slime", 0.52, 0.52, { over: "slime_shell", clear: true }),
  "minecraft:magma_cube": kind("magma_cube", 0.52, 0.52),
  "minecraft:rabbit": kind("rabbit", 0.5, 0.4),
  "minecraft:squid": kind("squid", 0.8, 0.8),
  "minecraft:glow_squid": kind("squid", 0.8, 0.8),
  "minecraft:fox": kind("fox", 0.7, 0.6),
  "minecraft:goat": kind("goat", 1.3, 0.9),
  "minecraft:bee": kind("bee", 0.6, 0.7),
  "minecraft:polar_bear": kind("polar_bear", 1.4, 1.4),
  "minecraft:llama": kind("llama", 1.87, 0.9),
  "minecraft:trader_llama": kind("llama", 1.87, 0.9),
  "minecraft:cod": kind("cod", 0.3, 0.5),
  "minecraft:salmon": kind("salmon", 0.4, 0.7),
  "minecraft:armor_stand": kind("armor_stand", 1.975, 0.5),
  "minecraft:item_frame": kind("item_frame", 0.75, 0.75),
  "minecraft:glow_item_frame": kind("item_frame", 0.75, 0.75),
};

export function mobOf(name: string): Kind | null {
  const known = MOBS[name] ?? LEARNED.get(name);
  if (known) return known;
  if (!name.startsWith("minecraft:")) return null;
  if (name === "minecraft:chest_boat" || name.endsWith("_chest_boat")) return kind("chest_boat", 0.5625, 1.375, BOAT);
  if (name === "minecraft:boat" || name.endsWith("_boat")) return kind("boat", 0.5625, 1.375, BOAT);
  if (name === "minecraft:minecart" || name.endsWith("_minecart")) return kind("minecart", 0.7, 0.98, { lift: 0.375 });
  return null;
}

export function boundsOf(name: string, size: number) {
  const known = mobOf(name);
  return { width: (known?.wide ?? 0.6) * size, height: (known?.high ?? 0.6) * size };
}

type Bag = { spots: number[]; normals: number[]; uvs: number[]; list: number[] };
const emptyBag = (): Bag => ({ spots: [], normals: [], uvs: [], list: [] });

function addCube(bag: Bag, cube: number[], place: THREE.Matrix4, wide: number, tall: number) {
  const [u, v, x, y, z, w, h, d, grow = 0, mirror = 0] = cube;
  if (v >= tall || u >= wide) return;
  const left = x - grow, right = x + w + grow, top = y - grow, low = y + h + grow, front = z - grow, back = z + d + grow;
  const [a, b] = mirror ? [right, left] : [left, right];
  const corners = [
    [b, top, front], [b, low, front], [a, low, front], [a, top, back],
    [b, top, back], [b, low, back], [a, low, back], [a, top, front],
  ].map(([cx, cy, cz]) => new THREE.Vector3(cx, cy, cz).applyMatrix4(place));
  const faces: [number[], number, number, number, number][] = [
    [[4, 3, 7, 0], u + d, v, u + d + w, v + d],
    [[1, 2, 6, 5], u + d + w, v + d, u + d + w * 2, v],
    [[7, 3, 6, 2], u, v + d, u + d, v + d + h],
    [[0, 7, 2, 1], u + d, v + d, u + d + w, v + d + h],
    [[4, 0, 1, 5], u + d + w, v + d, u + d * 2 + w, v + d + h],
    [[3, 4, 5, 6], u + d * 2 + w, v + d, u + (d + w) * 2, v + d + h],
  ];
  for (const [which, u0, v0, u1, v1] of faces) {
    if (u0 === u1 || v0 === v1) continue;
    const ends = [[u1, v0], [u0, v0], [u0, v1], [u1, v1]];
    const four = which.map((one, at) => ({ spot: corners[one], uv: ends[at] }));
    if (mirror) four.reverse();
    const normal = four[1].spot.clone().sub(four[0].spot).cross(four[2].spot.clone().sub(four[1].spot)).normalize();
    const start = bag.spots.length / 3;
    for (const { spot, uv } of four) {
      bag.spots.push(spot.x, spot.y, spot.z);
      bag.normals.push(normal.x, normal.y, normal.z);
      bag.uvs.push(uv[0] / wide, 1 - uv[1] / tall);
    }
    bag.list.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
}

function pieceOf(bag: Bag, at: THREE.Vector3, swing: number): Piece {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(bag.spots, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(bag.normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(bag.uvs, 2));
  geometry.setIndex(bag.list);
  geometry.translate(-at.x, -at.y, -at.z);
  return { geometry, at, swing };
}

export function piecesOf(name: string, picture: { width: number; height: number }, look: Pick<Kind, "quarter" | "lift" | "reach"> = {}, still = false): Piece[] {
  const shape = SHAPES[name];
  if (!shape) return [];
  const { wide } = shape;
  const tall = (wide * picture.height) / Math.max(1, picture.width);
  const base = new THREE.Matrix4()
    .makeTranslation(0, look.lift ?? TALL / 16, 0)
    .multiply(new THREE.Matrix4().makeScale(1 / 16, -1 / 16, -1 / 16));
  if (look.quarter) base.multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2));
  const body = emptyBag();
  const limbs: Piece[] = [];
  const walk = (node: Node, above: THREE.Matrix4, bag: Bag) => {
    const size = node.size ?? 1;
    const [x = 0, y = 0, z = 0] = node.at ?? [];
    const [rx = 0, ry = 0, rz = 0] = node.turn ?? [];
    const here = above.clone().multiply(
      new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "ZYX")), new THREE.Vector3(size, size, size)),
    );
    const arm = look.reach && node.at?.[1] === 2;
    if (arm) here.multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    const swing = still || arm ? 0 : (node.swing ?? 0);
    const own = swing ? emptyBag() : bag;
    for (const cube of node.cubes ?? []) addCube(own, cube, here, wide, tall);
    for (const kid of node.kids ?? []) walk(kid, here, own);
    if (swing && own.list.length) limbs.push(pieceOf(own, new THREE.Vector3().setFromMatrixPosition(here), swing));
  };
  walk(shape.root, base, body);
  return body.list.length ? [pieceOf(body, new THREE.Vector3(), 0), ...limbs] : limbs;
}

export function learnMob(name: string, found: { shape: string; like: string }, picture: { width: number; height: number }) {
  if (name.startsWith("minecraft:")) return false;
  if (!found.shape) {
    const like = mobOf(`minecraft:${found.like}`);
    if (like) LEARNED.set(name, { ...like, over: undefined });
    return !!like;
  }
  SHAPES[name] = JSON.parse(found.shape) as Shape;
  const box = new THREE.Box3();
  for (const { geometry, at } of piecesOf(name, picture)) {
    geometry.computeBoundingBox();
    if (geometry.boundingBox) box.union(geometry.boundingBox.translate(at));
    geometry.dispose();
  }
  if (box.isEmpty()) return false;
  const lift = box.min.y < -0.05 ? TALL / 16 - box.min.y : undefined;
  const size = box.getSize(new THREE.Vector3());
  LEARNED.set(name, { shape: name, high: size.y, wide: Math.min(size.x, size.z), lift, own: true });
  return true;
}

export const isOwn = (name: string) => LEARNED.get(name)?.own ?? false;

export type Figure = { pieces: Piece[]; material: THREE.Material; dispose: () => void };

export function pictureOf(url: string): Promise<HTMLImageElement> {
  return new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => done(image);
    image.onerror = () => fail(new Error("picture"));
    image.src = url;
  });
}

export function layerOf(shape: string, image: HTMLImageElement, look: Partial<Kind>, clear: boolean, faded: boolean): Figure {
  const texture = new THREE.Texture(image);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  const seen = (clear ? 0.65 : 1) * (faded ? 0.6 : 1);
  const material = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.1, side: THREE.DoubleSide, transparent: seen < 1, opacity: seen });
  const pieces = piecesOf(shape, { width: image.naturalWidth, height: image.naturalHeight }, look, faded);
  return {
    pieces,
    material,
    dispose: () => {
      for (const one of pieces) one.geometry.dispose();
      texture.dispose();
      material.dispose();
    },
  };
}

export function figureOf(layers: Figure[], shadows: boolean) {
  const figure = new THREE.Group();
  const swings: { mesh: THREE.Mesh; way: number }[] = [];
  for (const { pieces, material } of layers) {
    for (const { geometry, at, swing } of pieces) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(at);
      mesh.castShadow = shadows && !material.transparent;
      mesh.receiveShadow = true;
      mesh.userData.shared = true;
      if (swing) swings.push({ mesh, way: swing });
      figure.add(mesh);
    }
  }
  figure.userData.swings = swings;
  return figure;
}
