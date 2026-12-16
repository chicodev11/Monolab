import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { ErrorBoundary } from "./ErrorBoundary";
import { tr } from "../../lib/i18n";
import { SPLIT_ON, readSplit, saveSplit, sameView, type PaneView, type SplitCol } from "../../lib/split";

const MIN = 280;
const MIN_MAIN = 480;
const NEW_SHARE = 0.4;

type Target = { key: string; where: "before" | "after" | "into" };
type Drag = { view: PaneView; label: string; from?: string; x: number; y: number; target: Target | null };
type DropResult = "pane" | "main" | "same" | null;
type Undo = { prev: SplitCol[]; label: string };

let seq = 0;
const newKey = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`;
const minOf = (col: SplitCol) => (col.view === "main" ? MIN_MAIN : MIN);

export function useSplit(openInMain: (view: PaneView) => void) {
  const [cols, setCols] = useState<SplitCol[]>(readSplit);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(openInMain);
  openRef.current = openInMain;
  const colsRef = useRef(cols);
  colsRef.current = cols;
  useEffect(() => saveSplit(cols), [cols]);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 900);
    return () => window.clearTimeout(timer);
  }, [flash]);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 6000);
    return () => window.clearTimeout(timer);
  }, [undo]);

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

  function place(list: SplitCol[], view: PaneView, target: Target, from?: string): { next: SplitCol[]; result: DropResult; replaced?: boolean } {
    const twin = list.find((one) => one.view !== "main" && one.key !== from && sameView(one.view, view));
    if (twin && !(target.where === "into" && target.key === twin.key)) {
      setFlash(twin.key);
      return { next: list, result: "same" };
    }
    const next = list.map((one) => ({ ...one }));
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
      if (sameView(aim.view, view)) return { next: list, result: null };
      aim.view = view;
      aim.gen = (aim.gen ?? 0) + 1;
      if (from) remove(from);
      return { next, result: "pane", replaced: true };
    }
    if (from) remove(from);
    const at = next.findIndex((one) => one.key === target.key);
    const width = rowRef.current?.getBoundingClientRect().width || 1600;
    const total = next.reduce((sum, one) => sum + one.weight, 0);
    const floor = (one: SplitCol) => (minOf(one) / width) * total;
    const want = Math.max(next[at].weight * NEW_SHARE, (MIN / width) * total);
    let weight = 0;
    for (const donor of [next[at], ...[...next].sort((a, b) => b.weight - a.weight)]) {
      const give = Math.min(want - weight, Math.max(0, donor.weight - floor(donor)));
      donor.weight -= give;
      weight += give;
      if (weight >= want - 1e-9) break;
    }
    if (!weight) {
      weight = next[at].weight * NEW_SHARE;
      next[at].weight -= weight;
    }
    next.splice(target.where === "before" ? at : at + 1, 0, { key: newKey(), view, weight });
    return { next, result: "pane" };
  }

  function apply(view: PaneView, target: Target, label: string, from?: string): DropResult {
    const before = colsRef.current;
    const placed = place(before, view, target, from);
    if (placed.next !== before) {
      colsRef.current = placed.next;
      setCols(placed.next);
    }
    if (placed.replaced) setUndo({ prev: before, label });
    if (placed.result === "main") openRef.current(view);
    return placed.result;
  }

  function startDrag(view: PaneView, label: string, x: number, y: number, done?: (result: DropResult) => void, from?: string) {
    if (!SPLIT_ON) return;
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
      const result = apply(view, target, label, from);
      done?.(result);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function openBeside(view: PaneView, label: string) {
    if (!SPLIT_ON) return;
    const list = colsRef.current;
    return apply(view, { key: list[list.length - 1].key, where: "after" }, label);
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

  function takeBack() {
    if (!undo) return;
    colsRef.current = undo.prev;
    setCols(undo.prev);
    setUndo(null);
  }

  return { cols, setCols, drag, rowRef, startDrag, openBeside, close, follow, flash, undo, setUndo, takeBack };
}

type Split = ReturnType<typeof useSplit>;

export function dragOut(event: React.PointerEvent, split: Split, view: PaneView, label: string, done?: (result: DropResult) => void, reach = 24, from?: string) {
  if (!SPLIT_ON || event.button !== 0) return;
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

type HeadOf = (view: PaneView, go: (view: PaneView) => void) => ReactNode | null;
type RenderPane = (view: PaneView, go: (view: PaneView) => void) => ReactNode | null;

function PaneFrame({ col, title, split, native, head }: { col: SplitCol; title: string; split: Split; native: ReactNode | null; head: ReactNode | null }) {
  const view = col.view as PaneView;
  return (
    <>
      <header
        className="split-pane-head"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("button, [role='combobox'], .dropdown")) return;
          dragOut(event, split, view, title, undefined, 8, col.key);
        }}
      >
        <Icon name={view.kind === "agent" ? "sparkles" : "server"} />
        {head ?? <span className="split-pane-title">{title}</span>}
        <button type="button" className="wb-icon ghost" aria-label={tr("Close pane")} data-tip={tr("Close pane")} onClick={() => split.close(col.key)}>
          <Icon name="close" />
        </button>
      </header>
      <div className="app-shell wb in-server split-native">
        <div className="instance-body">
          <ErrorBoundary>{native ?? <p className="muted split-native-empty">{tr("This screen can't be shown in a pane.")}</p>}</ErrorBoundary>
        </div>
      </div>
    </>
  );
}

function fitCols(cols: SplitCol[], width: number) {
  const shown = [...cols];
  const hidden: SplitCol[] = [];
  const need = () => shown.reduce((sum, one) => sum + minOf(one), 0);
  while (width > 0 && need() > width) {
    const last = [...shown].reverse().find((one) => one.view !== "main");
    if (!last) break;
    shown.splice(shown.indexOf(last), 1);
    hidden.unshift(last);
  }
  return { shown, hidden };
}

export function SplitRow({ split, main, titleOf, renderPane, headOf }: { split: Split; main: ReactNode; titleOf: (view: PaneView) => string; renderPane?: RenderPane; headOf?: HeadOf }) {
  const { drag, rowRef } = split;
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const look = () => setWidth(row.getBoundingClientRect().width);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(row);
    return () => watch.disconnect();
  }, [rowRef]);
  const { shown: cols, hidden } = fitCols(split.cols, width);
  const total = cols.reduce((sum, one) => sum + one.weight, 0) || 1;

  function bounds(at: number) {
    const a = cols[at];
    const b = cols[at + 1];
    const sum = a.weight + b.weight;
    const w = width || 1;
    return { a, b, sum, minA: (minOf(a) / w) * total, minB: (minOf(b) / w) * total };
  }

  function setPair(at: number, left: number) {
    const { a, b, sum, minA, minB } = bounds(at);
    const next = Math.min(sum - minB, Math.max(minA, left));
    split.setCols((list) => list.map((one) => (one.key === a.key ? { ...one, weight: next } : one.key === b.key ? { ...one, weight: sum - next } : one)));
  }

  function resize(event: React.PointerEvent, at: number) {
    event.preventDefault();
    if (!width) return;
    const start = event.clientX;
    const base = cols[at].weight;
    document.body.classList.add("splitting", "split-resizing");
    const move = (moved: PointerEvent) => setPair(at, base + ((moved.clientX - start) / width) * total);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("splitting", "split-resizing");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function nudge(event: React.KeyboardEvent, at: number) {
    const step = (event.shiftKey ? 0.1 : 0.02) * total;
    if (event.key === "ArrowLeft") setPair(at, cols[at].weight - step);
    else if (event.key === "ArrowRight") setPair(at, cols[at].weight + step);
    else if (event.key === "Home") setPair(at, 0);
    else if (event.key === "End") setPair(at, Infinity);
    else if (event.key === "Enter") setPair(at, bounds(at).sum / 2);
    else return;
    event.preventDefault();
  }

  let preview: { left: number; width: number; text: string } | null = null;
  if (drag?.target && rowRef.current) {
    const row = rowRef.current.getBoundingClientRect();
    const el = rowRef.current.querySelector<HTMLElement>(`:scope > [data-split-key="${drag.target.key}"]`);
    const aim = cols.find((one) => one.key === drag.target!.key);
    if (el && aim) {
      const r = el.getBoundingClientRect();
      const left = r.left - row.left;
      const text =
        drag.target.where !== "into"
          ? tr("New pane here")
          : aim.view === "main"
            ? tr("Open {0} in the main view", [drag.label])
            : tr("Replace this pane with {0}", [drag.label]);
      preview =
        drag.target.where === "into"
          ? { left, width: r.width, text }
          : drag.target.where === "before"
            ? { left, width: r.width / 2, text }
            : { left: left + r.width / 2, width: r.width / 2, text };
    }
  }
  const flip = !!drag && drag.x > window.innerWidth - 300;

  return (
    <div className="split-row" ref={rowRef}>
      {cols.map((col, at) => (
        <SplitCell key={col.key} col={col} at={at} total={total} split={split} titleOf={titleOf} main={col.view === "main" ? main : null} onResize={resize} onNudge={nudge} onEven={(i) => setPair(i, bounds(i).sum / 2)} renderPane={renderPane} headOf={headOf} flash={split.flash === col.key} />
      ))}
      {preview && (
        <div className="split-preview" style={{ left: preview.left + 6, width: Math.max(0, preview.width - 12) }} aria-hidden>
          <span>{preview.text}</span>
        </div>
      )}
      {drag && (
        <div className={`split-ghost ${flip ? "flip" : ""}`} style={{ left: flip ? drag.x - 14 : drag.x + 14, top: drag.y + 14 }} aria-hidden>
          <Icon name={drag.view.kind === "agent" ? "sparkles" : "server"} />
          {drag.label}
        </div>
      )}
      {(hidden.length > 0 || split.undo) && (
        <div className="split-notes" role="status">
          {hidden.length > 0 && (
            <div className="split-note">
              <span>{tr("The window is too narrow, so {0} panes are hidden.", [String(hidden.length)])}</span>
              <button type="button" className="button ghost small" onClick={() => hidden.forEach((one) => split.close(one.key))}>
                {tr("Close them")}
              </button>
            </div>
          )}
          {split.undo && (
            <div className="split-note">
              <span>{tr("Pane changed to {0}.", [split.undo.label])}</span>
              <button type="button" className="button ghost small" onClick={split.takeBack}>
                {tr("Undo")}
              </button>
              <button type="button" className="wb-icon ghost" aria-label={tr("Close")} onClick={() => split.setUndo(null)}>
                <Icon name="close" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SplitCell({ col, at, total, split, titleOf, main, onResize, onNudge, onEven, renderPane, headOf, flash }: { col: SplitCol; at: number; total: number; split: Split; titleOf: (view: PaneView) => string; main: ReactNode; onResize: (event: React.PointerEvent, at: number) => void; onNudge: (event: React.KeyboardEvent, at: number) => void; onEven: (at: number) => void; renderPane?: RenderPane; headOf?: HeadOf; flash: boolean }) {
  const go = (next: PaneView) => split.follow(col.key, next);
  return (
    <>
      {at > 0 && (
        <div
          className="split-handle"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={tr("Resize panes")}
          data-tip={tr("Drag or use the arrow keys. Double-click to make both the same width.")}
          onPointerDown={(event) => onResize(event, at - 1)}
          onKeyDown={(event) => onNudge(event, at - 1)}
          onDoubleClick={() => onEven(at - 1)}
        />
      )}
      <div className={`split-cell ${col.view === "main" ? "main" : "pane"} ${flash ? "flash" : ""}`} data-split-key={col.key} style={{ flexGrow: col.weight / total, flexBasis: 0, minWidth: split.cols.length > 1 ? minOf(col) : 0 }}>
        {col.view === "main" ? main : <PaneFrame key={`${col.key}:${col.gen ?? 0}`} col={col} title={titleOf(col.view)} split={split} native={renderPane?.(col.view, go) ?? null} head={headOf?.(col.view, go) ?? null} />}
      </div>
    </>
  );
}
