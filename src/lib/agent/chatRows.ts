export type RowKind = "own" | "work" | "hidden";
export type ChatRow = { from: number; to: number; work: number[] };

export function chatRows<T>(items: T[], kindOf: (item: T) => RowKind): ChatRow[] {
  const rows: ChatRow[] = [];
  items.forEach((item, at) => {
    const kind = kindOf(item);
    const last = rows[rows.length - 1];
    if (last && (kind === "hidden" || (kind === "work" && last.work.length > 0))) {
      last.to = at;
      if (kind === "work") last.work.push(at);
      return;
    }
    rows.push({ from: at, to: at, work: kind === "work" ? [at] : [] });
  });
  return rows;
}
