import { useSyncExternalStore } from "react";

export type Flag = "alpha" | "studio" | "deep3d";

const KEYS: Record<Flag, string> = { alpha: "monolab-alpha", studio: "monolab-beta-studio", deep3d: "monolab-alpha-deep3d" };
const listeners = new Set<() => void>();

function read(flag: Flag) {
  try {
    return localStorage.getItem(KEYS[flag]) === "1";
  } catch {
    return false;
  }
}

const state: Record<Flag, boolean> = { alpha: read("alpha"), studio: read("studio"), deep3d: read("deep3d") };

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

export const useAlpha = () => useFlag("alpha");
export const setAlpha = (value: boolean) => setFlag("alpha", value);
