import { useSyncExternalStore } from "react";

export type AgentScreen = { server: string; tab: string; label: string; file?: string; player?: string };

const OPEN = "<monolab-screen>";
const CLOSE = "</monolab-screen>";
const NOTE = /\s*<monolab-screen>\n([\s\S]*?)\n<\/monolab-screen>\s*$/;

let place: AgentScreen | null = null;
let player = "";
let shown: AgentScreen | null = null;
let dropped = "";
const listeners = new Set<() => void>();

const keyOf = (screen: AgentScreen | null) => (screen ? JSON.stringify([screen.server, screen.tab, screen.file ?? "", screen.player ?? ""]) : "");

function refresh() {
  const next = place && player && place.tab === "players" ? { ...place, player } : place;
  if (keyOf(next) === keyOf(shown) && next?.label === shown?.label) return;
  if (keyOf(next) !== dropped) dropped = "";
  shown = next;
  for (const one of listeners) one();
}

export function setAgentScreen(next: AgentScreen | null) {
  place = next;
  refresh();
}

export function setAgentPlayer(name: string) {
  player = name;
  refresh();
}

export function dropAgentScreen() {
  dropped = keyOf(shown);
  for (const one of listeners) one();
}

export function agentScreenOf(server: string): AgentScreen | null {
  return shown && shown.server === server && keyOf(shown) !== dropped ? shown : null;
}

export function useAgentScreen(server: string): AgentScreen | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => agentScreenOf(server),
  );
}

export function screenName(screen: AgentScreen): string {
  return screen.player || screen.file?.split("/").pop() || screen.label;
}

const plain = (value: string) => value.replace(/[\r\n<>]+/g, " ").trim();

export function withScreen(text: string, screen: AgentScreen | null): string {
  if (!screen) return text;
  const lines = [`Tab: ${plain(screen.tab)} (${plain(screen.label)})`];
  if (screen.file) lines.push(`Open file: ${plain(screen.file)}`);
  if (screen.player) lines.push(`Selected player: ${plain(screen.player)}`);
  return `${text}\n\n${OPEN}\n${lines.join("\n")}\n${CLOSE}`;
}

export function splitScreen(text: string): { text: string; screen?: string } {
  const found = NOTE.exec(text);
  if (!found) return { text };
  const last = found[1].split("\n").at(-1) ?? "";
  const value = last.slice(last.indexOf(": ") + 2);
  const screen = last.startsWith("Tab: ") ? value.slice(value.indexOf("(") + 1, -1) : last.startsWith("Open file: ") ? (value.split("/").pop() ?? value) : value;
  return { text: text.slice(0, found.index).trimEnd(), screen };
}
