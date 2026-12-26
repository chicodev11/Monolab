import { useEffect, useState } from "react";

const KEY = "monolab-look-speed";
const EVENT = "monolab-look-speed";
export const LOOK_SPEED = { low: 20, high: 300, step: 10, usual: 100 };

export function fitLookSpeed(saved: string | null): number {
  const value = Number(saved);
  if (!saved || !Number.isFinite(value)) return LOOK_SPEED.usual;
  return Math.min(LOOK_SPEED.high, Math.max(LOOK_SPEED.low, Math.round(value / LOOK_SPEED.step) * LOOK_SPEED.step));
}

export function readLookSpeed(): number {
  try {
    return fitLookSpeed(localStorage.getItem(KEY));
  } catch {
    return LOOK_SPEED.usual;
  }
}

export function setLookSpeed(next: number) {
  try {
    localStorage.setItem(KEY, String(next));
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}

export function useLookSpeed(): number {
  const [speed, setSpeed] = useState(readLookSpeed);
  useEffect(() => {
    const update = () => setSpeed(readLookSpeed());
    window.addEventListener(EVENT, update);
    return () => window.removeEventListener(EVENT, update);
  }, []);
  return speed;
}
