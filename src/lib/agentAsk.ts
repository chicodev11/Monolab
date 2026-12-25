export type AgentAsk = { server: string; session?: string; text?: string };

let wanted: AgentAsk | null = null;
const listeners = new Set<() => void>();
const texts = new Map<string, string>();

export function wantAgent(ask: AgentAsk) {
  wanted = ask;
  for (const one of [...listeners]) one();
}

export function onAgentWanted(mine: (server: string) => boolean, handle: (ask: AgentAsk) => void) {
  const look = () => {
    if (!wanted || !mine(wanted.server)) return;
    const ask = wanted;
    wanted = null;
    handle(ask);
  };
  listeners.add(look);
  look();
  return () => {
    listeners.delete(look);
  };
}

export function keepAsked(server: string, text: string) {
  texts.set(server, text);
}
export function askedText(server: string) {
  return texts.get(server) ?? "";
}
export function askedDone(server: string) {
  texts.delete(server);
}
