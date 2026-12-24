import * as THREE from "three";
import type { BlockBox } from "../../lib/bindings";
import { BELOW, nearTiles, sliceRange, slicesFor, slicesTouched } from "./deepSlices";
import type { DeepDone, DeepJob } from "./deepWorker";
import { decodeCells, type Built, type Cut, type TileInput } from "./tileBuild";
import { disposeTile, groupOf, type Bank } from "./tileMesh";

const AT_ONCE = 2;
const WORKERS = 3;
const CAP_DROP = 0.002;
const FLOOR = 0x17171b;

type DeepTile = {
  key: string;
  tx: number;
  tz: number;
  worker: number;
  gone: boolean;
  failed: boolean;
  box: BlockBox | null;
  cells: Uint16Array | null;
  ground: number;
  group: THREE.Group;
  slices: Map<number, THREE.Group | null>;
  asked: Set<number>;
  cap: THREE.Group | null;
  capAt: number | null;
  next: { at: number; group: THREE.Group | null } | null;
  capAsked: number | null;
};

export type DeepSource = {
  tile: number;
  origin: { x: number; z: number };
  bank: Bank;
  read: (tx: number, tz: number) => Promise<BlockBox>;
  dress: (box: BlockBox) => Promise<TileInput>;
  changed: () => void;
  ground: (key: string) => number | null;
};

export class DeepView {
  readonly group = new THREE.Group();
  shown: number | null = null;
  private want: number | null = null;
  private target: number | null = null;
  private tiles = new Map<string, DeepTile>();
  private workers: Worker[] = [];
  private jobs = new Map<number, (built: Built | null) => void>();
  private job = 0;
  private busy = 0;
  private closed = false;
  private holding = false;
  private warm = false;
  private at = { x: 0, z: 0 };
  private floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: FLOOR }));
  constructor(private source: DeepSource) {
    this.floor.visible = false;
    this.group.visible = false;
    this.group.add(this.floor);
  }

  get waiting() {
    return this.want !== null && this.shown === null && ![...this.tiles.values()].every((tile) => tile.failed);
  }

  has(key: string) {
    const tile = this.tiles.get(key);
    return this.shown !== null && !!tile?.box && tile.capAt === this.shown;
  }

  prepare(on: boolean) {
    if (on === this.warm) return;
    this.warm = on;
    if (on) this.pump();
    else if (this.want === null) for (const tile of [...this.tiles.values()]) this.drop(tile);
  }

  hold(on: boolean) {
    if (on === this.holding) return;
    this.holding = on;
    if (on) this.again();
    else for (const tile of this.tiles.values()) tile.cells = null;
  }

  name(key: string, x: number, y: number, z: number): string | null {
    const tile = this.tiles.get(key);
    const box = tile?.box;
    if (!box || !tile.cells) return null;
    const [lx, ly, lz] = [x - box.x, y - box.y, z - box.z];
    if (lx < 0 || ly < 0 || lz < 0 || lx >= box.width || ly >= box.height || lz >= box.depth) return null;
    return box.names[tile.cells[(ly * box.depth + lz) * box.width + lx]] ?? null;
  }

  set(cut: number | null) {
    this.want = cut;
    if (cut === null) {
      this.target = null;
      this.shown = null;
      this.group.visible = false;
      this.floor.visible = false;
      this.source.bank.cut(null);
      if (!this.warm) for (const tile of [...this.tiles.values()]) this.drop(tile);
      this.source.changed();
      return;
    }
    this.pump();
    this.begin();
  }

  move(x: number, z: number) {
    this.at = { x, z };
    if (this.want !== null || this.warm) this.pump();
  }

  private wanted() {
    return nearTiles(this.at.x, this.at.z, this.source.tile);
  }

  private pump() {
    const wanted = this.wanted();
    const keys = new Set(wanted.map((one) => one.key));
    for (const tile of [...this.tiles.values()]) if (!keys.has(tile.key)) this.drop(tile);
    for (const one of wanted) {
      if (this.busy >= AT_ONCE) break;
      if (!this.tiles.has(one.key)) this.load(one.key, one.tx, one.tz);
    }
    this.commit();
  }

  private load(key: string, tx: number, tz: number) {
    const tile: DeepTile = { key, tx, tz, worker: this.tiles.size % WORKERS, gone: false, failed: false, box: null, cells: null, ground: Infinity, group: new THREE.Group(), slices: new Map(), asked: new Set(), cap: null, capAt: null, next: null, capAsked: null };
    this.tiles.set(key, tile);
    this.busy++;
    void this.source
      .read(tx, tz)
      .then(async (box) => {
        if (tile.gone || this.closed) return;
        const input = await this.source.dress(box);
        if (tile.gone || this.closed) return;
        this.tell(tile, { kind: "open", key, input, text: box.cells, lightText: box.light });
        if (this.holding) tile.cells = decodeCells(box.cells);
        box.cells = "";
        box.light = "";
        tile.box = box;
        tile.ground = this.source.ground(tile.key) ?? Infinity;
        tile.group.position.set(box.x - this.source.origin.x, box.y, box.z - this.source.origin.z);
        this.group.add(tile.group);
        this.ask(tile, this.target ?? this.shown);
        this.begin();
      })
      .catch(() => {
        tile.failed = true;
      })
      .finally(() => {
        this.busy--;
        if (!this.closed && (this.want !== null || this.warm)) this.pump();
      });
  }

  private tell(tile: DeepTile, message: DeepJob) {
    this.workers[tile.worker] ??= this.hire();
    this.workers[tile.worker].postMessage(message);
  }

  private hire() {
    const worker = new Worker(new URL("./deepWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<DeepDone>) => {
      const done = this.jobs.get(event.data.job);
      this.jobs.delete(event.data.job);
      done?.(event.data.built);
    };
    return worker;
  }

  private build(tile: DeepTile, cut: Cut, done: (group: THREE.Group | null) => void) {
    const job = ++this.job;
    this.jobs.set(job, (built) => {
      if (tile.gone || this.closed) return;
      const group = built && (built.solid || built.plants || built.clear) ? groupOf(built, this.source.bank) : null;
      done(group);
      this.commit();
    });
    this.tell(tile, { kind: "build", key: tile.key, job, cut });
  }

  private begin() {
    if (this.target !== null || this.want === null || this.want === this.shown) return;
    this.target = this.want;
    for (const tile of this.tiles.values()) this.ask(tile, this.target);
    this.commit();
  }

  private ask(tile: DeepTile, cut: number | null) {
    const box = tile.box;
    if (!box || cut === null) return;
    for (const index of slicesFor(cut, box.y, box.height, tile.ground)) if (!tile.slices.has(index) && !tile.asked.has(index)) this.slice(tile, index);
    if (tile.capAt === cut || tile.next?.at === cut || tile.capAsked === cut) return;
    const layer = cut - box.y - 1;
    if (layer < 0 || layer >= box.height) {
      this.offer(tile, cut, null);
      return;
    }
    tile.capAsked = cut;
    this.build(tile, { from: layer, to: layer + 1, cap: true }, (group) => {
      if (tile.capAsked === cut) tile.capAsked = null;
      this.offer(tile, cut, group);
    });
  }

  private offer(tile: DeepTile, at: number, group: THREE.Group | null) {
    if (tile.next?.group) disposeTile(tile.next.group);
    if (group) {
      group.position.y = -CAP_DROP;
      group.traverse((one) => (one.castShadow = false));
    }
    tile.next = { at, group };
  }

  private slice(tile: DeepTile, index: number) {
    const box = tile.box;
    if (!box) return;
    tile.asked.add(index);
    this.build(tile, sliceRange(index, box.height), (group) => {
      tile.asked.delete(index);
      const old = tile.slices.get(index);
      if (old) {
        tile.group.remove(old);
        disposeTile(old);
      }
      if (group) {
        group.traverse((one) => (one.castShadow = false));
        tile.group.add(group);
      }
      tile.slices.set(index, group);
      this.trim(tile);
    });
  }

  private ready(tile: DeepTile, cut: number) {
    const box = tile.box;
    if (!box) return false;
    return (tile.next?.at === cut || tile.capAt === cut) && slicesFor(cut, box.y, box.height, tile.ground).every((index) => tile.slices.has(index));
  }

  private commit() {
    if (this.closed) return;
    const goal = this.target ?? this.shown;
    if (goal === null) return;
    const open = [...this.tiles.values()].filter((tile) => tile.box);
    let moved = false;
    if (this.target !== null) {
      if (!open.length || !open.every((tile) => this.ready(tile, goal))) return;
      this.target = null;
      this.shown = goal;
      moved = true;
    }
    for (const tile of open) {
      if (tile.next?.at !== goal || !this.ready(tile, goal)) continue;
      if (tile.cap) {
        tile.group.remove(tile.cap);
        disposeTile(tile.cap);
      }
      tile.cap = tile.next.group;
      if (tile.cap) tile.group.add(tile.cap);
      tile.capAt = goal;
      tile.next = null;
      moved = true;
    }
    for (const tile of open) this.trim(tile);
    this.group.visible = true;
    this.source.bank.cut(goal);
    this.lay(goal);
    if (moved) this.source.changed();
    this.begin();
  }

  private trim(tile: DeepTile) {
    const box = tile.box;
    if (!box) return;
    const cuts = [this.shown, this.target, this.want].filter((one): one is number => one !== null);
    const keep = new Set(cuts.flatMap((cut) => slicesFor(cut, box.y, box.height, tile.ground)));
    const now = new Set(this.shown === null ? [] : slicesFor(this.shown, box.y, box.height, tile.ground));
    for (const [index, group] of [...tile.slices]) {
      if (group) group.visible = now.has(index) && tile.capAt === this.shown;
      if (keep.has(index)) continue;
      if (group) {
        tile.group.remove(group);
        disposeTile(group);
      }
      tile.slices.delete(index);
    }
  }

  private lay(cut: number) {
    const size = this.source.tile * 3;
    const tx = Math.floor(this.at.x / this.source.tile) - 1;
    const tz = Math.floor(this.at.z / this.source.tile) - 1;
    this.floor.scale.set(size, 1, size);
    const low = Math.min(cut - BELOW, ...[...this.tiles.values()].map((tile) => tile.ground));
    this.floor.position.set(tx * this.source.tile + size / 2 - this.source.origin.x, low - BELOW, tz * this.source.tile + size / 2 - this.source.origin.z);
    this.floor.visible = true;
  }

  again() {
    for (const tile of [...this.tiles.values()]) this.drop(tile);
    if (this.want !== null || this.warm) this.pump();
  }

  async dress() {
    for (const tile of [...this.tiles.values()]) {
      if (!tile.box) continue;
      const input = await this.source.dress(tile.box);
      if (tile.gone || this.closed) return;
      this.redo(tile, input, [...tile.slices.keys()]);
    }
  }

  async put(x: number, y: number, z: number, state: string, place: boolean) {
    for (const tile of [...this.tiles.values()]) {
      const box = tile.box;
      if (!box) continue;
      const [lx, ly, lz] = [x - box.x, y - box.y, z - box.z];
      if (lx < 0 || ly < 0 || lz < 0 || lx >= box.width || ly >= box.height || lz >= box.depth) continue;
      let id = 0;
      let input: TileInput | null = null;
      if (place) {
        id = box.names.indexOf(state);
        if (id < 0) {
          id = box.names.length;
          box.names.push(state);
          box.colors.push(0x8a8a8a);
          input = await this.source.dress(box);
          if (tile.gone || this.closed) return;
        }
      }
      const spot = (ly * box.depth + lz) * box.width + lx;
      if (tile.cells) tile.cells[spot] = id;
      this.tell(tile, { kind: "put", key: tile.key, spot, id });
      this.redo(tile, input, slicesTouched(ly, box.height));
    }
  }

  private redo(tile: DeepTile, input: TileInput | null, slices: number[]) {
    if (input) this.tell(tile, { kind: "dress", key: tile.key, input });
    for (const index of slices) if (tile.slices.has(index)) this.slice(tile, index);
    const cut = this.target ?? this.shown;
    tile.capAsked = null;
    if (tile.next) {
      if (tile.next.group) disposeTile(tile.next.group);
      tile.next = null;
    }
    const box = tile.box;
    if (!box || cut === null || cut - box.y - 1 < 0 || cut - box.y - 1 >= box.height) return;
    const layer = cut - box.y - 1;
    this.build(tile, { from: layer, to: layer + 1, cap: true }, (group) => this.offer(tile, cut, group));
  }

  private drop(tile: DeepTile) {
    tile.gone = true;
    this.tiles.delete(tile.key);
    this.group.remove(tile.group);
    disposeTile(tile.group);
    if (tile.next?.group) disposeTile(tile.next.group);
    if (this.workers[tile.worker]) this.tell(tile, { kind: "close", key: tile.key });
  }

  dispose() {
    this.closed = true;
    for (const tile of this.tiles.values()) disposeTile(tile.group);
    this.tiles.clear();
    for (const worker of this.workers) worker?.terminate();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
  }
}
