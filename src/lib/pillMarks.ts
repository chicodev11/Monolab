const ROWS = ".ui-tabs, .segmented, .wb-seg:not(.slide), .place-tabs";
const LINES = ".srv-tabs";
const CHOSEN = ':scope > .on, :scope > [aria-selected="true"], :scope > [aria-checked="true"]';

const marks = new WeakMap<HTMLElement, { tab: HTMLElement; x: number; y: number }>();

export function stretch(from: number, to: number): [string, string] {
  return to < from ? ["0ms", "100ms"] : ["100ms", "0ms"];
}

function move(row: HTMLElement, tab: HTMLElement, ready: string) {
  const last = marks.get(row);
  const x = tab.offsetLeft;
  const y = tab.offsetTop;
  marks.set(row, { tab, x, y });
  if (last && last.tab !== tab) {
    const [left, right] = stretch(last.x, x);
    const [top, bottom] = stretch(last.y, y);
    row.style.setProperty("--go-left", left);
    row.style.setProperty("--go-right", right);
    row.style.setProperty("--go-top", top);
    row.style.setProperty("--go-bottom", bottom);
  } else if (last && (last.x !== x || last.y !== y)) row.classList.remove(ready);
}

function clear(row: HTMLElement) {
  row.classList.remove("pill-anim", "pill-ready");
}

function place(row: HTMLElement) {
  if (row.querySelector(":scope > .place-mark")) return;
  const chosen = row.querySelector<HTMLElement>(CHOSEN);
  if (!chosen || chosen.offsetWidth === 0) {
    clear(row);
    return;
  }
  if (!row.classList.contains("pill-anim")) {
    const look = getComputedStyle(chosen);
    const fill = look.backgroundColor;
    if (!fill || fill === "transparent" || fill === "rgba(0, 0, 0, 0)") return;
    row.style.setProperty("--pill-bg", fill);
    row.style.setProperty("--pill-radius", look.borderRadius);
    row.classList.add("pill-anim");
  }
  move(row, chosen, "pill-ready");
  row.style.setProperty("--pill-x", `${chosen.offsetLeft}px`);
  row.style.setProperty("--pill-y", `${chosen.offsetTop}px`);
  row.style.setProperty("--pill-w", `${chosen.offsetWidth}px`);
  row.style.setProperty("--pill-h", `${chosen.offsetHeight}px`);
  if (!row.classList.contains("pill-ready")) requestAnimationFrame(() => row.classList.add("pill-ready"));
}

function underline(row: HTMLElement) {
  const chosen = row.querySelector<HTMLElement>(":scope > .on");
  if (!chosen || chosen.offsetWidth === 0) {
    row.classList.remove("line-anim", "line-ready");
    return;
  }
  row.classList.add("line-anim");
  move(row, chosen, "line-ready");
  row.style.setProperty("--line-x", `${chosen.offsetLeft}px`);
  row.style.setProperty("--line-w", `${chosen.offsetWidth}px`);
  if (!row.classList.contains("line-ready")) requestAnimationFrame(() => row.classList.add("line-ready"));
}

export function watchPillMarks() {
  let queued = false;
  const pass = () => {
    queued = false;
    document.querySelectorAll<HTMLElement>(ROWS).forEach(place);
    document.querySelectorAll<HTMLElement>(LINES).forEach(underline);
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(pass);
  };
  new MutationObserver(queue).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "aria-selected", "aria-checked"],
  });
  window.addEventListener("resize", queue);
  void document.fonts?.ready.then(queue);
  queue();
}
