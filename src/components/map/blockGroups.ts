import type { BlockChange } from "../../lib/bindings";
import { blockName, filled } from "./rollback";

const PAUSE_MS = 60_000;
const NEAR = 24;
const OPEN_AT_ONCE = 64;

export type BlockGroup = {
  key: string;
  changes: BlockChange[];
  kinds: { name: string; count: number }[];
  from: number;
  to: number;
  box: [number, number, number, number, number, number];
};

type Growing = { changes: BlockChange[]; counts: Map<string, number>; from: number; to: number; box: BlockGroup["box"] };

const nearBox = (one: BlockChange, [x0, y0, z0, x1, y1, z1]: BlockGroup["box"]) =>
  one.x >= x0 - NEAR && one.x <= x1 + NEAR && one.y >= y0 - NEAR && one.y <= y1 + NEAR && one.z >= z0 - NEAR && one.z <= z1 + NEAR;

export function groupChanges(changes: readonly BlockChange[]): BlockGroup[] {
  const all: Growing[] = [];
  const open = new Map<string, Growing[]>();
  for (const one of changes) {
    const who = [one.player, one.world, one.action, filled(one)].join("|");
    const mine = (open.get(who) ?? []).filter((group) => group.from - one.at <= PAUSE_MS);
    let group = mine.find((other) => nearBox(one, other.box));
    if (!group) {
      group = { changes: [], counts: new Map(), from: one.at, to: one.at, box: [one.x, one.y, one.z, one.x, one.y, one.z] };
      all.push(group);
      mine.unshift(group);
    }
    open.set(who, mine.slice(0, OPEN_AT_ONCE));
    const name = blockName(filled(one) ? one.to : one.from);
    group.changes.push(one);
    group.counts.set(name, (group.counts.get(name) ?? 0) + 1);
    group.from = Math.min(group.from, one.at);
    group.to = Math.max(group.to, one.at);
    const [x0, y0, z0, x1, y1, z1] = group.box;
    group.box = [Math.min(x0, one.x), Math.min(y0, one.y), Math.min(z0, one.z), Math.max(x1, one.x), Math.max(y1, one.y), Math.max(z1, one.z)];
  }
  const seen = new Map<string, number>();
  return all.map(({ counts, ...group }) => {
    const oldest = group.changes[group.changes.length - 1];
    const base = [oldest.player, oldest.at, oldest.x, oldest.y, oldest.z, oldest.action, filled(oldest)].join("|");
    const turn = seen.get(base) ?? 0;
    seen.set(base, turn + 1);
    return {
      ...group,
      key: `${base}|${turn}`,
      kinds: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    };
  });
}
