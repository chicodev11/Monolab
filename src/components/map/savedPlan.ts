import type { SavedThing, WatchState } from "../../lib/bindings";

const REACH = 48;

type Spot = { x: number | null; y: number | null; z: number | null };

export function withoutLive<T extends Spot & { uuid: string }>(saved: T[], state: Pick<WatchState, "players" | "things"> | null, world: string): T[] {
  if (!state) return saved;
  const live = new Set<string>();
  for (const one of state.things) if (one.uuid) live.add(one.uuid);
  for (const one of state.players) if (one.uuid) live.add(one.uuid);
  const near = state.players.filter((one) => one.world === world);
  return saved.filter(
    (one) =>
      !live.has(one.uuid) &&
      !near.some(
        (player) =>
          Math.abs((player.x ?? 0) - (one.x ?? 0)) <= REACH && Math.abs((player.z ?? 0) - (one.z ?? 0)) <= REACH && Math.abs((player.y ?? 0) - (one.y ?? 0)) <= REACH / 2,
      ),
  );
}

export function byKind(things: SavedThing[]) {
  const groups = new Map<string, SavedThing[]>();
  for (const one of things) {
    const key = one.item ? "item" : one.kind;
    const group = groups.get(key);
    if (group) group.push(one);
    else groups.set(key, [one]);
  }
  return groups;
}

export function signOf(things: { uuid: string }[], cut: number | null) {
  return `${cut ?? ""}|${things.map((one) => one.uuid).join(",")}`;
}
