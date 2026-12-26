import * as THREE from "three";
import type { SurfaceTile } from "../../lib/bindings";
import { coarseTop, columnsOf, farPlan, heightsOf, outdated, REGION, spanOf, type FarWant, type Spot } from "./farPlan";
import { KNOWN, type Air } from "./tileMesh";

const AT_ONCE = 4;
const MASK = 64;
const RETRY_MS = 15000;

type FarTile = { step: number; meshes: THREE.Mesh[]; heights: Int16Array | null; tall: number };
type Square = { x: number; z: number; size: number };
const ORDER = new THREE.BufferAttribute(new Uint16Array([0, 2, 1, 2, 3, 1]), 1);
const CORNERS = new THREE.BufferAttribute(new Float32Array(12), 3);

const VERTEX = `attribute uvec3 column;
uniform float airCut;
varying vec3 vTone;
varying vec3 vSpot;
varying float vSliced;
varying float vShade;
void main() {
  float wide = float(1u << (column.z >> 24));
  float across = float(gl_VertexID & 1);
  float down = float(gl_VertexID >> 1);
  uint way = column.x >> 16;
  vec2 cell = vec2(column.x & 255u, column.x >> 8 & 255u);
  float top = float(column.y & 65535u) - 4096.0;
  float bottom = float(column.y >> 16) - 4096.0;
  vec2 flat2 = way == 0u ? vec2(across, down) : way == 1u ? vec2(1.0, across) : way == 2u ? vec2(0.0, across) : way == 3u ? vec2(across, 1.0) : vec2(across, 0.0);
  vec2 along = (cell + flat2) * wide;
  vec4 spot = modelMatrix * vec4(along.x, way == 0u ? top : mix(top, bottom, down), along.y, 1.0);
  vSliced = spot.y > airCut ? 1.0 : 0.0;
  spot.y = min(spot.y, airCut) - 0.15;
  vShade = way == 0u ? 1.0 : way < 3u ? 0.6 : 0.8;
  vTone = vec3(column.z >> 16 & 255u, column.z >> 8 & 255u, column.z & 255u) / 255.0;
  vSpot = spot.xyz;
  gl_Position = projectionMatrix * viewMatrix * spot;
}`;
const FRAGMENT = `${KNOWN}uniform vec3 airLight;
uniform vec3 airHaze;
uniform vec2 airFocus;
uniform vec2 airRange;
uniform sampler2D mask;
uniform vec2 maskAt;
uniform float tileSize;
varying vec3 vTone;
varying vec3 vSpot;
varying float vSliced;
varying float vShade;
void main() {
  vec2 cell = floor((vSpot.xz - maskAt) / tileSize);
  if (min(cell.x, cell.y) >= 0.0 && max(cell.x, cell.y) < ${MASK.toFixed(1)} && texture2D(mask, (cell + 0.5) / ${MASK.toFixed(1)}).r > 0.5) discard;
  vec3 shine = clamp(mix(airLight, vec3(0.75), 0.04), 0.0, 1.0);
  vec3 dim = 1.0 - shine;
  shine = mix(shine, 1.0 - dim * dim * dim * dim, 0.6);
  vec3 color = pow(mix(vTone, vec3(0.2, 0.2, 0.22), vSliced * 0.85), vec3(2.2)) * pow(shine * vShade * 1.1, vec3(2.2));
  color = max(mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), color, 1.12), 0.0);
  color = dimmed(color, vSpot.xz);
  float away = min(distance(vSpot.xz, airFocus), distance(vSpot.xz, cameraPosition.xz));
  gl_FragColor = vec4(mix(color, airHaze, smoothstep(airRange.x, airRange.y, away)), 1.0);
  #include <colorspace_fragment>
}`;

export class FarView {
  readonly group = new THREE.Group();
  span = 0;
  landed = 0;
  private spots: Spot[] = [];
  private tiles = new Map<string, FarTile>();
  private later = new Map<string, number>();
  private wants: FarWant[] = [];
  private busy = new Set<string>();
  private stale = new Set<string>();
  private closed = false;
  private corner = { x: 0, z: 0 };
  private bits = new Uint8Array(MASK * MASK);
  private mask = new THREE.DataTexture(this.bits, MASK, MASK, THREE.RedFormat);
  private material: THREE.ShaderMaterial;
  constructor(
    private read: (rx: number, rz: number, step: number) => Promise<SurfaceTile | null>,
    private origin: { x: number; z: number },
    private tile: number,
    air: Air,
    private changed: () => void,
  ) {
    this.mask.needsUpdate = true;
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { airCut: air.cut, airLight: air.light, airHaze: air.haze, airFocus: air.focus, airRange: air.range, airKnown: air.known, airKnownAt: air.knownAt, mask: { value: this.mask }, maskAt: { value: new THREE.Vector2() }, tileSize: { value: tile } },
    });
  }

  know(spots: Spot[]) {
    this.spots = spots;
    this.span = spanOf(spots);
  }

  top(x: number, z: number) {
    const [rx, rz] = [Math.floor(x / REGION), Math.floor(z / REGION)];
    const tile = this.tiles.get(`${rx},${rz}`);
    return tile?.heights ? coarseTop(tile.heights, tile.tall, x - rx * REGION, z - rz * REGION) : null;
  }

  covers(keys: string[], x: number, z: number) {
    const ax = Math.floor(x / this.tile) - (MASK >> 1);
    const az = Math.floor(z / this.tile) - (MASK >> 1);
    this.bits.fill(0);
    for (const key of keys) {
      const [tx, tz] = key.split(",").map(Number);
      if (tx >= ax && tz >= az && tx < ax + MASK && tz < az + MASK) this.bits[(tz - az) * MASK + tx - ax] = 255;
    }
    this.mask.needsUpdate = true;
    this.corner = { x: ax, z: az };
    for (const tile of this.tiles.values()) this.veil(tile);
    (this.material.uniforms.maskAt.value as THREE.Vector2).set(ax * this.tile - this.origin.x, az * this.tile - this.origin.z);
  }

  move(x: number, z: number, reach: number, high: number) {
    this.wants = farPlan(this.spots, x, z, reach, high);
    const keep = new Set(farPlan(this.spots, x, z, reach * 1.25).map((one) => one.key));
    for (const [key, tile] of this.tiles) {
      if (keep.has(key)) continue;
      this.remove(tile);
      this.tiles.delete(key);
    }
    this.pump();
  }

  again() {
    this.stale = new Set([...this.tiles.keys(), ...this.busy]);
    this.pump();
  }

  private pump() {
    const now = Date.now();
    for (const one of this.wants) {
      if (this.busy.size >= AT_ONCE) return;
      if (this.busy.has(one.key) || (this.later.get(one.key) ?? 0) > now || !(this.stale.has(one.key) || outdated(this.tiles.get(one.key)?.step, one.step))) continue;
      this.busy.add(one.key);
      this.stale.delete(one.key);
      void this.read(one.rx, one.rz, one.step)
        .then((found) => {
          const still = this.wants.find((each) => each.key === one.key);
          if (this.closed || !still) return;
          const old = this.tiles.get(one.key);
          const tile = { step: one.step, meshes: found ? this.build(one, found) : [], heights: found ? heightsOf(found.heights) : null, tall: found?.step ?? one.step };
          this.landed += 1;
          this.tiles.set(one.key, tile);
          this.veil(tile);
          if (old) this.remove(old);
          this.changed();
        })
        .catch(() => this.later.set(one.key, Date.now() + RETRY_MS))
        .finally(() => {
          this.busy.delete(one.key);
          if (!this.closed) this.pump();
        });
    }
  }

  private veil(tile: FarTile) {
    for (const mesh of tile.meshes) {
      const { x, z, size } = mesh.userData as Square;
      const [ax, az, cells] = [x / this.tile - this.corner.x, z / this.tile - this.corner.z, size / this.tile];
      let open = ax < 0 || az < 0 || ax + cells > MASK || az + cells > MASK || cells < 1;
      for (let at = 0; !open && at < cells * cells; at++) open = !this.bits[(az + Math.floor(at / cells)) * MASK + ax + (at % cells)];
      mesh.visible = open;
    }
  }

  private build(one: FarWant, found: SurfaceTile) {
    const { list, parts } = columnsOf(found.step, found.heights, found.colors);
    if (!parts.length) return [];
    const held = new THREE.InstancedInterleavedBuffer(list, 3);
    (held as unknown as { onUpload: (then: () => void) => void }).onUpload(() => {
      held.array = new Uint32Array(0);
    });
    return parts.map((part) => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute("position", CORNERS);
      geometry.setAttribute("column", new THREE.InterleavedBufferAttribute(held, 3, part.start * 3));
      geometry.setIndex(ORDER);
      geometry.instanceCount = part.quads;
      const middle = new THREE.Vector3(part.x + part.size / 2, (part.low + part.high) / 2, part.z + part.size / 2);
      geometry.boundingSphere = new THREE.Sphere(middle, Math.hypot(part.size / 2, part.size / 2, (part.high - part.low) / 2) + 1);
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.position.set(one.rx * REGION - this.origin.x, 0, one.rz * REGION - this.origin.z);
      mesh.userData = { x: one.rx * REGION + part.x, z: one.rz * REGION + part.z, size: part.size } satisfies Square;
      this.group.add(mesh);
      return mesh;
    });
  }

  private remove(tile: FarTile) {
    for (const mesh of tile.meshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
  }

  dispose() {
    this.closed = true;
    for (const tile of this.tiles.values()) this.remove(tile);
    this.material.dispose();
    this.mask.dispose();
  }
}