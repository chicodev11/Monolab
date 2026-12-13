export type PaneView = { kind: "server"; id: string; tool?: string } | { kind: "agent" };
export type SplitCol = { key: string; view: PaneView | "main"; weight: number; gen?: number };

const KEY = "monolab-split";

export const SPLIT_ON = false;

export const MAIN_ONLY_TOOLS = new Set(["files", "addons"]);

export function sameView(a: PaneView | "main", b: PaneView | "main") {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function readSplit(): SplitCol[] {
  const fallback: SplitCol[] = [{ key: "main", view: "main", weight: 1 }];
  if (!SPLIT_ON) return fallback;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as SplitCol[] | null;
    if (!Array.isArray(saved) || saved.filter((one) => one.view === "main").length !== 1) return fallback;
    return saved.filter((one) => typeof one.key === "string" && one.weight > 0);
  } catch {
    return fallback;
  }
}

export function saveSplit(cols: SplitCol[]) {
  try {
    if (cols.length === 1) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(cols));
  } catch {
  }
}
