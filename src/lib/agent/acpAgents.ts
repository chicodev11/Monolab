import { useEffect, useState } from "react";
import type { AgentModel } from "./agentModels";
import type { AcpAgent } from "../bindings";
import { commands } from "../ipc";

const FIRST = ["github-copilot-cli", "gemini", "cursor", "opencode", "qwen-code", "kimi-code", "grok-build"];
let known: AcpAgent[] = [];
const watchers = new Set<(list: AcpAgent[]) => void>();

const MODELS_KEY = "monolab-acp-models";
const wanted = new Map<string, string>();

function seenModels(): Record<string, AgentModel[]> {
  try {
    const value = JSON.parse(localStorage.getItem(MODELS_KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, AgentModel[]>) : {};
  } catch {
    return {};
  }
}
export function acpModels(id: string): AgentModel[] {
  const list = seenModels()[id];
  return Array.isArray(list) ? list.filter((one) => typeof one?.value === "string" && typeof one.label === "string") : [];
}
export function rememberAcpModels(id: string, list: AgentModel[]) {
  try {
    localStorage.setItem(MODELS_KEY, JSON.stringify({ ...seenModels(), [id]: list }));
  } catch {}
}
export function wantAcpModel(id: string, model: string) {
  wanted.set(id, model);
}
export function takeWantedAcpModel(id: string) {
  const model = wanted.get(id);
  wanted.delete(id);
  return model;
}

export function refreshAcpAgents() {
  void commands.acpAgents(false).then(
    (list) => {
      known = list;
      watchers.forEach((tell) => tell(list));
    },
    () => undefined,
  );
}

export function useAcpAgents() {
  const [list, setList] = useState(known);
  useEffect(() => {
    watchers.add(setList);
    if (known.length) setList(known);
    else refreshAcpAgents();
    return () => {
      watchers.delete(setList);
    };
  }, []);
  return list;
}

export function usableAgents(list: AcpAgent[]) {
  const rank = (id: string) => (FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length);
  return list.filter((one) => one.ready || one.download).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}
