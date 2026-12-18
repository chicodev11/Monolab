import { buildTile, decodeCells, groundOf, type Built, type TileInput } from "./tileBuild";

export type TileJob = { job: number; input: TileInput; cells?: Uint16Array; text?: string };
export type TileDone = { job: number; cells: Uint16Array; built: Built; ground: number | null };

self.onmessage = (event: MessageEvent<TileJob>) => {
  const { job, input, text } = event.data;
  const cells = event.data.cells ?? decodeCells(text ?? "");
  const built = buildTile(input, cells);
  const ground = event.data.cells ? null : groundOf(cells, input.width, input.height, input.depth);
  const moving: Transferable[] = [cells.buffer];
  for (const part of [built.solid, built.plants, built.clear]) if (part) moving.push(part.position.buffer, part.normal.buffer, part.tuv.buffer, part.layer.buffer, part.color.buffer, part.index.buffer);
  const done: TileDone = { job, cells, built, ground };
  (self as unknown as Worker).postMessage(done, moving);
};
