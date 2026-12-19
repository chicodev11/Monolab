import * as THREE from "three";
import type { BlockBox, BlockSkins } from "../../lib/bindings";
import type { Built, Part, TileInput } from "./tileBuild";
import type { TileDone, TileJob } from "./tileWorker";

const SIZE = 64;

function patch<T extends THREE.Material>(material: T, atlas: { value: THREE.Texture }): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.atlas = atlas;
    shader.vertexShader =
      "attribute float layer;\nattribute vec2 tuv;\nvarying float vLayer;\nvarying vec2 vTuv;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvLayer = layer;\nvTuv = tuv;");
    shader.fragmentShader =
      "uniform highp sampler2DArray atlas;\nvarying float vLayer;\nvarying vec2 vTuv;\n" +
      shader.fragmentShader.replace("#include <map_fragment>", "diffuseColor *= texture(atlas, vec3(vTuv, floor(vLayer + 0.5)));");
  };
  material.customProgramCacheKey = () => "atlas";
  return material;
}

export class Bank {
  private layers = new Map<string, number>();
  private data: Uint8Array;
  private capacity: number;
  private count = 1;
  private atlas: { value: THREE.DataArrayTexture };
  private dirty = false;
  readonly solid: THREE.MeshLambertMaterial;
  readonly plants: THREE.MeshLambertMaterial;
  readonly clear: THREE.MeshLambertMaterial;
  readonly depth: THREE.MeshDepthMaterial;
  constructor(private files: () => Record<string, string>, private changed: () => void) {
    this.capacity = 256;
    this.data = new Uint8Array(SIZE * SIZE * 4 * this.capacity);
    this.data.fill(255, 0, SIZE * SIZE * 4);
    this.atlas = { value: this.make() };
    this.solid = patch(new THREE.MeshLambertMaterial({ vertexColors: true, alphaTest: 0.35 }), this.atlas);
    this.plants = patch(new THREE.MeshLambertMaterial({ vertexColors: true, alphaTest: 0.35, side: THREE.DoubleSide }), this.atlas);
    this.clear = patch(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, alphaTest: 0.02 }), this.atlas);
    this.depth = patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.35, side: THREE.DoubleSide }), this.atlas);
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

  layer(path: string) {
    const known = this.layers.get(path);
    if (known !== undefined) return known;
    const url = this.files()[path];
    if (!url) return 0;
    if (this.count >= this.capacity) this.grow();
    const at = this.count++;
    this.layers.set(path, at);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      const pen = canvas.getContext("2d");
      if (!pen) return;
      pen.imageSmoothingEnabled = false;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const tall = image.naturalHeight > image.naturalWidth && image.naturalHeight % image.naturalWidth === 0;
      pen.translate(0, SIZE);
      pen.scale(1, -1);
      pen.drawImage(image, 0, 0, tall ? side : image.naturalWidth, tall ? side : image.naturalHeight, 0, 0, SIZE, SIZE);
      this.data.set(pen.getImageData(0, 0, SIZE, SIZE).data, at * SIZE * SIZE * 4);
      this.flush();
    };
    image.src = url;
    return at;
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
    for (const one of [this.solid, this.plants, this.clear, this.depth]) one.dispose();
  }
}

export function inputOf(box: BlockBox, skins: BlockSkins, bank: Bank): TileInput {
  const layers: Record<string, number> = {};
  const looks = box.names.map((name) => {
    const look = skins.looks[name] ?? null;
    if (look) {
      if (look.cross) layers[look.cross] = bank.layer(look.cross);
      for (const part of look.boxes) for (const face of part.faces) layers[face.texture] = bank.layer(face.texture);
    }
    return look;
  });
  return { width: box.width, height: box.height, depth: box.depth, names: box.names, colors: box.colors, tints: box.tints, biomes: box.biomes, looks, layers };
}

function meshOf(part: Part, material: THREE.Material, alpha: boolean) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(part.position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(part.normal, 3));
  geometry.setAttribute("tuv", new THREE.BufferAttribute(part.tuv, 2));
  geometry.setAttribute("layer", new THREE.BufferAttribute(part.layer, 1));
  geometry.setAttribute("color", new THREE.BufferAttribute(part.color, alpha ? 4 : 3));
  geometry.setIndex(new THREE.BufferAttribute(part.index, 1));
  geometry.computeBoundingSphere();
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

export class Mesher {
  private workers: Worker[];
  private next = 0;
  private waiting = new Map<number, (done: TileDone) => void>();
  constructor(count = 2) {
    this.workers = Array.from({ length: count }, () => {
      const worker = new Worker(new URL("./tileWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<TileDone>) => {
        const done = this.waiting.get(event.data.job);
        this.waiting.delete(event.data.job);
        done?.(event.data);
      };
      return worker;
    });
  }
  run(input: TileInput, source: { cells: Uint16Array } | { text: string }) {
    const job = ++this.next;
    return new Promise<TileDone>((done) => {
      this.waiting.set(job, done);
      const message: TileJob = { job, input, ...source };
      this.workers[job % this.workers.length].postMessage(message);
    });
  }
  dispose() {
    for (const worker of this.workers) worker.terminate();
    this.waiting.clear();
  }
}

export function disposeTile(group: THREE.Group) {
  group.traverse((one) => {
    if (one instanceof THREE.Mesh) one.geometry.dispose();
  });
}
