import * as THREE from "three";
import type { PlayerSpot, SavedThing, WatchState } from "../../lib/bindings";
import { dispose, makePerson, type Dress } from "./BlockView3D";
import type { MobBook } from "./mobBook";
import { boundsOf } from "./mobModels";
import { byKind, signOf, withoutLive } from "./savedPlan";
import { freeSprite } from "./liveThings";
import { nameLabel } from "./nameLabel";

const MOST_LABELS = 40;
const FADED = 0.6;
const NAMES_WITHIN = 160;
const PEOPLE_WITHIN = 900;

function fade(root: THREE.Object3D) {
  root.traverse((one) => {
    if (!(one instanceof THREE.Mesh)) return;
    const material = one.material as THREE.MeshLambertMaterial;
    material.transparent = true;
    material.opacity = FADED;
  });
}

export class SavedThings {
  readonly group = new THREE.Group();
  private things: SavedThing[] = [];
  private people: PlayerSpot[] = [];
  private bodies = new Map<string, { root: THREE.Object3D; dress: Dress | null }>();
  private labels: THREE.Sprite[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private plain = new THREE.MeshLambertMaterial({ color: 0x8a8a8a, transparent: true, opacity: FADED });
  private sign = "";
  private peopleSign = "";
  private away = 0;
  shown = 0;

  constructor(
    private world: string,
    private origin: { x: number; z: number },
    private book: MobBook,
    private dressOf: (name: string) => Dress | null,
  ) {}

  setThings(things: SavedThing[]) {
    this.things = things;
    this.sign = "";
  }

  setPeople(people: PlayerSpot[]) {
    this.people = people.filter((one) => one.dimension === this.world || `minecraft:${one.dimension}` === this.world);
    this.peopleSign = "";
  }

  forget() {
    this.sign = "";
    this.peopleSign = "";
  }

  update(state: WatchState | null, cut: number | null): boolean {
    const under = <T extends { y: number | null }>(list: T[]) => (cut === null ? list : list.filter((one) => (one.y ?? 0) < cut));
    const things = under(withoutLive(this.things, state, this.world));
    const people = under(withoutLive(this.people, state && { players: state.players, things: [] }, this.world).filter((one) => !state?.players.some((live) => live.name === one.name)));
    const sign = signOf(things, cut);
    const peopleSign = signOf(people, cut);
    let dirty = false;
    if (sign !== this.sign) {
      this.sign = sign;
      this.build(things);
      dirty = true;
    }
    if (peopleSign !== this.peopleSign) {
      this.peopleSign = peopleSign;
      this.stand(people);
      dirty = true;
    }
    if (dirty) this.near(this.away);
    this.shown = things.length + people.length;
    return dirty;
  }

  near(away: number) {
    this.away = away;
    for (const one of this.labels) one.visible = away < NAMES_WITHIN;
    for (const had of this.bodies.values()) for (const one of had.root.children) if (one instanceof THREE.Sprite) one.visible = away < PEOPLE_WITHIN;
  }

  private clear() {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
    for (const one of this.labels) freeSprite(one);
    this.labels = [];
  }

  private build(things: SavedThing[]) {
    this.clear();
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [kind, list] of byKind(things)) {
      const layers = kind === "item" ? null : this.book.layers(kind, true);
      const parts = layers?.flatMap((layer) => layer.pieces.map((piece) => ({ geometry: piece.geometry, at: piece.at, material: layer.material })));
      for (const { geometry, at, material } of parts ?? [{ geometry: this.box, at: new THREE.Vector3(), material: this.plain }]) {
        const mesh = new THREE.InstancedMesh(geometry, material, list.length);
        list.forEach((one, index) => {
          const size = one.size ?? 1;
          const bounds = kind === "item" ? { width: 0.3, height: 0.3 } : boundsOf(kind, size);
          const scale = parts ? new THREE.Vector3(size, size, size) : new THREE.Vector3(bounds.width, bounds.height, bounds.width);
          turn.setFromAxisAngle(up, (-(one.yaw ?? 0) * Math.PI) / 180);
          const spot = at.clone().multiply(scale).applyQuaternion(turn);
          spot.add(new THREE.Vector3((one.x ?? 0) - this.origin.x, one.y ?? 0, (one.z ?? 0) - this.origin.z));
          mesh.setMatrixAt(index, matrix.compose(spot, turn, scale));
        });
        mesh.frustumCulled = false;
        mesh.receiveShadow = true;
        mesh.userData.shared = true;
        this.meshes.push(mesh);
        this.group.add(mesh);
      }
    }
    for (const one of things.filter((thing) => thing.name).slice(0, MOST_LABELS)) {
      const label = nameLabel(one.name ?? "", "thing");
      label.position.set((one.x ?? 0) - this.origin.x, (one.y ?? 0) + boundsOf(one.kind, one.size ?? 1).height + 0.25, (one.z ?? 0) - this.origin.z);
      this.labels.push(label);
      this.group.add(label);
    }
  }

  private stand(people: PlayerSpot[]) {
    const wanted = new Set(people.map((one) => one.name));
    for (const [name, had] of this.bodies) {
      if (wanted.has(name) && had.dress === this.dressOf(name)) continue;
      this.group.remove(had.root);
      dispose(had.root);
      this.bodies.delete(name);
    }
    for (const one of people) {
      let had = this.bodies.get(one.name);
      if (!had) {
        const dress = this.dressOf(one.name);
        const root = makePerson(one.name, 1, dress ?? undefined);
        fade(root);
        had = { root, dress };
        this.bodies.set(one.name, had);
        this.group.add(root);
      }
      had.root.position.set((one.x ?? 0) - this.origin.x, one.y ?? 0, (one.z ?? 0) - this.origin.z);
    }
  }

  dispose() {
    this.clear();
    for (const had of this.bodies.values()) dispose(had.root);
    this.bodies.clear();
    this.box.dispose();
    this.plain.dispose();
  }
}
