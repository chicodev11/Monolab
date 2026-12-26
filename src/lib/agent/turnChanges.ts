import { lineDiff } from "../files/lineDiff";

export type AgentChange = { path: string; before: string | null; after: string };
export type FileChange = { path: string; changes: AgentChange[]; added: number; removed: number; exact: boolean };
export type TurnRow = { starts: boolean; owner: object; change: () => AgentChange | null };

type Counted = { change: AgentChange; added: number; removed: number; exact: boolean };
const counted = new WeakMap<object, Counted | null>();

export function countChange(change: AgentChange): { added: number; removed: number; exact: boolean } {
  if (change.before === null || change.before === "") return { added: change.after ? change.after.replace(/\n$/, "").split("\n").length : 0, removed: 0, exact: true };
  const lines = lineDiff(change.before, change.after, 400_000);
  if (!lines) return { added: 0, removed: 0, exact: false };
  let added = 0;
  let removed = 0;
  for (const one of lines) {
    if (one.kind === "add") added += 1;
    else if (one.kind === "remove") removed += 1;
  }
  return { added, removed, exact: true };
}

function count(row: TurnRow): Counted | null {
  const was = counted.get(row.owner);
  if (was !== undefined) return was;
  const change = row.change();
  const made = change && change.path ? { change, ...countChange(change) } : null;
  counted.set(row.owner, made);
  return made;
}

export function turnChanges(rows: TurnRow[], busy: boolean): Map<number, FileChange[]> {
  const out = new Map<number, FileChange[]>();
  let files = new Map<string, FileChange>();
  const close = (at: number) => {
    if (files.size) out.set(at, [...files.values()]);
    files = new Map();
  };
  rows.forEach((row, at) => {
    if (row.starts) {
      close(at - 1);
      return;
    }
    const one = count(row);
    if (!one) return;
    const key = one.change.path.replace(/\\/g, "/");
    const was = files.get(key);
    files.set(key, {
      path: key,
      changes: [...(was?.changes ?? []), one.change],
      added: (was?.added ?? 0) + one.added,
      removed: (was?.removed ?? 0) + one.removed,
      exact: (was?.exact ?? true) && one.exact,
    });
  });
  if (!busy) close(rows.length - 1);
  return out;
}
