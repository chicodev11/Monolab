import { useSyncExternalStore } from "react";

/** Basic or advanced mode (R2): basic keeps the everyday server tabs and plain words; advanced shows every tab and number.
 * Kept on this PC only. */
const KEY = "monolab-advanced-mode";
const listeners = new Set<() => void>();

export function advancedMode(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAdvancedMode(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {}
  for (const one of listeners) one();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const storage = (event: StorageEvent) => event.key === KEY && listener();
  window.addEventListener("storage", storage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", storage);
  };
}

export function useAdvancedMode(): boolean {
  return useSyncExternalStore(subscribe, advancedMode, () => false);
}
