const ROWS = ".ui-tabs, .segmented, .wb-seg, .place-tabs, .srv-tabs, .wb-chips, .log-levels";
const INSET = 16;
const SHORTEST = 28;

export function clampLeft(left: number, client: number, scroll: number): number {
  return Math.max(0, Math.min(scroll - client, left));
}

export function glideStep(now: number, goal: number, ms: number): number {
  const next = goal + (now - goal) * Math.exp(-ms / 70);
  return Math.abs(goal - next) < 0.5 ? goal : next;
}

export function thumbOf(client: number, scroll: number, left: number): { x: number; width: number; room: number } {
  const track = Math.max(0, client - INSET * 2);
  const width = Math.min(track, Math.max(SHORTEST, (track * client) / scroll));
  const room = track - width;
  const part = scroll > client ? left / (scroll - client) : 0;
  return { x: INSET + room * part, width, room };
}

const goals = new WeakMap<HTMLElement, number>();

function calm() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function overflows(row: HTMLElement) {
  return row.scrollWidth > row.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(row).overflowX);
}

function glideTo(row: HTMLElement, left: number) {
  const goal = clampLeft(left, row.clientWidth, row.scrollWidth);
  if (calm()) {
    row.scrollLeft = goal;
    return;
  }
  const moving = goals.has(row);
  goals.set(row, goal);
  if (moving) return;
  let at = row.scrollLeft;
  let last = performance.now();
  const step = (time: number) => {
    const to = goals.get(row);
    if (to === undefined || !row.isConnected) {
      goals.delete(row);
      return;
    }
    at = glideStep(at, to, Math.max(0, time - last));
    last = time;
    row.scrollLeft = at;
    if (at === to) goals.delete(row);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function showInRow(row: HTMLElement | null, chosen = ".on") {
  const tab = row?.querySelector<HTMLElement>(chosen);
  if (!row || !tab || !overflows(row)) return;
  const shift = tab.getBoundingClientRect().left - row.getBoundingClientRect().left;
  glideTo(row, row.scrollLeft + shift - (row.clientWidth - tab.offsetWidth) / 2);
}

export function watchWheelRows() {
  const bar = document.createElement("div");
  bar.className = "row-bar";
  bar.setAttribute("aria-hidden", "true");
  document.body.append(bar);
  let shown: HTMLElement | null = null;
  let drag: { x: number; left: number } | null = null;

  const rowAt = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(ROWS) : null);
  const draw = () => {
    if (!shown) return;
    if (!shown.isConnected || !overflows(shown)) {
      hide();
      return;
    }
    const box = shown.getBoundingClientRect();
    const thumb = thumbOf(shown.clientWidth, shown.scrollWidth, shown.scrollLeft);
    bar.style.width = `${thumb.width}px`;
    bar.style.transform = `translate(${box.left + thumb.x}px, ${box.bottom - 7}px)`;
    bar.classList.add("shown");
  };
  const hide = () => {
    shown = null;
    drag = null;
    bar.classList.remove("shown");
  };

  document.addEventListener(
    "wheel",
    (event) => {
      const row = event.target === bar ? shown : rowAt(event.target);
      if (!row || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || !overflows(row)) return;
      const from = goals.get(row) ?? row.scrollLeft;
      const by = event.deltaMode === 1 ? event.deltaY * 32 : event.deltaY;
      const goal = clampLeft(from + by, row.clientWidth, row.scrollWidth);
      event.preventDefault();
      if (Math.abs(goal - from) >= 1) glideTo(row, goal);
    },
    { passive: false },
  );
  document.addEventListener("pointerover", (event) => {
    if (drag || event.target === bar) return;
    const row = rowAt(event.target);
    if (!row || !overflows(row)) {
      if (shown) hide();
      return;
    }
    shown = row;
    draw();
  });
  document.documentElement.addEventListener("pointerleave", () => !drag && hide());
  document.addEventListener("scroll", draw, true);
  window.addEventListener("resize", draw);
  bar.addEventListener("pointerdown", (event) => {
    if (!shown || event.button !== 0) return;
    event.preventDefault();
    goals.delete(shown);
    drag = { x: event.clientX, left: shown.scrollLeft };
    bar.setPointerCapture(event.pointerId);
  });
  bar.addEventListener("pointermove", (event) => {
    if (!drag || !shown) return;
    const { room } = thumbOf(shown.clientWidth, shown.scrollWidth, 0);
    if (room > 0) shown.scrollLeft = drag.left + ((event.clientX - drag.x) * (shown.scrollWidth - shown.clientWidth)) / room;
  });
  const drop = () => {
    drag = null;
  };
  bar.addEventListener("pointerup", drop);
  bar.addEventListener("pointercancel", drop);
}
