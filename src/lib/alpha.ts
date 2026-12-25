import { useSyncExternalStore } from "react";

export type Flag = "studio";

const KEYS: Record<Flag, string> = { studio: "monolab-beta-studio" };
const listeners = new Set<() => void>();

function read(flag: Flag) {
  try {
    return localStorage.getItem(KEYS[flag]) === "1";
  } catch {
    return false;
  }
}

const state: Record<Flag, boolean> = { studio: read("studio") };

export function flagOn(flag: Flag) {
  return state[flag];
}

export function setFlag(flag: Flag, value: boolean) {
  state[flag] = value;
  try {
    localStorage.setItem(KEYS[flag], value ? "1" : "0");
  } catch {
    return;
  } finally {
    for (const one of listeners) one();
  }
}

export function useFlag(flag: Flag) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state[flag],
  );
}
