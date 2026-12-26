import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { endView } from "../../lib/map/endView";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { BlockArea, BlockBox, BlockChange, BlockSkins, Clip, ClipHealth } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { arrangeLabels, nameLabel } from "./nameLabel";
import { bodyTurn, turn } from "./motion";
import { FASTEST, STRIDE, dressed, posePlayer, type Dress, type Limbs } from "./playerModel";
import { dryOf, kindFlags } from "./tileBuild";
import { MobBook } from "./mobBook";
import { boundsOf, figureOf, isOwn } from "./mobModels";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { SegmentedControl } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { decodeCells } from "./blockClip";
import { actorName } from "./rollback";
import "./BlockView3D.css";

type Mode = "before" | "changes" | "replay" | "after";
type Step = { cell: number; to: number; change: BlockChange };
export type Grid = { box: BlockBox; before: Uint16Array; after: Uint16Array; moved: Map<number, "break" | "place">; steps: Step[]; touched: Set<number> };
type PlayerMove = { at: number; player: string; x: number; y: number; z: number; yaw: number };
export type Painter = { paint: (list: number[], idOf: (cell: number) => number) => THREE.Group; partial: boolean[]; dispose: () => void };
type Stage = { scene: THREE.Scene; draw: () => void; base: THREE.Group | null; live: THREE.Group | null; people: THREE.Group; mobs: THREE.Group; painter: Painter | null; dressed: Map<string, Dress> | null };
const SPEEDS = ["1", "4", "16", "64"] as const;
const LEAD = 2000;
const GAP = 4000;
const STALE = 60_000;
const LEAST_AWAY = 14;
const CLIP_AWAY = 34;
const SWING_MS = 300;
const SKIP_MS = 1500;
const CHAT_MS = 15_000;
const MOST_CHAT = 6;
const MOB_COLOR = 0x8a8a8a;
type MobMark = PlayerMove & { kind: string; height: number; gone: boolean };
type Gait = { at: number; x: number; z: number; facing: number; stride: number };

function hitOf(steps: Step[], count: number, name: string, time: number) {
  for (let at = count - 1; at >= 0 && time - steps[at].change.at < SWING_MS; at--) if (steps[at].change.player === name) return (time - steps[at].change.at) / SWING_MS;
  return 0;
}

const THROUGH = ["water", "glass", "ice", "leaves", "lava", "bubble_column", "barrier", "light"];
export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function bare(state: string) {
  const name = state.split("[")[0].trim();
  return !name ? "minecraft:air" : name.includes(":") ? name : `minecraft:${name}`;
}

const IGNORED = ["waterlogged", "distance", "persistent", "power"];

export function normal(state: string) {
  const name = bare(state);
  const inner = state.includes("[") ? state.slice(state.indexOf("[") + 1).replace(/\]$/, "") : "";
  const props = inner
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one.includes("=") && !IGNORED.includes(one.split("=")[0]))
    .sort();
  return props.length ? `${name}[${props.join(",")}]` : name;
}

export function makeGrid(box: BlockBox, changes: BlockChange[]): Grid {
  const now = decodeCells(box.cells);
  const index = new Map(box.names.map((name, at) => [name, at] as const).reverse());
  const loose = new Map<string, number>();
  box.names.forEach((name, at) => {
    if (!loose.has(bare(name))) loose.set(bare(name), at);
  });
  const id = (state: string) => {
    const name = bare(state);
    return name === "minecraft:air" || name === "minecraft:cave_air" || name === "minecraft:void_air" ? 0 : (index.get(normal(state)) ?? loose.get(name) ?? 0);
  };
  const spot = (one: BlockChange) => {
    const x = one.x - box.x, y = one.y - box.y, z = one.z - box.z;
    if (x < 0 || y < 0 || z < 0 || x >= box.width || y >= box.height || z >= box.depth) return -1;
    return (y * box.depth + z) * box.width + x;
  };
  const sorted = changes.filter((one) => spot(one) >= 0).sort((a, b) => a.at - b.at);
  const after = now.slice();
  for (const one of sorted) after[spot(one)] = id(one.to);
  const before = after.slice();
  for (let at = sorted.length - 1; at >= 0; at--) before[spot(sorted[at])] = id(sorted[at].from);
  const moved = new Map<number, "break" | "place">();
  for (const one of sorted) {
    const at = spot(one);
    if (before[at] === after[at]) moved.delete(at);
    else moved.set(at, after[at] === 0 ? "break" : "place");
  }
  const steps = sorted.map((change) => ({ cell: spot(change), to: id(change.to), change }));
  return { box, before, after, moved, steps, touched: new Set(steps.map((one) => one.cell)) };
}

function cssColor(name: string, otherwise: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try {
    return new THREE.Color(value || otherwise);
  } catch {
    return new THREE.Color(otherwise);
  }
}

export function dispose(group: THREE.Object3D) {
  group.traverse((one) => {
    if (one.userData.shared) {
      if (one instanceof THREE.InstancedMesh) one.dispose();
      return;
    }
    if (one instanceof THREE.Mesh || one instanceof THREE.LineSegments || one instanceof THREE.Sprite) {
      one.geometry.dispose();
      const materials = Array.isArray(one.material) ? one.material : [one.material];
      for (const material of materials) {
        (material as THREE.SpriteMaterial).map?.dispose();
        material.dispose();
      }
    }
  });
}

export function shaded<T extends THREE.Object3D>(root: T): T {
  root.traverse((one) => {
    if (!(one instanceof THREE.Mesh)) return;
    const materials = Array.isArray(one.material) ? one.material : [one.material];
    one.castShadow = materials.some((material: THREE.Material) => !material.transparent);
    one.receiveShadow = true;
  });
  return root;
}

export function where(box: BlockBox, cell: number) {
  return { x: cell % box.width, z: Math.floor(cell / box.width) % box.depth, y: Math.floor(cell / (box.width * box.depth)) };
}

function cubes(box: BlockBox, list: number[], material: THREE.Material, paint: (cell: number) => THREE.Color, grow = 1) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, Math.max(1, list.length));
  mesh.count = list.length;
  const matrix = new THREE.Matrix4();
  list.forEach((cell, n) => {
    const { x, y, z } = where(box, cell);
    matrix.makeScale(grow, grow, grow).setPosition(x + 0.5, y + 0.5, z + 0.5);
    mesh.setMatrixAt(n, matrix);
    mesh.setColorAt(n, paint(cell));
  });
  return mesh;
}

export function clearView(box: BlockBox, cells: Uint16Array, focus: THREE.Vector3, away: number) {
  const { width, height, depth } = box;
  let best = new THREE.Vector3(-1, 1.15, -1.25).normalize();
  let least = Infinity;
  for (const up of [1.15, 2, 3.5, 8])
    for (const [x, z] of [[-1, -1.25], [1, -1.25], [1, 1.25], [-1, 1.25]]) {
      const way = new THREE.Vector3(x, up, z).normalize();
      let blocked = 0;
      for (let step = 2; step <= away + 1; step += 0.5) {
        const [cx, cy, cz] = [focus.x + way.x * step, focus.y + way.y * step, focus.z + way.z * step].map(Math.floor);
        if (cx < 0 || cy < 0 || cz < 0 || cx >= width || cy >= height || cz >= depth) break;
        if (cells[(cy * depth + cz) * width + cx]) blocked++;
      }
      if (blocked < least) {
        least = blocked;
        best = way;
      }
      if (!least) return best;
    }
  return best;
}

function outlines(box: BlockBox, list: number[], tone: THREE.Color) {
  const cube = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.03, 1.03, 1.03)).getAttribute("position").array;
  const spots = new Float32Array(cube.length * list.length);
  list.forEach((cell, n) => {
    const { x, y, z } = where(box, cell);
    for (let at = 0; at < cube.length; at += 3) spots.set([cube[at] + x + 0.5, cube[at + 1] + y + 0.5, cube[at + 2] + z + 0.5], n * cube.length + at);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(spots, 3));
  return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: tone }));
}

export function makePainter(box: BlockBox, skins: BlockSkins, draw: () => void, shared?: Map<string, THREE.Texture>): Painter {
  const loader = new THREE.TextureLoader();
  const textures = shared ?? new Map<string, THREE.Texture>();
  const materials = new Map<string, THREE.Material>();
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const fallback = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const texture = (path: string) => {
    let one = textures.get(path);
    if (!one) {
      one = loader.load(skins.files[path] ?? "", draw);
      one.magFilter = THREE.NearestFilter;
      one.minFilter = THREE.NearestMipmapLinearFilter;
      one.colorSpace = THREE.SRGBColorSpace;
      textures.set(path, one);
    }
    return one;
  };
  const material = (path: string, tint: number, name: string, both: boolean) => {
    const flags = kindFlags(name);
    const clear = flags.clear || skins.looks[name]?.clear === 2;
    const thin = flags.thin;
    const key = `${path}|${tint}|${clear}|${thin}|${both}`;
    let one = materials.get(key);
    if (!one) {
      one = new THREE.MeshLambertMaterial({
        map: texture(path),
        color: tint,
        transparent: clear,
        opacity: thin ? 0.7 : 1,
        depthWrite: !clear,
        alphaTest: clear ? 0.02 : 0.35,
        side: both ? THREE.DoubleSide : THREE.FrontSide,
      });
      materials.set(key, one);
    }
    return one;
  };
  const columns = box.biomes && box.tints.length ? Uint8Array.from(atob(box.biomes), (one) => one.charCodeAt(0)) : null;
  const layer = box.width * box.depth;
  const built = new Map<number, { geometry: THREE.BufferGeometry; skin: THREE.Material[]; biome: number; tint: number }>();
  const shape = (id: number, tinted: boolean) => {
    const known = built.get(id * 2 + (tinted ? 1 : 0));
    if (known) return known;
    const name = box.names[id];
    const look = skins.looks[name];
    const parts: THREE.BufferGeometry[] = [];
    const skin: THREE.Material[] = [];
    let biome = 0;
    let tint = 0xffffff;
    if (look?.cross && look.crossBiome > 0 === tinted) {
      biome = look.crossBiome;
      tint = look.crossTint;
      const wide = Math.SQRT2 * 0.9;
      const a = new THREE.PlaneGeometry(wide, 1).rotateY(Math.PI / 4);
      const b = new THREE.PlaneGeometry(wide, 1).rotateY(-Math.PI / 4);
      const merged = mergeGeometries([a, b]).translate(0.5, 0.5, 0.5);
      a.dispose();
      b.dispose();
      merged.clearGroups();
      merged.addGroup(0, merged.index?.count ?? Infinity, 0);
      parts.push(merged);
      skin.push(material(look.cross, tinted ? 0xffffff : look.crossTint, name, true));
    }
    const slots = new Map<THREE.Material, { spots: number[]; uvs: number[]; normals: number[] }>();
    for (const part of look?.boxes ?? []) {
      const [x0, y0, z0] = part.from.map((one) => (one ?? 0) / 16);
      const [x1, y1, z1] = part.to.map((one) => (one ?? 16) / 16);
      const spin = part.spin;
      const axis = spin ? new THREE.Vector3(spin.axis === 0 ? 1 : 0, spin.axis === 1 ? 1 : 0, spin.axis === 2 ? 1 : 0) : null;
      const pivot = spin ? new THREE.Vector3(...spin.origin.map((one) => (one ?? 8) / 16)) : null;
      const angle = spin ? ((spin.angle ?? 0) * Math.PI) / 180 : 0;
      const turnPoint = (point: number[]) => (axis && pivot ? new THREE.Vector3(point[0], point[1], point[2]).sub(pivot).applyAxisAngle(axis, angle).add(pivot).toArray() : point);
      const turnNormal = (normal: number[]) => (axis ? new THREE.Vector3(normal[0], normal[1], normal[2]).applyAxisAngle(axis, angle).toArray() : normal);
      for (const face of part.faces) {
        if (face.biome > 0 !== tinted) continue;
        if (tinted && !biome) {
          biome = face.biome;
          tint = face.tint;
        }
        const corners = [
          [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1], [x1, y0, z0]],
          [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0], [x0, y0, z1]],
          [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1]],
          [[x0, y0, z1], [x1, y0, z1], [x0, y0, z0], [x1, y0, z0]],
          [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1]],
          [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0], [x0, y0, z0]],
        ][face.dir];
        const normal = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]][face.dir];
        if (!corners || !normal) continue;
        const [u0, v0, u1, v1] = face.uv.map((one) => (one ?? 0) / 16);
        const round = [
          [u0, 1 - v0],
          [u1, 1 - v0],
          [u1, 1 - v1],
          [u0, 1 - v1],
        ];
        const turned = round.map((_, at) => round[(at + face.turn) % 4]);
        const [tl, tr, br, bl] = turned;
        const placed = corners.map(turnPoint);
        const order = [placed[0], placed[2], placed[1], placed[2], placed[3], placed[1]];
        const flat = [tl, bl, tr, bl, br, tr];
        const kind = material(face.texture, tinted ? 0xffffff : face.tint, name, false);
        let slot = slots.get(kind);
        if (!slot) {
          slot = { spots: [], uvs: [], normals: [] };
          slots.set(kind, slot);
        }
        for (let at = 0; at < 6; at++) {
          slot.spots.push(...order[at]);
          slot.uvs.push(...flat[at]);
          slot.normals.push(...turnNormal(normal));
        }
      }
    }
    for (const quad of look?.quads ?? []) {
      if (quad.biome > 0 !== tinted) continue;
      if (tinted && !biome) {
        biome = quad.biome;
        tint = quad.tint;
      }
      const spots = [0, 1, 2, 3].map((at) => new THREE.Vector3(...quad.points.slice(at * 3, at * 3 + 3).map((one) => (one ?? 0) / 16)));
      const uvs = [0, 1, 2, 3].map((at) => [quad.uvs[at * 2] ?? 0, 1 - (quad.uvs[at * 2 + 1] ?? 0)]);
      const normal = spots[2].clone().sub(spots[0]).cross(spots[3].clone().sub(spots[0])).normalize().toArray();
      const kind = material(quad.texture, tinted ? 0xffffff : quad.tint, name, false);
      const slot = slots.get(kind) ?? { spots: [], uvs: [], normals: [] };
      slots.set(kind, slot);
      for (const at of [0, 2, 1, 2, 3, 1]) {
        slot.spots.push(...spots[at].toArray());
        slot.uvs.push(...uvs[at]);
        slot.normals.push(...normal);
      }
    }
    if (slots.size) {
      const geometry = new THREE.BufferGeometry();
      const spots: number[] = [];
      const uvs: number[] = [];
      const normals: number[] = [];
      for (const [kind, slot] of slots) {
        geometry.addGroup(spots.length / 3, slot.spots.length / 3, skin.length);
        skin.push(kind);
        spots.push(...slot.spots);
        uvs.push(...slot.uvs);
        normals.push(...slot.normals);
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(spots, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
      if (parts.length) {
        const cross = parts[0].toNonIndexed();
        parts[0].dispose();
        const merged = mergeGeometries([cross, geometry], true);
        cross.dispose();
        geometry.dispose();
        merged.clearGroups();
        merged.addGroup(0, cross.getAttribute("position").count, 0);
        let start = cross.getAttribute("position").count;
        [...slots.values()].forEach((slot, at) => {
          merged.addGroup(start, slot.spots.length / 3, at + 1);
          start += slot.spots.length / 3;
        });
        parts[0] = merged;
      } else parts.push(geometry);
    }
    const made = { geometry: parts[0] ?? new THREE.BufferGeometry(), skin, biome, tint };
    built.set(id * 2 + (tinted ? 1 : 0), made);
    return made;
  };
  const partial = box.names.map((name) => {
    const look = skins.looks[name];
    return !!look && !look.full;
  });
  const shade = new THREE.Color();
  const tintAt = (cell: number, biome: number, otherwise: number) => {
    const hex = columns ? box.tints[columns[cell % layer] * 3 + biome - 1] : undefined;
    return shade.setHex(hex ?? otherwise);
  };
  const paint = (list: number[], idOf: (cell: number) => number) => {
    const group = new THREE.Group();
    const byId = new Map<number, number[]>();
    for (const cell of list) {
      const id = idOf(cell);
      if (!id) continue;
      const bucket = byId.get(id);
      if (bucket) bucket.push(cell);
      else byId.set(id, [cell]);
    }
    const matrix = new THREE.Matrix4();
    for (const [id, cells] of byId) {
      const name = box.names[id];
      const look = skins.looks[name];
      if (!look) {
        const plain = cubes(box, cells, fallback, () => colors[id]);
        plain.userData.shared = false;
        group.add(plain);
        continue;
      }
      if (look.hidden) continue;
      for (const tinted of [false, true]) {
        const { geometry, skin, biome, tint } = shape(id, tinted);
        if (!skin.length) continue;
        const mesh = new THREE.InstancedMesh(geometry, skin, cells.length);
        cells.forEach((cell, n) => {
          const { x, y, z } = where(box, cell);
          mesh.setMatrixAt(n, matrix.makeTranslation(x, y, z));
          if (tinted) mesh.setColorAt(n, tintAt(cell, biome, tint));
        });
        mesh.userData.shared = true;
        group.add(mesh);
      }
    }
    return group;
  };
  return {
    paint,
    partial,
    dispose: () => {
      for (const one of built.values()) one.geometry.dispose();
      for (const one of materials.values()) one.dispose();
      if (!shared) for (const one of textures.values()) one.dispose();
      fallback.dispose();
    },
  };
}

export function build(grid: Grid, mode: Mode, painter: Painter | null): THREE.Group {
  const { box } = grid;
  const replay = mode === "replay";
  const cells = mode === "before" || replay ? grid.before : grid.after;
  const through = box.names.map((name) => THROUGH.some((word) => name.includes(word)));
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const { width: w, height: h, depth: d } = box;
  const at = (x: number, y: number, z: number) => (y * d + z) * w + x;
  const open = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= d) return true;
    const cell = at(x, y, z);
    if (replay && grid.touched.has(cell)) return true;
    const one = cells[cell];
    return one === 0 || through[one] || (painter?.partial[one] ?? false);
  };
  const solid: number[] = [];
  const clear: number[] = [];
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const cell = at(x, y, z);
        const one = cells[cell];
        if (!one || (replay && grid.touched.has(cell))) continue;
        const seen = open(x + 1, y, z) || open(x - 1, y, z) || open(x, y + 1, z) || open(x, y - 1, z) || open(x, y, z + 1) || open(x, y, z - 1);
        if (!seen && !(mode === "changes" && grid.moved.has(cell))) continue;
        (through[one] ? clear : solid).push(cell);
      }
  const group = new THREE.Group();
  if (mode === "changes") {
    const broke = cssColor("--danger", "#e5484d");
    const made = cssColor("--ok", "#46a758");
    const ghost = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, depthWrite: false });
    const still = new Set(grid.moved.keys());
    if (painter) {
      group.add(painter.paint(solid.concat(clear).filter((cell) => !still.has(cell)).concat([...still]), (cell) => (grid.moved.get(cell) === "break" ? grid.before[cell] : cells[cell])));
      for (const [kind, tone] of [["break", broke], ["place", made]] as const) {
        const list = [...still].filter((cell) => grid.moved.get(cell) === kind);
        if (list.length) group.add(cubes(box, list, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false }), () => tone, 1.02), outlines(box, list, tone));
      }
      return group;
    }
    const rest = solid.concat(clear).filter((cell) => !still.has(cell));
    if (rest.length) group.add(cubes(box, rest, ghost, () => new THREE.Color(0x9aa0a8)));
    if (still.size) group.add(cubes(box, [...still], new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => (grid.moved.get(cell) === "break" ? broke : made), 1.02));
  } else if (painter) {
    group.add(painter.paint(solid.concat(clear), (cell) => cells[cell]));
  } else {
    if (solid.length) group.add(cubes(box, solid, new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => colors[cells[cell]]));
    if (clear.length) group.add(cubes(box, clear, new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }), (cell) => colors[cells[cell]]));
  }
  return group;
}

function buildLive(grid: Grid, count: number, painter: Painter | null): THREE.Group {
  const { box } = grid;
  const state = new Map<number, number>();
  for (const cell of grid.touched) state.set(cell, grid.before[cell]);
  for (let at = 0; at < count && at < grid.steps.length; at++) state.set(grid.steps[at].cell, grid.steps[at].to);
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const shown = [...state].filter(([, one]) => one !== 0);
  const group = new THREE.Group();
  if (shown.length && painter) group.add(painter.paint(shown.map(([cell]) => cell), (cell) => state.get(cell) ?? 0));
  else if (shown.length) group.add(cubes(box, shown.map(([cell]) => cell), new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => colors[state.get(cell) ?? 0]));
  const last = count > 0 ? grid.steps[count - 1] : null;
  if (last) {
    const { x, y, z } = where(box, last.cell);
    const tone = last.to === 0 ? cssColor("--danger", "#e5484d") : cssColor("--ok", "#46a758");
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.08, 1.08, 1.08)), new THREE.LineBasicMaterial({ color: tone }));
    edges.position.set(x + 0.5, y + 0.5, z + 0.5);
    group.add(edges);
    if (last.to === 0) {
      const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.25, depthWrite: false }));
      ghost.position.copy(edges.position);
      group.add(ghost);
    }
  }
  return group;
}

const isPrize = (name: string) => /_ore$|ancient_debris$/.test(bare(name));

function buildPrizes(grid: Grid): THREE.Group {
  const { box, before } = grid;
  const ores = [...new Set(grid.steps.filter((one) => one.to === 0 && isPrize(box.names[before[one.cell]])).map((one) => one.cell))];
  const group = new THREE.Group();
  if (ores.length) group.add(outlines(box, ores, cssColor("--ok", "#46a758")));
  return group;
}

function buildDug(grid: Grid, count: number, painter: Painter | null): THREE.Group {
  const { box, before } = grid;
  const list = [...new Set(grid.steps.slice(0, count).filter((one) => one.to === 0 && before[one.cell]).map((one) => one.cell))];
  const group = new THREE.Group();
  if (!list.length) return group;
  if (painter) group.add(painter.paint(list, (cell) => before[cell]));
  else group.add(cubes(box, list, new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => new THREE.Color().setHex(box.colors[before[cell]])));
  return group;
}

function personColor(name: string) {
  const hash = [...name].reduce((sum, one) => (sum * 31 + one.charCodeAt(0)) >>> 0, 7);
  return new THREE.Color().setHSL((hash % 360) / 360, 0.45, 0.62);
}

export function makePerson(name: string, grow: number, dress?: Dress, named = true) {
  const person = new THREE.Group();
  const body = dress ? dressed(dress) : new THREE.Group();
  body.scale.setScalar(grow);
  person.userData.limbs = body.userData.limbs;
  if (!dress) {
    const material = new THREE.MeshLambertMaterial({ color: personColor(name) });
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.2, 0.3), material);
    legs.position.y = 0.6;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), material);
    head.position.y = 1.5;
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.2), new THREE.MeshLambertMaterial({ color: 0x222222 }));
    nose.position.set(0, 1.5, 0.3);
    body.add(legs, head, nose);
  }
  person.add(body);
  if (named) {
    const tag = nameLabel(name, true);
    tag.position.y = 2 * grow;
    person.add(tag);
  }
  return person;
}

function placeAt(moves: PlayerMove[], time: number): { spot: PlayerMove; moving: boolean; pace: number } | null {
  let low = 0;
  let high = moves.length - 1;
  if (high < 0 || moves[0].at > time) return null;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (moves[mid].at <= time) low = mid;
    else high = mid - 1;
  }
  const was = moves[low];
  if (time - was.at > STALE) return null;
  const next = moves[low + 1];
  if (!next || next.at - was.at > GAP) return { spot: was, moving: false, pace: 0 };
  const t = (time - was.at) / (next.at - was.at);
  const spin = turn(was.yaw, next.yaw);
  const far = Math.hypot(next.x - was.x, next.z - was.z);
  const moving = far > 0.05;
  const pace = (far * 1000) / Math.max(1, next.at - was.at);
  return { spot: { ...was, x: was.x + (next.x - was.x) * t, y: was.y + (next.y - was.y) * t, z: was.z + (next.z - was.z) * t, yaw: was.yaw + spin * t }, moving, pace };
}

function makeMob(one: MobMark, book: MobBook | null) {
  const root = new THREE.Group();
  const layers = book?.layers(one.kind, false);
  if (layers) {
    const figure = figureOf(layers, true);
    const usual = boundsOf(one.kind, 1).height;
    figure.scale.setScalar(isOwn(one.kind) ? 1 : THREE.MathUtils.clamp((one.height || usual) / usual, 0.2, 16));
    root.userData.swings = figure.userData.swings;
    root.add(figure);
  } else {
    const height = one.height || 1;
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, height, 0.7), new THREE.MeshLambertMaterial({ color: MOB_COLOR }));
    box.position.y = height / 2;
    root.add(box);
  }
  if (one.player) {
    const label = nameLabel(one.player);
    label.position.y = (one.height || 1) + 0.25;
    root.add(label);
  }
  return root;
}

function clock(at: number) {
  return new Date(at).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function dayOf(at: number) {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

export function BlockView3D({
  serverId,
  area,
  changes: all,
  onClose,
  dig = false,
  clip = null,
}: {
  serverId: string;
  area: BlockArea;
  changes: BlockChange[];
  onClose: () => void;
  dig?: boolean;
  clip?: Clip | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<BlockBox | null>(null);
  const [error, setError] = useState("");
  const [player, setPlayer] = useState("");
  const [moves, setMoves] = useState<PlayerMove[]>([]);
  const players = useMemo(() => [...new Set(all.map((one) => one.player).concat(moves.map((one) => one.player)).filter(Boolean))].sort(), [all, moves]);
  const changes = useMemo(() => (player ? all.filter((one) => one.player === player) : all), [all, player]);
  const [mode, setMode] = useState<Mode>(clip ? "replay" : all.length ? "changes" : "after");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>("4");
  const stage = useRef<Stage | null>(null);
  const [skins, setSkins] = useState<BlockSkins | null | undefined>(undefined);
  const [dresses, setDresses] = useState<Map<string, Dress> | null>(null);
  const [figures, setFigures] = useState(0);
  const book = useRef<MobBook | null>(null);
  useEffect(() => {
    if (!clip?.mobs?.length) return;
    const made = new MobBook(serverId, () => setFigures((was) => was + 1));
    book.current = made;
    setFigures((was) => was + 1);
    return () => {
      book.current = null;
      made.dispose();
    };
  }, [serverId, clip]);
  const herd = useMemo(() => {
    const out = new Map<number, MobMark[]>();
    for (const one of clip?.mobs ?? []) {
      const id = one.id;
      const list = out.get(id) ?? [];
      const kind = one.kind || list[0]?.kind || "";
      list.push({ at: one.at, player: one.name, x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0, kind, height: one.height ?? 0, gone: one.gone });
      out.set(id, list);
    }
    return out;
  }, [clip]);

  useEffect(() => {
    let gone = false;
    const extra = [...new Set(all.flatMap((one) => [normal(one.from), normal(one.to)]))];
    setError("");
    if (clip) {
      setBox({ ...clip.terrain, names: clip.terrain.names.map(dryOf) });
      return;
    }
    setBox(null);
    commands
      .blockBox(serverId, area, extra)
      .then((found) => !gone && setBox({ ...found, names: found.names.map(dryOf) }))
      .catch((failure) => !gone && setError(String(failure)));
    return () => {
      gone = true;
    };
  }, [serverId, area, all, clip]);

  const span = useMemo(() => {
    if (clip) return { from: clip.from, to: clip.to };
    if (!all.length) return null;
    const times = all.map((one) => one.at);
    return { from: Math.min(...times) - LEAD, to: Math.max(...times) + LEAD };
  }, [all, clip]);

  useEffect(() => {
    if (clip) {
      setMoves(clip.moves.map((one) => ({ at: one.at, player: one.player, x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0 })));
      return;
    }
    if (!span || !box) {
      setMoves([]);
      return;
    }
    let gone = false;
    const days = [...new Set([dayOf(span.from), dayOf(span.to)])];
    commands
      .playerMoves(serverId, area.world, days, { x0: box.x, z0: box.z, x1: box.x + box.width - 1, z1: box.z + box.depth - 1, from: span.from, to: span.to })
      .then((found) => !gone && setMoves(found.map((one) => ({ at: one.at, player: one.player, x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0 }))))
      .catch(() => !gone && setMoves([]));
    return () => {
      gone = true;
    };
  }, [serverId, area.world, span, box, clip]);

  useEffect(() => {
    if (!box) return;
    let gone = false;
    let timer = 0;
    setSkins(undefined);
    const ask = () => {
      commands
        .blockSkins(serverId, box.names)
        .then((found) => {
          if (gone) return;
          setSkins((was) => (was && found.waiting ? was : found));
          if (found.waiting) timer = window.setTimeout(ask, 3000);
        })
        .catch(() => !gone && setSkins((was) => was ?? null));
    };
    ask();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [serverId, box]);

  const walkers = useMemo(() => [...new Set(moves.map((one) => one.player))].sort().join("\n"), [moves]);
  useEffect(() => {
    if (!walkers) return;
    let gone = false;
    commands
      .playerSkins(serverId, walkers.split("\n"))
      .then((found) =>
        Promise.all(
          found.map(
            (one) =>
              new Promise<[string, Dress] | null>((done) => {
                const image = new Image();
                image.onload = () => done([one.name, { image, slim: one.slim }]);
                image.onerror = () => done(null);
                image.src = one.skin;
              }),
          ),
        ),
      )
      .then((list) => !gone && setDresses(new Map(list.filter((one): one is [string, Dress] => one !== null))))
      .catch(() => !gone && setDresses(new Map()));
    return () => {
      gone = true;
    };
  }, [serverId, walkers]);

  const grid = useMemo(() => (box ? makeGrid(box, changes) : null), [box, changes]);
  const paths = useMemo(() => {
    const out = new Map<string, PlayerMove[]>();
    for (const one of moves) {
      if (player && one.player !== player) continue;
      const list = out.get(one.player) ?? [];
      list.push(one);
      out.set(one.player, list);
    }
    return out;
  }, [moves, player]);
  const events = useMemo(
    () => [...(grid?.steps.map((one) => one.change.at) ?? []), ...[...paths.values()].flatMap((list) => list.map((one) => one.at)), ...(clip?.chats?.map((one) => one.at) ?? [])].sort((a, b) => a - b),
    [grid, paths, clip],
  );
  const count = useMemo(() => {
    if (!grid) return 0;
    let low = 0;
    let high = grid.steps.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (grid.steps[mid].change.at <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }, [grid, time]);
  const total = grid?.steps.length ?? 0;

  useEffect(() => {
    setTime(span?.from ?? 0);
    setPlaying(false);
  }, [grid, span]);

  useEffect(() => {
    if (!playing || mode !== "replay" || !span) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const passed = (now - last) * Number(speed);
      last = now;
      setTime((was) => {
        let next = was + passed;
        const ahead = events.find((one) => one > was);
        if (ahead !== undefined && ahead - was > GAP && next < ahead - 500) next = ahead - 500;
        if (next >= span.to) {
          setPlaying(false);
          return span.to;
        }
        return next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, mode, span, speed, events]);

  useEffect(() => {
    const element = host.current;
    if (!element || !grid) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const { width, height, depth } = grid.box;
    scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x8c8478, 1.15));
    const reach = Math.hypot(width, height, depth) / 2 + 2;
    const middle = new THREE.Vector3(width / 2, height / 2, depth / 2);
    const sun = new THREE.DirectionalLight(0xfff6e8, 2.8);
    sun.position.copy(middle).add(new THREE.Vector3(-0.7, 1, 0.25).normalize().multiplyScalar(reach * 2));
    sun.target.position.copy(middle);
    sun.castShadow = true;
    const map = Math.max(width, depth) > 128 ? 4096 : 2048;
    sun.shadow.mapSize.set(map, map);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 2;
    scene.add(sun, sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(0.6, 0.4, -0.7);
    scene.add(fill);
    const people = new THREE.Group();
    const mobs = new THREE.Group();
    scene.add(people, mobs);
    const cells = grid.after;
    let ground = 0;
    let columns = 0;
    for (let z = 0; z < depth; z++)
      for (let x = 0; x < width; x++)
        for (let y = height - 1; y >= 0; y--)
          if (cells[(y * depth + z) * width + x]) {
            ground += y + 1;
            columns++;
            break;
          }
    let focus = new THREE.Vector3(width / 2, columns ? ground / columns : height / 2, depth / 2);
    const size = Math.max(width, depth);
    let away = size * (size > 96 ? 1.1 : 1.8);
    if (clip) {
      const middle = { x: (area.x0 + area.x1 + 1) / 2, y: (area.y0 + area.y1) / 2 + 1, z: (area.z0 + area.z1 + 1) / 2 };
      focus = new THREE.Vector3(middle.x - grid.box.x, middle.y - grid.box.y, middle.z - grid.box.z);
      away = Math.min(away, CLIP_AWAY);
    }
    const marked = grid.moved.size ? [...grid.moved.keys()] : [...grid.touched];
    if (marked.length) {
      const bounds = new THREE.Box3();
      for (const cell of marked) {
        const spot = where(grid.box, cell);
        bounds.expandByPoint(new THREE.Vector3(spot.x, spot.y, spot.z)).expandByPoint(new THREE.Vector3(spot.x + 1, spot.y + 1, spot.z + 1));
      }
      focus = bounds.getCenter(new THREE.Vector3());
      away = Math.min(away, Math.max(LEAST_AWAY, bounds.getSize(new THREE.Vector3()).length() * 1.5));
    }
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 8000);
    camera.position.copy(focus).add(clearView(grid.box, cells, focus, away).multiplyScalar(away));
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reducedMotion();
    controls.target.copy(focus);
    controls.update();
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (controls.update()) draw();
        arrangeLabels(scene, camera, renderer.domElement.clientWidth, renderer.domElement.clientHeight);
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener("change", draw);
    stage.current = { scene, draw, base: null, live: null, people, mobs, painter: null, dressed: null };
    const fit = () => {
      const w = element.clientWidth || 1;
      const h = element.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    fit();
    return () => {
      stage.current?.painter?.dispose();
      stage.current = null;
      watch.disconnect();
      cancelAnimationFrame(frame);
      dispose(scene);
      endView(controls, renderer);
    };
  }, [grid, area, clip]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid || skins === undefined) return;
    for (const one of [now.base, now.live]) {
      if (!one) continue;
      now.scene.remove(one);
      dispose(one);
    }
    now.base = null;
    now.live = null;
    now.painter?.dispose();
    now.painter = skins ? makePainter(grid.box, skins, now.draw) : null;
  }, [grid, skins]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid || skins === undefined) return;
    if (now.base) {
      now.scene.remove(now.base);
      dispose(now.base);
    }
    now.base = dig ? buildPrizes(grid) : build(grid, mode, now.painter);
    now.scene.add(shaded(now.base));
    now.draw();
  }, [grid, mode, skins, dig]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid || skins === undefined) return;
    if (now.live) {
      now.scene.remove(now.live);
      dispose(now.live);
      now.live = null;
    }
    if (mode === "replay" || dig) {
      now.live = dig ? buildDug(grid, mode === "replay" ? count : grid.steps.length, now.painter) : buildLive(grid, count, now.painter);
      now.scene.add(shaded(now.live));
    }
    now.draw();
  }, [grid, mode, count, skins, dig]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    if (now.dressed !== dresses) {
      for (const one of [...now.people.children]) {
        now.people.remove(one);
        dispose(one);
      }
      now.dressed = dresses;
    }
    const bodies = new Map(now.people.children.map((one) => [one.name, one]));
    for (const [name, list] of paths) {
      const found = mode === "replay" ? placeAt(list, time) : null;
      const spot = found?.spot;
      let body = bodies.get(name);
      if (!spot) {
        if (body) body.visible = false;
        continue;
      }
      if (!body) {
        body = makePerson(name, 1, dresses?.get(name));
        body.name = name;
        now.people.add(shaded(body));
      }
      body.visible = true;
      body.position.set(spot.x - grid.box.x, spot.y - grid.box.y, spot.z - grid.box.z);
      const was = body.userData.gait as Gait | undefined;
      const passed = was ? time - was.at : 0;
      const flows = !!was && passed >= 0 && passed < SKIP_MS;
      const dx = flows ? spot.x - was.x : 0;
      const dz = flows ? spot.z - was.z : 0;
      const still = reducedMotion();
      const hit = still ? 0 : hitOf(grid.steps, count, name, time);
      const facing = !flows ? spot.yaw : passed > 0 ? bodyTurn(was.facing, spot.yaw, dx, dz, passed, hit > 0) : was.facing;
      const stride = (flows ? was.stride : 0) + Math.hypot(dx, dz) * STRIDE;
      body.userData.gait = { at: time, x: spot.x, z: spot.z, facing, stride } satisfies Gait;
      body.rotation.y = (-facing * Math.PI) / 180;
      const limbs = body.userData.limbs as Limbs | undefined;
      if (limbs) posePlayer(limbs, { stride, amount: found?.moving && !still ? Math.min(1, found.pace / FASTEST) : 0, look: THREE.MathUtils.degToRad(turn(facing, spot.yaw)), hit });
    }
    for (const [name, body] of bodies) if (!paths.has(name)) body.visible = false;
    now.draw();
  }, [grid, mode, time, count, paths, dresses]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    for (const one of [...now.mobs.children]) {
      now.mobs.remove(one);
      dispose(one);
    }
  }, [grid, figures, herd]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid || !herd.size) return;
    const bodies = new Map(now.mobs.children.map((one) => [one.userData.id as number, one]));
    for (const [id, list] of herd) {
      const found = mode === "replay" ? placeAt(list, time) : null;
      const spot = found?.spot as MobMark | undefined;
      let body = bodies.get(id);
      if (!spot || spot.gone) {
        if (body) body.visible = false;
        continue;
      }
      if (!body) {
        body = makeMob(spot, book.current);
        body.userData.id = id;
        now.mobs.add(shaded(body));
      }
      body.visible = true;
      const next = { x: spot.x - grid.box.x, y: spot.y - grid.box.y, z: spot.z - grid.box.z };
      const walked = Math.hypot(next.x - body.position.x, next.z - body.position.z);
      const stride = ((body.userData.stride as number | undefined) ?? 0) + Math.min(walked, 2) * 2.6;
      body.userData.stride = stride;
      body.position.set(next.x, next.y, next.z);
      body.rotation.y = (-spot.yaw * Math.PI) / 180;
      const amount = found?.moving && !reducedMotion() ? Math.min(1, found.pace / 3) : 0;
      for (const { mesh, way } of (body.userData.swings as { mesh: THREE.Mesh; way: number }[] | undefined) ?? []) mesh.rotation.x = Math.sin(stride) * 0.9 * amount * way;
    }
    now.draw();
  }, [grid, mode, time, herd, figures]);

  const vitals = useMemo(() => {
    if (!clip || mode !== "replay") return [];
    const last = new Map<string, ClipHealth>();
    for (const one of clip.health ?? []) {
      if (one.at > time) break;
      last.set(one.player, one);
    }
    return [...last.values()].filter((one) => time - one.at < STALE && (paths.has(one.player) || one.player === player)).sort((a, b) => a.player.localeCompare(b.player));
  }, [clip, mode, time, paths, player]);
  const talk = useMemo(() => (clip && mode === "replay" ? (clip.chats ?? []).filter((one) => one.at <= time && time - one.at < CHAT_MS).slice(-MOST_CHAT) : []), [clip, mode, time]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const last = count > 0 && grid ? grid.steps[count - 1] : null;
  const canReplay = !!span;
  const modes: { value: Mode; label: string }[] = dig
    ? [
        { value: "changes", label: tr("Dug path") },
        { value: "replay", label: tr("Replay") },
      ]
    : canReplay
    ? [
        { value: "before", label: tr("Before") },
        { value: "changes", label: tr("Changes") },
        { value: "replay", label: tr("Replay") },
        { value: "after", label: tr("After") },
      ]
    : [];

  const body: ReactNode = (
    <>
      <div className="block-view-bar">
        {modes.length > 0 && (
          <SegmentedControl
            value={mode}
            options={modes}
            onChange={(next) => {
              setMode(next);
              setPlaying(false);
            }}
          />
        )}
        {players.length > 1 && (
          <Dropdown
            className="block-view-player"
            value={player}
            onChange={setPlayer}
            options={[{ value: "", label: tr("All players") }, ...players.map((name) => ({ value: name, label: actorName(name) }))]}
          />
        )}
        {box && (
          <code className="block-view-coords">
            X {box.x} ~ {box.x + box.width - 1} · Y {box.y} ~ {box.y + box.height - 1} · Z {box.z} ~ {box.z + box.depth - 1}
          </code>
        )}
      </div>
      <div className="block-view-stage">
        {error ? (
          <p className="block-view-note">{error}</p>
        ) : !grid ? (
          <p className="block-view-note">{tr("Reading world files…")}</p>
        ) : skins === undefined ? (
          <p className="block-view-note">{tr("Loading block textures…")}</p>
        ) : null}
        <div ref={host} className="block-view-canvas" />
        {vitals.length > 0 && (
          <ul className="block-view-vitals" aria-label={tr("Health")}>
            {vitals.map((one) => (
              <li key={one.player}>
                <span>{one.player}</span>
                <Icon name="heart" />
                {Math.ceil(one.health ?? 0)} / {Math.round(one.most ?? 20)}
              </li>
            ))}
          </ul>
        )}
        {talk.length > 0 && (
          <ul className="block-view-talk" aria-label={tr("Chat")}>
            {talk.map((one) => (
              <li key={`${one.at} ${one.player}`}>
                <strong>{one.player}</strong> {one.text}
              </li>
            ))}
          </ul>
        )}
        {grid && mode === "changes" && !dig && (
          <div className="block-view-legend">
            <span>
              <i className="break" />
              {tr("Broken")}
            </span>
            <span>
              <i className="place" />
              {tr("Placed")}
            </span>
            {!grid.moved.size && <span className="muted">{tr("No block log changes in this area")}</span>}
          </div>
        )}
      </div>
      {grid && span && mode === "replay" && (
        <div className="block-view-replay">
          <button
            type="button"
            className="icon-button"
            aria-label={playing ? tr("Pause") : tr("Play")}
            data-tip={playing ? tr("Pause") : tr("Play")}
            onClick={() => {
              if (!playing && time >= span.to) setTime(span.from);
              setPlaying(!playing);
            }}
          >
            <Icon name={playing ? "pause" : "play"} />
          </button>
          <input
            type="range"
            min={span.from}
            max={span.to}
            step={100}
            value={Math.round(time)}
            aria-label={tr("Replay position")}
            onChange={(event) => {
              setPlaying(false);
              setTime(Number(event.target.value));
            }}
          />
          {total > 0 && (
            <span className="block-view-step">
              {count} / {total}
            </span>
          )}
          <span className="block-view-now">
            {clock(time)}
            {last ? ` · ${actorName(last.change.player) || tr("Unknown")} ${last.to === 0 ? tr("Broken") : tr("Placed")}` : ""}
          </span>
          <SegmentedControl className="block-view-speed" value={speed} options={SPEEDS.map((one) => ({ value: one, label: `${one}×` }))} onChange={setSpeed} />
        </div>
      )}
      <footer className="block-view-foot">
        <span className="muted">
          {box?.missing ? tr("Some chunks here aren't saved yet, so they show as empty.") : tr("Drag to turn, right-drag to move, scroll to zoom.")}
        </span>
      </footer>
    </>
  );

  return (
    <div className="modal-backdrop roomy" onClick={onClose} role="presentation">
      <div className="add-modal block-view-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={clip ? tr("Recordings") : dig ? tr("Dug path") : all.length ? tr("Block changes in 3D") : tr("3D view")}>
        <header>
          <h3>{clip ? tr("Recordings") : dig ? tr("Dug path") : all.length ? tr("Block changes in 3D") : tr("3D view")}</h3>
          <button className="close" aria-label={tr("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {body}
      </div>
    </div>
  );
}
