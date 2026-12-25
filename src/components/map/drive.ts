import type { DriveInput } from "../../lib/bindings";

const KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space"]);

export const SEND_MS = 25;
export const SETTLE_MS = 1000;

export const drives = (code: string) => KEYS.has(code);

export type Driver = { uuid: string; yaw: number; pitch: number; hit: boolean; use: boolean; close: boolean; seen: boolean; since: number };

export function steerOf(pressed: ReadonlySet<string>, driver: Pick<Driver, "yaw" | "pitch" | "hit" | "use" | "close">): DriveInput {
  const both = (plus: string, minus: string) => Number(pressed.has(plus)) - Number(pressed.has(minus));
  return {
    forward: both("KeyW", "KeyS"),
    left: both("KeyA", "KeyD"),
    jump: pressed.has("Space"),
    yaw: driver.yaw,
    pitch: driver.pitch,
    hit: driver.hit,
    useBlock: driver.use,
    close: driver.close,
  };
}
