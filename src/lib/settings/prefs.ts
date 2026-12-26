import { useSyncExternalStore } from "react";

export type Pref<T> = { key: string; usual: T; read: () => T; save: (next: T) => void; use: () => T };

const listeners = new Set<() => void>();
const kept = new Map<string, { raw: string | null; value: unknown }>();

function tell() {
  for (const one of listeners) one();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function pref<T>(key: string, usual: T, fit: (saved: unknown) => T | undefined): Pref<T> {
  const read = (): T => {
    let raw: string | null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return usual;
    }
    const was = kept.get(key);
    if (was && was.raw === raw) return was.value as T;
    let value = usual;
    if (raw !== null) {
      try {
        value = fit(JSON.parse(raw)) ?? usual;
      } catch {
        value = usual;
      }
    }
    kept.set(key, { raw, value });
    return value;
  };
  const save = (next: T) => {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
    tell();
  };
  return { key, usual, read, save, use: () => useSyncExternalStore(subscribe, read) };
}

const oneOf = <T,>(...allowed: T[]) => (saved: unknown) => (allowed.includes(saved as T) ? (saved as T) : undefined);

export const TEXT_SIZES = [90, 100, 110, 120];
export const textSize = pref("monolab-text-size", 100, oneOf(...TEXT_SIZES));
export const MAP_REACHES = [1024, 2048, 4096, 8192];
export const mapReach = pref("monolab-map-reach", 2048, oneOf(...MAP_REACHES));

export type Quiet = { on: boolean; from: string; to: string };
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const quietHours = pref<Quiet>("monolab-quiet-hours", { on: false, from: "23:00", to: "08:00" }, (saved) => {
  const one = saved as Partial<Quiet> | null;
  if (!one || typeof one.on !== "boolean" || !CLOCK.test(one.from ?? "") || !CLOCK.test(one.to ?? "")) return undefined;
  return { on: one.on, from: one.from!, to: one.to! };
});

export function isQuiet(quiet: Quiet, now: Date): boolean {
  if (!quiet.on) return false;
  const minutes = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
  const at = now.getHours() * 60 + now.getMinutes();
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  if (from === to) return true;
  return from < to ? at >= from && at < to : at >= from || at < to;
}

export const tabOrder = pref<string[]>("monolab-tab-order", [], (saved) => (Array.isArray(saved) && saved.every((one) => typeof one === "string") ? (saved as string[]) : undefined));

const HOME = new Set(["overview", "console"]);
const orderKey = (id: string) => (HOME.has(id) ? "home" : id);

export function inTabOrder<T>(tabs: T[], idOf: (tab: T) => string, order: string[]): T[] {
  if (!order.length) return tabs;
  const out: T[] = [];
  const known = tabs.filter((tab) => order.includes(orderKey(idOf(tab)))).sort((a, b) => order.indexOf(orderKey(idOf(a))) - order.indexOf(orderKey(idOf(b))));
  for (const tab of tabs) out.push(order.includes(orderKey(idOf(tab))) ? known.shift()! : tab);
  return out;
}

export function moveTab(shown: string[], saved: string[], id: string, to: number): string[] {
  const keys = shown.map(orderKey);
  const key = orderKey(id);
  const next = keys.filter((one) => one !== key);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, key);
  const out: string[] = [];
  const queue = [...next];
  for (const one of saved) {
    if (keys.includes(one)) out.push(queue.shift()!);
    else out.push(one);
  }
  return [...out, ...queue];
}

export function applyTextSize(size: number) {
  const root = document.documentElement;
  const sizes: Record<string, number> = { label: 13, body: 14, card: 16, title: 20, big: 28 };
  for (const [name, usual] of Object.entries(sizes)) {
    if (size === 100) root.style.removeProperty(`--fs-${name}`);
    else root.style.setProperty(`--fs-${name}`, `${Math.round((usual * size) / 10) / 10}px`);
  }
}

const MOVABLE = [
  "monolab-text-size",
  "monolab-map-reach",
  "monolab-quiet-hours",
  "monolab-tab-order",
  "monolab-shortcuts",
  "monolab-look-speed",
  "monolab-map-auto3d",
  "monolab-map-join-glass",
  "monolab-map-bright",
  "monolab-map-xray",
  "monolab-memory-cap",
  "monolab-snow",
  "monolab-team-notices",
  "monolab-player-alerts",
  "monolab-console-cards",
  "monolab-addon-view",
  "monolab-client-sort",
  "monolab-memo-view",
  "monolab-monitor-advanced",
  "monolab-claude-model-v2",
  "monolab-claude-effort",
  "monolab-claude-permission-2",
  "monolab-claude-compact-at",
  "monolab-claude-code-mode-v2",
  "monolab-claude-own-skills",
];

export function screenPrefs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of MOVABLE) {
    const value = localStorage.getItem(key);
    if (value !== null) out[key] = value;
  }
  return out;
}

export function changedScreenPrefs(saved: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!saved || typeof saved !== "object") return out;
  for (const key of MOVABLE) {
    const value = (saved as Record<string, unknown>)[key];
    if (typeof value !== "string" || value.length > 4000 || value === localStorage.getItem(key)) continue;
    if (key === "monolab-claude-permission-2" && value === "bypassPermissions") continue;
    out[key] = value;
  }
  return out;
}

export function takeScreenPrefs(changed: Record<string, string>) {
  for (const [key, value] of Object.entries(changed)) localStorage.setItem(key, value);
  tell();
}
