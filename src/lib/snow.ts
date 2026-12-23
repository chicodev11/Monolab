import { useSyncExternalStore } from "react";
import { stillMotion } from "./motion";

const KEY = "monolab-snow";
const WINTER = [11, 0, 1];
const watchers = new Set<() => void>();
let on = read();

function read() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function snowSeason(now = new Date()) {
  return WINTER.includes(now.getMonth());
}

export function snowFits() {
  return snowSeason() && !stillMotion();
}

export function toggleSnow() {
  on = !on;
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {}
  for (const tell of watchers) tell();
}

export function useSnow() {
  return useSyncExternalStore(
    (tell) => {
      watchers.add(tell);
      return () => watchers.delete(tell);
    },
    () => on,
  );
}

export type Flake = { x: number; y: number; size: number; speed: number; sway: number; phase: number; light: number };

export function makeFlake(random = Math.random): Flake {
  const near = random();
  return { x: random(), y: random(), size: near > 0.8 ? 2 : 1.4, speed: 10 + near * 16, sway: 4 + random() * 10, phase: random() * Math.PI * 2, light: 0.16 + near * 0.4 };
}

export function fall(flake: Flake, seconds: number, height: number) {
  flake.y += (flake.speed * seconds) / Math.max(1, height);
  if (flake.y > 1) flake.y -= Math.floor(flake.y);
}
