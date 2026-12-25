import type { MatchRow } from "./bindings";

export type MatchTarget = "server" | "instance";
type Change = { key: string; name: string; from: string; to: string; take: string; remove: string };
export type MatchGroups = { change: Change[]; add: Change[]; remove: Change[] };

const shown = (file: { file: string; version: string } | null) => (file ? file.version || file.file : "");

export function matchGroups(rows: readonly MatchRow[], target: MatchTarget): MatchGroups {
  const out: MatchGroups = { change: [], add: [], remove: [] };
  for (const row of rows) {
    const now = target === "server" ? row.server : row.instance;
    const next = target === "server" ? row.instance : row.server;
    out[now && next ? "change" : next ? "add" : "remove"].push({
      key: row.id,
      name: row.name,
      from: shown(now),
      to: shown(next),
      take: next?.file ?? "",
      remove: next ? "" : (now?.file ?? ""),
    });
  }
  return out;
}

export const firstPicks = (groups: MatchGroups) => new Set([...groups.change, ...groups.add].map((one) => one.key));

export function picksOf(groups: MatchGroups, picked: ReadonlySet<string>): { take: string[]; remove: string[] } {
  const mine = [...groups.change, ...groups.add, ...groups.remove].filter((one) => picked.has(one.key));
  return { take: mine.map((one) => one.take).filter(Boolean), remove: mine.map((one) => one.remove).filter(Boolean) };
}
