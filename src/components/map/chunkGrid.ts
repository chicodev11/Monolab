import * as THREE from "three";

const REACH = 6;
const STEP = 2;
const WIDE_STEP = 8;
const LIFT = 0.08;
const INSET = 1;
const PLAIN = [1, 1, 1, 0.45];
const REGION = [1, 1, 1, 1];
const LOADED = [0.31, 0.78, 1, 1];
const FORCED = [1, 0.67, 0.16, 1];

export type GridShow = { grid: boolean; loaded: number[]; forced: number[] };
type Height = (x: number, z: number) => number | null;

export function gridPoints(show: GridShow, x: number, z: number, height: Height) {
  const spots: number[] = [];
  const colors: number[] = [];
  const put = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, color: number[]) => {
    spots.push(ax, ay, az, bx, by, bz);
    colors.push(...color, ...color);
  };
  const line = (fromX: number, fromZ: number, long: number, alongX: boolean, color: number[], stride = STEP) => {
    let last: number | null = null;
    for (let at = 0; at < long; at += stride) {
      const size = Math.min(stride, long - at);
      const [ax, az] = alongX ? [fromX + at, fromZ] : [fromX, fromZ + at];
      const top = height(ax, az);
      const y = top === null ? null : top + LIFT;
      if (y !== null) {
        if (last !== null && last !== y) put(ax, last, az, ax, y, az, color);
        put(ax, y, az, alongX ? ax + size : ax, y, alongX ? az : az + size, color);
      }
      last = y;
    }
  };
  const cx = Math.floor(x / 16);
  const cz = Math.floor(z / 16);
  if (show.grid) {
    const long = (REACH * 2 + 1) * 16;
    for (let step = -REACH; step <= REACH + 1; step += 1) {
      line((cx + step) * 16, (cz - REACH) * 16, long, false, (cx + step) % 32 === 0 ? REGION : PLAIN);
      line((cx - REACH) * 16, (cz + step) * 16, long, true, (cz + step) % 32 === 0 ? REGION : PLAIN);
    }
  }
  const fills: number[] = [];
  const fillColors: number[] = [];
  const fill = (left: number, top: number, color: number[]) => {
    const middle = height(left + 8, top + 8);
    if (middle === null) return;
    const corner = (x: number, z: number) => [x, (height(Math.min(x, left + 15), Math.min(z, top + 15)) ?? middle) + LIFT, z];
    const [a, b, c, d] = [corner(left, top), corner(left + 16, top), corner(left, top + 16), corner(left + 16, top + 16)];
    fills.push(...a, ...c, ...b, ...b, ...c, ...d);
    for (let at = 0; at < 6; at++) fillColors.push(color[0], color[1], color[2]);
  };
  const boxes = (list: number[], color: number[]) => {
    for (let at = 0; at + 1 < list.length; at += 2) {
      const stride = Math.abs(list[at] - cx) > REACH || Math.abs(list[at + 1] - cz) > REACH ? WIDE_STEP : STEP;
      const [left, top, side] = [list[at] * 16 + INSET, list[at + 1] * 16 + INSET, 16 - INSET * 2];
      fill(list[at] * 16, list[at + 1] * 16, color);
      line(left, top, side, true, color, stride);
      line(left, top + side, side, true, color, stride);
      line(left, top, side, false, color, stride);
      line(left + side, top, side, false, color, stride);
    }
  };
  boxes(show.loaded, LOADED);
  boxes(show.forced, FORCED);
  return { spots, colors, fills, fillColors };
}

export class ChunkGrid {
  readonly group = new THREE.Group();
  private areas = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.24, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false }),
  );
  private lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, fog: false }));
  private last = "";
  private seen: GridShow | null = null;

  constructor() {
    this.lines.frustumCulled = false;
    this.areas.frustumCulled = false;
    this.areas.renderOrder = 1;
    this.lines.renderOrder = 2;
    this.group.add(this.areas, this.lines);
    this.group.visible = false;
  }

  update(show: GridShow, x: number, z: number, stamp: string, origin: { x: number; z: number }, height: Height): boolean {
    const on = show.grid || show.loaded.length > 0 || show.forced.length > 0;
    if (!on) {
      const was = this.group.visible;
      this.group.visible = false;
      this.last = "";
      return was;
    }
    const key = `${Math.floor(x / 16)},${Math.floor(z / 16)},${stamp}`;
    if (key === this.last && show === this.seen) return false;
    this.last = key;
    this.seen = show;
    const { spots, colors, fills, fillColors } = gridPoints(show, x, z, height);
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry();
    this.lines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(spots, 3));
    this.lines.geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));
    this.areas.geometry.dispose();
    this.areas.geometry = new THREE.BufferGeometry();
    this.areas.geometry.setAttribute("position", new THREE.Float32BufferAttribute(fills, 3));
    this.areas.geometry.setAttribute("color", new THREE.Float32BufferAttribute(fillColors, 3));
    this.areas.visible = fills.length > 0;
    this.group.position.set(-origin.x, 0, -origin.z);
    this.group.visible = true;
    return true;
  }

  dispose() {
    this.areas.geometry.dispose();
    this.areas.material.dispose();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}
