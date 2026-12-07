import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { applyLine, emptyChat, settle, type ChatModel, type ChatUsage } from "./claudeChat";
import { commands } from "./ipc";

type Line = { id: string; line?: string; exited?: boolean };
type ChatEntry = { chatId: string | null; model: ChatModel; ended: boolean; terminal: boolean };

const EMPTY: ChatEntry = { chatId: null, model: emptyChat, ended: false, terminal: false };

const LAST_KEY = "monolab-agent-last";
export function readLastChat(): { server: string; session: string } | null {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as { server?: unknown; session?: unknown } | null;
    if (value && typeof value.server === "string" && typeof value.session === "string") return { server: value.server, session: value.session };
  } catch {
  }
  return null;
}
export function rememberLastChat(server: string, session: string) {
  rememberServerChat(server, session);
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ server, session }));
  } catch {
  }
}

const SERVER_LAST_KEY = "monolab-agent-last-by-server";
function serverChats(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(SERVER_LAST_KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}
export function lastChatOf(server: string): string | null {
  const value = serverChats()[server];
  return typeof value === "string" ? value : null;
}
function rememberServerChat(server: string, session: string) {
  try {
    localStorage.setItem(SERVER_LAST_KEY, JSON.stringify({ ...serverChats(), [server]: session }));
  } catch {
  }
}

let nextTerminal = false;
export function setNextChatTerminal(on: boolean) {
  nextTerminal = on;
}
export function nextChatTerminal() {
  return nextTerminal;
}

const TERMINAL_CHATS_KEY = "monolab-claude-terminal-chats";
function terminalChats(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(TERMINAL_CHATS_KEY) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
  } catch {
    return [];
  }
}
export function isTerminalChat(session: string | undefined) {
  return !!session && terminalChats().includes(session);
}
let shared = false;
export function shareTerminalChats() {
  if (shared) return;
  shared = true;
  const list = terminalChats();
  if (list.length) void commands.claudeChatMarkTerminal(list).catch(() => {
    shared = false;
  });
}
export function markTerminalChat(session: string, on: boolean) {
  const rest = terminalChats().filter((one) => one !== session);
  try {
    localStorage.setItem(TERMINAL_CHATS_KEY, JSON.stringify(on ? [...rest, session].slice(-500) : rest));
  } catch {
  }
}

const entries = new Map<string, ChatEntry>();
const listeners = new Set<() => void>();
const USAGE_KEY = "monolab-claude-usage";
const accountOf = new Map<string, string>();
export function setServerAccount(server: string, account: string) {
  accountOf.set(server, account);
}
function usageKey(server: string) {
  const account = accountOf.get(server) ?? "default";
  return account === "default" ? USAGE_KEY : `${USAGE_KEY}:${account}`;
}

function tell() {
  for (const one of listeners) one();
}

export function lastUsage(server: string): { usage: ChatUsage; at: number } | null {
  try {
    const raw = localStorage.getItem(usageKey(server));
    return raw ? (JSON.parse(raw) as { usage: ChatUsage; at: number }) : null;
  } catch {
    return null;
  }
}

function keepUsage(server: string, usage: ChatUsage | undefined) {
  if (!usage || (!usage.fiveHour && !usage.sevenDay)) return;
  try {
    localStorage.setItem(usageKey(server), JSON.stringify({ usage, at: Date.now() }));
  } catch {}
}

let listening = false;
export function startChatListener() {
  if (listening) return;
  listening = true;
  void listen<Line>("claude-chat", (event) => {
    for (const [server, entry] of entries) {
      if (entry.chatId !== event.payload.id) continue;
      let model = entry.model;
      let ended = entry.ended;
      if (event.payload.line) model = applyLine(model, event.payload.line);
      if (event.payload.exited) {
        ended = true;
        model = settle(model);
      }
      if (model.usage !== entry.model.usage) keepUsage(server, model.usage);
      entries.set(server, { ...entry, model, ended });
      tell();
      return;
    }
  }).catch(() => {
    listening = false;
  });
}

export function chatEntry(server: string): ChatEntry {
  return entries.get(server) ?? EMPTY;
}

export function setChatEntry(server: string, change: Partial<ChatEntry> | ((now: ChatEntry) => Partial<ChatEntry>)) {
  const now = chatEntry(server);
  const patch = typeof change === "function" ? change(now) : change;
  const next = { ...now, ...patch };
  if (next.model.usage !== now.model.usage) keepUsage(server, next.model.usage);
  entries.set(server, next);
  tell();
}

export function useChatEntry(server: string): ChatEntry {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => chatEntry(server),
  );
}
