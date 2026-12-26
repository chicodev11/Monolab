import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import type { BlockProposal } from "../bindings";
import { onWeb } from "../bridge";
import { commands } from "../ipc";
import { startStructureShots } from "./structureShots";

let all: BlockProposal[] = [];
let looking = "";
let started = false;
const listeners = new Set<() => void>();
const tell = () => {
  for (const one of listeners) one();
};

function put(next: BlockProposal[]) {
  all = next;
  if (!all.some((one) => one.id === looking)) looking = "";
  tell();
}

function start() {
  if (started || onWeb) return;
  started = true;
  startStructureShots();
  void listen<BlockProposal[]>("block-proposals", (event) => put(event.payload)).catch(() => {});
  void commands.blockProposals().then((found) => put(found as BlockProposal[]), () => {});
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useBlockProposals = () => useSyncExternalStore(subscribe, () => all);
export const useLookedProposal = () => useSyncExternalStore(subscribe, () => looking);

export function lookAtProposal(id: string) {
  if (looking === id) return;
  looking = id;
  tell();
}
