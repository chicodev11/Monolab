import { useSyncExternalStore } from "react";

export type PlayerJump = { server: string; name: string };

let waiting: PlayerJump | null = null;
const listeners = new Set<() => void>();

function set(next: PlayerJump | null) {
  waiting = next;
  for (const one of listeners) one();
}

export function jumpToPlayer(server: string, name: string) {
  set({ server, name });
}

export function dropPlayerJump() {
  if (waiting) set(null);
}

export function usePlayerJump() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
  );
}
