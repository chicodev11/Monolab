import { useEffect, useState } from "react";

const KEY = "monolab-memory-cap";
const EVENT = "monolab-memory-cap";
export const MEMORY_CAPS = [8, 16, 24, 32, 48, 64, 96, 128].map((gb) => gb * 1024);

export function readMemoryCap(): number {
  try {
    const saved = Number(localStorage.getItem(KEY));
    return MEMORY_CAPS.includes(saved) ? saved : 16384;
  } catch {
    return 16384;
  }
}

export function setMemoryCap(next: number) {
  try {
    localStorage.setItem(KEY, String(next));
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}

export function useMemoryCap(): number {
  const [cap, setCap] = useState(readMemoryCap);
  useEffect(() => {
    const update = () => setCap(readMemoryCap());
    window.addEventListener(EVENT, update);
    return () => window.removeEventListener(EVENT, update);
  }, []);
  return cap;
}
