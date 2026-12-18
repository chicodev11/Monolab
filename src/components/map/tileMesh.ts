import * as THREE from "three";
import type { BlockBox, BlockLook, BlockSkins } from "../../lib/bindings";

const SIZE = 64;
const CLEAR = ["water", "glass", "ice", "slime", "honey", "bubble_column"];
const THIN = ["water", "ice", "bubble"];
const THROUGH = ["water", "glass", "ice", "leaves", "lava", "bubble_column", "barrier", "light"];
const NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const STEPS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function bare(state: string) {
  return state.split("[")[0];
}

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

type Kind = { look: BlockLook | undefined; opaque: boolean; through: boolean; clear: boolean; alpha: number; name: string; color: number };

class Buffer {
  spots: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  layers: number[] = [];
  colors: number[] = [];
  index: number[] = [];
  constructor(readonly alpha: boolean) {}
  quad(points: number[][], normal: number[], uv: number[][], layer: number, color: number, alpha = 1) {
    const start = this.spots.length / 3;
    const r = ((color >> 16) & 255) / 255, g = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
    for (let at = 0; at < 4; at++) {
      this.spots.push(points[at][0], points[at][1], points[at][2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      this.uvs.push(uv[at][0], uv[at][1]);
      this.layers.push(layer);
      if (this.alpha) this.colors.push(r, g, b, alpha);
      else this.colors.push(r, g, b);
    }
    this.index.push(start, start + 2, start + 1, start + 2, start + 3, start + 1);
  }
  mesh(material: THREE.Material) {
    if (!this.index.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.spots, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("tuv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute("layer", new THREE.Float32BufferAttribute(this.layers, 1));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, this.alpha ? 4 : 3));
    geometry.setIndex(this.spots.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.index, 1) : new THREE.Uint16BufferAttribute(this.index, 1));
    geometry.computeBoundingSphere();
    return new THREE.Mesh(geometry, material);
  }
}

const SRGB = new THREE.Color();
function linear(hex: number) {
  SRGB.setHex(hex);
  return (Math.round(SRGB.r * 255) << 16) | (Math.round(SRGB.g * 255) << 8) | Math.round(SRGB.b * 255);
}

export function meshTile(box: BlockBox, cells: Uint16Array, skins: BlockSkins, bank: Bank): THREE.Group {
  const { width: w, height: h, depth: d } = box;
  const columns = box.biomes && box.tints.length ? Uint8Array.from(atob(box.biomes), (one) => one.charCodeAt(0)) : null;
  const kinds: Kind[] = box.names.map((name, id) => {
    const look = skins.looks[name];
    const through = THROUGH.some((word) => name.includes(word));
    const clear = CLEAR.some((word) => name.includes(word));
    return {
      look,
      through,
      clear,
      alpha: THIN.some((word) => name.includes(word)) ? 0.7 : 1,
      opaque: !!look?.full && !through && !clear && !look.hidden,
      name: bare(name),
      color: linear(box.colors[id] ?? 0x8a8a8a),
    };
  });
  const solid = new Buffer(false);
  const plants = new Buffer(false);
  const clear = new Buffer(true);
  const tint = (column: number, biome: number, otherwise: number) => {
    const hex = columns ? box.tints[columns[column] * 3 + biome - 1] : undefined;
    return linear(hex ?? otherwise);
  };
  const hides = (x: number, y: number, z: number, dir: number, kind: Kind) => {
    const [sx, sy, sz] = STEPS[dir];
    const nx = x + sx, ny = y + sy, nz = z + sz;
    if (ny < 0) return true;
    if (nx < 0 || nz < 0 || nx >= w || nz >= d || ny >= h) return false;
    const other = cells[(ny * d + nz) * w + nx];
    if (!other) return false;
    const near = kinds[other];
    return near.opaque || (kind.through && near.name === kind.name);
  };
  const full = [0, 1];
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const id = cells[(y * d + z) * w + x];
        if (!id) continue;
        const kind = kinds[id];
        const look = kind.look;
        const column = z * w + x;
        if (!look) {
          for (let dir = 0; dir < 6; dir++) {
            if (hides(x, y, z, dir, kind)) continue;
            cube(solid, x, y, z, dir, 0, kind.color);
          }
          continue;
        }
        if (look.hidden) continue;
        const into = kind.clear ? clear : solid;
        if (look.cross) {
          const color = look.crossBiome > 0 ? tint(column, look.crossBiome, look.crossTint) : linear(look.crossTint);
          const at = bank.layer(look.cross);
          const uv = [[0, 1], [1, 1], [0, 0], [1, 0]];
          plants.quad([[x + 0.05, y + 1, z + 0.95], [x + 0.95, y + 1, z + 0.05], [x + 0.05, y, z + 0.95], [x + 0.95, y, z + 0.05]], [0.7071, 0, 0.7071], uv, at, color);
          plants.quad([[x + 0.05, y + 1, z + 0.05], [x + 0.95, y + 1, z + 0.95], [x + 0.05, y, z + 0.05], [x + 0.95, y, z + 0.95]], [-0.7071, 0, 0.7071], uv, at, color);
        }
        for (const part of look.boxes) {
          const [x0, y0, z0] = part.from.map((one) => (one ?? 0) / 16);
          const [x1, y1, z1] = part.to.map((one) => (one ?? 16) / 16);
          const spin = part.spin;
          const axis = spin ? new THREE.Vector3(spin.axis === 0 ? 1 : 0, spin.axis === 1 ? 1 : 0, spin.axis === 2 ? 1 : 0) : null;
          const pivot = spin ? new THREE.Vector3(...spin.origin.map((one) => (one ?? 8) / 16)) : null;
          const angle = spin ? ((spin.angle ?? 0) * Math.PI) / 180 : 0;
          const edge = [x1 === full[1], x0 === full[0], y1 === full[1], y0 === full[0], z1 === full[1], z0 === full[0]];
          for (const face of part.faces) {
            if (!spin && edge[face.dir] && hides(x, y, z, face.dir, kind)) continue;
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
            let normal = NORMALS[face.dir];
            let points = corners;
            if (axis && pivot) {
              points = corners.map((point) => new THREE.Vector3(point[0], point[1], point[2]).sub(pivot).applyAxisAngle(axis, angle).add(pivot).toArray());
              normal = new THREE.Vector3(normal[0], normal[1], normal[2]).applyAxisAngle(axis, angle).toArray();
            }
            const color = face.biome > 0 ? tint(column, face.biome, face.tint) : linear(face.tint);
            into.quad(
              points.map((point) => [point[0] + x, point[1] + y, point[2] + z]),
              normal,
              [tl, tr, bl, br],
              bank.layer(face.texture),
              color,
              kind.alpha,
            );
          }
        }
      }
  const group = new THREE.Group();
  const made: [THREE.Mesh | null, boolean][] = [
    [solid.mesh(bank.solid), true],
    [plants.mesh(bank.plants), true],
    [clear.mesh(bank.clear), false],
  ];
  for (const [mesh, cast] of made) {
    if (!mesh) continue;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (cast) mesh.customDepthMaterial = bank.depth;
    group.add(mesh);
  }
  return group;
}

function cube(into: Buffer, x: number, y: number, z: number, dir: number, layer: number, color: number) {
  const corners = [
    [[1, 1, 1], [1, 1, 0], [1, 0, 1], [1, 0, 0]],
    [[0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]],
    [[0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
    [[0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 0, 0]],
    [[0, 1, 1], [1, 1, 1], [0, 0, 1], [1, 0, 1]],
    [[1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]],
  ][dir];
  into.quad(corners.map((point) => [point[0] + x, point[1] + y, point[2] + z]), NORMALS[dir], [[0, 1], [1, 1], [0, 0], [1, 0]], layer, color);
}

export function disposeTile(group: THREE.Group) {
  group.traverse((one) => {
    if (one instanceof THREE.Mesh) one.geometry.dispose();
  });
}
