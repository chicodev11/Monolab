import { EFFORTS } from "./agentModels";

export type AgentMode = "default" | "acceptEdits" | "auto" | "bypassPermissions";
const MODE_KEY = "monolab-claude-permission-2";
const EFFORT_KEY = "monolab-claude-effort";

function read(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

const modeKey = (engine: string) => (engine === "codex" ? `${MODE_KEY}:codex` : MODE_KEY);

export function savedMode(engine: string): AgentMode {
  const value = read(modeKey(engine));
  return value === "default" || value === "bypassPermissions" || (value === "auto" && engine === "claude") ? value : "acceptEdits";
}

export const saveMode = (engine: string, mode: AgentMode) => write(modeKey(engine), mode);

export function savedEffort(engine = "claude") {
  const value = read(engine === "codex" ? "monolab-codex-effort" : EFFORT_KEY);
  return EFFORTS.includes(value) ? value : "default";
}

export const saveEffort = (effort: string, engine = "claude") => write(engine === "codex" ? "monolab-codex-effort" : EFFORT_KEY, effort);
