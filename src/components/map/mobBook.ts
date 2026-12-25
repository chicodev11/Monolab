import type { ModMob } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { layerOf, learnMob, mobOf, pictureOf, type Figure } from "./mobModels";

const OVER = "#over";

export class MobBook {
  private pictures = new Map<string, HTMLImageElement>();
  private asked = new Set<string>();
  private queue: string[] = [];
  private figures = new Map<string, Figure[]>();
  private timer = 0;
  private closed = false;

  constructor(
    private serverId: string,
    private ready: (kinds: string[]) => void,
  ) {}

  private ask(kind: string) {
    if (this.asked.has(kind) || this.closed) return;
    this.asked.add(kind);
    this.queue.push(kind);
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      const kinds = this.queue.splice(0);
      const own = kinds.filter((one) => one.startsWith("minecraft:"));
      const modded = kinds.filter((one) => !one.startsWith("minecraft:"));
      if (own.length) this.take(own, commands.mobSkins(this.serverId, own).then((found) => Promise.all(Object.entries(found).map(async ([key, url]) => url && this.pictures.set(key, await pictureOf(url))))));
      if (modded.length) this.take(modded, commands.modMobs(this.serverId, modded).then((found) => Promise.all(Object.entries(found).map(([key, one]) => one && this.learn(key, one)))));
    }, 0);
  }

  private async learn(kind: string, found: ModMob) {
    try {
      const picture = await pictureOf(found.skin);
      if (learnMob(kind, found, { width: picture.naturalWidth, height: picture.naturalHeight })) this.pictures.set(kind, picture);
    } catch {
      return;
    }
  }

  private take(kinds: string[], work: Promise<unknown>) {
    void work
      .then(() => {
        const got = kinds.filter((one) => this.pictures.has(one));
        if (!this.closed && got.length) this.ready(got);
      })
      .catch(() => {});
  }

  layers(kind: string, saved: boolean): Figure[] | null {
    const key = `${kind}|${saved}`;
    const made = this.figures.get(key);
    if (made) return made;
    const picture = this.pictures.get(kind);
    if (!picture) {
      if (mobOf(kind) || !kind.startsWith("minecraft:")) this.ask(kind);
      return null;
    }
    const look = mobOf(kind);
    if (!look) return null;
    const layers = [layerOf(look.shape, picture, look, false, saved)];
    const over = look.over && this.pictures.get(`${kind}${OVER}`);
    if (look.over && over) layers.push(layerOf(look.over, over, look, look.clear ?? false, saved));
    this.figures.set(key, layers);
    return layers;
  }

  forget() {
    this.asked.clear();
    this.pictures.clear();
    this.figures.clear();
  }

  dispose() {
    this.closed = true;
    window.clearTimeout(this.timer);
    for (const layers of this.figures.values()) for (const one of layers) one.dispose();
    this.figures.clear();
    this.pictures.clear();
  }
}
