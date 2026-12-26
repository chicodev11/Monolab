import { useSyncExternalStore } from "react";
import type { PingSnapshot, ResourceSnapshot } from "./bindings";
import { keepSame } from "./same";
import type { Sent } from "./sent";

export type Load = Sent<ResourceSnapshot>;
export type Seats = Sent<PingSnapshot>;

type Stats = { loads: Record<string, Load>; seats: Record<string, Seats> };

let now: Stats = { loads: {}, seats: {} };
const watchers = new Set<() => void>();

function keepEach<T>(old: Record<string, T>, next: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  let same = Object.keys(old).length === Object.keys(next).length;
  for (const [id, one] of Object.entries(next)) {
    out[id] = id in old ? keepSame(old[id], one) : one;
    if (out[id] !== old[id]) same = false;
  }
  return same ? old : out;
}

function put(next: Stats) {
  if (next.loads === now.loads && next.seats === now.seats) return;
  now = next;
  for (const tell of [...watchers]) tell();
}

export const setLoads = (next: Stats["loads"]) => put({ ...now, loads: keepEach(now.loads, next) });
export const setSeats = (next: Stats["seats"]) => put({ ...now, seats: keepEach(now.seats, next) });
export const clearStats = () => put({ loads: keepEach(now.loads, {}), seats: keepEach(now.seats, {}) });
export const readStats = () => now;

export function watchStats(tell: () => void) {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
}

export const useStats = () => useSyncExternalStore(watchStats, readStats);
export const useLoad = (id: string): Load | undefined => useSyncExternalStore(watchStats, () => now.loads[id]);
export const useSeats = (id: string): Seats | undefined => useSyncExternalStore(watchStats, () => now.seats[id]);
