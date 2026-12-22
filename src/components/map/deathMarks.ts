import * as THREE from "three";
import { whenDied, type DeathMark } from "./deaths";
import { freeSprite, labelOf } from "./liveThings";

export type ShownDeath = DeathMark & { icon: string };

const SIDE = 64;
const SIZE = 0.036;
const CLICK_PX = 4;
const SKULL = [
  "m12.5 17-.5-1-.5 1h1z",
  "M15 22a1 1 0 0 0 1-1v-1a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20v1a1 1 0 0 0 1 1z",
  "M16 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z",
  "M10 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z",
];

function badge(icon: string, ready: () => void) {
  const canvas = document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const paint = canvas.getContext("2d");
  if (!paint) return texture;
  paint.fillStyle = "rgba(0,0,0,0.75)";
  paint.beginPath();
  paint.roundRect(0, 0, SIDE, SIDE, 12);
  paint.fill();
  if (!icon) {
    paint.translate(8, 8);
    paint.scale(2, 2);
    paint.strokeStyle = "#ffffff";
    paint.lineWidth = 2;
    paint.lineCap = "round";
    paint.lineJoin = "round";
    for (const path of SKULL) paint.stroke(new Path2D(path));
    return texture;
  }
  const face = new Image();
  face.onload = () => {
    paint.imageSmoothingEnabled = false;
    paint.filter = "grayscale(0.7)";
    paint.drawImage(face, 6, 6, SIDE - 12, SIDE - 12);
    texture.needsUpdate = true;
    ready();
  };
  face.src = icon;
  return texture;
}

export function visibleDeaths<T extends { y: number }>(marks: T[], cut: number | null): T[] {
  return cut === null ? marks : marks.filter((one) => one.y < cut);
}

export class DeathMarks {
  readonly group = new THREE.Group();
  private marks: ShownDeath[] = [];
  private sprites: THREE.Sprite[] = [];
  private label: { key: string; sprite: THREE.Sprite } | null = null;
  private hovered = "";
  private picked = "";
  private sign = "";
  private frame = 0;
  private down: { x: number; y: number } | null = null;
  private ray = new THREE.Raycaster();
  private off = new AbortController();

  constructor(
    private origin: { x: number; z: number },
    private element: HTMLElement,
    private camera: THREE.Camera,
    private draw: () => void,
  ) {
    const { signal } = this.off;
    element.addEventListener("pointermove", (event) => this.hover(event), { signal });
    element.addEventListener("pointerleave", () => this.point(""), { signal });
    element.addEventListener("pointerdown", (event) => (this.down = event.button === 0 ? { x: event.clientX, y: event.clientY } : null), { signal });
    element.addEventListener("pointerup", (event) => this.click(event), { signal });
  }

  set(marks: ShownDeath[]) {
    this.marks = marks;
  }

  update(cut: number | null): boolean {
    const shown = visibleDeaths(this.marks, cut);
    const sign = shown.map((one) => `${one.key}|${one.icon.length}`).join();
    if (sign === this.sign) return false;
    this.sign = sign;
    this.clear();
    for (const one of shown) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: badge(one.icon, this.draw), depthTest: false, sizeAttenuation: false }));
      sprite.scale.set(SIZE, SIZE, 1);
      sprite.position.set(one.x - this.origin.x, one.y + 1, one.z - this.origin.z);
      sprite.renderOrder = 2;
      sprite.userData.death = one;
      this.sprites.push(sprite);
      this.group.add(sprite);
    }
    this.name();
    return true;
  }

  private at(event: PointerEvent): string {
    const box = this.element.getBoundingClientRect();
    const spot = new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2);
    this.ray.setFromCamera(spot, this.camera);
    const hit = this.ray.intersectObjects(this.sprites, false)[0];
    return hit ? (hit.object.userData.death as ShownDeath).key : "";
  }

  private hover(event: PointerEvent) {
    if (!this.sprites.length || this.frame || event.buttons) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.point(this.at(event));
    });
  }

  private point(key: string) {
    if (key === this.hovered) return;
    this.hovered = key;
    this.element.style.cursor = key ? "pointer" : "";
    if (this.name()) this.draw();
  }

  private click(event: PointerEvent) {
    const down = this.down;
    this.down = null;
    if (!down || !this.sprites.length || Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_PX) return;
    const key = this.at(event);
    this.picked = key === this.picked ? "" : key;
    if (this.name()) this.draw();
  }

  private name(): boolean {
    const wanted = this.hovered || this.picked;
    const sprite = this.sprites.find((one) => (one.userData.death as ShownDeath).key === wanted);
    const key = sprite ? wanted : "";
    if ((this.label?.key ?? "") === key) return false;
    if (this.label) freeSprite(this.label.sprite);
    this.label = null;
    if (sprite) {
      const mark = sprite.userData.death as ShownDeath;
      const label = labelOf(`${mark.name} · ${whenDied(mark)}`);
      label.position.copy(sprite.position);
      label.center.set(0.5, -0.9);
      label.renderOrder = 4;
      this.group.add(label);
      this.label = { key, sprite: label };
    }
    return true;
  }

  private clear() {
    for (const one of this.sprites) freeSprite(one);
    this.sprites = [];
    if (this.label) freeSprite(this.label.sprite);
    this.label = null;
  }

  dispose() {
    this.off.abort();
    cancelAnimationFrame(this.frame);
    this.element.style.cursor = "";
    this.clear();
  }
}
