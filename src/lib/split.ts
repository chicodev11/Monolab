// Splitting the window into side-by-side panes, like snapping windows in Windows.
// The first column is the app as it is ("main"); every other column shows the same app in an iframe, opened on one
// server (and tool) or on the agent, so any screen can sit beside any other.

export type PaneView = { kind: "server"; id: string; tool?: string } | { kind: "agent" };
export type SplitCol = { key: string; view: PaneView | "main"; weight: number; gen?: number };

const KEY = "monolab-split";

/** What this window is when it runs inside a pane, or null in the real window. */
export const PANE: PaneView | null = (() => {
  try {
    const raw = new URLSearchParams(window.location.search).get("pane");
    if (!raw) return null;
    const view = JSON.parse(raw) as PaneView;
    if (view && (view.kind === "agent" || (view.kind === "server" && typeof view.id === "string"))) return view;
  } catch {
    // Not a pane.
  }
  return null;
})();

export function paneUrl(view: PaneView) {
  return `${window.location.origin}${window.location.pathname}?pane=${encodeURIComponent(JSON.stringify(view))}`;
}

export function sameView(a: PaneView | "main", b: PaneView | "main") {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function readSplit(): SplitCol[] {
  const fallback: SplitCol[] = [{ key: "main", view: "main", weight: 1 }];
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
    // Kept for this session only.
  }
}

/**
 * Inside a pane, writes to localStorage stay in memory: the pane's own tabs, last screen and widths must not
 * overwrite the main window's. Reads still see what the main window saved.
 */
export function keepPaneStorageApart() {
  if (!PANE) return;
  let real: Storage;
  try {
    real = window.localStorage;
  } catch {
    return;
  }
  const mine = new Map<string, string | null>();
  const shim: Storage = {
    get length() {
      return real.length;
    },
    key: (index: number) => real.key(index),
    getItem: (key: string) => (mine.has(key) ? mine.get(key)! : real.getItem(key)),
    setItem: (key: string, value: string) => void mine.set(key, String(value)),
    removeItem: (key: string) => void mine.set(key, null),
    clear: () => {
      for (let at = 0; at < real.length; at++) mine.set(real.key(at)!, null);
    },
  };
  try {
    Object.defineProperty(window, "localStorage", { configurable: true, get: () => shim });
  } catch {
    // Left shared.
  }
}
