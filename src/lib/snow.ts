import { useSyncExternalStore } from "react";
import { stillMotion } from "./motion";

const KEY = "monolab-snow";
const FIRST = 1220;
const LAST = 101;
const LOOK_MS = 60_000;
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
  const day = (now.getMonth() + 1) * 100 + now.getDate();
  return day >= FIRST || day <= LAST;
}

export function useSnowFits() {
  const season = useSyncExternalStore(
    (tell) => {
      const timer = window.setInterval(tell, LOOK_MS);
      return () => window.clearInterval(timer);
    },
    () => snowSeason(),
  );
  return season && !stillMotion();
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

export type Flake = { x: number; y: number; vx: number; vy: number; size: number; speed: number; light: number };

const STRONGEST = 240;
const FOLLOW = 0.3;
const CATCH_MS = 30;
const BACKWASH = 0.25;
const CALM_SECONDS = 0.8;
const REACH = 160;

const wrap = (value: number) => value - Math.floor(value);

export function makeFlake(random = Math.random): Flake {
  const near = random();
  return { x: random(), y: random(), vx: 0, vy: 0, size: near > 0.75 ? 3 : 2, speed: 18 + near * 16, light: 0.17 + near * 0.21 };
}

export function pushAt(away: number) {
  const far = (away / REACH) ** 2;
  if (far > 6) return 0;
  const push = (1 - far) * Math.exp(-far);
  return push < 0 ? push * BACKWASH : push;
}

export function blow(flake: Flake, away: number, speedX: number, speedY: number, since: number) {
  const push = pushAt(away);
  if (!push) return;
  const speed = Math.hypot(speedX, speedY);
  const scale = speed ? Math.min(FOLLOW, STRONGEST / speed) : 0;
  const caught = (1 - Math.exp(-since / CATCH_MS)) * Math.exp(-((away / REACH) ** 2));
  flake.vx += (speedX * scale * push - flake.vx) * caught;
  flake.vy += (speedY * scale * push - flake.vy) * caught;
}

export function fall(flake: Flake, seconds: number, width: number, height: number) {
  flake.x = wrap(flake.x + (flake.vx * seconds) / Math.max(1, width));
  flake.y = wrap(flake.y + ((flake.speed + flake.vy) * seconds) / Math.max(1, height));
  const left = Math.exp(-seconds / CALM_SECONDS);
  flake.vx *= left;
  flake.vy *= left;
}
