import { useEffect, useMemo, useRef, useState } from "react";
import { tr } from "../lib/i18n";
import { Icon } from "./ui/Icon";

export type PaletteItem = { id: string; label: string; group: string; icon: string; hint?: string; run: () => void };

/** Ctrl+K (R3, F4): find a tab, a setting or an action by name and run it, also ones basic mode hides. */
export function CommandPalette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Focus the field even when Ctrl+K came while a menu still held focus; Esc closes from anywhere.
  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((one) => {
      const text = `${one.label} ${one.group} ${one.hint ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [items, query]);
  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const run = (one: PaletteItem | undefined) => {
    if (!one) return;
    onClose();
    one.run();
  };
  return (
    <div className="palette-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label={tr("Find a command")}>
        <label className="palette-search">
          <Icon name="search" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            placeholder={tr("Type a tab, setting or action")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setAt((was) => Math.min(shown.length - 1, was + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setAt((was) => Math.max(0, was - 1));
              } else if (event.key === "Enter") run(shown[at]);
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <ul className="palette-list" ref={listRef} role="listbox">
          {shown.map((one, index) => (
            <li key={one.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === at}
                data-index={index}
                className={index === at ? "on" : ""}
                onPointerMove={() => setAt(index)}
                onClick={() => run(one)}
              >
                <Icon name={one.icon} />
                <span>{one.label}</span>
                <small>{one.hint ?? one.group}</small>
              </button>
            </li>
          ))}
          {!shown.length && <li className="palette-empty">{tr("Nothing matches.")}</li>}
        </ul>
      </div>
    </div>
  );
}
