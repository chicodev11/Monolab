import type { BlockLook } from "../../lib/bindings";

const CLEAR = ["water", "glass", "ice", "slime", "honey", "bubble_column"];
const THIN = ["water", "ice", "bubble"];
const THROUGH = ["water", "glass", "ice", "leaves", "lava", "bubble_column", "barrier", "light"];
const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const CUBE = [
  [[1, 1, 1], [1, 1, 0], [1, 0, 1], [1, 0, 0]],
  [[0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]],
  [[0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
  [[0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 0, 0]],
  [[0, 1, 1], [1, 1, 1], [0, 0, 1], [1, 0, 1]],
  [[1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]],
];

export type TileInput = {
  width: number;
  height: number;
  depth: number;
  names: string[];
  colors: number[];
  tints: number[];
  biomes: string;
  looks: (BlockLook | null)[];
  layers: Record<string, number>;
};

export type Part = { position: Float32Array; normal: Float32Array; tuv: Float32Array; layer: Float32Array; color: Float32Array; index: Uint32Array };
export type Built = { solid: Part | null; plants: Part | null; clear: Part | null };

type Face = { points: number[]; normal: number[]; uv: number[]; layer: number; tint: number; biome: number; cull: number };
type Kind = { faces: Face[]; plant: Face[]; opaque: boolean; through: boolean; clear: boolean; alpha: number; name: string; color: number; empty: boolean };

function toLinear(channel: number) {
  const c = channel / 255;
  return c <= 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}

function rgb(hex: number): [number, number, number] {
  return [toLinear((hex >> 16) & 255), toLinear((hex >> 8) & 255), toLinear(hex & 255)];
}

class Grow {
  data: Float32Array;
  size = 0;
  constructor(start: number) {
    this.data = new Float32Array(start);
  }
  room(more: number) {
    if (this.size + more <= this.data.length) return;
    let next = this.data.length * 2;
    while (next < this.size + more) next *= 2;
    const bigger = new Float32Array(next);
    bigger.set(this.data.subarray(0, this.size));
    this.data = bigger;
  }
  done() {
    return this.data.slice(0, this.size);
  }
}

class Sink {
  position = new Grow(1 << 16);
  normal = new Grow(1 << 16);
  tuv = new Grow(1 << 15);
  layer = new Grow(1 << 14);
  color = new Grow(1 << 16);
  quads = 0;
  constructor(readonly alpha: boolean) {}
  quad(points: number[], ox: number, oy: number, oz: number, normal: number[], uv: number[], layer: number, r: number, g: number, b: number, a: number) {
    const width = this.alpha ? 4 : 3;
    this.position.room(12);
    this.normal.room(12);
    this.tuv.room(8);
    this.layer.room(4);
    this.color.room(4 * width);
    const p = this.position.data, n = this.normal.data, t = this.tuv.data, l = this.layer.data, c = this.color.data;
    let pi = this.position.size, ci = this.color.size;
    for (let at = 0; at < 4; at++) {
      p[pi++] = points[at * 3] + ox;
      p[pi++] = points[at * 3 + 1] + oy;
      p[pi++] = points[at * 3 + 2] + oz;
      c[ci++] = r;
      c[ci++] = g;
      c[ci++] = b;
      if (this.alpha) c[ci++] = a;
    }
    n.set(normal, this.normal.size);
    n.set(normal, this.normal.size + 3);
    n.set(normal, this.normal.size + 6);
    n.set(normal, this.normal.size + 9);
    t.set(uv, this.tuv.size);
    l[this.layer.size] = l[this.layer.size + 1] = l[this.layer.size + 2] = l[this.layer.size + 3] = layer;
    this.position.size = pi;
    this.color.size = ci;
    this.normal.size += 12;
    this.tuv.size += 8;
    this.layer.size += 4;
    this.quads++;
  }
  part(): Part | null {
    if (!this.quads) return null;
    const index = new Uint32Array(this.quads * 6);
    for (let q = 0, at = 0; q < this.quads; q++) {
      const s = q * 4;
      index[at++] = s;
      index[at++] = s + 2;
      index[at++] = s + 1;
      index[at++] = s + 2;
      index[at++] = s + 3;
      index[at++] = s + 1;
    }
    return { position: this.position.done(), normal: this.normal.done(), tuv: this.tuv.done(), layer: this.layer.done(), color: this.color.done(), index };
  }
}

function spinPoint(point: number[], axis: number, cos: number, sin: number, pivot: number[]) {
  const v = [point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]];
  let out: number[];
  if (axis === 0) out = [v[0], v[1] * cos - v[2] * sin, v[1] * sin + v[2] * cos];
  else if (axis === 1) out = [v[0] * cos + v[2] * sin, v[1], -v[0] * sin + v[2] * cos];
  else out = [v[0] * cos - v[1] * sin, v[0] * sin + v[1] * cos, v[2]];
  return [out[0] + pivot[0], out[1] + pivot[1], out[2] + pivot[2]];
}

function kindOf(name: string, color: number, look: BlockLook | null, layers: Record<string, number>): Kind {
  const through = THROUGH.some((word) => name.includes(word));
  const clear = CLEAR.some((word) => name.includes(word));
  const kind: Kind = {
    faces: [],
    plant: [],
    through,
    clear,
    alpha: THIN.some((word) => name.includes(word)) ? 0.7 : 1,
    opaque: !!look?.full && !through && !clear && !look.hidden,
    name: name.split("[")[0],
    color,
    empty: !!look?.hidden,
  };
  if (!look) {
    for (let dir = 0; dir < 6; dir++) kind.faces.push({ points: CUBE[dir].flat(), normal: NORMALS[dir], uv: [0, 1, 1, 1, 0, 0, 1, 0], layer: 0, tint: color, biome: 0, cull: dir });
    return kind;
  }
  if (look.hidden) return kind;
  if (look.cross) {
    const layer = layers[look.cross] ?? 0;
    const uv = [0, 1, 1, 1, 0, 0, 1, 0];
    kind.plant.push({ points: [0.05, 1, 0.95, 0.95, 1, 0.05, 0.05, 0, 0.95, 0.95, 0, 0.05], normal: [0.7071, 0, 0.7071], uv, layer, tint: look.crossTint, biome: look.crossBiome, cull: -1 });
    kind.plant.push({ points: [0.05, 1, 0.05, 0.95, 1, 0.95, 0.05, 0, 0.05, 0.95, 0, 0.95], normal: [-0.7071, 0, 0.7071], uv, layer, tint: look.crossTint, biome: look.crossBiome, cull: -1 });
  }
  for (const part of look.boxes) {
    const [x0, y0, z0] = part.from.map((one) => (one ?? 0) / 16);
    const [x1, y1, z1] = part.to.map((one) => (one ?? 16) / 16);
    const spin = part.spin;
    const angle = spin ? ((spin.angle ?? 0) * Math.PI) / 180 : 0;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const pivot = spin ? spin.origin.map((one) => (one ?? 8) / 16) : [0, 0, 0];
    const edge = [x1 === 1, x0 === 0, y1 === 1, y0 === 0, z1 === 1, z0 === 0];
    for (const face of part.faces) {
      const corners = [
        [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1], [x1, y0, z0]],
        [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0], [x0, y0, z1]],
        [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1]],
        [[x0, y0, z1], [x1, y0, z1], [x0, y0, z0], [x1, y0, z0]],
        [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1]],
        [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0], [x0, y0, z0]],
      ][face.dir];
      if (!corners) continue;
      const [u0, v0, u1, v1] = face.uv.map((one) => (one ?? 0) / 16);
      const round = [[u0, 1 - v0], [u1, 1 - v0], [u1, 1 - v1], [u0, 1 - v1]];
      const turned = round.map((_, at) => round[(at + face.turn) % 4]);
      const [tl, tr, br, bl] = turned;
      let points = corners;
      let normal = NORMALS[face.dir];
      if (spin) {
        points = corners.map((point) => spinPoint(point, spin.axis, cos, sin, pivot));
        normal = spinPoint(normal, spin.axis, cos, sin, [0, 0, 0]);
      }
      kind.faces.push({
        points: points.flat(),
        normal,
        uv: [...tl, ...tr, ...bl, ...br],
        layer: layers[face.texture] ?? 0,
        tint: face.tint,
        biome: face.biome,
        cull: !spin && edge[face.dir] ? face.dir : -1,
      });
    }
  }
  return kind;
}

export function buildTile(input: TileInput, cells: Uint16Array): Built {
  const { width: w, height: h, depth: d } = input;
  const columns = input.biomes && input.tints.length ? Uint8Array.from(atob(input.biomes), (one) => one.charCodeAt(0)) : null;
  const kinds = input.names.map((name, id) => kindOf(name, input.colors[id] ?? 0x8a8a8a, input.looks[id] ?? null, input.layers));
  const opaque = new Uint8Array(kinds.length);
  kinds.forEach((kind, id) => (opaque[id] = kind.opaque ? 1 : 0));
  const tintCache = new Map<number, [number, number, number]>();
  const colorOf = (hex: number) => {
    let found = tintCache.get(hex);
    if (!found) {
      found = rgb(hex);
      tintCache.set(hex, found);
    }
    return found;
  };
  const solid = new Sink(false);
  const plants = new Sink(false);
  const clear = new Sink(true);
  const layerSize = w * d;
  const hides = (x: number, y: number, z: number, dir: number, kind: Kind) => {
    let nx = x, ny = y, nz = z;
    if (dir === 0) nx++;
    else if (dir === 1) nx--;
    else if (dir === 2) ny++;
    else if (dir === 3) ny--;
    else if (dir === 4) nz++;
    else nz--;
    if (ny < 0) return true;
    if (nx < 0 || nz < 0 || nx >= w || nz >= d || ny >= h) return false;
    const other = cells[ny * layerSize + nz * w + nx];
    if (!other) return false;
    return opaque[other] === 1 || (kind.through && kinds[other].name === kind.name);
  };
  const paint = (face: Face, column: number) => {
    if (face.biome > 0 && columns) {
      const hex = input.tints[columns[column] * 3 + face.biome - 1];
      if (hex !== undefined) return colorOf(hex);
    }
    return colorOf(face.tint);
  };
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const id = cells[y * layerSize + z * w + x];
        if (!id) continue;
        const kind = kinds[id];
        if (!kind || kind.empty) continue;
        const column = z * w + x;
        for (const face of kind.plant) {
          const [r, g, b] = paint(face, column);
          plants.quad(face.points, x, y, z, face.normal, face.uv, face.layer, r, g, b, 1);
        }
        const into = kind.clear ? clear : solid;
        for (const face of kind.faces) {
          if (face.cull >= 0 && hides(x, y, z, face.cull, kind)) continue;
          const [r, g, b] = paint(face, column);
          into.quad(face.points, x, y, z, face.normal, face.uv, face.layer, r, g, b, kind.alpha);
        }
      }
  return { solid: solid.part(), plants: plants.part(), clear: clear.part() };
}

export function decodeCells(text: string) {
  const raw = atob(text);
  const out = new Uint16Array(raw.length >> 1);
  for (let at = 0; at < out.length; at++) out[at] = raw.charCodeAt(at * 2) | (raw.charCodeAt(at * 2 + 1) << 8);
  return out;
}

export function groundOf(cells: Uint16Array, width: number, height: number, depth: number) {
  const layer = width * depth;
  let sum = 0;
  let count = 0;
  for (let column = 0; column < layer; column += 7) {
    for (let y = height - 1; y >= 0; y--) {
      if (cells[y * layer + column]) {
        sum += y + 1;
        count++;
        break;
      }
    }
  }
  return count ? sum / count : null;
}
