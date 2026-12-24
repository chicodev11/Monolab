export type RecentBlock = {
  x: number;
  y: number;
  z: number;
  to: string;
  place: boolean;
  at: number;
};

const KEEP_MS = 15 * 60_000;
const MOST = 20_000;

export class RecentBlocks {
  private blocks = new Map<string, RecentBlock>();

  note(one: Omit<RecentBlock, "at">, now: number) {
    const key = `${one.x},${one.y},${one.z}`;
    this.blocks.delete(key);
    this.blocks.set(key, {
      x: one.x,
      y: one.y,
      z: one.z,
      to: one.to,
      place: one.place,
      at: now,
    });
    for (const [old, was] of this.blocks) {
      if (this.blocks.size <= MOST && now - was.at <= KEEP_MS) break;
      this.blocks.delete(old);
    }
  }

  within(
    box: {
      x: number;
      y: number;
      z: number;
      width: number;
      height: number;
      depth: number;
    },
    now: number,
  ) {
    return [...this.blocks.values()].filter(
      ({ x, y, z, at }) =>
        now - at <= KEEP_MS &&
        x >= box.x &&
        y >= box.y &&
        z >= box.z &&
        x < box.x + box.width &&
        y < box.y + box.height &&
        z < box.z + box.depth,
    );
  }
}
