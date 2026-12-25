import * as THREE from "three";
import type { BlockEdit } from "../../lib/bindings";
import { drawingOf, isAir, sidesOf, type Cell, type Drawing } from "./blockBuild";
import { disposeTile } from "./tileMesh";

const PLACE = 0x46a758;
const BREAK = 0xe5484d;
const OUT = 0.012;
const MOST_BOXES = 2000;

type Draw = (drawing: Drawing) => Promise<THREE.Group | null>;

const cube = new THREE.BoxGeometry(1, 1, 1);
const frame = new THREE.EdgesGeometry(cube).getAttribute("position").array;

class Layer {
  readonly group = new THREE.Group();
  private turn = 0;
  private art: THREE.Group | null = null;
  private boxes: (THREE.InstancedMesh | THREE.LineSegments)[] = [];
  constructor(private origin: { x: number; z: number }, private paint: Draw, private changed: () => void) {}

  show(edits: BlockEdit[], drawn = true, frames = edits) {
    const turn = ++this.turn;
    this.empty();
    const shown = frames.slice(0, MOST_BOXES);
    for (const breaking of [false, true]) this.box(shown.filter((one) => isAir(one.block) === breaking), breaking);
    const drawing = drawn ? drawingOf(edits) : null;
    if (drawing)
      void this.paint(drawing)
        .then((art) => {
          if (!art) return;
          if (turn !== this.turn) {
            disposeTile(art);
            return;
          }
          art.position.set(drawing.x - this.origin.x, drawing.y, drawing.z - this.origin.z);
          art.renderOrder = 2;
          this.art = art;
          this.group.add(art);
          this.changed();
        })
        .catch(() => {});
    this.changed();
  }

  private box(edits: BlockEdit[], breaking: boolean) {
    if (!edits.length) return;
    const color = breaking ? BREAK : PLACE;
    const fill = new THREE.InstancedMesh(cube, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: breaking ? 0.32 : 0.14, depthWrite: false }), edits.length);
    const points = new Float32Array(edits.length * frame.length);
    const spot = new THREE.Matrix4();
    edits.forEach((one, at) => {
      const size = sidesOf(one.area).map((side) => side + OUT * 2);
      const middle = [0, 1, 2].map((axis) => (one.area[axis] + one.area[axis + 3] + 1) / 2);
      middle[0] -= this.origin.x;
      middle[2] -= this.origin.z;
      spot.makeScale(size[0], size[1], size[2]).setPosition(middle[0], middle[1], middle[2]);
      fill.setMatrixAt(at, spot);
      for (let point = 0; point < frame.length; point++) points[at * frame.length + point] = frame[point] * size[point % 3] + middle[point % 3];
    });
    fill.frustumCulled = false;
    fill.renderOrder = 3;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }));
    lines.frustumCulled = false;
    lines.renderOrder = 4;
    this.boxes.push(fill, lines);
    this.group.add(fill, lines);
  }

  private empty() {
    if (this.art) disposeTile(this.art);
    this.art = null;
    for (const one of this.boxes) {
      if (one instanceof THREE.InstancedMesh) one.dispose();
      else one.geometry.dispose();
      (one.material as THREE.Material).dispose();
    }
    this.boxes = [];
    this.group.clear();
  }

  dispose() {
    this.turn++;
    this.empty();
  }
}

export class Ghost {
  readonly group = new THREE.Group();
  private plans: Layer;
  private cursor: Layer;
  private held = "";
  private at: Cell | null = null;
  constructor(private origin: { x: number; z: number }, paint: Draw, private changed: () => void) {
    this.plans = new Layer(origin, paint, changed);
    this.cursor = new Layer({ x: 0, z: 0 }, paint, changed);
    this.group.add(this.plans.group, this.cursor.group);
  }

  plan(edits: BlockEdit[], frames?: BlockEdit[]) {
    this.plans.show(edits, true, frames);
  }

  hover(cell: Cell | null, block: string, pieces: BlockEdit[] = [{ area: [0, 0, 0, 0, 0, 0], block, only: "" }]) {
    if (cell && this.at && cell.every((one, axis) => one === this.at?.[axis]) && block === this.held) return;
    if (!cell && !this.at) return;
    this.at = cell && [...cell];
    this.cursor.group.visible = !!cell;
    if (cell) {
      if (block !== this.held) {
        this.held = block;
        this.cursor.show(pieces);
      }
      this.cursor.group.position.set(cell[0] - this.origin.x, cell[1], cell[2] - this.origin.z);
    }
    this.changed();
  }

  stretch(from: Cell, to: Cell, block: string) {
    const area: BlockEdit["area"] = [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.min(from[2], to[2]), Math.max(from[0], to[0]), Math.max(from[1], to[1]), Math.max(from[2], to[2])];
    this.plans.show([{ area, block, only: "" }], false);
  }

  dispose() {
    this.plans.dispose();
    this.cursor.dispose();
  }
}
