import type { BlockLook } from "../../lib/bindings";
import { joinsGlass, paneLayers, waysOf } from "./glassJoin";

const WATER = ["water", "bubble_column"];
const WET = ["kelp", "kelp_plant", "seagrass", "tall_seagrass"];
const JELLY = ["ice", "frosted_ice", "slime_block", "honey_block"];
const SEA = "minecraft:water[level=0]";
const SEA_COLOR = 0x3f76e4;
const INSET = 0.002;
const FULL_SKY = 0xf0;
const WATER_TOP = 0.89;
const SHADE = [0.6, 0.6, 1, 0.5, 0.8, 0.8];
const COVERED = 0.4;
const BLEND = 2;
const DEEP_WATER = 0x1d3f86;
const DEEP_CAVE = 0x17171b;
const OPEN = [1, 15, 0, 1, 15, 0, 1, 15, 0, 1, 15, 0];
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
  edge?: number;
};

export type Part = { position: Float32Array; normal: Float32Array; tuv: Float32Array; layer: Float32Array; color: Float32Array; lit: Uint8Array; index: Uint32Array };
const isWet = (state: string) => state.includes("waterlogged=true");

export function dryOf(state: string) {
  if (!state.includes("waterlogged=")) return state;
  const [name, inner = ""] = state.replace(/\]$/, "").split("[");
  const rest = inner.split(",").filter((one) => one && !one.startsWith("waterlogged="));
  return rest.length ? `${name}[${rest.join(",")}]` : name;
}

export function looksWanted(names: string[]) {
  const out = new Set(names.map(dryOf));
  if (names.some(isWet)) out.add(SEA);
  return [...out];
}

export function withSea(names: string[], colors: number[]) {
  if (!names.some(isWet) || names.some((name) => kindFlags(name).water)) return { names, colors };
  return { names: [...names, SEA], colors: [...names.map((_, at) => colors[at] ?? SEA_COLOR), SEA_COLOR] };
}

const TILES = 8;

export function wideTile(mask: number) {
  const [up, down, left, right, upLeft, upRight, downLeft, downRight] = [0, 1, 2, 3, 4, 5, 6, 7].map((at) => (mask >> at) & 1);
  const open = 4 - up - down - left - right;
  let x = up + down * 2;
  let y = left + right * 2;
  if (open === 0) {
    x += upRight + upLeft * 2;
    y += downLeft + downRight * 2;
  } else if (open === 1) {
    const [row, first, second] = !right ? [4, downLeft, upLeft] : !left ? [5, downRight, upRight] : !down ? [6, upLeft, upRight] : [7, downLeft, downRight];
    if (first || second) [x, y] = [first + second * 2 - 1, row];
  } else if (open === 2 && ((up && left && upLeft) || (down && left && downLeft) || (up && right && upRight) || (down && right && downRight))) x += 3;
  return x + y * TILES;
}

export function kindFlags(state: string) {
  const plain = state.split("[")[0];
  const base = plain.slice(plain.indexOf(":") + 1);
  const words = base.split(/[_/]/);
  const water = WATER.includes(base);
  const leaf = words.includes("leaves");
  const clear = water || JELLY.includes(base) || words.includes("glass");
  return { water, wet: water || WET.includes(base) || isWet(state), leaf, clear, thin: water || base === "ice" || base === "frosted_ice", lava: base === "lava" };
}

export type Built = { solid: Part | null; plants: Part | null; clear: Part | null };

type Face = { points: number[]; normal: number[]; uv: number[]; layer: number; tint: number; biome: number; cull: number; join?: { up: number; right: number; open: boolean; layers: number[] } };
type Kind = { faces: Face[]; plant: Face[]; opaque: boolean; dark: boolean; water: boolean; wet: boolean; through: boolean; clear: boolean; alpha: number; name: string; color: number; empty: boolean; covers: number[] };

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
  lit = new Uint8Array(1 << 16);
  flips: number[] = [];
  quads = 0;
  constructor(readonly alpha: boolean) {}
  quad(points: number[], ox: number, oy: number, oz: number, normal: number[], uv: number[], layer: number, r: number, g: number, b: number, a: number, lit: Float32Array) {
    const start = this.quads * 16;
    if (start + 16 > this.lit.length) {
      const bigger = new Uint8Array(this.lit.length * 2);
      bigger.set(this.lit);
      this.lit = bigger;
    }
    for (let at = 0; at < 4; at++) {
      this.lit[start + at * 4] = lit[at * 3] * 255;
      this.lit[start + at * 4 + 1] = lit[at * 3 + 1] * 17;
      this.lit[start + at * 4 + 2] = lit[at * 3 + 2] * 17;
      this.lit[start + at * 4 + 3] = 255;
    }
    if (lit[0] + lit[9] > lit[3] + lit[6] + 0.001) this.flips.push(this.quads);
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
    const nx = normal[0], ny = normal[1], nz = normal[2];
    for (let at = this.normal.size, end = at + 12; at < end; at += 3) {
      n[at] = nx;
      n[at + 1] = ny;
      n[at + 2] = nz;
    }
    for (let at = 0, ti = this.tuv.size; at < 8; at++) t[ti + at] = uv[at];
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
    for (const q of this.flips) index.set([q * 4, q * 4 + 2, q * 4 + 3, q * 4, q * 4 + 3, q * 4 + 1], q * 6);
    return { lit: this.lit.slice(0, this.quads * 16), position: this.position.done(), normal: this.normal.done(), tuv: this.tuv.done(), layer: this.layer.done(), color: this.color.done(), index };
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

export function leafKey(texture: string) {
  return `${texture}#leaf`;
}

function shadeOf(normal: number[]) {
  const [x, y, z] = normal;
  return x * x * 0.6 + z * z * 0.8 + y * y * (y > 0 ? 1 : 0.5);
}

function normalOf(points: number[]) {
  const [ax, ay, az] = [points[6] - points[0], points[7] - points[1], points[8] - points[2]];
  const [bx, by, bz] = [points[9] - points[0], points[10] - points[1], points[11] - points[2]];
  const out = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const size = Math.hypot(out[0], out[1], out[2]) || 1;
  return out.map((one) => one / size);
}

function kindOf(name: string, color: number, look: BlockLook | null, layers: Record<string, number>): Kind {
  const flags = kindFlags(name);
  const clear = flags.clear || look?.clear === 2;
  const through = clear || flags.lava || flags.leaf;
  const leaf = flags.leaf && !!look?.full;
  const layerOf = (texture: string) => layers[leaf ? leafKey(texture) : texture] ?? 0;
  const dark = !!look?.full && !look.clear && !through && !look.hidden;
  const kind: Kind = {
    faces: [],
    plant: [],
    through,
    clear,
    alpha: flags.thin ? 0.7 : 1,
    opaque: dark || leaf,
    dark,
    water: flags.water,
    wet: flags.wet,
    name: name.split("[")[0],
    color,
    empty: !!look?.hidden,
    covers: [0, 0, 0, 0, 0, 0],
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
      const spread = points.flat();
      const uv = [...tl, ...tr, ...bl, ...br];
      const panes = !face.join && !spin && joinsGlass(name, face.texture) ? paneLayers(face.texture, layers, layerOf(face.texture)) : null;
      kind.faces.push({
        points: spread,
        normal,
        uv,
        layer: layerOf(face.texture),
        join: panes ? { ...waysOf(spread, uv), open: true, layers: panes } : face.join ? { up: face.join.up, right: face.join.right, open: face.join.open, layers: face.join.sheets.map((one) => (one ? layerOf(one) : 0) || layerOf(face.texture)) } : undefined,
        tint: face.tint,
        biome: face.biome,
        cull: !spin && edge[face.dir] ? face.dir : -1,
      });
      if (!spin && edge[face.dir]) kind.covers[face.dir] += [(y1 - y0) * (z1 - z0), (x1 - x0) * (z1 - z0), (x1 - x0) * (y1 - y0)][face.dir >> 1];
    }
  }
  for (const quad of look.quads) {
    const points = quad.points.map((one) => (one ?? 0) / 16);
    if (points.length !== 12 || quad.uvs.length !== 8) continue;
    kind.faces.push({
      points,
      normal: normalOf(points),
      uv: quad.uvs.map((one, at) => (at % 2 ? 1 - (one ?? 0) : (one ?? 0))),
      layer: layerOf(quad.texture),
      tint: quad.tint,
      biome: quad.biome,
      cull: -1,
    });
  }
  return kind;
}

export type Cut = { from: number; to: number; cap?: boolean };

export function buildTile(input: TileInput, cells: Uint16Array, light: Uint8Array | null = null, cut: Cut | null = null): Built {
  const { width: w, height: h, depth: d, edge = 0 } = input;
  const inside = (x: number, z: number) => x >= edge && z >= edge && x < w - edge && z < d - edge;
  const columns = input.biomes && input.tints.length ? Uint8Array.from(atob(input.biomes), (one) => one.charCodeAt(0)) : null;
  const kinds = input.names.map((name, id) => kindOf(name, input.colors[id] ?? 0x8a8a8a, input.looks[id] ?? null, input.layers));
  const opaque = new Uint8Array(kinds.length);
  kinds.forEach((kind, id) => (opaque[id] = kind.opaque ? 1 : 0));
  const dark = new Uint8Array(kinds.length);
  kinds.forEach((kind, id) => (dark[id] = kind.dark ? 1 : 0));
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
  const reach = [1, -1, layerSize, -layerSize, w, -w];
  const strides = [1, layerSize, w];
  const buried = Uint8Array.from(kinds, (kind) =>
    kind.plant.length ||
    (kind.wet && !kind.water) ||
    kind.faces.some((face) => face.cull < 0)
      ? 0
      : 1,
  );
  const within1 = (x: number, y: number, z: number) =>
    x > 0 && y > 0 && z > 0 && x < w - 1 && y < h - 1 && z < d - 1;
  const hides = (x: number, y: number, z: number, dir: number, kind: Kind) => {
    if (within1(x, y, z)) {
      const other = cells[y * layerSize + z * w + x + reach[dir]];
      if (!other) return false;
      return opaque[other] === 1 || (kind.water && kinds[other].wet) || (kind.through && kinds[other].name === kind.name);
    }
    let nx = x, ny = y, nz = z;
    if (dir === 0) nx++;
    else if (dir === 1) nx--;
    else if (dir === 2) ny++;
    else if (dir === 3) ny--;
    else if (dir === 4) nz++;
    else nz--;
    if (ny < 0) return true;
    if (nx < 0 || nz < 0 || nx >= w || nz >= d) return kind.water;
    if (ny >= h) return false;
    const other = cells[ny * layerSize + nz * w + nx];
    if (!other) return false;
    return opaque[other] === 1 || (kind.water && kinds[other].wet) || (kind.through && kinds[other].name === kind.name);
  };
  const blended = columns ? new Int32Array(layerSize * 3).fill(-1) : null;
  const blend = (column: number, biome: number) => {
    if (!columns || !blended) return -1;
    const slot = column * 3 + biome - 1;
    if (blended[slot] >= 0) return blended[slot];
    const x = column % w,
      z = Math.floor(column / w);
    let red = 0,
      green = 0,
      blue = 0,
      count = 0;
    for (
      let bz = Math.max(0, z - BLEND);
      bz <= Math.min(d - 1, z + BLEND);
      bz++
    )
      for (
        let bx = Math.max(0, x - BLEND);
        bx <= Math.min(w - 1, x + BLEND);
        bx++
      ) {
        const hex = input.tints[columns[bz * w + bx] * 3 + biome - 1];
        if (hex === undefined) continue;
        red += (hex >> 16) & 255;
        green += (hex >> 8) & 255;
        blue += hex & 255;
        count++;
      }
    if (!count) return -1;
    return (blended[slot] =
      (Math.round(red / count) << 16) |
      (Math.round(green / count) << 8) |
      Math.round(blue / count));
  };
  const paint = (face: Face, column: number) => {
    if (face.biome > 0) {
      const hex = blend(column, face.biome);
      if (hex >= 0) return colorOf(hex);
    }
    return colorOf(face.tint);
  };
  const lit = new Float32Array(12);
  const lightAt = (x: number, y: number, z: number) => {
    if (y >= h) return FULL_SKY;
    if (y < 0 || x < 0 || z < 0 || x >= w || z >= d) return -1;
    return light ? light[y * layerSize + z * w + x] : FULL_SKY;
  };
  const darkAt = (x: number, y: number, z: number) =>
    y >= 0 && y < h && x >= 0 && z >= 0 && x < w && z < d && dark[cells[y * layerSize + z * w + x]] === 1;
  const flat = (x: number, y: number, z: number, normal: number[], shade: number) => {
    const own = Math.max(0, lightAt(x, y, z));
    let by = Math.abs(normal[1]) > Math.abs(normal[0]) ? 1 : 0;
    if (Math.abs(normal[2]) > Math.abs(normal[by])) by = 2;
    const step = Math.sign(normal[by]);
    const next = Math.max(0, lightAt(by === 0 ? x + step : x, by === 1 ? y + step : y, by === 2 ? z + step : z));
    const sky = Math.max(own >> 4, next >> 4);
    const glow = Math.max(own & 15, next & 15);
    for (let at = 0; at < 4; at++) {
      lit[at * 3] = shade;
      lit[at * 3 + 1] = sky;
      lit[at * 3 + 2] = glow;
    }
  };
  const smooth = (x: number, y: number, z: number, face: Face) => {
    if (within1(x, y, z)) {
      const front = y * layerSize + z * w + x + reach[face.cull];
      const first = face.cull < 2 ? 1 : 0;
      const second = face.cull < 4 ? 2 : 1;
      const shade = SHADE[face.cull];
      const own = light ? light[front] : FULL_SKY;
      for (let at = 0; at < 4; at++) {
        const a =
          front +
          (face.points[at * 3 + first] > 0.5
            ? strides[first]
            : -strides[first]);
        const step =
          face.points[at * 3 + second] > 0.5
            ? strides[second]
            : -strides[second];
        const b = front + step;
        const sideA = dark[cells[a]] === 1;
        const sideB = dark[cells[b]] === 1;
        const corner = (sideA && sideB) || dark[cells[a + step]] === 1;
        let sky = own >> 4,
          glow = own & 15,
          count = 1;
        if (!sideA) {
          const found = light ? light[a] : FULL_SKY;
          sky += found >> 4;
          glow += found & 15;
          count++;
        }
        if (!sideB) {
          const found = light ? light[b] : FULL_SKY;
          sky += found >> 4;
          glow += found & 15;
          count++;
        }
        if (!corner) {
          const found = light ? light[a + step] : FULL_SKY;
          sky += found >> 4;
          glow += found & 15;
          count++;
        }
        lit[at * 3] =
          (shade *
            (1 +
              (sideA ? COVERED : 1) +
              (sideB ? COVERED : 1) +
              (corner ? COVERED : 1))) /
          4;
        lit[at * 3 + 1] = sky / count;
        lit[at * 3 + 2] = glow / count;
      }
      return;
    }
    const normal = NORMALS[face.cull];
    const fx = x + normal[0], fy = y + normal[1], fz = z + normal[2];
    const first = face.cull < 2 ? 1 : 0;
    const second = face.cull < 4 ? 2 : 1;
    const shade = SHADE[face.cull];
    for (let at = 0; at < 4; at++) {
      const a = [0, 0, 0];
      const b = [0, 0, 0];
      a[first] = face.points[at * 3 + first] > 0.5 ? 1 : -1;
      b[second] = face.points[at * 3 + second] > 0.5 ? 1 : -1;
      const sideA = darkAt(fx + a[0], fy + a[1], fz + a[2]);
      const sideB = darkAt(fx + b[0], fy + b[1], fz + b[2]);
      const corner = (sideA && sideB) || darkAt(fx + a[0] + b[0], fy + a[1] + b[1], fz + a[2] + b[2]);
      let sky = 0, glow = 0, count = 0;
      const add = (covered: boolean, sx: number, sy: number, sz: number) => {
        if (covered) return;
        const found = lightAt(sx, sy, sz);
        if (found < 0) return;
        sky += found >> 4;
        glow += found & 15;
        count++;
      };
      add(false, fx, fy, fz);
      add(sideA, fx + a[0], fy + a[1], fz + a[2]);
      add(sideB, fx + b[0], fy + b[1], fz + b[2]);
      add(corner, fx + a[0] + b[0], fy + a[1] + b[1], fz + a[2] + b[2]);
      lit[at * 3] = (shade * (1 + (sideA ? COVERED : 1) + (sideB ? COVERED : 1) + (corner ? COVERED : 1))) / 4;
      const out = lightAt(fx, fy, fz) < 0;
      const spare = count ? 0 : out ? FULL_SKY : Math.max(0, lightAt(x, y + 1, z));
      lit[at * 3 + 1] = count ? sky / count : spare >> 4;
      lit[at * 3 + 2] = count ? glow / count : spare & 15;
    }
  };
  const sea = kinds.find((kind) => kind.water && kind.faces.length) ?? null;
  const same = (x: number, y: number, z: number, kind: Kind) => {
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= d) return false;
    return kinds[cells[y * layerSize + z * w + x]]?.name === kind.name;
  };
  const joins = (x: number, y: number, z: number, steps: number[], front: number, kind: Kind) => {
    const spot = [x, y, z];
    for (const dir of steps) for (let axis = 0; axis < 3; axis++) spot[axis] += NORMALS[dir][axis];
    if (!same(spot[0], spot[1], spot[2], kind)) return false;
    if (front < 0) return true;
    const [dx, dy, dz] = NORMALS[front];
    return !same(spot[0] + dx, spot[1] + dy, spot[2] + dz, kind);
  };
  const layerAt = (face: Face, x: number, y: number, z: number, kind: Kind) => {
    if (!face.join) return face.layer;
    const { up, right, open, layers } = face.join;
    const [down, left] = [up ^ 1, right ^ 1];
    const around = [[up], [down], [left], [right]];
    const wide = layers.length > 16;
    if (wide) around.push([up, left], [up, right], [down, left], [down, right]);
    const mask = around.reduce((sum, steps, at) => sum + (joins(x, y, z, steps, open ? face.cull : -1, kind) ? 1 << at : 0), 0);
    return layers[wide ? wideTile(mask) : mask] ?? face.layer;
  };
  const faces = (kind: Kind, x: number, y: number, z: number, column: number, within: Kind | null = null) => {
    const into = kind.clear ? clear : solid;
    const low = kind.water && !cut?.cap && !(y + 1 < h && kinds[cells[(y + 1) * layerSize + column]]?.wet);
    for (const face of kind.faces) {
      if (cut?.cap ? face.cull !== 2 : face.cull >= 0 && hides(x, y, z, face.cull, kind)) continue;
      if (within && face.cull >= 0 && within.covers[face.cull] > 0.99) continue;
      const [r, g, b] = paint(face, column);
      if (cut?.cap) lit.set(OPEN);
      else if (face.cull >= 0) smooth(x, y, z, face);
      else flat(x, y, z, face.normal, shadeOf(face.normal));
      let points = low ? face.points.map((one, at) => (at % 3 === 1 ? Math.min(one, WATER_TOP) : one)) : face.points;
      if (within) points = points.map((one) => Math.min(1 - INSET, Math.max(INSET, one)));
      into.quad(points, x, y, z, face.normal, face.uv, layerAt(face, x, y, z, kind), r, g, b, kind.alpha, lit);
    }
  };
  const lowest = Math.max(0, cut?.from ?? 0);
  const highest = Math.min(h, cut?.to ?? h);
  for (let column = lowest || cut?.cap ? layerSize : 0; column < layerSize; column++) {
    const kind = kinds[cells[column]];
    if (!inside(column % w, Math.floor(column / w))) continue;
    if (kind?.opaque || (light && light[column] >> 4 === 15)) continue;
    if (!kind?.water && !light) continue;
    const [r, g, b] = colorOf(kind?.water ? DEEP_WATER : DEEP_CAVE);
    lit.fill(1);
    for (let at = 0; at < 4; at++) lit[at * 3 + 1] = 15;
    solid.quad([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1], column % w, 0, Math.floor(column / w), NORMALS[2], [0, 1, 1, 1, 0, 0, 1, 0], 0, r, g, b, 1, lit);
  }
  for (let y = lowest; y < highest; y++)
    for (let z = edge; z < d - edge; z++)
      for (let x = edge; x < w - edge; x++) {
        const at = y * layerSize + z * w + x;
        const id = cells[at];
        if (!id) continue;
        if (
          !cut?.cap &&
          buried[id] === 1 &&
          within1(x, y, z) &&
          opaque[cells[at + 1]] === 1 &&
          opaque[cells[at - 1]] === 1 &&
          opaque[cells[at + layerSize]] === 1 &&
          opaque[cells[at - layerSize]] === 1 &&
          opaque[cells[at + w]] === 1 &&
          opaque[cells[at - w]] === 1
        )
          continue;
        const kind = kinds[id];
        if (!kind || kind.empty) continue;
        const column = z * w + x;
        if (kind.plant.length) flat(x, y, z, NORMALS[2], 1);
        if (!cut?.cap) for (const face of kind.plant) {
          const [r, g, b] = paint(face, column);
          plants.quad(face.points, x, y, z, face.normal, face.uv, face.layer, r, g, b, 1, lit);
        }
        faces(kind, x, y, z, column);
        if (kind.wet && !kind.water && sea) faces(sea, x, y, z, column, kind);
      }
  return { solid: solid.part(), plants: plants.part(), clear: clear.part() };
}

function spread<T extends Uint8Array | Uint16Array>(pairs: ArrayLike<number>, make: (length: number) => T): T {
  let length = 0;
  for (let at = 0; at < pairs.length; at += 2) length += pairs[at];
  const out = make(length);
  let from = 0;
  for (let at = 0; at < pairs.length; at += 2) {
    out.fill(pairs[at + 1], from, from + pairs[at]);
    from += pairs[at];
  }
  return out;
}

export function decodeCells(text: string): Uint16Array {
  if (text.startsWith("~")) return spread(decodeCells(text.slice(1)), (length) => new Uint16Array(length));
  const raw = atob(text);
  const out = new Uint16Array(raw.length >> 1);
  for (let at = 0; at < out.length; at++) out[at] = raw.charCodeAt(at * 2) | (raw.charCodeAt(at * 2 + 1) << 8);
  return out;
}

export function decodeLight(text: string): Uint8Array | null {
  if (text.startsWith("~")) return spread(decodeLight(text.slice(1)) ?? new Uint8Array(), (length) => new Uint8Array(length));
  return text ? Uint8Array.from(atob(text), (one) => one.charCodeAt(0)) : null;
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