import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { stepFocus } from "../../lib/ui/stepFocus";
import { useShift } from "../../lib/ui/useShift";

type ContextAct = { label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; onSelect?: () => void };

export type ContextItem =
  | (ContextAct & { shift?: ContextAct; sub?: ContextItem[]; tools?: { label: string; icon: string; danger?: boolean; disabled?: boolean; onSelect: () => void }[] })
  | "-";

const GAP = 8;
const LINGER = 200;

const trimmed = (items: ContextItem[]) =>
  items.filter((one, index) => one !== "-" || (index > 0 && items[index - 1] !== "-" && index < items.length - 1));

function SubMenu({ items, onClose }: { items: ContextItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = box.current;
    const row = menu?.parentElement?.getBoundingClientRect();
    if (!menu || !row) return;
    if (row.right + menu.offsetWidth + GAP * 2 > window.innerWidth) menu.parentElement!.dataset.side = "left";
    const over = row.top - GAP + menu.offsetHeight + GAP - window.innerHeight;
    if (over > 0) menu.style.top = `${-GAP - over}px`;
  }, []);
  return (
    <div ref={box} className="context-menu context-sub" role="menu" data-sub>
      <div className="menu-scroll">
        <MenuRows items={items} onClose={onClose} />
      </div>
    </div>
  );
}

function MenuRows({ items, onClose }: { items: ContextItem[]; onClose: () => void }) {
  const shift = useShift();
  const [open, setOpen] = useState<number | null>(null);
  const wait = useRef(0);
  useEffect(() => () => window.clearTimeout(wait.current), []);
  const show = (index: number | null, now = true) => {
    window.clearTimeout(wait.current);
    if (now) setOpen(index);
    else wait.current = window.setTimeout(() => setOpen(index), LINGER);
  };

  return trimmed(items).map((item, index) => {
    if (item === "-") return <hr key={index} />;
    const one = shift && item.shift ? item.shift : item;
    const main = (
      <button
        type="button"
        role="menuitem"
        className={one.danger ? "danger" : ""}
        disabled={one.disabled}
        aria-haspopup={item.sub ? "menu" : undefined}
        aria-expanded={item.sub ? open === index : undefined}
        onClick={(event) => {
          if (item.sub) {
            show(index);
            return;
          }
          event.stopPropagation();
          onClose();
          one.onSelect?.();
        }}
      >
        <span className="context-icon">{one.icon && <Icon name={one.icon} />}</span>
        <span className="context-label">{one.label}</span>
        {item.sub ? <span className="context-into"><Icon name="chevron" /></span> : one.hint && <kbd>{one.hint}</kbd>}
      </button>
    );
    if (item.sub)
      return (
        <div
          key={index}
          className="context-branch"
          onPointerEnter={() => show(index)}
          onPointerLeave={() => show(null, false)}
          onKeyDown={(event) => {
            const inSub = (event.target as HTMLElement).closest("[data-sub]");
            if (event.key === "ArrowRight" && !inSub) {
              const branch = event.currentTarget;
              show(index);
              requestAnimationFrame(() => branch.querySelector<HTMLElement>("[data-sub] button:not(:disabled)")?.focus());
            } else if (event.key === "ArrowLeft" && inSub) {
              event.currentTarget.querySelector<HTMLElement>("button")?.focus();
              show(null);
            }
          }}
        >
          {main}
          {open === index && <SubMenu items={item.sub} onClose={onClose} />}
        </div>
      );
    if (item.tools)
      return (
        <div key={index} className="context-row">
          {main}
          {item.tools.map((tool) => (
            <button
              key={tool.label}
              type="button"
              role="menuitem"
              className={`context-tool${tool.danger ? " danger" : ""}`}
              aria-label={tool.label}
              data-tip={tool.label}
              disabled={tool.disabled}
              onClick={() => {
                onClose();
                tool.onSelect();
              }}
            >
              <Icon name={tool.icon} />
            </button>
          ))}
        </div>
      );
    return <div key={index} className="context-row">{main}</div>;
  });
}

export function ContextMenu({
  x,
  y,
  from,
  head,
  items,
  onClose,
}: {
  x: number;
  y: number;
  from?: { x: number; y: number };
  head?: ReactNode;
  items: ContextItem[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState({ left: x, top: y, width: 0, up: false });

  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu) return;
    const width = menu.offsetWidth;
    const left = Math.max(GAP, Math.min(x, window.innerWidth - width - GAP));
    const up = y + menu.offsetHeight + GAP > window.innerHeight;
    const edge = from ? 2 * from.y - y : y;
    const top = up ? Math.max(GAP, edge - menu.offsetHeight) : y;
    if (left !== spot.left || top !== spot.top || width !== spot.width || up !== spot.up) setSpot({ left, top, width, up });
  }, [x, y, from, spot]);

  useLayoutEffect(() => {
    const close = (event: Event) => {
      if ((event instanceof MouseEvent) && box.current?.contains(event.target as Node)) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      const sub = document.activeElement?.closest<HTMLElement>("[data-sub]");
      if (box.current) stepFocus(event, sub && box.current.contains(sub) ? sub : box.current);
    };
    window.addEventListener("mousedown", close, true);
    window.addEventListener("wheel", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", key);
    box.current?.focus();
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={box}
      className={`context-menu${spot.up ? " up" : ""}`}
      role="menu"
      tabIndex={-1}
      style={{ left: spot.left, top: spot.top, transformOrigin: `${(from?.x ?? x) - spot.left}px ${(from?.y ?? y) - spot.top}px` }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {from && <i className="menu-arrow" aria-hidden style={{ left: Math.min(Math.max(from.x - spot.left, 18), Math.max(spot.width - 18, 18)) - 6 }} />}
      {head && <div className="menu-head">{head}</div>}
      <MenuRows items={items} onClose={onClose} />
    </div>,
    document.body,
  );
}
