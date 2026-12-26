import { useSyncExternalStore } from "react";

export type MapSpot = { server: string; world: string; x: number; y: number; z: number };
export type MapJump = MapSpot & { at: number };

const LINK = /^map:([\w-]{1,80})\/([a-z0-9_.-]+:[a-z0-9_./-]+)\/(-?\d{1,8})\/(-?\d{1,5})\/(-?\d{1,8})$/;
const FRESH_MS = 60_000;

export function spotOfLink(link: string): MapSpot | null {
  const found = LINK.exec(link);
  if (!found) return null;
  return { server: found[1], world: found[2], x: Number(found[3]), y: Number(found[4]), z: Number(found[5]) };
}

let waiting: MapJump | null = null;
const listeners = new Set<() => void>();

function set(next: MapJump | null) {
  waiting = next;
  for (const one of listeners) one();
}

export function jumpToMap(spot: MapSpot) {
  set({ ...spot, at: Date.now() });
}

export function dropMapJump() {
  if (waiting) set(null);
}

export const isFresh = (jump: MapJump) => Date.now() - jump.at < FRESH_MS;

export function useMapJump() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
  );
}
