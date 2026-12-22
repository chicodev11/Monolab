import * as THREE from "three";

export type SkyLook = { light: THREE.Vector3; top: THREE.Color; haze: THREE.Color; shade: number; sun: THREE.Vector3; open: boolean };

const DAY_TOP = 0x78a7ff;
const DAY_HAZE = 0xb8d2ff;
const NIGHT_TOP = 0x050814;
const NIGHT_HAZE = 0x111829;
const DUSK_HAZE = 0xe8935a;
const RAIN_TOP = 0x6b7688;
const RAIN_HAZE = 0x8d97a6;

export function sunAngleOf(ticks: number) {
  const start = (((ticks / 24000 - 0.25) % 1) + 1) % 1;
  return (start + (1 - (Math.cos(start * Math.PI) + 1) / 2 - start) / 3) * Math.PI * 2;
}

export function skyLookAt(ticks: number, storm: boolean, world: string): SkyLook {
  const color = (hex: number) => new THREE.Color(hex);
  if (world.includes("nether")) return { light: new THREE.Vector3(0.78, 0.64, 0.58), top: color(0x2a0a08), haze: color(0x3a0f0b), shade: 0, sun: new THREE.Vector3(0, 1, 0), open: false };
  if (world.includes("the_end")) return { light: new THREE.Vector3(0.72, 0.68, 0.78), top: color(0x0d0a14), haze: color(0x1b1624), shade: 0, sun: new THREE.Vector3(0, 1, 0), open: false };
  const angle = sunAngleOf(ticks);
  const up = Math.cos(angle);
  const day = THREE.MathUtils.clamp(up * 2 + 0.5, 0, 1);
  const dusk = Math.max(0, 1 - Math.abs(up) / 0.35) * (storm ? 0.2 : 0.75);
  const top = color(NIGHT_TOP).lerp(color(storm ? RAIN_TOP : DAY_TOP), day);
  const haze = color(NIGHT_HAZE).lerp(color(storm ? RAIN_HAZE : DAY_HAZE), day).lerp(color(DUSK_HAZE), dusk);
  const light = new THREE.Vector3(0.22, 0.25, 0.4).lerp(new THREE.Vector3(1, 1, 1), day);
  if (storm) light.multiplyScalar(0.8);
  return { light, top, haze, shade: storm ? 0.1 : 0.12 + day * 0.2, sun: new THREE.Vector3(-Math.sin(angle), up, 0), open: !storm };
}

export class SkyDome {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  constructor() {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: { top: { value: new THREE.Color() }, haze: { value: new THREE.Color() }, sun: { value: new THREE.Vector3(0, 1, 0) }, open: { value: 1 } },
      vertexShader: "varying vec3 way;\nvoid main() {\n  way = position;\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n}",
      fragmentShader: `uniform vec3 top;
uniform vec3 haze;
uniform vec3 sun;
uniform float open;
varying vec3 way;
float square(vec3 at, vec3 to, float size) {
  float ahead = dot(at, to);
  vec3 across = vec3(0.0, 0.0, 1.0);
  vec3 along = cross(to, across);
  vec2 spot = vec2(dot(at, across), dot(at, along)) / max(ahead, 0.001);
  return ahead > 0.0 && max(abs(spot.x), abs(spot.y)) < size ? 1.0 : 0.0;
}
void main() {
  vec3 at = normalize(way);
  vec3 color = mix(haze, top, smoothstep(0.02, 0.45, at.y));
  float above = smoothstep(-0.02, 0.04, at.y) * open;
  color = mix(color, vec3(1.0, 0.96, 0.72), square(at, sun, 0.07) * above);
  color = mix(color, vec3(0.72, 0.76, 0.86), square(at, -sun, 0.045) * above);
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), material);
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
  }
  show(look: SkyLook) {
    const { top, haze, sun, open } = this.mesh.material.uniforms;
    top.value.copy(look.top);
    haze.value.copy(look.haze);
    sun.value.copy(look.sun);
    open.value = look.open ? 1 : 0;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
