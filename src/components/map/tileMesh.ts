import * as THREE from "three";
import type { BlockBox, BlockSkins } from "../../lib/bindings";
import { dryOf, kindFlags, leafKey, withSea, type Built, type Part, type TileInput } from "./tileBuild";
import { joinArt, joinsGlass, paneKey } from "./glassJoin";
import { PULL, PULL_HEAD, ShapeBook } from "./quadShapes";
import type { SkyLook } from "./skyLook";
import type { TileDone, TileJob } from "./tileWorker";

const SIZE = 64;
const HAZE = [250, 330];
const NO_CUT = 1e9;
const LEAF_HOLE = 0.68;
const PANES = 15;
const MOST_LAYERS = 1900;
const DEEP_LIGHT = 0.42;
const FLIGHT_LIGHT = 0.8;

export type Air = { full: { value: number }; cave: { value: number }; cut: { value: number }; deep: { value: number }; range: { value: THREE.Vector2 }; light: { value: THREE.Vector3 }; shade: { value: number }; haze: { value: THREE.Color }; focus: { value: THREE.Vector2 }; known: { value: THREE.DataTexture }; knownAt: { value: THREE.Vector4 } };

const CHUNK = 16;
const MOST_KNOWN = 4096;
export const KNOWN = `uniform sampler2D airKnown;
uniform vec4 airKnownAt;
float knownAt(vec2 spot) {
  if (airKnownAt.z < 0.5) return 1.0;
  vec2 cell = floor((spot - airKnownAt.xy) / 16.0);
  if (min(cell.x, cell.y) < 0.0 || cell.x >= airKnownAt.z || cell.y >= airKnownAt.w) return 0.0;
  return step(0.5, texture2D(airKnown, (cell + 0.5) / airKnownAt.zw).r);
}
vec3 dimmed(vec3 color, vec2 spot) {
  return knownAt(spot) > 0.5 ? color : mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), color, 0.25) * 0.4;
}
`;

const OUTGOING = "vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;";
const LIT = `bool cutOpen = airCut < 1e8;
	if (cutOpen && vHigh > airCut - 0.001) discard;
	float skyLit = cutOpen ? max(vLit.y, mix(airDeep, 1.0, exp((vHigh - airCut) / 10.0))) : vLit.y;
	skyLit = mix(max(skyLit, airCave), 1.0, airFull);
	float skyPart = skyLit / (4.0 - 3.0 * skyLit);
	float glowPart = vLit.z / (4.0 - 3.0 * vLit.z);
	vec3 warm = vec3(glowPart, glowPart * ((glowPart * 0.6 + 0.4) * 0.6 + 0.4), glowPart * (glowPart * glowPart * 0.6 + 0.4));
	vec3 shine = airLight * skyPart * (cutOpen ? 1.0 : mix(1.0 - airShade, 1.0, getShadowMask())) + warm * 1.25;
	shine = clamp(mix(shine, vec3(0.75), 0.04), 0.0, 1.0);
	vec3 dim = 1.0 - shine;
	shine = mix(shine, 1.0 - dim * dim * dim * dim, 0.6);
	vec3 outgoingLight = diffuseColor.rgb * pow(shine * vLit.x * 1.1, vec3(2.2));
	outgoingLight = max(mix(vec3(dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722))), outgoingLight, 1.12), 0.0);
	outgoingLight = dimmed(outgoingLight, vFar);
	outgoingLight = mix(outgoingLight, airHaze, smoothstep(airRange.x, airRange.y, min(distance(vFar, airFocus), distance(vFar, cameraPosition.xz))));`;

function patch<T extends THREE.Material>(material: T, atlas: { value: THREE.Texture }, air: Air | null = null, shapes: { value: THREE.Texture } | null = null): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.atlas = atlas;
    if (shapes) shader.uniforms.quadShapes = shapes;
    shader.vertexShader =
      (shapes ? PULL_HEAD : "attribute float layer;\nattribute vec2 tuv;\n") +
      "varying float vLayer;\nvarying vec2 vTuv;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", shapes ? "vec3 transformed = quadPosition;\nvLayer = float(quadSpot.y & 4095u);\nvTuv = quadUv;" : "#include <begin_vertex>\nvLayer = layer;\nvTuv = tuv;");
    if (shapes) shader.vertexShader = shader.vertexShader.replace("#include <uv_vertex>", `#include <uv_vertex>\n${PULL}`).replaceAll("#include <beginnormal_vertex>", "vec3 objectNormal = quadNormal;");
    shader.fragmentShader =
      `uniform highp sampler2DArray atlas;\nvarying float vLayer;\nvarying vec2 vTuv;\n${shapes ? "varying vec4 vTint;\n" : ""}` +
      shader.fragmentShader.replace("#include <map_fragment>", `diffuseColor *= ${shapes ? "vTint * " : ""}texture(atlas, vec3(vTuv, floor(vLayer + 0.5)));`);
    if (!air) return;
    Object.assign(shader.uniforms, { airLight: air.light, airShade: air.shade, airHaze: air.haze, airFocus: air.focus, airCut: air.cut, airDeep: air.deep, airRange: air.range, airFull: air.full, airCave: air.cave, airKnown: air.known, airKnownAt: air.knownAt });
    shader.vertexShader =
      `${shapes ? "" : "attribute vec4 lit;\n"}varying vec4 vLit;\nvarying vec2 vFar;\nvarying float vHigh;\n` +
      shader.vertexShader.replace(/vTuv = (tuv|quadUv);/, (found) => `${found}\nvLit = ${shapes ? "quadLit" : "lit"};\nvec4 airSpot = modelMatrix * vec4(transformed, 1.0);\nvFar = airSpot.xz;\nvHigh = airSpot.y;`);
    shader.fragmentShader =
      "uniform vec3 airLight;\nuniform float airShade;\nuniform vec3 airHaze;\nuniform vec2 airFocus;\nuniform float airCut;\nuniform float airDeep;\nuniform float airFull;\nuniform float airCave;\nuniform vec2 airRange;\nvarying vec4 vLit;\nvarying vec2 vFar;\nvarying float vHigh;\n" +
      KNOWN +
      shader.fragmentShader.replace("#include <shadowmap_pars_fragment>", "#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>").replace(OUTGOING, LIT);
  };
  material.customProgramCacheKey = () => `atlas${air ? "-lit" : ""}${shapes ? "-quick" : ""}`;
  return material;
}

function fillHoles(data: Uint8ClampedArray, solid: boolean) {
  let r = 0, g = 0, b = 0, count = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 30) continue;
    r += data[at];
    g += data[at + 1];
    b += data[at + 2];
    count++;
  }
  if (!count) return data;
  const dim = solid ? LEAF_HOLE : 1;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 30) {
      data[at] = (r / count) * dim;
      data[at + 1] = (g / count) * dim;
      data[at + 2] = (b / count) * dim;
    }
    if (solid) data[at + 3] = 255;
  }
  return data;
}

export class Bank {
  readonly air: Air = { full: { value: 0 }, cave: { value: 0 }, cut: { value: NO_CUT }, deep: { value: DEEP_LIGHT }, range: { value: new THREE.Vector2(...HAZE) }, light: { value: new THREE.Vector3(1, 1, 1) }, shade: { value: 0.3 }, haze: { value: new THREE.Color(0xb8d2ff) }, focus: { value: new THREE.Vector2() }, known: { value: new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat) }, knownAt: { value: new THREE.Vector4() } };
  private layers = new Map<string, number>();
  private data: Uint8Array;
  private capacity: number;
  private count = 1;
  private atlas: { value: THREE.DataArrayTexture };
  private dirty = false;
  private pen: CanvasRenderingContext2D | null = null;
  private loading = new Set<Promise<void>>();
  readonly solid: THREE.MeshLambertMaterial;
  readonly plants: THREE.MeshLambertMaterial;
  readonly clear: THREE.MeshLambertMaterial;
  readonly ghost: THREE.MeshLambertMaterial;
  readonly depth: THREE.MeshDepthMaterial;
  readonly shapes = new ShapeBook();
  readonly quick: Record<"solid" | "plants" | "clear" | "depth", THREE.Material>;
  constructor(private files: () => Record<string, string>, private changed: () => void) {
    this.capacity = 256;
    this.data = new Uint8Array(SIZE * SIZE * 4 * this.capacity);
    this.data.fill(255, 0, SIZE * SIZE * 4);
    this.atlas = { value: this.make() };
    this.solid = patch(new THREE.MeshLambertMaterial({ vertexColors: true, alphaTest: 0.35 }), this.atlas, this.air);
    this.plants = patch(new THREE.MeshLambertMaterial({ vertexColors: true, alphaTest: 0.35, side: THREE.DoubleSide }), this.atlas, this.air);
    this.clear = patch(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, alphaTest: 0.02 }), this.atlas, this.air);
    this.ghost = patch(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false, alphaTest: 0.02, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), this.atlas, this.air);
    this.depth = patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.35, side: THREE.DoubleSide }), this.atlas);
    const pulled = <T extends THREE.Material>(material: T, air: Air | null) => patch(material, this.atlas, air, this.shapes.texture);
    this.quick = {
      solid: pulled(new THREE.MeshLambertMaterial({ alphaTest: 0.35 }), this.air),
      plants: pulled(new THREE.MeshLambertMaterial({ alphaTest: 0.35, side: THREE.DoubleSide }), this.air),
      clear: pulled(new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, alphaTest: 0.02 }), this.air),
      depth: pulled(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.35, side: THREE.DoubleSide }), null),
    };
  }

  private make() {
    const texture = new THREE.DataArrayTexture(this.data, SIZE, SIZE, this.capacity);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  show(look: SkyLook) {
    if (this.air.full.value) this.air.light.value.set(1, 1, 1);
    else this.air.light.value.copy(look.light);
    this.air.shade.value = this.air.full.value ? 0 : look.shade;
    this.air.haze.value.copy(look.haze);
  }

  know(chunks: number[][] | null, origin: { x: number; z: number }) {
    if (!chunks) {
      this.air.knownAt.value.set(0, 0, 0, 0);
      return;
    }
    let [ax, az, bx, bz] = [0, 0, 0, 0];
    chunks.forEach(([x, z], at) => {
      ax = at ? Math.min(ax, x) : x;
      az = at ? Math.min(az, z) : z;
      bx = at ? Math.max(bx, x) : x;
      bz = at ? Math.max(bz, z) : z;
    });
    const wide = Math.min(MOST_KNOWN, bx - ax + 1);
    const deep = Math.min(MOST_KNOWN, bz - az + 1);
    const bits = new Uint8Array(wide * deep);
    for (const [x, z] of chunks) if (x - ax < wide && z - az < deep) bits[(z - az) * wide + x - ax] = 255;
    this.air.known.value.dispose();
    const texture = new THREE.DataTexture(bits, wide, deep, THREE.RedFormat);
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    this.air.known.value = texture;
    this.air.knownAt.value.set(ax * CHUNK - origin.x, az * CHUNK - origin.z, wide, deep);
  }

  focus(x: number, z: number) {
    this.air.focus.value.set(x, z);
  }

  cut(height: number | null) {
    this.air.cut.value = height ?? NO_CUT;
  }

  cave(on: boolean) {
    this.air.cave.value = on ? FLIGHT_LIGHT : 0;
  }

  bright(on: boolean) {
    this.air.deep.value = on ? FLIGHT_LIGHT : DEEP_LIGHT;
  }

  haze(from = HAZE[0], to = HAZE[1]) {
    this.air.range.value.set(from, to);
  }

  private brush() {
    if (!this.pen) {
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      this.pen = canvas.getContext("2d", { willReadFrequently: true });
    }
    return this.pen;
  }

  layer(path: string, leaf = false) {
    const key = leaf ? leafKey(path) : path;
    const known = this.layers.get(key);
    if (known !== undefined) return known;
    const url = this.files()[path];
    if (!url) return 0;
    if (this.count >= this.capacity) this.grow();
    const at = this.count++;
    this.layers.set(key, at);
    this.load(url, at, leaf);
    return at;
  }

  sheet(key: string) {
    const [path, kind = ""] = key.split("#");
    if (!kind) return this.layer(path);
    if (kind === "leaf") return this.layer(path, true);
    if (!this.layers.has(key)) this.panes(path, {});
    return this.layers.get(key) ?? this.layer(path);
  }

  panes(path: string, layers: Record<string, number>) {
    const url = this.files()[path];
    if (!url || (!this.layers.has(paneKey(path, 1)) && this.count + PANES > MOST_LAYERS)) return;
    for (let mask = 1; mask <= PANES; mask++) {
      const key = paneKey(path, mask);
      let at = this.layers.get(key);
      if (at === undefined) {
        if (this.count >= this.capacity) this.grow();
        at = this.count++;
        this.layers.set(key, at);
        this.load(url, at, false, mask);
      }
      layers[key] = at;
    }
  }

  reload() {
    const files = this.files();
    for (const [key, at] of this.layers) if (files[key]) this.load(files[key], at, false);
    for (const [path, url] of Object.entries(files)) {
      const at = this.layers.get(leafKey(path));
      if (at !== undefined) this.load(url, at, true);
      for (let mask = 1; mask <= PANES; mask++) {
        const pane = this.layers.get(paneKey(path, mask));
        if (pane === undefined) break;
        this.load(url, pane, false, mask);
      }
    }
  }

  async ready() {
    while (this.loading.size) await Promise.all(this.loading);
    this.atlas.value.needsUpdate = true;
  }

  private load(url: string, at: number, leaf: boolean, mask = 0) {
    const image = new Image();
    const held = new Promise<void>((done) => {
      image.addEventListener("load", () => done());
      image.addEventListener("error", () => done());
    });
    this.loading.add(held);
    void held.then(() => this.loading.delete(held));
    image.onload = () => {
      const pen = this.brush();
      if (!pen) return;
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.clearRect(0, 0, SIZE, SIZE);
      pen.imageSmoothingEnabled = false;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const tall = image.naturalHeight > image.naturalWidth && image.naturalHeight % image.naturalWidth === 0;
      pen.translate(0, SIZE);
      pen.scale(1, -1);
      pen.drawImage(image, 0, 0, tall ? side : image.naturalWidth, tall ? side : image.naturalHeight, 0, 0, SIZE, SIZE);
      const art = pen.getImageData(0, 0, SIZE, SIZE).data;
      this.data.set(fillHoles(mask ? joinArt(art, SIZE, mask) : art, leaf), at * SIZE * SIZE * 4);
      this.flush();
    };
    image.src = url;
  }

  private grow() {
    const next = new Uint8Array(this.data.length * 2);
    next.set(this.data);
    this.data = next;
    this.capacity *= 2;
    this.atlas.value.dispose();
    this.atlas.value = this.make();
  }

  private flush() {
    if (this.dirty) return;
    this.dirty = true;
    requestAnimationFrame(() => {
      this.dirty = false;
      this.atlas.value.needsUpdate = true;
      this.changed();
    });
  }

  dispose() {
    this.atlas.value.dispose();
    this.shapes.dispose();
    for (const one of [this.solid, this.plants, this.clear, this.ghost, this.depth, ...Object.values(this.quick)]) one.dispose();
  }
}

export const EDGE = 1;

export function inputOf(box: BlockBox, skins: BlockSkins, bank: Bank, joined = false): TileInput {
  const layers: Record<string, number> = {};
  const { names, colors } = withSea(box.names, box.colors);
  const looks = names.map((name) => {
    const look = skins.looks[dryOf(name)] ?? null;
    if (look) {
      const leaf = look.full && kindFlags(name).leaf;
      const add = (texture: string) => (layers[leaf ? leafKey(texture) : texture] = bank.layer(texture, leaf));
      if (look.cross) layers[look.cross] = bank.layer(look.cross);
      for (const part of look.boxes) for (const face of part.faces) {
        add(face.texture);
        if (joined && !face.join && joinsGlass(name, face.texture)) bank.panes(face.texture, layers);
        for (const sheet of face.join?.sheets ?? []) if (sheet) add(sheet);
      }
      for (const quad of look.quads) add(quad.texture);
    }
    return look;
  });
  return { width: box.width, height: box.height, depth: box.depth, names, colors, tints: box.tints, biomes: box.biomes, looks, layers, edge: EDGE };
}

function freeOnUpload(attribute: THREE.BufferAttribute, empty: THREE.TypedArray) {
  attribute.onUpload(() => {
    attribute.array = empty;
  });
}

function meshOf(part: Part, material: THREE.Material, alpha: boolean) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(part.position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(part.normal, 3));
  geometry.setAttribute("tuv", new THREE.BufferAttribute(part.tuv, 2));
  geometry.setAttribute("layer", new THREE.BufferAttribute(part.layer, 1));
  geometry.setAttribute("color", new THREE.BufferAttribute(part.color, alpha ? 4 : 3));
  geometry.setAttribute("lit", new THREE.BufferAttribute(part.lit, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(part.index, 1));
  geometry.computeBoundingSphere();
  for (const one of Object.values(geometry.attributes)) if (one instanceof THREE.BufferAttribute) freeOnUpload(one, one.array instanceof Uint8Array ? new Uint8Array(0) : new Float32Array(0));
  if (geometry.index) freeOnUpload(geometry.index, new Uint32Array(0));
  return new THREE.Mesh(geometry, material);
}

export function groupOf(built: Built, bank: Bank) {
  const group = new THREE.Group();
  const made: [Part | null, THREE.Material, boolean][] = [
    [built.solid, bank.solid, true],
    [built.plants, bank.plants, true],
    [built.clear, bank.clear, false],
  ];
  for (const [part, material, cast] of made) {
    if (!part) continue;
    const mesh = meshOf(part, material, !cast);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (cast) mesh.customDepthMaterial = bank.depth;
    group.add(mesh);
  }
  return group;
}

export const MESH_WORKERS = Math.min(
  6,
  Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 3)),
);

export class Mesher {
  private workers: Worker[] = [];
  private idle: number[] = [];
  private queue: TileJob[] = [];
  private next = 0;
  private waiting = new Map<number, (done: TileDone) => void>();
  constructor(private count = MESH_WORKERS) {}
  private open() {
    if (this.workers.length) return;
    this.workers = Array.from({ length: this.count }, () => {
      const worker = new Worker(new URL("./tileWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<TileDone>) => {
        const done = this.waiting.get(event.data.job);
        this.waiting.delete(event.data.job);
        this.idle.push(this.workers.indexOf(worker));
        this.feed();
        done?.(event.data);
      };
      return worker;
    });
    this.idle = this.workers.map((_, at) => at);
  }
  private feed() {
    while (this.idle.length && this.queue.length)
      this.workers[this.idle.shift()!].postMessage(this.queue.shift());
  }
  run(input: TileInput, source: { cells: Uint16Array; light: Uint8Array | null } | { text: string; lightText: string }, first = false) {
    this.open();
    const job = ++this.next;
    return new Promise<TileDone>((done) => {
      this.waiting.set(job, done);
      const message: TileJob = { job, input, ...source };
      if (first) this.queue.unshift(message);
      else this.queue.push(message);
      this.feed();
    });
  }
  dispose() {
    for (const worker of this.workers) worker.terminate();
    this.queue = [];
    this.waiting.clear();
  }
}

export function ghostOf(built: Built, bank: Bank) {
  const group = new THREE.Group();
  for (const [part, alpha] of [[built.solid, false], [built.plants, false], [built.clear, true]] as [Part | null, boolean][]) {
    if (!part) continue;
    const mesh = meshOf(part, bank.ghost, alpha);
    mesh.renderOrder = 2;
    group.add(mesh);
  }
  return group;
}

export function disposeTile(group: THREE.Group) {
  group.traverse((one) => {
    if (one instanceof THREE.Mesh) one.geometry.dispose();
  });
}