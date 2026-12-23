import { commands } from "../../lib/ipc";
import { layerOf, mobOf, pictureOf, type Figure } from "./mobModels";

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
      void commands
        .mobSkins(this.serverId, kinds)
        .then((found) => Promise.all(Object.entries(found).map(async ([key, url]) => url && this.pictures.set(key, await pictureOf(url)))))
        .then(() => {
          const got = kinds.filter((one) => this.pictures.has(one));
          if (!this.closed && got.length) this.ready(got);
        })
        .catch(() => {});
    }, 0);
  }

  layers(kind: string, saved: boolean): Figure[] | null {
    const key = `${kind}|${saved}`;
    const made = this.figures.get(key);
    if (made) return made;
    const look = mobOf(kind);
    if (!look) return null;
    const picture = this.pictures.get(kind);
    if (!picture) {
      this.ask(kind);
      return null;
    }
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
