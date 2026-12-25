import { useSyncExternalStore } from "react";
import { splitConsole } from "./console";
import { lineMatches, lineSource } from "./logFilter";

export type LogNarrow = { source: string; player: string; hide: readonly string[] };
type Row = { line: string; stream?: string };

const KEY = "monolab.hiddenLogLines";
const MOST = 50;
const SHORTEST = 2;
const EMPTY: LogNarrow = Object.freeze({ source: "", player: "", hide: Object.freeze([]) as readonly string[] });
const HEAD = [
  /^(?:\s*>\s?)?\[[^\]]*\d{1,2}:\d{2}/,
  /^\d{2}:\d{2}:\d{2}\s/,
  /^\d{4}-\d{2}-\d{2}[ T]/,
  /^\[[^\]/]+\/[A-Z]+\]:? /,
];
const NOT_A_MOD = /^(not secure|server|rcon|system|minecraft|net\.minecraft\b.*)$/i;
const NAME = "[A-Za-z0-9_.*-]{1,32}";
const PLAYER = [
  new RegExp(`^<(${NAME})> `),
  new RegExp(`^(${NAME}) (?:joined|left) the game$`),
  new RegExp(`^(${NAME}) issued server command: `),
  new RegExp(`^(${NAME})\\[/[^\\]]*\\] logged in`),
  new RegExp(`^UUID of player (${NAME}) is `),
];

export function startsEntry(line: string): boolean {
  return HEAD.some((one) => one.test(line));
}

function bodyOf(line: string): string {
  const at = line.indexOf("]: ");
  return (at < 0 ? splitConsole(line).body : line.slice(at + 3)).replace(/^System chat: /, "").replace(/^\[Not Secure\] /, "");
}

export function sourceOf(line: string): string | null {
  const found = lineSource(line) ?? bodyOf(line).match(/^\(([A-Za-z][\w.\- ]{1,39})\) /)?.[1] ?? null;
  if (!found || NOT_A_MOD.test(found)) return null;
  return /^[a-z_]\w*(\.\w+)+$/.test(found) ? found.slice(found.lastIndexOf(".") + 1) : found;
}

export function playerOf(line: string): string | null {
  const body = bodyOf(line);
  for (const one of PLAYER) {
    const found = body.match(one);
    if (found) return found[1];
  }
  return null;
}

export function namesPlayer(line: string, name: string): boolean {
  const inside = (letter: string | undefined) => !!letter && /[A-Za-z0-9_]/.test(letter);
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    if (!inside(line[at - 1]) && !inside(line[at + name.length])) return true;
  }
  return false;
}

function listed(rows: readonly Row[], read: (line: string) => string | null): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const found = row.stream === "input" ? null : read(row.line);
    if (found) seen.add(found);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

export const sourcesOf = (rows: readonly Row[]) => listed(rows, sourceOf);
export const playersOf = (rows: readonly Row[]) => listed(rows, playerOf);

export function isNarrowed(narrow: LogNarrow): boolean {
  return !!narrow.source || !!narrow.player || narrow.hide.length > 0;
}

export function narrowLogs<T extends Row>(rows: readonly T[], narrow: LogNarrow, from = "", to = ""): readonly T[] {
  if (!isNarrowed(narrow) && !from && !to) return rows;
  const hide = narrow.hide.map((one) => one.toLowerCase());
  const picky = !!narrow.source || !!narrow.player || !!from || !!to;
  const hidden = (line: string) => {
    if (!hide.length) return false;
    const low = line.toLowerCase();
    return hide.some((one) => low.includes(one));
  };
  let keep = !picky;
  return rows.filter((row) => {
    if (row.stream === "input") return !picky && !hidden(row.line);
    if (!startsEntry(row.line)) return keep && !hidden(row.line);
    keep =
      !hidden(row.line) &&
      (!narrow.source || sourceOf(row.line) === narrow.source) &&
      (!narrow.player || namesPlayer(row.line, narrow.player)) &&
      ((!from && !to) || lineMatches(row.line, { query: "", source: "", from, to }));
    return keep;
  });
}

export function entryOf<T extends Row>(rows: readonly T[], row: T): T {
  for (let at = rows.indexOf(row); at >= 0; at -= 1) if (startsEntry(rows[at].line)) return rows[at];
  return row;
}

export function likeness(line: string, players: readonly string[]): string {
  const body = bodyOf(line).trim();
  const parts: string[] = [];
  let from = 0;
  for (const word of body.matchAll(/\S+/g)) {
    const bare = word[0].replace(/^[^A-Za-z0-9_]+|[^A-Za-z0-9_]+$/g, "");
    if (!/\d/.test(word[0]) && !players.includes(bare)) continue;
    parts.push(body.slice(from, word.index));
    from = word.index + word[0].length;
  }
  parts.push(body.slice(from));
  const best = parts.map((one) => one.trim()).reduce((a, b) => (b.length > a.length ? b : a), "");
  return best.length >= 6 ? best : body;
}

function readHidden(): Record<string, string[]> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    return Object.fromEntries(
      Object.entries(raw).flatMap(([id, list]) => (Array.isArray(list) ? [[id, list.filter((one): one is string => typeof one === "string")]] : [])),
    );
  } catch {
    return {};
  }
}

const held = new Map<string, LogNarrow>(Object.entries(readHidden()).map(([id, hide]) => [id, { ...EMPTY, hide }]));
const listeners = new Set<() => void>();

export const narrowOf = (serverId: string) => held.get(serverId) ?? EMPTY;

export function setNarrow(serverId: string, change: Partial<LogNarrow>) {
  held.set(serverId, { ...narrowOf(serverId), ...change });
  if (change.hide) {
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...held].filter(([, one]) => one.hide.length).map(([id, one]) => [id, one.hide]))));
    } catch {
      void 0;
    }
  }
  for (const one of listeners) one();
}

export function hideLines(serverId: string, text: string): boolean {
  const wanted = text.trim();
  const now = narrowOf(serverId).hide;
  if (wanted.length < SHORTEST) return false;
  if (!now.some((one) => one.toLowerCase() === wanted.toLowerCase())) setNarrow(serverId, { hide: [...now, wanted].slice(-MOST) });
  return true;
}

export const clearNarrow = (serverId: string) => setNarrow(serverId, EMPTY);

export function useLogNarrow(serverId: string): LogNarrow {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => narrowOf(serverId),
  );
}
