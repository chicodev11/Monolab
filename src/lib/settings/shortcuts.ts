import { tk } from "../i18n";
import { pref } from "./prefs";
import { SPLIT_ON } from "../ui/split";

export type ShortcutId = "palette" | "split" | "back" | "forward" | "settings" | "nextTab" | "lastTab";
const ALL: { id: ShortcutId; label: string; usual: string }[] = [
  { id: "palette", label: tk("Find a command"), usual: "Ctrl+K" },
  { id: "settings", label: tk("App settings"), usual: "Ctrl+," },
  { id: "split", label: tk("Open in a pane beside"), usual: "Ctrl+\\" },
  { id: "back", label: tk("Back"), usual: "Alt+ArrowLeft" },
  { id: "forward", label: tk("Forward"), usual: "Alt+ArrowRight" },
  { id: "nextTab", label: tk("Next server tab"), usual: "Ctrl+PageDown" },
  { id: "lastTab", label: tk("Previous server tab"), usual: "Ctrl+PageUp" },
];
export const SHORTCUTS = ALL.filter((one) => one.id !== "split" || SPLIT_ON);

export const shortcuts = pref<Partial<Record<ShortcutId, string>>>("monolab-shortcuts", {}, (saved) => {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return undefined;
  const out: Partial<Record<ShortcutId, string>> = {};
  for (const one of ALL) {
    const value = (saved as Record<string, unknown>)[one.id];
    if (typeof value === "string" && value.length < 40) out[one.id] = value;
  }
  return out;
});

type Keys = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key" | "code">;

export function keysOf(event: Keys): string {
  if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return "";
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit(\d)$/.exec(event.code)?.[1];
  const key = letter ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  const held = [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : ""].filter(Boolean);
  return [...held, key].join("+");
}

export function usableKeys(keys: string): boolean {
  return /^(Ctrl|Alt)\+/.test(keys) || /^(Shift\+)?F\d{1,2}$/.test(keys);
}

export function keysFor(id: ShortcutId): string {
  return shortcuts.read()[id] ?? ALL.find((one) => one.id === id)!.usual;
}

export const pressed = (event: Keys, id: ShortcutId) => {
  const keys = keysOf(event);
  return keys !== "" && keys === keysFor(id);
};

export function shownKeys(keys: string): string {
  return keys.replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("ArrowUp", "↑").replace("ArrowDown", "↓").split("+").join(" + ");
}
