import * as THREE from "three";
import { commands } from "../../lib/ipc";
import { wornOf } from "./armor";
import { layerOf, mobOf, pictureOf, type Figure } from "./mobModels";
import { armorOn, type Limbs } from "./playerModel";

export class ArmorBook {
  private pictures = new Map<string, HTMLImageElement>();
  private asked = new Set<string>();
  private queue: string[] = [];
  private figures = new Map<string, Figure>();
  private materials = new Map<string, THREE.Material>();
  private timer = 0;
  private closed = false;

  constructor(
    private serverId: string,
    private ready: () => void,
  ) {}

  private picture(key: string) {
    const found = this.pictures.get(key);
    if (found || this.asked.has(key) || this.closed) return found ?? null;
    this.asked.add(key);
    this.queue.push(key);
    if (!this.timer) this.timer = window.setTimeout(() => void this.ask(), 0);
    return null;
  }

  private async ask() {
    this.timer = 0;
    const keys = this.queue.splice(0);
    try {
      const found = await commands.armorSkins(this.serverId, keys);
      await Promise.all(Object.entries(found).map(async ([key, url]) => url && this.pictures.set(key, await pictureOf(url))));
      if (!this.closed && Object.keys(found).length) this.ready();
    } catch {
      return;
    }
  }

  layers(wear: string | null, kind: string): Figure[] {
    const look = mobOf(kind);
    if (!look) return [];
    return wornOf(wear, kind).flatMap(({ slot, key }) => {
      const name = `${slot}|${key}|${!!look.reach}`;
      const made = this.figures.get(name);
      if (made) return [made];
      const image = this.picture(key);
      if (!image) return [];
      const figure = layerOf(`armor_${slot}`, image, look, false, false);
      this.figures.set(name, figure);
      return [figure];
    });
  }

  dress(limbs: Limbs, wear: string | null): THREE.Mesh[] {
    return wornOf(wear).flatMap(({ slot, key }) => {
      const image = this.picture(key);
      if (!image) return [];
      let material = this.materials.get(key);
      if (!material) {
        const texture = new THREE.Texture(image);
        texture.needsUpdate = true;
        texture.magFilter = THREE.NearestFilter;
        texture.minFilter = THREE.NearestFilter;
        texture.generateMipmaps = false;
        texture.colorSpace = THREE.SRGBColorSpace;
        material = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.1, side: THREE.DoubleSide });
        this.materials.set(key, material);
      }
      return armorOn(limbs, slot, material, image);
    });
  }

  forget() {
    this.asked.clear();
    this.pictures.clear();
    this.drop();
  }

  private drop() {
    for (const one of this.figures.values()) one.dispose();
    for (const one of this.materials.values()) {
      (one as THREE.MeshLambertMaterial).map?.dispose();
      one.dispose();
    }
    this.figures.clear();
    this.materials.clear();
  }

  dispose() {
    this.closed = true;
    window.clearTimeout(this.timer);
    this.pictures.clear();
    this.drop();
  }
}
