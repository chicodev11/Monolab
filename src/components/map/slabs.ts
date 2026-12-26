import * as THREE from "three";
import { WORDS, seesSide, type Bounds, type Piece, type PiecePart, type Side } from "./tileNative";
import type { Bank } from "./tileMesh";

export const CHUNK = 16;
export const SLAB = 128;
export const LOAD = 22;
export const DROP = 25;
export const BATCH = 4;
const LOWEST = 2048;
const WAIT_MS = 160;
const WORK_MS = 5;
const INNER = 3;
const SIDE = SLAB / CHUNK;

export type Merged = { list: Uint32Array; sides: Side[]; bounds: Bounds };

export function merge(parts: PiecePart[]): Merged | null {
  if (!parts.length) return null;
  const list = new Uint32Array(parts.reduce((sum, one) => sum + one.list.length, 0));
  const bounds: Bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const starts = parts.map(() => 0);
  const sides: Side[] = [];
  let at = 0;
  for (const { bounds: one } of parts)
    for (let axis = 0; axis < 3; axis++) {
      bounds[axis] = Math.min(bounds[axis], one[axis]);
      bounds[axis + 3] = Math.max(bounds[axis + 3], one[axis + 3]);
    }
  for (let way = 0; way < 7; way++) {
    let quads = 0;
    let edge = way % 2 ? Infinity : -Infinity;
    parts.forEach((part, index) => {
      const side = part.sides.find((one) => one.way === way);
      if (!side) return;
      const from = starts[index];
      starts[index] = from + side.quads * WORDS;
      list.set(part.list.subarray(from, starts[index]), at);
      at += side.quads * WORDS;
      quads += side.quads;
      edge = way % 2 ? Math.min(edge, side.edge) : Math.max(edge, side.edge);
    });
    if (quads) sides.push({ way, quads, edge: way ? edge : 0 });
  }
  return { list, sides, bounds };
}

export function byHeight(list: Uint32Array) {
  const level = (at: number) => (list[at] >>> 16) & 0xfff;
  const starts = new Uint32Array(4097);
  for (let at = 0; at < list.length; at += WORDS) starts[level(at) + 1] += WORDS;
  for (let at = 1; at < starts.length; at++) starts[at] += starts[at - 1];
  const out = new Uint32Array(list.length);
  for (let at = 0; at < list.length; at += WORDS) {
    const y = level(at);
    for (let word = 0; word < WORDS; word++) out[starts[y] + word] = list[at + word];
    starts[y] += WORDS;
  }
  return out;
}

export function disc(reach: number) {
  const out: [number, number][] = [];
  for (let x = -reach; x <= reach; x++) for (let z = -reach; z <= reach; z++) if (x * x + z * z <= reach * reach) out.push([x, z]);
  return out.sort((a, b) => a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2);
}

export function batches(wanted: readonly [number, number][], most: number) {
  const out = new Map<string, [number, number][]>();
  for (const one of wanted) {
    const key = `${Math.floor(one[0] / BATCH)},${Math.floor(one[1] / BATCH)}`;
    const found = out.get(key);
    if (found) found.push(one);
    else if (out.size < most) out.set(key, [one]);
  }
  return [...out.values()];
}

const free = (attribute: THREE.InterleavedBuffer) => {
  (attribute as THREE.InterleavedBuffer & { onUpload: (then: () => void) => void }).onUpload(() => {
    attribute.array = new Uint32Array(0);
  });
};

const ORDER = new THREE.BufferAttribute(new Uint16Array([0, 2, 1, 2, 3, 1]), 1);
const CORNERS = new THREE.BufferAttribute(new Float32Array(12), 3);

function meshesOf({ list, sides, bounds }: Merged, material: THREE.Material) {
  const held = new THREE.InstancedInterleavedBuffer(list, WORDS);
  free(held);
  const low = new THREE.Vector3(bounds[0], bounds[1], bounds[2]);
  const middle = new THREE.Vector3(bounds[3], bounds[4], bounds[5]).add(low).multiplyScalar(0.5);
  const reach = middle.distanceTo(low);
  let start = 0;
  return sides.map((side) => {
    const shape = new THREE.InstancedBufferGeometry();
    shape.setAttribute("position", CORNERS);
    shape.setAttribute("quadSpot", new THREE.InterleavedBufferAttribute(held, 3, start * WORDS));
    shape.setAttribute("quadLook", new THREE.InterleavedBufferAttribute(held, 3, start * WORDS + 3));
    shape.setIndex(ORDER);
    shape.instanceCount = side.quads;
    shape.boundingSphere = new THREE.Sphere(middle, reach);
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

type Slab = { key: string; x: number; z: number; group: THREE.Group; inside: THREE.Group | null; pieces: Map<string, Piece["parts"]>; since: number; urgent: boolean };

export class Slabs {
  readonly group = new THREE.Group();
  readonly shown = new Set<string>();
  private slabs = new Map<string, Slab>();
  private dirty = new Set<Slab>();
  private inner = false;
  private hidden: (key: string) => boolean = () => false;
  constructor(private bank: Bank, private origin: { x: number; z: number }) {}

  get waiting() {
    return this.dirty.size > 0;
  }

  static slabOf(x: number, z: number) {
    return `${Math.floor(x / SIDE)},${Math.floor(z / SIDE)}`;
  }

  put(x: number, z: number, piece: Piece, urgent = false) {
    const [sx, sz] = [Math.floor(x / SIDE), Math.floor(z / SIDE)];
    const key = `${sx},${sz}`;
    let slab = this.slabs.get(key);
    if (!slab) {
      slab = { key, x: sx, z: sz, group: new THREE.Group(), inside: null, pieces: new Map(), since: 0, urgent: false };
      slab.group.position.set(sx * SLAB - this.origin.x, -LOWEST, sz * SLAB - this.origin.z);
      slab.group.visible = !this.hidden(key);
      this.group.add(slab.group);
      this.slabs.set(key, slab);
    }
    slab.pieces.set(`${x},${z}`, piece.parts);
    this.soil(slab, urgent);
  }

  drop(x: number, z: number) {
    const slab = this.slabs.get(Slabs.slabOf(x, z));
    const key = `${x},${z}`;
    if (!slab?.pieces.delete(key)) return;
    if (slab.pieces.size) {
      this.soil(slab, false);
      return;
    }
    this.shown.delete(key);
    this.clear(slab);
    this.group.remove(slab.group);
    this.slabs.delete(slab.key);
    this.dirty.delete(slab);
  }

  private soil(slab: Slab, urgent: boolean) {
    if (!this.dirty.has(slab)) slab.since = performance.now();
    slab.urgent ||= urgent;
    this.dirty.add(slab);
  }

  private clear(slab: Slab) {
    for (const group of [slab.group, slab.inside]) group?.traverse((one) => one instanceof THREE.Mesh && one.geometry.dispose());
    slab.group.clear();
    slab.inside = null;
  }

  private fill(slab: Slab, from: number, into: THREE.Group) {
    const kinds: [THREE.Material, boolean][] = [[this.bank.quick.solid, true], [this.bank.quick.plants, true], [this.bank.quick.clear, false]];
    kinds.forEach(([material, cast], kind) => {
      const merged = merge([...slab.pieces.values()].flatMap((parts) => parts[from + kind] ?? []));
      if (!merged) return;
      if (!cast) merged.list = byHeight(merged.list);
      for (const mesh of meshesOf(merged, material)) {
        mesh.castShadow = cast && !from;
        mesh.receiveShadow = true;
        if (cast) mesh.customDepthMaterial = this.bank.quick.depth;
        into.add(mesh);
      }
    });
  }

  private lookInside(slab: Slab) {
    if (!this.inner) {
      if (slab.inside) slab.inside.visible = false;
      return;
    }
    if (!slab.inside) {
      slab.inside = new THREE.Group();
      this.fill(slab, INNER, slab.inside);
      slab.group.add(slab.inside);
    }
    slab.inside.visible = true;
  }

  inside(on: boolean) {
    if (on === this.inner) return false;
    this.inner = on;
    for (const slab of this.slabs.values()) this.lookInside(slab);
    return true;
  }

  hide(hidden: (key: string) => boolean) {
    this.hidden = hidden;
    for (const slab of this.slabs.values()) slab.group.visible = !hidden(slab.key);
  }

  visible(key: string) {
    return this.slabs.get(key)?.group.visible ?? false;
  }

  work(x: number, z: number, loading: (slab: string) => boolean): string[] {
    if (!this.dirty.size) return [];
    const now = performance.now();
    const far = (one: Slab) => Math.hypot((one.x + 0.5) * SLAB - x, (one.z + 0.5) * SLAB - z);
    const ripe = [...this.dirty].filter((one) => one.urgent || now - one.since > WAIT_MS || !loading(one.key));
    ripe.sort((a, b) => Number(b.urgent) - Number(a.urgent) || far(a) - far(b));
    const placed: string[] = [];
    for (const slab of ripe) {
      this.clear(slab);
      this.fill(slab, 0, slab.group);
      this.lookInside(slab);
      this.dirty.delete(slab);
      slab.urgent = false;
      for (let at = 0; at < SIDE * SIDE; at++) {
        const key = `${slab.x * SIDE + (at % SIDE)},${slab.z * SIDE + Math.floor(at / SIDE)}`;
        if (slab.pieces.has(key)) {
          this.shown.add(key);
          placed.push(key);
        } else this.shown.delete(key);
      }
      if (performance.now() - now > WORK_MS) break;
    }
    return placed;
  }

  dispose() {
    for (const slab of this.slabs.values()) this.clear(slab);
    this.slabs.clear();
    this.dirty.clear();
    this.shown.clear();
    this.group.clear();
    this.group.removeFromParent();
  }
}
