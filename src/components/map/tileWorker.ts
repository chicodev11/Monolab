import { buildTile, decodeCells, decodeLight, groundOf, type Built, type TileInput } from "./tileBuild";

export type TileJob = { job: number; input: TileInput; cells?: Uint16Array; light?: Uint8Array | null; text?: string; lightText?: string };
export type TileDone = { job: number; cells: Uint16Array; light: Uint8Array | null; built: Built; ground: number | null };

self.onmessage = (event: MessageEvent<TileJob>) => {
  const { job, input, text, lightText } = event.data;
  const cells = event.data.cells ?? decodeCells(text ?? "");
  const light = event.data.cells ? (event.data.light ?? null) : decodeLight(lightText ?? "");
  const built = buildTile(input, cells, light);
  const ground = event.data.cells ? null : groundOf(cells, input.width, input.height, input.depth);
  const moving: Transferable[] = [cells.buffer];
  if (light) moving.push(light.buffer);
  for (const part of [built.solid, built.plants, built.clear])
    if (part) moving.push(part.position.buffer, part.normal.buffer, part.tuv.buffer, part.layer.buffer, part.color.buffer, part.lit.buffer, part.index.buffer);
  const done: TileDone = { job, cells, light, built, ground };
  (self as unknown as Worker).postMessage(done, moving);
};
