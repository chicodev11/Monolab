import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const EDGE = 8;
const GAP = 9;
const WAIT_MS = 350;
const WARM_MS = 400;

export function Tooltip() {
  const [tip, setTip] = useState<{ text: string; box: DOMRect; right?: boolean; instant: boolean } | null>(null);
  const [spot, setSpot] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const node = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let open = false;
    let closedAt = 0;
    let current: HTMLElement | null = null;
    let tipText = "";
    const close = () => {
      if (open) closedAt = performance.now();
      open = false;
      current = null;
      setTip(null);
    };
    const show = (event: MouseEvent) => {
      if (event.buttons) {
        window.clearTimeout(timer);
        close();
        return;
      }
      const host = (event.target as HTMLElement | null)?.closest?.(
        "[data-tip]",
      ) as HTMLElement | null;
      if (host && open && host === current && host.dataset.tip === tipText) return;
      window.clearTimeout(timer);
      if (!host || !host.dataset.tip) {
        close();
        return;
      }
      const text = host.dataset.tip;
      const warm = open || performance.now() - closedAt < WARM_MS;
      const reveal = () => {
        open = true;
        current = host;
        tipText = text;
        setSpot(null);
        setTip({ text, box: host.getBoundingClientRect(), right: host.dataset.tipSide === "right", instant: warm });
      };
      if (warm) reveal();
      else timer = window.setTimeout(reveal, WAIT_MS);
    };
    const hide = () => {
      window.clearTimeout(timer);
      open = false;
      current = null;
      closedAt = 0;
      setTip(null);
    };
    document.addEventListener("mouseover", show);
    document.addEventListener("mousedown", hide);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseover", show);
      document.removeEventListener("mousedown", hide);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !node.current) return;
    const size = { width: node.current.offsetWidth, height: node.current.offsetHeight };
    if (tip.right) {
      const middle = tip.box.top + tip.box.height / 2 - size.height / 2;
      setSpot({ left: tip.box.right + GAP + 4, top: Math.min(Math.max(middle, EDGE), window.innerHeight - size.height - EDGE), below: false });
      return;
    }
    const center = tip.box.left + tip.box.width / 2;
    const left = Math.min(Math.max(center - size.width / 2, EDGE), window.innerWidth - size.width - EDGE);
    const aboveTop = tip.box.top - GAP - size.height;
    const below = aboveTop < EDGE;
    const top = below
      ? Math.min(tip.box.bottom + GAP, window.innerHeight - size.height - EDGE)
      : aboveTop;
    setSpot({ left, top, below });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div
      ref={node}
      className={`tip placed ${spot?.below ? "below" : ""} ${tip.instant ? "instant" : ""}`}
      role="tooltip"
      style={{
        left: spot?.left ?? 0,
        top: spot?.top ?? 0,
        visibility: spot ? "visible" : "hidden",
      }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
