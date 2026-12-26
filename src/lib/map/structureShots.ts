import { listen } from "@tauri-apps/api/event";
import type { ShotAsk } from "../bindings";
import { onWeb } from "../bridge";
import { commands } from "../ipc";

let started = false;
let line: Promise<void> = Promise.resolve();
const taken = new Set<string>();

async function take(ask: ShotAsk) {
  try {
    const { takeShot } = await import("../../components/map/shots");
    const { image, missing, plain } = await takeShot(ask);
    await commands.answerStructureShot(ask.id, { image, missing, plain, error: "" });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    await commands.answerStructureShot(ask.id, { image: "", missing: false, plain: false, error: text || "The picture could not be drawn." }).catch(() => {});
  }
}

function put(all: ShotAsk[]) {
  for (const ask of all) {
    if (taken.has(ask.id)) continue;
    taken.add(ask.id);
    line = line.then(() => take(ask));
  }
}

export function startStructureShots() {
  if (started || onWeb) return;
  started = true;
  void listen<ShotAsk[]>("structure-shots", (event) => put(event.payload)).catch(() => {});
  void commands.structureShots().then((found) => put(found as ShotAsk[]), () => {});
}
