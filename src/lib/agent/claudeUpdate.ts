import { useSyncExternalStore } from "react";
import { claudeVersion, rememberClaudeVersion } from "./agentModels";
import { commands } from "../ipc";

type Update = { version: string; busy: boolean; done: number };

let now: Update = { version: "", busy: false, done: 0 };
const watchers = new Set<() => void>();

function change(next: Partial<Update>) {
  now = { ...now, ...next };
  if (next.version) rememberClaudeVersion(next.version);
  watchers.forEach((tell) => tell());
}

export function checkClaudeVersion() {
  if (!now.version) now = { ...now, version: claudeVersion() };
  void commands.claudeVersion().then(
    (version) => version !== now.version && change({ version }),
    () => undefined,
  );
}

export async function updateClaude(): Promise<{ version: string; changed: boolean }> {
  const before = now.version;
  change({ busy: true });
  try {
    const version = await commands.claudeUpdate();
    const changed = version !== before;
    change({ version, done: now.done + (changed ? 1 : 0) });
    return { version, changed };
  } finally {
    change({ busy: false });
  }
}

export const claudeUpdates = () => now.done;

export function useClaudeUpdate() {
  return useSyncExternalStore(
    (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    () => now,
  );
}
