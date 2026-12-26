import { useSyncExternalStore } from "react";

let place = "";
let wanted: string | null = null;
const listeners = new Set<() => void>();
const askers = new Set<(value: string) => void>();

export function reportPlace(value: string) {
  if (place === value) return;
  place = value;
  for (const one of listeners) one();
}

export function useInnerPlace() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => place,
  );
}

export function wantPlace(value: string | null) {
  wanted = value;
  if (value !== null) for (const one of [...askers]) one(value);
}

export function onWantedPlace(handle: (value: string) => void) {
  askers.add(handle);
  if (wanted !== null) handle(wanted);
  return () => {
    askers.delete(handle);
  };
}

export function placeDone(value: string) {
  if (wanted === value) wanted = null;
}
