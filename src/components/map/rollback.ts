import type { BlockChange, RollbackAsk, RollbackState } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";

export type RollbackStart = {
  world: string;
  player?: string;
  since?: number;
  until?: number;
  cube?: [number, number, number, number, number, number];
  spot?: { x: number; y: number; z: number };
  box?: { minX: number; minZ: number; maxX: number; maxZ: number };
};

export const LOWEST = -2048;
export const HIGHEST = 2047;
const SILENT_MS = 20_000;
const LOST_MS = 60_000;

export function areaFor(start: RollbackStart, pick: string): RollbackAsk["area"] {
  if (pick === "cube" && start.cube) {
    const [x0, y0, z0, x1, y1, z1] = start.cube;
    return [x0, Math.max(LOWEST, y0), z0, x1, Math.min(HIGHEST, y1), z1];
  }
  if (pick === "box" && start.box) return [start.box.minX, LOWEST, start.box.minZ, start.box.maxX, HIGHEST, start.box.maxZ];
  const reach = Number(pick);
  if (!start.spot || !reach) return null;
  const { x, y, z } = start.spot;
  return [x - reach, Math.max(LOWEST, y - reach), z - reach, x + reach, Math.min(HIGHEST, y + reach), z + reach];
}

export function blockName(state: string) {
  const bare = state.split("[")[0];
  return bare.startsWith("minecraft:") ? bare.slice("minecraft:".length) : bare;
}

export function actorName(name: string) {
  return name.startsWith("#") ? name.slice(1) : name;
}

export function filled(change: Pick<BlockChange, "to">) {
  return !["air", "cave_air", "void_air"].includes(blockName(change.to));
}

export async function followRollback(id: string, nonce: number, onState: (state: RollbackState) => void, alive: () => boolean): Promise<RollbackState | null> {
  let movedAt = Date.now();
  let last = "";
  while (alive()) {
    const state = await commands.blockRollbackState(id, nonce).catch(() => null);
    if (!alive()) return null;
    if (state) {
      if (state.step === "done") return state;
      if (state.step === "error") throw new Error(state.error || tr("The rollback failed."));
      const now = `${state.done}/${state.total}`;
      if (now !== last) movedAt = Date.now();
      last = now;
      onState(state);
    }
    const quiet = Date.now() - movedAt;
    if (!last && quiet > SILENT_MS) throw new Error(tr("The add-on didn't answer. Update the Monolab add-on and restart the server."));
    if (quiet > LOST_MS) throw new Error(tr("The rollback stopped moving. Check the server console."));
    await new Promise((done) => window.setTimeout(done, 400));
  }
  return null;
}
