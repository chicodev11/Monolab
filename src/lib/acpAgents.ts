import { useEffect, useState } from "react";
import type { AcpAgent } from "./bindings";
import { commands } from "./ipc";

const FIRST = ["github-copilot-cli", "gemini", "cursor", "opencode", "qwen-code", "kimi-code", "grok-build"];
let known: AcpAgent[] = [];
const watchers = new Set<(list: AcpAgent[]) => void>();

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
