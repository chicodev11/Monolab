import { useSyncExternalStore } from "react";

const KEY = "monolab-map-join-glass";
const listeners = new Set<() => void>();

function read() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

let on = read();

export function setJoinGlass(next: boolean) {
  on = next;
  try {
    localStorage.setItem(KEY, next ? "1" : "0");
  } catch {
    return;
  } finally {
    for (const one of listeners) one();
  }
}

export function useJoinGlass() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => on,
  );
}
