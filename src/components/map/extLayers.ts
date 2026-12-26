import type { ExtLayer, ExtShape } from "../../lib/bindings";

export type LayerView = { key: string; pack: string; layer: ExtLayer };
export type ShapeHit = { view: LayerView; shape: ExtShape };
export type Spot = { x: number; z: number };
type Geo = { box: [number, number, number, number]; edges: number[]; runs: number[]; middle: Spot };

const known = new WeakMap<ExtShape, Geo>();
export const num = (list: readonly (number | null)[], at: number) => list[at] ?? 0;

function chunkGeo(at: readonly (number | null)[]): Pick<Geo, "edges" | "runs" | "middle"> {
  const cells = new Set<string>();
  const rows = new Map<number, number[]>();
  for (let index = 0; index + 1 < at.length; index += 2) {
    const [x, z] = [num(at, index), num(at, index + 1)];
    if (cells.has(`${x},${z}`)) continue;
    cells.add(`${x},${z}`);
    rows.set(z, [...(rows.get(z) ?? []), x]);
  }
  const edges: number[] = [];
  const runs: number[] = [];
  let widest = 0;
  let middle = { x: 0, z: 0 };
  for (const [z, row] of rows) {
    row.sort((a, b) => a - b);
    for (let from = 0; from < row.length; ) {
      let to = from;
      while (row[to + 1] === row[to] + 1) to += 1;
      runs.push(row[from] * 16, z * 16, (row[to] + 1) * 16, (z + 1) * 16);
      if (to - from + 1 > widest) {
        widest = to - from + 1;
        middle = { x: (row[from] + row[to] + 1) * 8, z: z * 16 + 8 };
      }
      from = to + 1;
    }
    for (const x of row) {
      const [left, top] = [x * 16, z * 16];
      if (!cells.has(`${x},${z - 1}`)) edges.push(left, top, left + 16, top);
      if (!cells.has(`${x},${z + 1}`)) edges.push(left, top + 16, left + 16, top + 16);
      if (!cells.has(`${x - 1},${z}`)) edges.push(left, top, left, top + 16);
      if (!cells.has(`${x + 1},${z}`)) edges.push(left + 16, top, left + 16, top + 16);
    }
  }
  return { edges, runs, middle };
}

function lineEdges(at: readonly (number | null)[], closed: boolean) {
  const edges: number[] = [];
  const count = at.length / 2;
  for (let index = 0; index < (closed ? count : count - 1); index += 1) {
    const next = (index + 1) % count;
    edges.push(num(at, index * 2), num(at, index * 2 + 1), num(at, next * 2), num(at, next * 2 + 1));
  }
  return edges;
}

export function geoOf(shape: ExtShape): Geo {
  const had = known.get(shape);
  if (had) return had;
  const scale = shape.kind === "chunks" ? 16 : 1;
  const box: Geo["box"] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let index = 0; index + 1 < shape.at.length; index += 2) {
    const [x, z] = [num(shape.at, index) * scale, num(shape.at, index + 1) * scale];
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], z);
    box[2] = Math.max(box[2], x + (scale > 1 ? scale : 0));
    box[3] = Math.max(box[3], z + (scale > 1 ? scale : 0));
  }
  const middle = { x: (box[0] + box[2]) / 2, z: (box[1] + box[3]) / 2 };
  const made: Geo = shape.kind === "chunks" ? { box, ...chunkGeo(shape.at) } : { box, middle, runs: [], edges: shape.kind === "point" ? [] : lineEdges(shape.at, shape.kind === "area") };
  known.set(shape, made);
  return made;
}

export function layersIn(views: LayerView[], world: string): LayerView[] {
  return views.map((view) => ({ ...view, layer: { ...view.layer, shapes: view.layer.shapes.filter((one) => one.world === world) } })).filter((view) => view.layer.shapes.length);
}

export function boxOf(shapes: ExtShape[]): Geo["box"] | null {
  if (!shapes.length) return null;
  return shapes.map((one) => geoOf(one).box).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

export function awayFrom(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const [dx, dz] = [bx - ax, bz - az];
  const long = dx * dx + dz * dz;
  const part = long ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / long)) : 0;
  return Math.hypot(x - ax - dx * part, z - az - dz * part);
}

function inside(edges: number[], x: number, z: number) {
  let odd = false;
  for (let at = 0; at < edges.length; at += 4) {
    const [ax, az, bx, bz] = [edges[at], edges[at + 1], edges[at + 2], edges[at + 3]];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) odd = !odd;
  }
  return odd;
}

export function hitAt(views: LayerView[], x: number, z: number, reach: number, flat = false): ShapeHit | null {
  let best: ShapeHit | null = null;
  let least = Infinity;
  for (const view of views) {
    for (const shape of view.layer.shapes) {
      if (flat && shape.kind !== "area" && shape.kind !== "chunks") continue;
      const { box, edges, runs } = geoOf(shape);
      if (x < box[0] - reach || z < box[1] - reach || x > box[2] + reach || z > box[3] + reach) continue;
      let rank = Infinity;
      if (shape.kind === "point") {
        const away = Math.hypot(x - box[0], z - box[1]);
        if (away <= reach * 1.6) rank = away / 1000 - 2;
      } else if (shape.kind === "line") {
        for (let at = 0; at < edges.length; at += 4) {
          const away = awayFrom(x, z, edges[at], edges[at + 1], edges[at + 2], edges[at + 3]);
          if (away <= reach) rank = Math.min(rank, away / 1000 - 1);
        }
      } else {
        let on = shape.kind === "area" && inside(edges, x, z);
        for (let at = 0; !on && at < runs.length; at += 4) on = x >= runs[at] && z >= runs[at + 1] && x < runs[at + 2] && z < runs[at + 3];
        if (on) rank = (box[2] - box[0]) * (box[3] - box[1]);
      }
      if (rank < least) [best, least] = [{ view, shape }, rank];
    }
  }
  return best;
}

export type LabelItem = { x: number; y: number; text: string; color: string; dot: boolean };
const MOST_LABELS = 300;

export function placeLabels(items: LabelItem[], wide: number, high: number, long: (text: string) => number) {
  const taken: [number, number, number, number][] = [];
  return items
    .filter((one) => one.x > -20 && one.y > -20 && one.x < wide + 20 && one.y < high + 20)
    .map((one) => {
      if (!one.text || taken.length >= MOST_LABELS) return { ...one, text: "" };
      const width = long(one.text);
      const middle = one.x - width / 2;
      const spots = one.dot ? [[one.x + 9, 0], [one.x - 9 - width, 0], [middle, -16], [middle, 16]] : [[middle, 0]];
      for (const [left, down] of spots) {
        const box: [number, number, number, number] = [left - 3, one.y + down - 8, left + width + 3, one.y + down + 8];
        if (taken.some((other) => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3])) continue;
        taken.push(box);
        return { ...one, left, top: one.y + down };
      }
      return { ...one, text: "" };
    });
}

export function drawLabels(pen: CanvasRenderingContext2D, items: LabelItem[], wide: number, high: number) {
  pen.font = `600 12px ${getComputedStyle(pen.canvas).fontFamily}`;
  pen.textBaseline = "middle";
  pen.lineJoin = "round";
  for (const one of placeLabels(items, wide, high, (text) => pen.measureText(text).width)) {
    if (one.dot) {
      pen.beginPath();
      pen.arc(one.x, one.y, 5, 0, Math.PI * 2);
      pen.fillStyle = one.color;
      pen.strokeStyle = "rgba(0, 0, 0, 0.85)";
      pen.lineWidth = 2.5;
      pen.stroke();
      pen.fill();
    }
    if (!one.text || !("left" in one)) continue;
    pen.lineWidth = 3;
    pen.strokeStyle = "rgba(0, 0, 0, 0.8)";
    pen.strokeText(one.text, one.left, one.top);
    pen.fillStyle = "#ffffff";
    pen.fillText(one.text, one.left, one.top);
  }
}
