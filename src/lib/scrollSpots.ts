export type ScrollSpots = Record<string, number>;

const LIMIT = 2_000;
const STOPS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
let turn = 0;

export function spotOf(target: EventTarget | null): string | null {
  if (!(target instanceof HTMLElement) || !target.closest(".workspace")) return null;
  if (target.closest(".console-output, .cm-editor, .xterm, textarea, .srv-tabs")) return null;
  return target.classList[0] ?? null;
}

export function dropSpots() {
  turn += 1;
}

export function restoreSpots(spots: ScrollSpots | undefined) {
  const mine = ++turn;
  const left = Object.entries(spots ?? {}).filter(([, top]) => top > 0);
  if (!left.length) return;
  const until = performance.now() + LIMIT;
  const finish = () => STOPS.forEach((name) => window.removeEventListener(name, dropSpots, true));
  STOPS.forEach((name) => window.addEventListener(name, dropSpots, { capture: true, passive: true }));
  const attempt = () => {
    if (mine !== turn || !left.length || performance.now() > until) return finish();
    for (let at = left.length - 1; at >= 0; at -= 1) {
      const [name, top] = left[at];
      const box = document.querySelector<HTMLElement>(`.workspace .${CSS.escape(name)}`);
      if (!box) continue;
      box.scrollTop = top;
      if (box.scrollTop >= top - 1) left.splice(at, 1);
    }
    requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
