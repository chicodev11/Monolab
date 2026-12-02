import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { ErrorBoundary } from "./ErrorBoundary";
import { tr } from "../../lib/i18n";
import { readSplit, saveSplit, sameView, type PaneView, type SplitCol } from "../../lib/split";

const MIN = 280;
const MIN_MAIN = 480;

type Target = { key: string; where: "before" | "after" | "into" };
type Drag = { view: PaneView; label: string; from?: string; x: number; y: number; target: Target | null };
export type DropResult = "pane" | "main" | null;

let seq = 0;
const newKey = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`;

/** The split layout and the drag that puts a screen into it. */
export function useSplit(openInMain: (view: PaneView) => void) {
  const [cols, setCols] = useState<SplitCol[]>(readSplit);
  const [drag, setDrag] = useState<Drag | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(openInMain);
  openRef.current = openInMain;
  const colsRef = useRef(cols);
  colsRef.current = cols;
  useEffect(() => saveSplit(cols), [cols]);

  function targetAt(x: number, y: number): Target | null {
    const row = rowRef.current;
    if (!row) return null;
    const box = row.getBoundingClientRect();
    if (y < box.top || y > box.bottom || x < box.left || x > box.right) return null;
    for (const el of row.querySelectorAll<HTMLElement>(":scope > [data-split-key]")) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right) continue;
      const rel = (x - r.left) / r.width;
      return { key: el.dataset.splitKey!, where: rel < 0.3 ? "before" : rel > 0.7 ? "after" : "into" };
    }
    return null;
  }

  function place(list: SplitCol[], view: PaneView, target: Target, from?: string): { next: SplitCol[]; result: DropResult } {
    let next = list.map((one) => ({ ...one }));
    const remove = (key: string) => {
      const at = next.findIndex((one) => one.key === key);
      if (at < 0) return;
      const [gone] = next.splice(at, 1);
      const near = next[at] ?? next[at - 1];
      if (near) near.weight += gone.weight;
    };
    if (from && from === target.key) return { next: list, result: null };
    const aim = next.find((one) => one.key === target.key);
    if (!aim) return { next: list, result: null };
    if (target.where === "into") {
      if (aim.view === "main") {
        if (from) remove(from);
        return { next, result: "main" };
      }
      aim.view = view;
      aim.gen = (aim.gen ?? 0) + 1;
      if (from) remove(from);
      return { next, result: "pane" };
    }
    if (from) remove(from);
    const at = next.findIndex((one) => one.key === target.key);
    // Half of the column it lands beside, but never narrower than a pane can be: the rest comes from the widest column.
    const width = rowRef.current?.getBoundingClientRect().width || 1600;
    const total = next.reduce((sum, one) => sum + one.weight, 0);
    const floor = (one: SplitCol) => ((one.view === "main" ? MIN_MAIN : MIN) / width) * total;
    const want = Math.max(next[at].weight / 2, (MIN / width) * total);
    let weight = 0;
    for (const donor of [next[at], ...[...next].sort((a, b) => b.weight - a.weight)]) {
      const give = Math.min(want - weight, Math.max(0, donor.weight - floor(donor)));
      donor.weight -= give;
      weight += give;
      if (weight >= want - 1e-9) break;
    }
    if (!weight) {
      // No room anywhere: split it after all.
      weight = next[at].weight / 2;
      next[at].weight -= weight;
    }
    next.splice(target.where === "before" ? at : at + 1, 0, { key: newKey(), view, weight });
    next = next.filter((one, index, all) => one.view === "main" || all.findIndex((two) => sameView(two.view, one.view)) === index);
    return { next, result: "pane" };
  }

  /** Follows the pointer from now until it's let go; a screen dropped on a side becomes a pane there. */
  function startDrag(view: PaneView, label: string, x: number, y: number, done?: (result: DropResult) => void, from?: string) {
    const state: Drag = { view, label, from, x, y, target: targetAt(x, y) };
    setDrag(state);
    document.body.classList.add("splitting");
    const move = (event: PointerEvent) => {
      state.x = event.clientX;
      state.y = event.clientY;
      state.target = targetAt(event.clientX, event.clientY);
      setDrag({ ...state });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.classList.remove("splitting");
      setDrag(null);
      const target = state.target;
      if (!target) return done?.(null);
      const placed = place(colsRef.current, view, target, from);
      colsRef.current = placed.next;
      setCols(placed.next);
      if (placed.result === "main") openRef.current(view);
      done?.(placed.result);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function close(key: string) {
    setCols((list) => {
      const at = list.findIndex((one) => one.key === key);
      if (at < 0 || list[at].view === "main") return list;
      const next = list.map((one) => ({ ...one }));
      const [gone] = next.splice(at, 1);
      (next[at] ?? next[at - 1]).weight += gone.weight;
      return next;
    });
  }

  function follow(key: string, view: PaneView) {
    setCols((list) => list.map((one) => (one.key === key && !sameView(one.view, view) ? { ...one, view } : one)));
  }

  return { cols, setCols, drag, rowRef, startDrag, close, follow };
}

export type Split = ReturnType<typeof useSplit>;

/**
 * Starts a split drag from a pointer-down once the pointer has moved past `reach` px, so a plain click still clicks.
 * Returns nothing; the click that ends a drag is swallowed.
 */
export function dragOut(event: React.PointerEvent, split: Split, view: PaneView, label: string, done?: (result: DropResult) => void, reach = 24, from?: string) {
  if (event.button !== 0) return;
  const x0 = event.clientX;
  const y0 = event.clientY;
  const move = (moved: PointerEvent) => {
    if (Math.hypot(moved.clientX - x0, moved.clientY - y0) < reach) return;
    stop();
    const eat = (click: MouseEvent) => {
      click.stopPropagation();
      click.preventDefault();
    };
    window.addEventListener("click", eat, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 400);
    window.getSelection()?.removeAllRanges();
    split.startDrag(view, label, moved.clientX, moved.clientY, done, from);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

function PaneFrame({ col, title, split, native }: { col: SplitCol; title: string; split: Split; native: ReactNode | null }) {
  const view = col.view as PaneView;
  return (
    <>
      <header
        className="split-pane-head"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          // Moving a pane: the drag carries its key so the old place closes.
          dragOut(event, split, view, title, undefined, 8, col.key);
        }}
      >
        <Icon name={view.kind === "agent" ? "sparkles" : "server"} />
        <span className="split-pane-title">{title}</span>
        <button type="button" className="wb-icon ghost" aria-label={tr("Close pane")} data-tip={tr("Close pane")} onClick={() => split.close(col.key)}>
          <Icon name="close" />
        </button>
      </header>
      {/* Drawn in this window: no second copy of the app. */}
      <div className="app-shell wb in-server split-native">
        <div className="instance-body">
          <ErrorBoundary>{native ?? <p className="muted split-native-empty">{tr("This screen can't be shown in a pane.")}</p>}</ErrorBoundary>
        </div>
      </div>
    </>
  );
}

/** The window's panes side by side: `main` is the app itself, the others are panes. */
export function SplitRow({ split, main, titleOf, renderPane }: { split: Split; main: ReactNode; titleOf: (view: PaneView) => string; renderPane?: (view: PaneView, go: (view: PaneView) => void) => ReactNode | null }) {
  const { drag, rowRef } = split;
  const cols = split.cols;
  const total = cols.reduce((sum, one) => sum + one.weight, 0) || 1;

  function resize(event: React.PointerEvent, at: number) {
    event.preventDefault();
    const row = rowRef.current;
    if (!row) return;
    const width = row.getBoundingClientRect().width;
    const start = event.clientX;
    const a = cols[at];
    const b = cols[at + 1];
    const sum = a.weight + b.weight;
    const minA = ((a.view === "main" ? MIN_MAIN : MIN) / width) * total;
    const minB = ((b.view === "main" ? MIN_MAIN : MIN) / width) * total;
    document.body.classList.add("splitting", "split-resizing");
    const move = (moved: PointerEvent) => {
      const delta = ((moved.clientX - start) / width) * total;
      const left = Math.min(sum - minB, Math.max(minA, a.weight + delta));
      split.setCols((list) => list.map((one) => (one.key === a.key ? { ...one, weight: left } : one.key === b.key ? { ...one, weight: sum - left } : one)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("splitting", "split-resizing");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  let preview: { left: number; width: number } | null = null;
  if (drag?.target && rowRef.current) {
    const row = rowRef.current.getBoundingClientRect();
    const el = rowRef.current.querySelector<HTMLElement>(`:scope > [data-split-key="${drag.target.key}"]`);
    if (el) {
      const r = el.getBoundingClientRect();
      const left = r.left - row.left;
      preview =
        drag.target.where === "into"
          ? { left, width: r.width }
          : drag.target.where === "before"
            ? { left, width: r.width / 2 }
            : { left: left + r.width / 2, width: r.width / 2 };
    }
  }

  return (
    <div className="split-row" ref={rowRef}>
      {cols.map((col, at) => (
        <SplitCell key={col.key} col={col} at={at} total={total} split={split} titleOf={titleOf} main={main} onResize={resize} renderPane={renderPane} />
      ))}
      {preview && <div className="split-preview" style={{ left: preview.left + 6, width: Math.max(0, preview.width - 12) }} aria-hidden />}
      {drag && (
        <div className="split-ghost" style={{ left: drag.x + 14, top: drag.y + 14 }} aria-hidden>
          <Icon name={drag.view.kind === "agent" ? "sparkles" : "server"} />
          {drag.label}
        </div>
      )}
    </div>
  );
}

function SplitCell({ col, at, total, split, titleOf, main, onResize, renderPane }: { col: SplitCol; at: number; total: number; split: Split; titleOf: (view: PaneView) => string; main: ReactNode; onResize: (event: React.PointerEvent, at: number) => void; renderPane?: (view: PaneView, go: (view: PaneView) => void) => ReactNode | null }) {
  return (
    <>
      {at > 0 && <div className="split-handle" role="separator" aria-orientation="vertical" aria-label={tr("Resize panes")} onPointerDown={(event) => onResize(event, at - 1)} />}
      <div className={`split-cell ${col.view === "main" ? "main" : "pane"}`} data-split-key={col.key} style={{ flexGrow: col.weight / total, flexBasis: 0 }}>
        {col.view === "main" ? main : <PaneFrame key={`${col.key}:${col.gen ?? 0}`} col={col} title={titleOf(col.view)} split={split} native={renderPane?.(col.view, (next) => split.follow(col.key, next)) ?? null} />}
      </div>
    </>
  );
}
