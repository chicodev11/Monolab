import * as THREE from "three";

const SHAPE = 24;
const TEXELS = SHAPE / 4;
export const SHAPES_WIDE = 256;
const FIRST_ROWS = 16;

export class ShapeBook {
  readonly texture: { value: THREE.DataTexture };
  private known = new Map<number, number[]>();
  private count = 0;
  private data = new Float32Array(SHAPES_WIDE * FIRST_ROWS * SHAPE);
  constructor() {
    this.texture = { value: this.make() };
  }
  private make() {
    const texture = new THREE.DataTexture(this.data, SHAPES_WIDE * TEXELS, this.data.length / SHAPES_WIDE / SHAPE, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;
    return texture;
  }
  take(list: Float32Array) {
    const out = new Uint32Array(list.length / SHAPE);
    const bits = new Uint32Array(list.buffer, list.byteOffset, list.length);
    let held = new Uint32Array(this.data.buffer);
    let fresh = false;
    let grown = false;
    for (let at = 0; at < out.length; at++) {
      const one = list.subarray(at * SHAPE, at * SHAPE + SHAPE);
      const start = at * SHAPE;
      let key = 2166136261;
      for (let slot = start; slot < start + SHAPE; slot++) key = Math.imul(key ^ bits[slot] ^ (bits[slot] >>> 15), 16777619);
      const alike = this.known.get(key) ?? [];
      let found = alike.find((other) => {
        for (let slot = 0; slot < SHAPE; slot++) if (held[other * SHAPE + slot] !== bits[start + slot]) return false;
        return true;
      });
      if (found === undefined) {
        found = this.count++;
        alike.push(found);
        this.known.set(key, alike);
        if ((found + 1) * SHAPE > this.data.length) {
          const bigger = new Float32Array(this.data.length * 2);
          bigger.set(this.data);
          this.data = bigger;
          held = new Uint32Array(bigger.buffer);
          grown = true;
        }
        this.data.set(one, found * SHAPE);
        fresh = true;
      }
      out[at] = found;
    }
    if (grown) {
      this.texture.value.dispose();
      this.texture.value = this.make();
    } else if (fresh) this.texture.value.needsUpdate = true;
    return out;
  }
  dispose() {
    this.texture.value.dispose();
  }
}

export const PULL_HEAD = `uniform highp sampler2D quadShapes;
attribute uvec3 quadSpot;
attribute uvec3 quadLook;
varying vec4 vTint;
`;

export const PULL = `int corner = gl_VertexID;
if ((quadSpot.x >> 28 & 1u) == 1u) corner = corner == 0 ? 2 : corner == 1 ? 0 : corner == 2 ? 3 : 1;
int quadShape = int(quadSpot.y >> 12);
ivec2 shapeAt = ivec2(quadShape % ${SHAPES_WIDE} * ${TEXELS}, quadShape / ${SHAPES_WIDE});
vec4 shapeSpot = texelFetch(quadShapes, shapeAt + ivec2(corner, 0), 0);
vec3 quadPosition = shapeSpot.xyz + vec3(quadSpot.x & 255u, quadSpot.x >> 16 & 4095u, quadSpot.x >> 8 & 255u);
vec3 quadNormal = texelFetch(quadShapes, shapeAt + ivec2(5, 0), 0).xyz;
vec2 quadUv = vec2(shapeSpot.w, texelFetch(quadShapes, shapeAt + ivec2(4, 0), 0)[corner]);
uint quadShift = uint(corner * 8);
vec4 quadLit = vec4(quadSpot.z >> quadShift & 255u, quadLook.x >> quadShift & 255u, quadLook.y >> quadShift & 255u, 255u) / 255.0;
vec4 quadColor = vec4(quadLook.z >> 16 & 255u, quadLook.z >> 8 & 255u, quadLook.z & 255u, quadLook.z >> 24) / 255.0;
vTint = vec4(mix(quadColor.rgb / 12.92, pow((quadColor.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, quadColor.rgb)), quadColor.a);
`;
