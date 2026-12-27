import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { applyLine, emptyChat, settle, type ChatModel, type ChatUsage } from "./claudeChat";
import { chatNotice, tellAgent } from "./agentNotice";
import { savedMode } from "./agentStart";

type Line = { id: string; line?: string; exited?: boolean };
type ChatEntry = { chatId: string | null; model: ChatModel; ended: boolean; engine?: string };

const EMPTY: ChatEntry = { chatId: null, model: emptyChat, ended: false };

export const CODEX_CHAT = "codex";
export const NEW_CODEX_CHAT = "codex:new";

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

const COMPACT_KEY = "monolab-claude-compact-at";
export const COMPACT_CHOICES = [100_000, 0];
const COMPACT_USUAL = 100_000;
const compactListeners = new Set<() => void>();
export function savedCompactAt(): number {
  try {
    const saved = localStorage.getItem(COMPACT_KEY);
    const value = saved === null ? NaN : Number(saved);
    return COMPACT_CHOICES.includes(value) ? value : COMPACT_USUAL;
  } catch {
    return COMPACT_USUAL;
  }
}
export function saveCompactAt(tokens: number) {
  try {
    localStorage.setItem(COMPACT_KEY, String(tokens));
  } catch {
  }
  for (const one of compactListeners) one();
}
export function useCompactAt(): number {
  return useSyncExternalStore((listener) => {
    compactListeners.add(listener);
    return () => compactListeners.delete(listener);
  }, savedCompactAt);
}

const CODE_MODE_KEY = "monolab-claude-code-mode-v2";
export function savedCodeMode(): boolean {
  try {
    return localStorage.getItem(CODE_MODE_KEY) !== "0";
  } catch {
    return true;
  }
}
export function saveCodeMode(on: boolean) {
  try {
    localStorage.setItem(CODE_MODE_KEY, on ? "1" : "0");
  } catch {
  }
}

const OWN_SKILLS_KEY = "monolab-claude-own-skills";
const ownSkillsListeners = new Set<() => void>();
export function savedOwnSkills(): boolean {
  try {
    return localStorage.getItem(OWN_SKILLS_KEY) === "1";
  } catch {
    return false;
  }
}
export function saveOwnSkills(on: boolean) {
  try {
    localStorage.setItem(OWN_SKILLS_KEY, on ? "1" : "0");
  } catch {
  }
  for (const one of ownSkillsListeners) one();
}
export function useOwnSkills(): boolean {
  return useSyncExternalStore((listener) => {
    ownSkillsListeners.add(listener);
    return () => ownSkillsListeners.delete(listener);
  }, savedOwnSkills);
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

const LINE_MS = 40;
let telling = 0;
function tell() {
  window.clearTimeout(telling);
  telling = 0;
  for (const one of listeners) one();
}
function tellSoon() {
  if (!telling) telling = window.setTimeout(tell, LINE_MS);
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
      if (event.payload.line) {
        model = applyLine(model, event.payload.line);
        const notice = chatNotice(entry.model, model, savedMode(entry.engine ?? "claude") === "auto");
        if (notice) tellAgent(notice);
      }
      if (event.payload.exited) {
        ended = true;
        model = { ...settle(model), tasks: undefined };
      }
      if (model.usage !== entry.model.usage) keepUsage(server, model.usage);
      entries.set(server, { ...entry, model, ended });
      tellSoon();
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
