import * as THREE from "three";
import { dispose } from "./BlockView3D";

type Cell = [number, number, number];
type Change = { at: Cell; place: boolean; born: number; first: number };

const OUT = 0.03;
const SHOWN_MS = 1500;
const LONGEST_MS = 6000;
const MOST = 512;
const PLACED = 0x46a758;
const BROKEN = 0xe5484d;
const SIDES: Cell[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;

export function outlineOf(cells: Cell[]): number[] {
  const full = new Set(cells.map(([x, y, z]) => keyOf(x, y, z)));
  const has = (x: number, y: number, z: number) => full.has(keyOf(x, y, z));
  const corner = (x: number, y: number, z: number) => {
    const pull = [0, 0, 0];
    for (const dx of [-1, 0])
      for (const dy of [-1, 0])
        for (const dz of [-1, 0]) {
          if (!has(x + dx, y + dy, z + dz)) continue;
          pull[0] += dx ? -1 : 1;
          pull[1] += dy ? -1 : 1;
          pull[2] += dz ? -1 : 1;
        }
    return [x - Math.sign(pull[0]) * OUT, y - Math.sign(pull[1]) * OUT, z - Math.sign(pull[2]) * OUT];
  };
  const seen = new Set<string>();
  const points: number[] = [];
  for (const cell of cells)
    for (let along = 0; along < 3; along++) {
      const [u, v] = [(along + 1) % 3, (along + 2) % 3];
      for (const du of [0, 1])
        for (const dv of [0, 1]) {
          const from: Cell = [...cell];
          from[u] += du;
          from[v] += dv;
          const key = `${along}:${keyOf(...from)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const beside = (a: number, b: number) => {
            const one: Cell = [...from];
            one[u] -= a;
            one[v] -= b;
            return has(...one);
          };
          const around = [beside(0, 0), beside(1, 0), beside(1, 1), beside(0, 1)];
          const count = around.filter(Boolean).length;
          if (count === 4 || (count === 2 && around[0] !== around[2])) continue;
          const to: Cell = [...from];
          to[along] += 1;
          points.push(...corner(...from), ...corner(...to));
        }
    }
  return points;
}

export class ChangeLines {
  readonly group = new THREE.Group();
  private changes = new Map<string, Change>();
  private stale = false;

  constructor(private origin: { x: number; z: number }) {}

  add(x: number, y: number, z: number, place: boolean, now: number) {
    const key = keyOf(x, y, z);
    this.changes.delete(key);
    this.changes.set(key, { at: [x, y, z], place, born: now, first: now });
    if (this.changes.size > MOST) this.changes.delete(this.changes.keys().next().value ?? "");
    const seen = new Set([key]);
    const next: Cell[] = [[x, y, z]];
    for (let at = 0; at < next.length; at++)
      for (const side of SIDES) {
        const spot = next[at].map((one, axis) => one + side[axis]) as Cell;
        const id = keyOf(...spot);
        const other = this.changes.get(id);
        if (!other || other.place !== place || seen.has(id)) continue;
        seen.add(id);
        next.push(spot);
        other.born = Math.max(other.born, Math.min(now, other.first + LONGEST_MS - SHOWN_MS));
      }
    this.stale = true;
  }

  step(now: number) {
    for (const [key, one] of this.changes)
      if (now - one.born > SHOWN_MS) {
        this.changes.delete(key);
        this.stale = true;
      }
    if (this.stale) this.rebuild();
    return this.changes.size > 0;
  }

  clear() {
    this.changes.clear();
    this.rebuild();
  }

  private rebuild() {
    this.stale = false;
    for (const one of [...this.group.children]) {
      this.group.remove(one);
      dispose(one);
    }
    for (const place of [true, false]) {
      const cells = [...this.changes.values()].filter((one) => one.place === place).map((one) => one.at);
      if (!cells.length) continue;
      const [ox, oy, oz] = cells[0];
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(outlineOf(cells.map(([x, y, z]) => [x - ox, y - oy, z - oz])), 3));
      const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: place ? PLACED : BROKEN }));
      lines.position.set(ox - this.origin.x, oy, oz - this.origin.z);
      this.group.add(lines);
    }
  }
}
