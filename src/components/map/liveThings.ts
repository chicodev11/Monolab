import * as THREE from "three";
import type { WatchChat, WatchState, WatchThing } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { dispose } from "./BlockView3D";
import { FALL_MS, redden, tiltAt } from "./deathFall";
import { gripOf, PX, type Limbs } from "./playerModel";
import type { MobBook } from "./mobBook";
import type { ArmorBook } from "./armorBook";
import { asleep } from "./lying";
import { Track, type Playback, type Pose } from "./motion";
import { nameLabel } from "./nameLabel";
import { boundsOf, figureOf, isOwn, mobOf } from "./mobModels";

const BUBBLE_MS = 6000;
const DROPS = 700;
const MOST_THINGS = 200;
const THING_MS = 100;
const BOB_REACH = 24;
const SHADOW_REACH = 64;
const RAIN_BOX = 48;
const RAIN_HIGH = 30;
const GROUP_COLORS: Record<string, number> = { h: 0x9c4f4a, p: 0x7d9a5c, i: 0xa08a64, o: 0x8a8a8a };

type Spot = Pose;
type Thing = { root: THREE.Object3D; track: Track; key: string; item: boolean; kind: string; size: number; pose: string | null; bed: number | null; dressed: boolean; stride: number; amount: number; last: THREE.Vector3; tick: number; resting: boolean; shaded: boolean; fell: number | null; wear: string | null; hand: string | null };
type Suit = { wear: string; limbs: Limbs; meshes: THREE.Mesh[] };
type Held = { item: string; mesh: THREE.Mesh };
type Bubble = { sprite: THREE.Sprite; until: number };
type Body = { body: THREE.Object3D };

export function freeSprite(sprite: THREE.Sprite) {
  sprite.removeFromParent();
  sprite.material.map?.dispose();
  sprite.material.dispose();
}

function spotOf(one: WatchThing): Spot {
  return { x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0, pitch: 0 };
}

function bubbleOf(text: string) {
  const font = "500 26px sans-serif";
  const canvas = document.createElement("canvas");
  const paint = canvas.getContext("2d");
  const lines: string[] = [];
  if (paint) {
    paint.font = font;
    let line = "";
    for (const word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (paint.measureText(next).width > 420 && line) {
        lines.push(line);
        line = word;
      } else line = next;
      if (lines.length >= 3) break;
    }
    if (line && lines.length < 3) lines.push(line);
  }
  const width = Math.ceil(Math.max(...lines.map((one) => paint?.measureText(one).width ?? 80), 40) + 28);
  const height = lines.length * 34 + 16;
  canvas.width = width;
  canvas.height = height;
  if (paint) {
    paint.font = font;
    paint.fillStyle = "rgba(255,255,255,0.92)";
    paint.beginPath();
    paint.roundRect(0, 0, width, height, 10);
    paint.fill();
    paint.fillStyle = "#111111";
    paint.textBaseline = "middle";
    lines.forEach((one, at) => paint.fillText(one, 14, 8 + 17 + at * 34));
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, sizeAttenuation: false }));
  sprite.scale.set((width / 40) * 0.032, (height / 40) * 0.032, 1);
  sprite.center.set(0.5, -44 / height);
  sprite.renderOrder = 3;
  return sprite;
}

export class LiveThings {
  readonly group = new THREE.Group();
  storm = false;
  private things = new Map<number, Thing>();
  private held = new Map<string, Held>();
  private suits = new Map<string, Suit>();
  private walkers: Map<string, Body> = new Map();
  private next = new THREE.Vector3();
  private bubbles = new Map<string, Bubble>();
  private icons = new Map<string, THREE.Texture | null>();
  private asked = new Set<string>();
  private early = new Set<string>();
  private chatSeq = -1;
  private rain: THREE.LineSegments | null = null;
  private rainAt = 0;
  private boxes = new Map<string, THREE.BoxGeometry>();
  private plane = new THREE.PlaneGeometry(1, 1);
  private loader = new THREE.TextureLoader();

  constructor(
    private origin: { x: number; z: number },
    private server: string,
    private version: () => string,
    private redraw: () => void,
    private still: () => boolean,
    private book: MobBook,
    private playback: Playback,
    private armor: ArmorBook,
  ) {}

  private icon(id: string) {
    if (this.icons.has(id)) return this.icons.get(id) ?? null;
    const version = this.version();
    if (!version) {
      this.early.add(id);
      return null;
    }
    if (this.asked.has(id)) return null;
    this.asked.add(id);
    void commands
      .serverItemIcons(this.server, [id])
      .then((found) => {
        const url = found.icons[id];
        if (!url && found.waiting) {
          this.asked.delete(id);
          this.early.add(id);
          return;
        }
        if (!url) {
          this.icons.set(id, null);
          return;
        }
        this.loader.load(url, (texture) => {
          texture.magFilter = THREE.NearestFilter;
          texture.minFilter = THREE.NearestFilter;
          texture.colorSpace = THREE.SRGBColorSpace;
          this.icons.set(id, texture);
          this.refresh(id);
          this.redraw();
        });
      })
      .catch(() => this.icons.set(id, null));
    return null;
  }

  askEarly() {
    if (!this.version()) return;
    for (const id of this.early) this.icon(id);
    this.early.clear();
  }

  dressAll(kinds: string[]) {
    for (const thing of this.things.values()) if (!thing.dressed && kinds.includes(thing.kind)) this.dress(thing);
  }

  undress() {
    for (const thing of this.things.values()) {
      thing.dressed = false;
      this.dress(thing);
    }
  }

  dressArmor() {
    for (const thing of this.things.values()) if (thing.wear && thing.dressed) this.dress(thing);
    for (const [name, suit] of [...this.suits]) this.suit(name, suit.limbs, suit.wear);
  }

  private suit(name: string, limbs: Limbs | undefined, wear: string | null) {
    const had = this.suits.get(name);
    if (had) {
      const body = this.walkers.get(name)?.body;
      const red = !!body?.userData.reddened;
      if (body && red) redden(body, false);
      for (const mesh of had.meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      this.suits.delete(name);
      if (body && red) redden(body, true);
    }
    if (limbs && wear) this.suits.set(name, { wear, limbs, meshes: this.armor.dress(limbs, wear) });
  }

  private grip(figure: THREE.Group, thing: Thing) {
    if (!thing.hand || !mobOf(thing.kind) || !/^minecraft:(zombie|husk|drowned|.*skeleton|stray|bogged|parched|zombie_villager|.*piglin.*|armor_stand)$/.test(thing.kind)) return;
    const texture = this.icon(thing.hand);
    if (!texture) return;
    const material = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.1, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(this.plane, material);
    gripOf(thing.hand).decompose(mesh.position, mesh.quaternion, mesh.scale);
    mesh.position.divideScalar(PX * 16);
    mesh.scale.divideScalar(PX * 16);
    mesh.userData.shared = true;
    mesh.userData.grip = true;
    const swings = (figure.userData.swings ?? []) as { mesh: THREE.Mesh; way: number }[];
    const arm = swings.find((one) => one.way < 0 && one.mesh.position.x < -0.2 && one.mesh.position.y > 1);
    if (arm) {
      arm.mesh.add(mesh);
      return;
    }
    const shoulder = new THREE.Group();
    shoulder.position.set(-5 / 16, 22 / 16, 0);
    if (mobOf(thing.kind)?.reach) shoulder.rotation.x = -Math.PI / 2;
    shoulder.add(mesh);
    figure.add(shoulder);
  }

  private dress(thing: Thing) {
    const layers = thing.item ? null : this.book.layers(thing.kind, false);
    if (!layers) return;
    redden(thing.root, false);
    for (const one of [...thing.root.children]) {
      if (one instanceof THREE.Sprite) continue;
      thing.root.remove(one);
      this.free(one);
    }
    const figure = figureOf([...layers, ...this.armor.layers(thing.wear, thing.kind)], true);
    this.grip(figure, thing);
    figure.scale.setScalar(isOwn(thing.kind) ? 1 : thing.size);
    figure.userData.figure = true;
    thing.root.add(figure);
    thing.dressed = true;
    redden(thing.root, thing.fell !== null);
    this.wake(thing);
    this.shade(thing, thing.shaded);
  }

  private refresh(id: string) {
    const texture = this.icons.get(id);
    if (!texture) return;
    for (const thing of this.things.values()) {
      if (thing.key !== id) continue;
      const sprite = thing.root.children.find((one) => one instanceof THREE.Sprite && one.userData.icon) as THREE.Sprite | undefined;
      if (sprite) {
        sprite.material.map = texture;
        sprite.material.color.set(0xffffff);
        sprite.material.needsUpdate = true;
      }
    }
    for (const thing of this.things.values()) if (thing.hand === id && thing.dressed) this.dress(thing);
    for (const held of this.held.values()) {
      if (held.item !== id) continue;
      const material = held.mesh.material as THREE.MeshLambertMaterial;
      material.map = texture;
      material.visible = true;
      material.needsUpdate = true;
    }
  }

  private box(width: number, height: number) {
    const key = `${width.toFixed(2)}x${height.toFixed(2)}`;
    let found = this.boxes.get(key);
    if (!found) {
      found = new THREE.BoxGeometry(width, height, width);
      found.translate(0, height / 2, 0);
      this.boxes.set(key, found);
    }
    return found;
  }

  private make(one: WatchThing, at: number): Thing {
    const root = new THREE.Group();
    const item = one.group === "i" && !!one.item;
    if (item) {
      const texture = this.icon(one.item ?? "");
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture ?? undefined, color: texture ? 0xffffff : 0xa08a64, alphaTest: 0.1 }));
      sprite.scale.set(0.45, 0.45, 1);
      sprite.center.set(0.5, 0);
      sprite.position.y = 0.15;
      sprite.userData.icon = true;
      root.add(sprite);
    } else {
      const width = Math.min(Math.max(one.width || 0.6, 0.2), 6);
      const height = Math.min(Math.max(one.height || 0.6, 0.2), 12);
      const mesh = new THREE.Mesh(this.box(width, height), new THREE.MeshLambertMaterial({ color: GROUP_COLORS[one.group] ?? GROUP_COLORS.o }));
      mesh.userData.sharedGeometry = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const face = new THREE.Mesh(this.box(width * 0.3, Math.min(height, 2) * 0.1), new THREE.MeshLambertMaterial({ color: 0x1a1a1a }));
      face.userData.sharedGeometry = true;
      face.position.set(0, height * 0.82, width / 2);
      root.add(mesh, face);
      if (one.name) {
        const label = nameLabel(one.name);
        label.position.y = height + 0.25;
        root.add(label);
      }
    }
    const spot = spotOf(one);
    const now = performance.now();
    const thing: Thing = { root, track: new Track({ ...spot, at }), key: one.item ?? one.kind, item, kind: one.kind, pose: one.pose, bed: one.bed, size: one.pose === "sleep" ? 1 : THREE.MathUtils.clamp((one.height || boundsOf(one.kind, 1).height) / boundsOf(one.kind, 1).height, 0.2, 16), dressed: false, stride: 0, amount: 0, last: new THREE.Vector3(spot.x, spot.y, spot.z), tick: now, resting: false, shaded: true, fell: null, wear: one.wear, hand: one.hand };
    this.dress(thing);
    return thing;
  }

  private free(root: THREE.Object3D) {
    redden(root, false);
    root.traverse((one) => {
      if (one instanceof THREE.Mesh && one.userData.sharedGeometry) {
        (one.material as THREE.Material).dispose();
        one.userData.shared = true;
      }
      if (one instanceof THREE.Mesh && one.userData.grip) (one.material as THREE.Material).dispose();
      if (one instanceof THREE.Sprite && one.userData.icon) {
        one.material.map = null;
      }
    });
    dispose(root);
  }

  update(state: WatchState | null, world: string, walkers: Map<string, Body>, showing: boolean, sees: (at: THREE.Vector3) => boolean = () => true) {
    const now = performance.now();
    const heardAt = state?.at ?? now;
    let dirty = false;
    const here = showing && state ? state.things.filter((one) => one.world === world).slice(0, MOST_THINGS) : [];
    const seen = new Set<number>();
    for (const one of here) {
      const id = one.id ?? 0;
      seen.add(id);
      const thing = this.things.get(id);
      if (!thing) {
        const made = this.make(one, heardAt);
        this.place(made, heardAt, now);
        this.group.add(made.root);
        this.things.set(id, made);
        dirty = true;
        continue;
      }
      if (one.dead && !thing.item && thing.fell === null) {
        thing.fell = now;
        redden(thing.root, true);
        this.wake(thing);
        dirty = true;
      }
      if (thing.pose !== one.pose || thing.bed !== one.bed) {
        thing.pose = one.pose;
        thing.bed = one.bed;
        this.wake(thing);
        dirty = true;
      }
      if (thing.wear !== one.wear || thing.hand !== one.hand) {
        thing.wear = one.wear;
        thing.hand = one.hand;
        if (thing.dressed) this.dress(thing);
        dirty = true;
      }
      const next = spotOf(one);
      const was = thing.track.last;
      if (next.x === was.x && next.y === was.y && next.z === was.z && next.yaw === was.yaw) continue;
      if (sees(thing.root.position) || sees(this.next.set(next.x - this.origin.x, next.y, next.z - this.origin.z))) dirty = true;
      this.wake(thing);
      thing.track.push({ ...next, at: heardAt });
    }
    for (const [id, thing] of this.things) {
      if (seen.has(id)) continue;
      if (showing && state && thing.fell !== null && now - thing.fell < FALL_MS) {
        dirty = true;
        continue;
      }
      this.group.remove(thing.root);
      this.free(thing.root);
      this.things.delete(id);
      dirty = true;
    }
    const players = state?.players.filter((one) => one.world === world) ?? [];
    this.walkers = walkers;
    for (const one of players) {
      const limbs = walkers.get(one.name)?.body.userData.limbs as Limbs | undefined;
      const suit = this.suits.get(one.name);
      if (suit ? suit.limbs !== limbs || suit.wear !== one.wear : one.wear && limbs) {
        this.suit(one.name, limbs, one.wear);
        dirty = true;
      }
    }
    for (const name of [...this.suits.keys()]) if (!players.some((one) => one.name === name)) this.suit(name, undefined, null);
    for (const one of players) {
      const walker = walkers.get(one.name);
      const arm = (walker?.body.userData.limbs as Record<string, THREE.Object3D> | undefined)?.rightArm;
      const had = this.held.get(one.name);
      if (!one.hand || !arm) {
        if (had) {
          had.mesh.removeFromParent();
          (had.mesh.material as THREE.Material).dispose();
          this.held.delete(one.name);
          dirty = true;
        }
        continue;
      }
      if (had && had.item === one.hand) {
        if (had.mesh.parent !== arm) {
          arm.add(had.mesh);
          dirty = true;
        }
        continue;
      }
      if (had) {
        had.mesh.removeFromParent();
        (had.mesh.material as THREE.Material).dispose();
      }
      const texture = this.icon(one.hand);
      const mesh = new THREE.Mesh(this.plane, new THREE.MeshLambertMaterial({ map: texture ?? undefined, transparent: false, alphaTest: 0.1, side: THREE.DoubleSide, visible: !!texture }));
      gripOf(one.hand).decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.userData.shared = true;
      arm.add(mesh);
      this.held.set(one.name, { item: one.hand, mesh });
      dirty = true;
    }
    for (const [name, had] of this.held) {
      if (players.some((one) => one.name === name)) continue;
      had.mesh.removeFromParent();
      (had.mesh.material as THREE.Material).dispose();
      this.held.delete(name);
    }
    if (state) {
      const fresh: WatchChat[] = state.chats.filter((one) => (one.seq ?? 0) > this.chatSeq);
      if (this.chatSeq >= 0) for (const one of fresh) this.say(one.player, one.text, walkers, now);
      this.chatSeq = Math.max(this.chatSeq, ...state.chats.map((one) => one.seq ?? 0), 0);
      if (fresh.length) dirty = true;
      const storm = state.storms.includes(world);
      if (storm !== this.storm) {
        this.storm = storm;
        dirty = true;
      }
    }
    for (const [name, bubble] of this.bubbles) {
      const body = walkers.get(name)?.body;
      if (body && bubble.sprite.parent !== body) body.add(bubble.sprite);
    }
    return dirty;
  }

  private say(name: string, text: string, walkers: Map<string, Body>, now: number) {
    const body = walkers.get(name)?.body;
    if (!body || !text.trim()) return;
    const was = this.bubbles.get(name);
    if (was) freeSprite(was.sprite);
    const sprite = bubbleOf(text);
    sprite.userData.shared = true;
    sprite.position.y = 2.1;
    body.add(sprite);
    this.bubbles.set(name, { sprite, until: now + BUBBLE_MS });
  }

  private wake(thing: Thing) {
    if (!thing.resting) return;
    thing.resting = false;
    thing.tick = performance.now();
    thing.root.traverse((one) => (one.matrixAutoUpdate = true));
  }

  private rest(thing: Thing) {
    thing.resting = true;
    thing.root.traverse((one) => {
      one.updateMatrix();
      one.matrixAutoUpdate = false;
    });
    thing.root.matrixWorldNeedsUpdate = true;
  }

  private shade(thing: Thing, on: boolean) {
    thing.shaded = on;
    thing.root.traverse((one) => {
      if (!(one instanceof THREE.Mesh)) return;
      one.userData.casts ??= one.castShadow;
      one.castShadow = on && !!one.userData.casts;
    });
  }

  private place(thing: Thing, playAt: number, now: number, bobbing = false): boolean {
    const at = thing.track.at(playAt);
    const bob = bobbing ? Math.sin(now / 400 + thing.track.last.x) * 0.06 : 0;
    thing.root.position.set(at.x - this.origin.x, at.y + bob, at.z - this.origin.z);
    if (thing.pose === "sleep") {
      const { turn, shift } = asleep(thing.bed ?? at.yaw);
      thing.root.quaternion.copy(turn);
      thing.root.position.add(shift);
    } else if (!thing.item) thing.root.rotation.set(0, (-at.yaw * Math.PI) / 180, 0);
    if (thing.fell !== null) thing.root.rotation.z = this.still() ? 0 : tiltAt(now - thing.fell);
    if (!thing.dressed) return false;
    const step = Math.max(1, now - thing.tick);
    thing.tick = now;
    const travelled = Math.hypot(at.x - thing.last.x, at.z - thing.last.z);
    thing.last.set(at.x, at.y, at.z);
    const want = this.still() ? 0 : Math.min(1, travelled / (step / 1000) / 3);
    thing.amount += (want - thing.amount) * Math.min(1, step / 90);
    thing.stride += travelled * 2.6;
    const figure = thing.root.children.find((one) => one.userData.figure);
    const swing = Math.sin(thing.stride) * 0.9 * thing.amount;
    for (const { mesh, way } of (figure?.userData.swings ?? []) as { mesh: THREE.Mesh; way: number }[]) mesh.rotation.x = swing * way;
    return thing.amount > 0.01;
  }

  step(target: THREE.Vector3, cut: number | null, eye: THREE.Vector3, sees: (at: THREE.Vector3) => boolean = () => true) {
    const now = performance.now();
    const playAt = this.playback.time(now) - Math.max(0, THING_MS - this.playback.period);
    let moving = false;
    for (const thing of this.things.values()) {
      const falling = thing.fell !== null && now - thing.fell < FALL_MS;
      thing.root.visible = (thing.fell === null || falling) && (cut === null || thing.root.position.y < cut);
      const away = thing.root.position.distanceTo(eye);
      if (away < SHADOW_REACH !== thing.shaded) this.shade(thing, away < SHADOW_REACH);
      const bobbing = thing.item && away < BOB_REACH && !this.still();
      if (bobbing) this.wake(thing);
      else if (thing.resting) continue;
      const swinging = this.place(thing, playAt, now, bobbing);
      if (!swinging && !bobbing && !falling && playAt >= thing.track.last.at) this.rest(thing);
      else if (thing.root.visible && sees(thing.root.position)) moving = true;
    }
    for (const [name, bubble] of this.bubbles) {
      if (now < bubble.until) {
        moving = true;
        continue;
      }
      freeSprite(bubble.sprite);
      this.bubbles.delete(name);
    }
    if (this.storm && cut === null && !this.still()) {
      this.fall(target, now);
      moving = true;
    } else if (this.rain) {
      this.group.remove(this.rain);
      dispose(this.rain);
      this.rain = null;
    }
    return moving;
  }

  private fall(target: THREE.Vector3, now: number) {
    if (!this.rain) {
      const points = new Float32Array(DROPS * 6);
      for (let at = 0; at < DROPS; at++) {
        const x = (Math.random() - 0.5) * RAIN_BOX;
        const y = Math.random() * RAIN_HIGH;
        const z = (Math.random() - 0.5) * RAIN_BOX;
        points.set([x, y, z, x, y + 0.7, z], at * 6);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
      this.rain = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xa6b8d6, transparent: true, opacity: 0.45 }));
      this.rain.frustumCulled = false;
      this.group.add(this.rain);
      this.rainAt = now;
    }
    const step = Math.min(0.1, (now - this.rainAt) / 1000);
    this.rainAt = now;
    const spots = this.rain.geometry.getAttribute("position") as THREE.BufferAttribute;
    const list = spots.array as Float32Array;
    for (let at = 0; at < DROPS; at++) {
      const base = at * 6;
      let y = list[base + 1] - step * 22;
      if (y < -RAIN_HIGH / 3) y += RAIN_HIGH;
      list[base + 1] = y;
      list[base + 4] = y + 0.7;
    }
    spots.needsUpdate = true;
    this.rain.position.set(target.x, target.y - RAIN_HIGH / 3, target.z);
  }

  dispose() {
    for (const thing of this.things.values()) this.free(thing.root);
    for (const name of [...this.suits.keys()]) this.suit(name, undefined, null);
    for (const had of this.held.values()) {
      had.mesh.removeFromParent();
      (had.mesh.material as THREE.Material).dispose();
    }
    for (const bubble of this.bubbles.values()) freeSprite(bubble.sprite);
    if (this.rain) dispose(this.rain);
    for (const geometry of this.boxes.values()) geometry.dispose();
    this.plane.dispose();
    for (const texture of this.icons.values()) texture?.dispose();
    this.things.clear();
    this.held.clear();
    this.bubbles.clear();
  }
}
