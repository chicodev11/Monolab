import { putCell } from "./deepSlices";
import { buildTile, decodeCells, decodeLight, type Built, type Cut, type TileInput } from "./tileBuild";

export type DeepJob =
  | { kind: "open"; key: string; input: TileInput; text: string; lightText: string }
  | { kind: "dress"; key: string; input: TileInput }
  | { kind: "put"; key: string; spot: number; id: number }
  | { kind: "build"; key: string; job: number; cut: Cut }
  | { kind: "close"; key: string };
export type DeepDone = { job: number; built: Built | null };

const held = new Map<string, { input: TileInput; cells: Uint16Array; light: Uint8Array | null }>();

self.onmessage = (event: MessageEvent<DeepJob>) => {
  const one = event.data;
  if (one.kind === "open") {
    held.set(one.key, { input: one.input, cells: decodeCells(one.text), light: decodeLight(one.lightText) });
    return;
  }
  const tile = held.get(one.key);
  if (one.kind === "close") held.delete(one.key);
  else if (one.kind === "dress" && tile) tile.input = one.input;
  else if (one.kind === "put" && tile) putCell(tile.input, tile.cells, tile.light, one.spot, one.id);
  else if (one.kind === "build") {
    const built = tile ? buildTile(tile.input, tile.cells, tile.light, one.cut) : null;
    const moving: Transferable[] = [];
    for (const part of built ? [built.solid, built.plants, built.clear] : [])
      if (part) moving.push(part.position.buffer, part.normal.buffer, part.tuv.buffer, part.layer.buffer, part.color.buffer, part.lit.buffer, part.index.buffer);
    (self as unknown as Worker).postMessage({ job: one.job, built } satisfies DeepDone, moving);
  }
};
