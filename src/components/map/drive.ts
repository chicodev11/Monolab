import type { DriveDeed, DriveHands, DriveInput } from "../../lib/bindings";
import { commands } from "../../lib/ipc";

const KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space"]);
const POSES = new Set(["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight"]);

export const SEND_MS = 25;
export const SETTLE_MS = 1000;
export const TWICE_MS = 280;
const TELL_AGAIN = 20;
const KEEP_EVERY_MS = 250;
const KEEP_MS = 15_000;

export const drives = (code: string) => KEYS.has(code);
export const poses = (code: string) => POSES.has(code);

export type Driver = {
  uuid: string;
  yaw: number;
  pitch: number;
  hit: boolean;
  use: boolean;
  close: boolean;
  seen: boolean;
  since: number;
  can: boolean;
  left: boolean;
  right: boolean;
  dash: boolean;
  deeds: DriveDeed[];
  told: string;
  quiet: number;
};

export function newDriver(uuid: string, yaw: number, pitch: number, since: number): Driver {
  return { uuid, yaw, pitch, hit: false, use: false, close: false, seen: false, since, can: false, left: false, right: false, dash: false, deeds: [], told: "", quiet: 0 };
}

export function handsOf(pressed: ReadonlySet<string>, driver: Pick<Driver, "left" | "right" | "dash">): DriveHands {
  const either = (one: string) => pressed.has(`${one}Left`) || pressed.has(`${one}Right`);
  return { left: driver.left, right: driver.right, sneak: either("Shift"), sprint: driver.dash || either("Control") };
}

export function steerOf(pressed: ReadonlySet<string>, driver: Pick<Driver, "yaw" | "pitch" | "hit" | "use" | "close">, hands: DriveHands | null = null, deeds: DriveDeed[] = []): DriveInput {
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
    hands,
    deeds,
  };
}

export function nextInput(pressed: ReadonlySet<string>, driver: Driver): DriveInput {
  const hands = driver.can ? handsOf(pressed, driver) : null;
  const text = hands ? JSON.stringify(hands) : "";
  const tells = text !== driver.told || driver.quiet >= TELL_AGAIN;
  const input = steerOf(pressed, driver, tells ? hands : null, driver.deeds);
  driver.told = text;
  driver.quiet = tells ? 0 : driver.quiet + 1;
  driver.hit = false;
  driver.use = false;
  driver.close = false;
  driver.deeds = [];
  return input;
}

export function deedOf(code: string, ctrl: boolean): DriveDeed | null {
  const digit = /^Digit([1-9])$/.exec(code);
  if (digit) return { kind: "slot", at: Number(digit[1]) - 1 };
  if (code === "KeyQ") return { kind: "drop", all: ctrl };
  if (code === "KeyF") return { kind: "swap" };
  return null;
}

type Kept = { serverId: string; driver: Driver; timer: number; until: number };

let kept: Kept | null = null;

function letKeptGo(stop: boolean) {
  if (!kept) return;
  window.clearInterval(kept.timer);
  if (stop) void commands.driveStop(kept.serverId).catch(() => undefined);
  kept = null;
}

export function keepDrive(serverId: string, driver: Driver) {
  letKeptGo(true);
  const stay = steerOf(new Set(), { yaw: driver.yaw, pitch: driver.pitch, hit: false, use: false, close: false });
  const mine: Kept = { serverId, driver, until: Date.now() + KEEP_MS, timer: 0 };
  mine.timer = window.setInterval(() => {
    if (Date.now() > mine.until) letKeptGo(true);
    else void commands.driveSend(serverId, driver.uuid, stay).catch(() => undefined);
  }, KEEP_EVERY_MS);
  kept = mine;
}

export function takeDrive(serverId: string, uuid: string): Driver | null {
  if (!kept || kept.serverId !== serverId || kept.driver.uuid !== uuid) {
    letKeptGo(true);
    return null;
  }
  const { driver } = kept;
  letKeptGo(false);
  return driver;
}

export const nextSlot = (now: number, delta: number) => (Math.round(now) + (delta > 0 ? 1 : 8)) % 9;
