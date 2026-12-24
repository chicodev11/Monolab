export const SLOWEST = 2;
export const QUICKEST = 240;
export const USUAL = 16;
const EASE_MS = 90;
const REST = 0.02;
const ROOM = 24;
const LAYER = 16;
const STEEP = 89.5;
const DEEP_IN = 8;
const DEEP_OUT = 5;
const HEAD = 3;
const SLACK = 5;

export type Vec = { x: number; y: number; z: number };

const KEYS: Record<string, [number, number, number]> = {
  KeyW: [1, 0, 0],
  ArrowUp: [1, 0, 0],
  KeyS: [-1, 0, 0],
  ArrowDown: [-1, 0, 0],
  KeyD: [0, 1, 0],
  ArrowRight: [0, 1, 0],
  KeyA: [0, -1, 0],
  ArrowLeft: [0, -1, 0],
  Space: [0, 0, 1],
  ShiftLeft: [0, 0, -1],
  ShiftRight: [0, 0, -1],
};

export const flies = (code: string) => code in KEYS;

export function wish(held: ReadonlySet<string>, yaw: number, speed: number): Vec {
  let ahead = 0;
  let side = 0;
  let up = 0;
  for (const code of held) {
    const [a, b, c] = KEYS[code] ?? [0, 0, 0];
    ahead += a;
    side += b;
    up += c;
  }
  ahead = Math.sign(ahead);
  side = Math.sign(side);
  up = Math.sign(up);
  const long = Math.hypot(ahead, side) || 1;
  const turn = (yaw * Math.PI) / 180;
  const x = (-Math.sin(turn) * ahead - Math.cos(turn) * side) / long;
  const z = (Math.cos(turn) * ahead - Math.sin(turn) * side) / long;
  return { x: x * speed, y: up * speed, z: z * speed };
}

export function glideTo(now: Vec, want: Vec, ms: number, still: boolean): Vec {
  const part = still ? 1 : 1 - Math.exp(-ms / EASE_MS);
  const next = { x: now.x + (want.x - now.x) * part, y: now.y + (want.y - now.y) * part, z: now.z + (want.z - now.z) * part };
  return Math.hypot(next.x, next.y, next.z) < REST && !want.x && !want.y && !want.z ? { x: 0, y: 0, z: 0 } : next;
}

export function facing(yaw: number, pitch: number): Vec {
  const a = (yaw * Math.PI) / 180;
  const b = (pitch * Math.PI) / 180;
  return { x: -Math.sin(a) * Math.cos(b), y: -Math.sin(b), z: Math.cos(a) * Math.cos(b) };
}

export function anglesOf(way: Vec) {
  const long = Math.hypot(way.x, way.y, way.z) || 1;
  return { yaw: (Math.atan2(-way.x, way.z) * 180) / Math.PI, pitch: (-Math.asin(way.y / long) * 180) / Math.PI };
}

export const tilt = (pitch: number) => Math.max(-STEEP, Math.min(STEEP, pitch));

export function pace(speed: number, wheel: number) {
  return Math.max(SLOWEST, Math.min(QUICKEST, speed * 1.2 ** -Math.sign(wheel)));
}

export function roofFor(y: number, top: number | null, was: number | null): number | null {
  if (top === null) return was;
  const feet = Math.floor(y);
  if (was === null ? feet >= top - DEEP_IN : feet >= top - DEEP_OUT) return null;
  if (was !== null && was - feet >= HEAD && was - feet <= HEAD + SLACK) return was;
  return feet + HEAD + 1;
}

export function layerFor(y: number, top: number | null, was: number | null): number | null {
  if (top === null) return was;
  if (was === null ? y >= top - 1 : y > top + 1) return null;
  if (was !== null && was - y >= ROOM / 2 && was - y <= ROOM + LAYER) return was;
  return Math.ceil((y + ROOM) / LAYER) * LAYER;
}
