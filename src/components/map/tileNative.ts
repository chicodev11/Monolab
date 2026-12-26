import type { BlockBox } from "../../lib/bindings";
import { onMonolink, onWeb, webSession } from "../../lib/bridge";
import type { Bank } from "./tileMesh";

export type Cells = Uint16Array | Uint8Array;
export type Side = { way: number; quads: number; edge: number };
export type Bounds = [number, number, number, number, number, number];
export type PiecePart = { sides: Side[]; bounds: Bounds; list: Uint32Array };
export type Piece = { box: BlockBox | null; ground: number | null; parts: (PiecePart | null)[]; cells: Cells; light: Uint8Array | null };
type PartHead = { quads: number; sides: Side[]; bounds: Bounds; at: number };
type PieceHead = { box: BlockBox | null; ground: number | null; parts: (PartHead | null)[]; wide: boolean; cells: number; light: number; lit: boolean };
type AnswerHead = { serial: number; shapes: [number, number]; sheets: [number, string[]]; sizes: number[]; waiting: boolean };
export type PieceAsk = { world: string; past: string; joined: boolean; whole: boolean; chunks: [number, number][] };

const HOST = onWeb ? "/api-map" : "http://maptile.localhost";
export const WORDS = 6;
const SHAPE = 24;
const SHAPE_BITS = 12;
const SHEET = (1 << SHAPE_BITS) - 1;
const MOST_BOOKS = 3;

const TRIES = 3;
const AGAIN_MS = 150;

let broken = false;
let answered = false;

export const drawsNative = () => !onMonolink && !broken;

function headed<T>(buffer: ArrayBuffer, at: number) {
  const long = new DataView(buffer).getUint32(at, true);
  return { head: JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, at + 4, long))) as T, body: at + 4 + long };
}

export function openPiece(buffer: ArrayBuffer, at: number): Piece {
  const { head, body } = headed<PieceHead>(buffer, at);
  const size = head.box ? head.box.width * head.box.height * head.box.depth : 0;
  return {
    box: head.box,
    ground: head.ground,
    parts: head.parts.map((one) => one && { sides: one.sides, bounds: one.bounds, list: new Uint32Array(buffer.slice(body + one.at, body + one.at + one.quads * WORDS * 4)) }),
    cells: head.wide ? new Uint16Array(buffer.slice(body + head.cells, body + head.cells + size * 2)) : new Uint8Array(buffer.slice(body + head.cells, body + head.cells + size)),
    light: head.lit && size ? new Uint8Array(buffer.slice(body + head.light, body + head.light + size)) : null,
  };
}

type Leaf = { serial: number; shapes: number[]; sheets: string[]; layers: number[] };

export class PieceBook {
  private leaves: Leaf[] = [];
  constructor(private bank: Bank) {}

  known() {
    const last = this.leaves[0];
    return { serial: last?.serial ?? 0, shapes: last?.shapes.length ?? 0, sheets: last?.sheets.length ?? 0 };
  }

  private leaf(serial: number) {
    let found = this.leaves.find((one) => one.serial === serial);
    if (!found) {
      found = { serial, shapes: [], sheets: [], layers: [] };
      this.leaves.unshift(found);
      this.leaves.length = Math.min(this.leaves.length, MOST_BOOKS);
    }
    return found;
  }

  open(buffer: ArrayBuffer) {
    const { head, body } = headed<AnswerHead>(buffer, 0);
    const leaf = this.leaf(head.serial);
    const [from, count] = head.shapes;
    const skip = Math.max(0, leaf.shapes.length - from);
    if (skip < count) {
      const taken = this.bank.shapes.take(new Float32Array(buffer, body + skip * SHAPE * 4, (count - skip) * SHAPE));
      taken.forEach((one, at) => (leaf.shapes[from + skip + at] = one));
    }
    head.sheets[1].forEach((name, at) => (leaf.sheets[head.sheets[0] + at] = name));
    let at = body + count * SHAPE * 4;
    const pieces = head.sizes.map((size) => {
      const piece = size ? openPiece(buffer, at) : null;
      at += size;
      return piece;
    });
    return { pieces, leaf, waiting: head.waiting };
  }

  settle(piece: Piece, leaf: Leaf) {
    for (const part of piece.parts) {
      if (!part) continue;
      const { list } = part;
      for (let at = 1; at < list.length; at += WORDS) list[at] = (leaf.shapes[list[at] >>> SHAPE_BITS] << SHAPE_BITS) | this.layer(leaf, list[at] & SHEET);
    }
  }

  private layer(leaf: Leaf, sheet: number) {
    if (!sheet) return 0;
    const known = leaf.layers[sheet];
    if (known) return known;
    const found = this.bank.sheet(leaf.sheets[sheet - 1] ?? "");
    leaf.layers[sheet] = found;
    return found;
  }

  forget() {
    for (const one of this.leaves) one.layers = [];
  }
}

async function ask(path: string, body?: Blob, tries = TRIES): Promise<ArrayBuffer | null> {
  let answer: Response;
  let found: ArrayBuffer;
  try {
    const sent = onWeb ? { method: "POST", body: body ?? "", headers: { "X-SE-Session": webSession() } } : body ? { method: "POST", body } : undefined;
    answer = await fetch(`${HOST}/${path}`, sent);
    found = await answer.arrayBuffer();
  } catch (failure) {
    if (tries > 1) {
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
      return ask(path, body, tries - 1);
    }
    if (answered) throw failure;
    broken = true;
    return null;
  }
  if (!answer.ok) throw new Error(new TextDecoder().decode(found));
  answered = true;
  return found;
}

export async function askPieces(server: string, wanted: PieceAsk, book: PieceBook) {
  const answer = await ask(`chunks/${encodeURIComponent(server)}/${encodeURIComponent(JSON.stringify({ ...wanted, book: book.known() }))}`);
  return answer ? new Response(new Blob([answer]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer() : null;
}

export function askAgain(server: string, chunk: [number, number], box: BlockBox, cells: Cells, light: Uint8Array | null, joined: boolean, book: PieceBook) {
  const { y, height, names, colors, tints, biomes } = box;
  const head = new TextEncoder().encode(JSON.stringify({ joined, book: book.known(), chunk, y, height, names, colors, tints, biomes }));
  const pieces: BlobPart[] = [new Uint32Array([head.length]), head, (cells instanceof Uint16Array ? cells : Uint16Array.from(cells)) as Uint16Array<ArrayBuffer>];
  if (light) pieces.push(light as Uint8Array<ArrayBuffer>);
  return ask(`again/${encodeURIComponent(server)}/now`, new Blob(pieces));
}

export function seesSide({ way, edge }: Side, eye: ArrayLike<number>, spot: ArrayLike<number>) {
  if (!way) return true;
  const axis = (way - 1) >> 1;
  const at = eye[12 + axis] - spot[12 + axis];
  return way % 2 ? at > edge : at < edge;
}
