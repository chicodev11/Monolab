import { useSyncExternalStore } from "react";

export type AgentAsk = { server: string; text: string };

let waiting: AgentAsk | null = null;
const listeners = new Set<() => void>();

function set(next: AgentAsk | null) {
  waiting = next;
  for (const one of listeners) one();
}

export const askAgent = (server: string, text: string) => set({ server, text });

export function takeAgentAsk(ask: AgentAsk) {
  if (waiting !== ask) return false;
  set(null);
  return true;
}

export function useAgentAsk() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
  );
}
