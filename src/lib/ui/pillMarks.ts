const ROWS = ".ui-tabs, .segmented, .wb-seg, .place-tabs, .srv-tabs";
const CHOSEN = ':scope > .on, :scope > [aria-selected="true"], :scope > [aria-checked="true"]';

const marks = new WeakMap<HTMLElement, { tab: HTMLElement; x: number; y: number }>();

export function stretch(from: number, to: number): [string, string] {
  return to < from ? ["0ms", "100ms"] : ["100ms", "0ms"];
}

function move(row: HTMLElement, tab: HTMLElement) {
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
  } else if (last && (last.x !== x || last.y !== y)) row.classList.remove("pill-ready");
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
  const spot = { x: chosen.offsetLeft, y: chosen.offsetTop, w: chosen.offsetWidth, h: chosen.offsetHeight };
  move(row, chosen);
  for (const [side, size] of Object.entries(spot)) {
    if (row.style.getPropertyValue(`--pill-${side}`) !== `${size}px`) row.style.setProperty(`--pill-${side}`, `${size}px`);
  }
  if (!row.classList.contains("pill-ready")) requestAnimationFrame(() => row.classList.add("pill-ready"));
}

const holdsRow = (node: Node) => node instanceof Element && (node.matches(ROWS) || node.querySelector(ROWS) !== null);

export function touchesRow({ target, addedNodes }: Pick<MutationRecord, "target" | "addedNodes">): boolean {
  if (target instanceof Element && target.closest(ROWS)) return true;
  return [...addedNodes].some(holdsRow);
}

export function watchPillMarks() {
  let queued = false;
  const seen = new WeakSet<HTMLElement>();
  const sizes = new ResizeObserver(() => queue());
  const pass = () => {
    queued = false;
    document.querySelectorAll<HTMLElement>(ROWS).forEach((row) => {
      if (!seen.has(row)) {
        seen.add(row);
        sizes.observe(row);
      }
      place(row);
    });
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(pass);
  };
  new MutationObserver((records) => !queued && records.some(touchesRow) && queue()).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "aria-selected", "aria-checked"],
  });
  window.addEventListener("resize", queue);
  void document.fonts?.ready.then(queue);
  queue();
}
