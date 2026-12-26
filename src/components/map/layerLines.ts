import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { geoOf, num, type LayerView } from "./extLayers";

const REACH = 1_200;
const CELL = 128;
const STEP = 4;
const LIFT = 0.35;
const MOST_SPOTS = 60_000;
type Height = (x: number, z: number) => number | null;

export function layerSpots(layers: LayerView[], x: number, z: number, height: Height) {
  const lines = new Map<number, { spots: number[]; colors: number[] }>();
  const fills: number[] = [];
  const fillColors: number[] = [];
  const paint = new THREE.Color();
  let left = MOST_SPOTS;
  const put = (width: number, a: number[], b: number[]) => {
    let kept = lines.get(width);
    if (!kept) lines.set(width, (kept = { spots: [], colors: [] }));
    kept.spots.push(...a, ...b);
    kept.colors.push(paint.r, paint.g, paint.b, paint.r, paint.g, paint.b);
  };
  const along = (width: number, ax: number, az: number, bx: number, bz: number) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / STEP));
    let last: number[] | null = null;
    for (let at = 0; at <= steps && left > 0; at += 1) {
      const [px, pz] = [ax + ((bx - ax) * at) / steps, az + ((bz - az) * at) / steps];
      const near = Math.abs(px - x) <= REACH && Math.abs(pz - z) <= REACH;
      const top = near ? height(px, pz) : null;
      if (near) left -= 1;
      const spot: number[] | null = top === null ? null : [px, top + LIFT, pz];
      if (spot && last) put(width, last, spot);
      last = spot;
    }
  };
  for (const view of layers) {
    for (const shape of view.layer.shapes) {
      if (shape.kind === "point") continue;
      const { box, edges, runs } = geoOf(shape);
      paint.set(shape.color);
      if (shape.kind === "line" && shape.high.length) {
        for (let at = 0; at + 1 < shape.high.length; at += 1) {
          put(shape.width, [num(shape.at, at * 2), num(shape.high, at) + LIFT, num(shape.at, at * 2 + 1)], [num(shape.at, at * 2 + 2), num(shape.high, at + 1) + LIFT, num(shape.at, at * 2 + 3)]);
        }
        continue;
      }
      if (box[2] < x - REACH || box[3] < z - REACH || box[0] > x + REACH || box[1] > z + REACH) continue;
      for (let at = 0; at < edges.length; at += 4) along(shape.kind === "line" ? shape.width : 3, edges[at], edges[at + 1], edges[at + 2], edges[at + 3]);
      for (let at = 0; at < runs.length; at += 4) {
        for (let cx = Math.max(runs[at], Math.floor((x - REACH) / 16) * 16); cx < Math.min(runs[at + 2], x + REACH) && left > 0; cx += 16) {
          const cz = runs[at + 1];
          if (Math.abs(cz - z) > REACH) continue;
          const middle = height(cx + 8, cz + 8);
          left -= 5;
          if (middle === null) continue;
          const spot = (px: number, pz: number) => [px, (height(Math.min(px, cx + 15), Math.min(pz, cz + 15)) ?? middle) + LIFT, pz];
          const [a, b, c, d] = [spot(cx, cz), spot(cx + 16, cz), spot(cx, cz + 16), spot(cx + 16, cz + 16)];
          fills.push(...a, ...c, ...b, ...b, ...c, ...d);
          for (let turn = 0; turn < 6; turn += 1) fillColors.push(paint.r, paint.g, paint.b);
        }
      }
    }
  }
  return { lines, fills, fillColors };
}

export class LayerLines {
  readonly group = new THREE.Group();
  private areas = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false }),
  );
  private made: LineSegments2[] = [];
  private last = "";
  private seen: LayerView[] | null = null;

  constructor() {
    this.areas.frustumCulled = false;
    this.areas.renderOrder = 3;
    this.group.add(this.areas);
  }

  private clear() {
    for (const one of this.made) {
      this.group.remove(one);
      one.geometry.dispose();
      one.material.dispose();
    }
    this.made = [];
    this.areas.geometry.dispose();
    this.areas.geometry = new THREE.BufferGeometry();
    this.areas.visible = false;
  }

  update(layers: LayerView[], x: number, z: number, stamp: string, origin: { x: number; z: number }, height: Height): boolean {
    const key = layers.length ? `${Math.floor(x / CELL)},${Math.floor(z / CELL)},${stamp}` : "";
    if (key === this.last && (layers === this.seen || !layers.length)) return false;
    this.last = key;
    this.seen = layers;
    this.clear();
    const { lines, fills, fillColors } = layerSpots(layers, x, z, height);
    for (const [width, { spots, colors }] of lines) {
      for (let at = 0; at < spots.length; at += 3) {
        spots[at] -= origin.x;
        spots[at + 2] -= origin.z;
      }
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(spots);
      geometry.setColors(colors);
      const line = new LineSegments2(geometry, new LineMaterial({ vertexColors: true, linewidth: width, transparent: true, depthTest: false, depthWrite: false, fog: false }));
      line.frustumCulled = false;
      line.renderOrder = 4;
      this.made.push(line);
      this.group.add(line);
    }
    if (fills.length) {
      for (let at = 0; at < fills.length; at += 3) {
        fills[at] -= origin.x;
        fills[at + 2] -= origin.z;
      }
      this.areas.geometry.setAttribute("position", new THREE.Float32BufferAttribute(fills, 3));
      this.areas.geometry.setAttribute("color", new THREE.Float32BufferAttribute(fillColors, 3));
      this.areas.visible = true;
    }
    return true;
  }

  dispose() {
    this.clear();
    this.areas.geometry.dispose();
    this.areas.material.dispose();
  }
}
