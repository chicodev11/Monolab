import { useSyncExternalStore } from "react";

const KEY = "monolab-alpha";
const listeners = new Set<() => void>();

function read() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

let on = read();

export function setAlpha(value: boolean) {
  on = value;
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    return;
  } finally {
    for (const one of listeners) one();
  }
}

export function useAlpha() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => on,
  );
}
