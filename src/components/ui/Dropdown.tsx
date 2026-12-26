import { tr } from "../../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { stillMotion } from "../../lib/ui/motion";
import { stepFocus } from "../../lib/ui/stepFocus";

type DropdownOption = { value: string; label: string; hint?: string; mark?: ReactNode };

type Spot = {
  left?: number;
  right?: number;
  width: number;
  maxHeight: number;
  up: boolean;
  top?: number;
  bottom?: number;
  middle: number;
};

const GAP = 8;
const EDGE = 8;

export function Dropdown({
  value,
  options,
  onChange,
  disabled,
  placeholder = tr("Choose"),
  align = "start",
  search,
  className = "",
  label,
  icon,
  why,
  order,
}: {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  align?: "start" | "end";
  search?: string;
  className?: string;
  label?: string;
  icon?: string;
  why?: string;
  order?: { desc: boolean; onChange: (desc: boolean) => void };
}) {
  const [openList, setOpenList] = useState(false);
  const [query, setQuery] = useState("");
  const [spot, setSpot] = useState<Spot | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const widthWas = useRef<number | undefined>(undefined);
  const current = options.find((option) => option.value === value);
  const ordered = !!order;
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? options.filter((option) => option.label.toLowerCase().includes(needle))
    : options;

  useLayoutEffect(() => {
    if (!openList) {
      setSpot(null);
      return;
    }
    const place = () => {
      const box = holder.current?.getBoundingClientRect();
      if (!box) return;
      const below = window.innerHeight - box.bottom - GAP - EDGE;
      const above = box.top - GAP - EDGE;
      const extra = (search ? 48 : 0) + (ordered ? 57 : 0);
      const wanted = Math.min(options.length * 41 + 18, 344) + extra;
      const cap = 344 + extra;
      const up = below < wanted && above > below;
      const room = up ? above : below;
      const end = align === "end";
      let left = Math.min(box.left, window.innerWidth - box.width - EDGE);
      left = Math.max(EDGE, left);
      let right = Math.min(window.innerWidth - box.right, window.innerWidth - box.width - EDGE);
      right = Math.max(EDGE, right);
      setSpot({
        left: end ? undefined : left,
        right: end ? right : undefined,
        width: box.width,
        maxHeight: Math.max(96, Math.min(cap, room)),
        up,
        top: up ? undefined : box.bottom + GAP,
        bottom: up ? window.innerHeight - box.top + GAP : undefined,
        middle: box.left + box.width / 2,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [openList, options.length, align, search, ordered]);

  useLayoutEffect(() => {
    const wide = menu.current?.offsetWidth;
    if (!spot || !wide) return;
    const start = spot.left ?? window.innerWidth - (spot.right ?? 0) - wide;
    menu.current?.style.setProperty("transform-origin", `${spot.middle - start}px ${spot.up ? "calc(100% + 28px)" : "-28px"}`);
    menu.current?.querySelector<HTMLElement>(".menu-arrow")?.style.setProperty("left", `${Math.min(Math.max(spot.middle - start, 18), wide - 18) - 6}px`);
    const over = start + wide - (window.innerWidth - EDGE);
    const under = EDGE - start;
    const move = (key: "left" | "right", value: number) => {
      if (Math.abs((spot[key] ?? 0) - value) > 0.5) setSpot({ ...spot, [key]: value });
    };
    if (over > 0.5 && spot.left !== undefined) move("left", Math.max(EDGE, spot.left - over));
    else if (over > 0.5 && spot.right !== undefined) move("right", Math.max(EDGE, spot.right + over));
    else if (under > 0.5 && spot.right !== undefined) move("right", Math.max(EDGE, spot.right - under));
    else if (under > 0.5 && spot.left !== undefined) move("left", EDGE);
  }, [spot]);

  useLayoutEffect(() => {
    const button = holder.current?.querySelector("button");
    const next = button?.offsetWidth;
    const before = widthWas.current;
    widthWas.current = next;
    if (button && before && next && before !== next && !stillMotion())
      button.animate([{ width: `${before}px` }, { width: `${next}px` }], { duration: 200, easing: "cubic-bezier(0.4, 0, 0.2, 1)" });
  }, [value]);

  useEffect(() => {
    if (!openList) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (holder.current?.contains(target)) return;
      if (menu.current?.contains(target)) return;
      setOpenList(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenList(false);
      else if (menu.current) stepFocus(event, menu.current);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [openList]);

  return (
    <div className={`dropdown ${className} ${openList ? "open" : ""}`} ref={holder}>
      <button
        type="button"
        className="dropdown-trigger"
        disabled={disabled}
        data-tip={disabled ? why : undefined}
        aria-haspopup="listbox"
        aria-expanded={openList}
        onClick={() => {
          setQuery("");
          setOpenList((previous) => !previous);
        }}
      >
        {current?.mark ?? (icon && <Icon name={icon} />)}
        {label && <span className="dropdown-label">{label}</span>}
        <span className={current ? "dropdown-value" : "placeholder"}>
          {current?.label ?? placeholder}
        </span>
        {order && <span className="dropdown-way"><Icon key={order.desc ? "desc" : "asc"} name={order.desc ? "arrow-down" : "arrow-up"} /></span>}
        <Icon name="updown" />
      </button>
      {openList &&
        !disabled &&
        spot &&
        createPortal(
          <div
            ref={menu}
            className={`dropdown-menu ${className} ${align === "end" ? "to-end" : ""} ${spot.up ? "up" : ""} ${search ? "with-search" : ""}`}
            role="listbox"
            style={{
              left: spot.left,
              right: spot.right,
              top: spot.top,
              bottom: spot.bottom,
              minWidth: spot.width,
              maxHeight: spot.maxHeight,
            }}
          >
            <i className="menu-arrow" aria-hidden />
            {search && (
              <label className="search inline-search">
                <Icon name="search" />
                <input
                  autoFocus
                  value={query}
                  placeholder={search}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
            <div className="dropdown-list">
              {shown.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  role="option"
                  aria-selected={option.value === value}
                  className={option.value === value ? "chosen" : ""}
                  onClick={() => {
                    onChange(option.value);
                    if (!order) setOpenList(false);
                  }}
                >
                  {option.mark}
                  <span>{option.label}</span>
                  {option.hint && <small>{option.hint}</small>}
                  {option.value === value && <Icon name="check" />}
                </button>
              ))}
              {!shown.length && <p className="muted">{tr("No matches.")}</p>}
            </div>
            {order && (
              <div className="dropdown-order" role="group" aria-label={tr("Sort direction")}>
                <button type="button" aria-pressed={!order.desc} onClick={() => order.onChange(false)}>
                  <Icon name="arrow-up" />
                  {tr("Ascending")}
                </button>
                <button type="button" aria-pressed={order.desc} onClick={() => order.onChange(true)}>
                  <Icon name="arrow-down" />
                  {tr("Descending")}
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
