import * as THREE from "three";
import type { BlockSkins } from "../../lib/bindings";
import { build, clearView, dispose, makePainter, shaded, where, type Grid, type Painter } from "./BlockView3D";

const SECTION = 16;
const SKY = 0xa9c7e8;
const START = 0.04;
const END = 0.88;
const ROUND = Math.PI * 1.25;
const TAIL_MS = 1200;
const RATE = 10_000_000;
const TYPES = ["video/mp4;codecs=avc1.640028", "video/mp4", "video/webm;codecs=vp9", "video/webm"];

export function filmStep(part: number, total: number) {
  return Math.round(Math.min(1, Math.max(0, (part - START) / (END - START))) * total);
}

export function sectionOf(cell: number, width: number, depth: number) {
  const x = cell % width;
  const z = Math.floor(cell / width) % depth;
  const y = Math.floor(cell / (width * depth));
  return `${x >> 4},${y >> 4},${z >> 4}`;
}

export const filmType = () => (typeof MediaRecorder === "undefined" ? undefined : TYPES.find((one) => MediaRecorder.isTypeSupported(one)));

export class FilmStage {
  turning = true;
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 8000);
  private focus = new THREE.Vector3();
  private way = new THREE.Vector3();
  private painter: Painter | null;
  private now: Uint16Array;
  private count = 0;
  private part = 0;
  private sections = new Map<string, number[]>();
  private meshes = new Map<string, THREE.Group>();
  private dirty = new Set<string>();
  private watch: ResizeObserver;
  private recording = false;
  private closed = false;

  constructor(private host: HTMLElement, private grid: Grid, skins: BlockSkins | null) {
    const { box } = grid;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene.background = new THREE.Color(SKY);
    host.appendChild(this.renderer.domElement);
    this.painter = skins ? makePainter(box, skins, () => this.draw()) : null;
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x8c8478, 1.3));
    const middle = new THREE.Vector3(box.width / 2, box.height / 2, box.depth / 2);
    const reach = middle.length() + 2;
    const sun = new THREE.DirectionalLight(0xfff6e8, 2.8);
    sun.position.copy(middle).add(new THREE.Vector3(-0.7, 1, 0.25).normalize().multiplyScalar(reach * 2));
    sun.target.position.copy(middle);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun, sun.target);
    this.scene.add(shaded(build(grid, "replay", this.painter)));
    this.now = grid.before.slice();
    const bounds = new THREE.Box3();
    for (const cell of grid.touched) {
      const key = sectionOf(cell, box.width, box.depth);
      const list = this.sections.get(key);
      if (list) list.push(cell);
      else this.sections.set(key, [cell]);
      this.dirty.add(key);
      const spot = where(box, cell);
      bounds.expandByPoint(new THREE.Vector3(spot.x, spot.y, spot.z)).expandByPoint(new THREE.Vector3(spot.x + 1, spot.y + 1, spot.z + 1));
    }
    if (bounds.isEmpty()) bounds.set(new THREE.Vector3(), new THREE.Vector3(box.width, box.height, box.depth));
    bounds.getCenter(this.focus);
    const away = Math.max(SECTION * 1.5, bounds.getSize(new THREE.Vector3()).length() * 1.35);
    this.way = clearView(box, grid.after, this.focus, away).multiplyScalar(away);
    this.watch = new ResizeObserver(() => this.fit());
    this.watch.observe(host);
    this.fit();
  }

  private fit() {
    if (this.recording) return;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(this.host.clientWidth || 1, this.host.clientHeight || 1);
    this.camera.aspect = (this.host.clientWidth || 1) / (this.host.clientHeight || 1);
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  private repaint() {
    for (const key of this.dirty) {
      const was = this.meshes.get(key);
      if (was) {
        this.scene.remove(was);
        dispose(was);
        this.meshes.delete(key);
      }
      const list = (this.sections.get(key) ?? []).filter((cell) => this.now[cell]);
      if (!list.length || !this.painter) continue;
      const group = shaded(this.painter.paint(list, (cell) => this.now[cell]));
      this.meshes.set(key, group);
      this.scene.add(group);
    }
    this.dirty.clear();
  }

  private draw() {
    if (this.closed) return;
    this.repaint();
    const angle = this.turning ? (this.part - 0.5) * ROUND : 0;
    this.camera.position.copy(this.way).applyAxisAngle(THREE.Object3D.DEFAULT_UP, angle).add(this.focus);
    this.camera.lookAt(this.focus);
    this.renderer.render(this.scene, this.camera);
  }

  show(part: number) {
    const { steps, before, box } = this.grid;
    const next = filmStep(part, steps.length);
    if (next < this.count) {
      for (const [key, list] of this.sections) {
        for (const cell of list) this.now[cell] = before[cell];
        this.dirty.add(key);
      }
      this.count = 0;
    }
    for (; this.count < next; this.count++) {
      const { cell, to } = steps[this.count];
      this.now[cell] = to;
      this.dirty.add(sectionOf(cell, box.width, box.depth));
    }
    this.part = part;
    this.draw();
  }

  async record(seconds: number, onPart: (part: number) => void, stopped: () => boolean): Promise<Blob | null> {
    const type = filmType();
    if (!type) throw new Error("This computer can't record video.");
    const canvas = this.renderer.domElement;
    this.recording = true;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(1920, 1080, false);
    this.camera.aspect = 16 / 9;
    this.camera.updateProjectionMatrix();
    canvas.classList.add("film-recording");
    this.show(0);
    const stream = canvas.captureStream(60);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: RATE });
    const parts: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) parts.push(event.data);
    };
    const ended = new Promise<void>((done, fail) => {
      recorder.onstop = () => done();
      recorder.onerror = () => fail(new Error("The recording stopped."));
    });
    try {
      recorder.start(1000);
      const begun = performance.now();
      const length = seconds * 1000;
      await new Promise<void>((done) => {
        const tick = (now: number) => {
          const passed = now - begun;
          if (this.closed || stopped() || passed >= length + TAIL_MS) {
            done();
            return;
          }
          const part = Math.min(1, Math.max(0, passed / length));
          this.show(part);
          onPart(part);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      if (recorder.state !== "inactive") recorder.stop();
      await ended;
      return this.closed || stopped() ? null : new Blob(parts, { type: type.split(";")[0] });
    } finally {
      for (const one of stream.getTracks()) one.stop();
      canvas.classList.remove("film-recording");
      this.recording = false;
      if (!this.closed) this.fit();
    }
  }

  dispose() {
    this.closed = true;
    this.watch.disconnect();
    dispose(this.scene);
    this.painter?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
