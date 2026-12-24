import * as THREE from "three";
import type { SurfaceTile } from "../../lib/bindings";
import { coarseMesh, farPlan, outdated, REGION, spanOf, type FarWant, type Spot } from "./farPlan";
import { KNOWN, type Air } from "./tileMesh";

const AT_ONCE = 4;
const MASK = 32;
const RETRY_MS = 15000;

type FarTile = { step: number; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null };

const VERTEX = `attribute vec3 tone;
uniform float airCut;
varying vec3 vTone;
varying vec3 vSpot;
varying float vSliced;
void main() {
  vec4 spot = modelMatrix * vec4(position, 1.0);
  vSliced = spot.y > airCut ? 1.0 : 0.0;
  spot.y = min(spot.y, airCut) - 0.6;
  vTone = tone;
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
void main() {
  vec2 cell = floor((vSpot.xz - maskAt) / tileSize);
  if (min(cell.x, cell.y) >= 0.0 && max(cell.x, cell.y) < ${MASK.toFixed(1)} && texture2D(mask, (cell + 0.5) / ${MASK.toFixed(1)}).r > 0.5) discard;
  vec3 shine = clamp(mix(airLight, vec3(0.75), 0.04), 0.0, 1.0);
  vec3 dim = 1.0 - shine;
  shine = mix(shine, 1.0 - dim * dim * dim * dim, 0.6);
  vec3 color = pow(mix(vTone, vec3(0.2, 0.2, 0.22), vSliced * 0.85), vec3(2.2)) * pow(shine, vec3(2.2));
  color = dimmed(color, vSpot.xz);
  float away = min(distance(vSpot.xz, airFocus), distance(vSpot.xz, cameraPosition.xz));
  gl_FragColor = vec4(mix(color, airHaze, smoothstep(airRange.x, airRange.y, away)), 1.0);
  #include <colorspace_fragment>
}`;

export class FarView {
  readonly group = new THREE.Group();
  span = 0;
  private spots: Spot[] = [];
  private tiles = new Map<string, FarTile>();
  private later = new Map<string, number>();
  private wants: FarWant[] = [];
  private busy = new Set<string>();
  private stale = new Set<string>();
  private closed = false;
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

  covers(keys: string[], x: number, z: number) {
    const ax = Math.floor(x / this.tile) - (MASK >> 1);
    const az = Math.floor(z / this.tile) - (MASK >> 1);
    this.bits.fill(0);
    for (const key of keys) {
      const [tx, tz] = key.split(",").map(Number);
      if (tx >= ax && tz >= az && tx < ax + MASK && tz < az + MASK) this.bits[(tz - az) * MASK + tx - ax] = 255;
    }
    this.mask.needsUpdate = true;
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
          this.tiles.set(one.key, { step: one.step, mesh: found ? this.build(one, found) : null });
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

  private build(one: FarWant, found: SurfaceTile) {
    const made = coarseMesh(found.step, found.heights, found.colors);
    if (!made.index.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(made.position, 3));
    geometry.setAttribute("tone", new THREE.BufferAttribute(made.color, 3, true));
    geometry.setIndex(new THREE.BufferAttribute(made.index, 1));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.position.set(one.rx * REGION - this.origin.x, 0, one.rz * REGION - this.origin.z);
    this.group.add(mesh);
    return mesh;
  }

  private remove(tile: FarTile) {
    if (!tile.mesh) return;
    this.group.remove(tile.mesh);
    tile.mesh.geometry.dispose();
  }

  dispose() {
    this.closed = true;
    for (const tile of this.tiles.values()) this.remove(tile);
    this.material.dispose();
    this.mask.dispose();
  }
}