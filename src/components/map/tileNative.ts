import * as THREE from "three";
import type { BlockBox } from "../../lib/bindings";
import type { BlockArea } from "../../lib/bindings";
import { onWeb } from "../../lib/bridge";
import type { Bank } from "./tileMesh";

export type Side = { way: number; quads: number; edge: number };
type PartHead = { quads: number; sides: Side[]; sphere: [number, number, number, number]; at: number };
type Head = { box: BlockBox | null; textures: string[]; ground: number | null; parts: (PartHead | null)[]; shapes: number; shaped: number; wide: boolean; cells: number; light: number };
export type NativePart = { quads: number; sides: Side[]; sphere: PartHead["sphere"]; list: Uint32Array };
export type NativeTile = { shapes: Float32Array; box: BlockBox | null; textures: string[]; ground: number | null; parts: (NativePart | null)[]; cells: Uint16Array; light: Uint8Array | null };

const HOST = "http://maptile.localhost";
const WORDS = 6;
const SHAPE = 24;
const SHAPE_BITS = 12;
const SHEET = (1 << SHAPE_BITS) - 1;

let broken = false;

export const drawsNative = () => !onWeb && !broken;

export function openTile(buffer: ArrayBuffer): NativeTile {
  const long = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, long))) as Head;
  const body = 4 + long;
  const parts = head.parts.map((one) => {
    if (!one) return null;
    return { quads: one.quads, sides: one.sides, sphere: one.sphere, list: new Uint32Array(buffer, body + one.at, one.quads * WORDS) };
  });
  const size = head.box ? head.box.width * head.box.height * head.box.depth : 0;
  return {
    box: head.box,
    textures: head.textures,
    ground: head.ground,
    parts,
    shapes: new Float32Array(buffer, body + head.shapes, head.shaped * SHAPE),
    cells: head.wide ? new Uint16Array(buffer.slice(body + head.cells, body + head.cells + size * 2)) : Uint16Array.from(new Uint8Array(buffer, body + head.cells, size)),
    light: size && buffer.byteLength >= body + head.light + size ? new Uint8Array(buffer.slice(body + head.light, body + head.light + size)) : null,
  };
}

async function ask(path: string, body?: Blob): Promise<NativeTile | null> {
  let answer: Response;
  try {
    answer = await fetch(`${HOST}/${path}`, body ? { method: "POST", body } : undefined);
  } catch {
    broken = true;
    return null;
  }
  if (!answer.ok) throw new Error(await answer.text());
  return openTile(await answer.arrayBuffer());
}

export function nativeTile(server: string, area: BlockArea, joined: boolean) {
  return ask(`mesh/${encodeURIComponent(server)}/${encodeURIComponent(JSON.stringify({ area, joined }))}`);
}

export function nativeRedraw(server: string, box: BlockBox, cells: Uint16Array, light: Uint8Array | null, joined: boolean) {
  const { width, height, depth, names, colors, tints, biomes } = box;
  const head = new TextEncoder().encode(JSON.stringify({ joined, width, height, depth, names, colors, tints, biomes }));
  const pieces: BlobPart[] = [new Uint32Array([head.length]), head, cells as Uint16Array<ArrayBuffer>];
  if (light) pieces.push(light as Uint8Array<ArrayBuffer>);
  return ask(`redraw/${encodeURIComponent(server)}/now`, new Blob(pieces));
}

const free = (attribute: THREE.InterleavedBuffer) => {
  (attribute as THREE.InterleavedBuffer & { onUpload: (then: () => void) => void }).onUpload(() => {
    attribute.array = new Uint32Array(0);
  });
};

export function seesSide({ way, edge }: Side, eye: ArrayLike<number>, spot: ArrayLike<number>) {
  if (!way) return true;
  const axis = (way - 1) >> 1;
  const at = eye[12 + axis] - spot[12 + axis];
  return way % 2 ? at > edge : at < edge;
}

function meshesOf(part: NativePart, shapes: Uint32Array, sheets: Uint32Array, material: THREE.Material) {
  const { list, quads } = part;
  const sides = part.sides.length ? part.sides : [{ way: 0, quads, edge: 0 }];
  for (let at = 1; at < list.length; at += WORDS) list[at] = (shapes[list[at] >>> SHAPE_BITS] << SHAPE_BITS) | sheets[list[at] & SHEET];
  const held = new THREE.InstancedInterleavedBuffer(list.slice(), WORDS);
  free(held);
  const [x, y, z, reach] = part.sphere;
  const corners = new THREE.BufferAttribute(new Float32Array(12), 3);
  const order = new THREE.BufferAttribute(new Uint16Array([0, 2, 1, 2, 3, 1]), 1);
  let start = 0;
  return sides.map((side) => {
    const shape = new THREE.InstancedBufferGeometry();
    shape.setAttribute("position", corners);
    shape.setAttribute("quadSpot", new THREE.InterleavedBufferAttribute(held, 3, start * WORDS));
    shape.setAttribute("quadLook", new THREE.InterleavedBufferAttribute(held, 3, start * WORDS + 3));
    shape.setIndex(order);
    shape.instanceCount = side.quads;
    shape.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), reach);
    start += side.quads;
    const mesh = new THREE.Mesh(shape, material);
    if (side.way) {
      mesh.onBeforeRender = (_renderer, _scene, camera) => {
        shape.instanceCount = !(camera instanceof THREE.PerspectiveCamera) || seesSide(side, camera.matrixWorld.elements, mesh.matrixWorld.elements) ? side.quads : 0;
      };
      mesh.onBeforeShadow = () => {
        shape.instanceCount = side.quads;
      };
    }
    return mesh;
  });
}

export function nativeGroup(tile: NativeTile, bank: Bank) {
  const group = new THREE.Group();
  const sheets = Uint32Array.from([0, ...tile.textures.map((key) => bank.sheet(key))]);
  const shapes = bank.shapes.take(tile.shapes);
  const kinds: [THREE.Material, boolean][] = [[bank.quick.solid, true], [bank.quick.plants, true], [bank.quick.clear, false]];
  tile.parts.forEach((part, at) => {
    if (!part) return;
    const [material, cast] = kinds[at];
    for (const mesh of meshesOf(part, shapes, sheets, material)) {
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      if (cast) mesh.customDepthMaterial = bank.quick.depth;
      group.add(mesh);
    }
  });
  return group;
}
