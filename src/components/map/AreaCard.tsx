import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

const EDGE = 8;
const AWAY = 14;
const HEAD = 36;
const CORNER = 16;

export function placeCard(tip: { from: number; to: number; y: number }, card: { w: number; h: number }, room: { w: number; h: number }) {
  const top = Math.max(EDGE, Math.min(tip.y - HEAD, room.h - card.h - EDGE));
  const arrow = Math.max(CORNER, Math.min(tip.y - top, card.h - CORNER));
  if (tip.to + AWAY + card.w + EDGE <= room.w && tip.to >= 0) return { left: tip.to + AWAY, top, arrow, side: "left" as const };
  if (tip.from - AWAY - card.w >= EDGE && tip.from <= room.w) return { left: tip.from - AWAY - card.w, top, arrow, side: "right" as const };
  return { left: Math.max(EDGE, Math.min(tip.to + AWAY, room.w - card.w - EDGE)), top, arrow, side: null };
}

export function AreaCard({ from, to, y, room, children }: { from: number; to: number; y: number; room: { w: number; h: number }; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [card, setCard] = useState({ w: 280, h: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setCard({ w: element.offsetWidth, h: element.offsetHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const spot = placeCard({ from, to, y }, card, room);
  return (
    <div ref={box} className="map-area-tools map-float-box" style={{ left: spot.left, top: spot.top, maxHeight: Math.max(0, room.h - EDGE * 2) }} onPointerDown={(event) => event.stopPropagation()}>
      {spot.side && <i className={`menu-arrow map-area-arrow ${spot.side}`} aria-hidden style={{ top: spot.arrow - 5 }} />}
      <div className="map-area-scroll">{children}</div>
    </div>
  );
}
