import { flushSync } from "react-dom";

const GLIDE = "cubic-bezier(0.4, 0, 0.2, 1)";
const DIALOG = ".modal-backdrop:not(.as-panel)";
const BAR = ".file-float, .save-bar";
const POP = ".dropdown-menu, .context-menu, .task-panel";
const TIP = ".tip.placed";
const STACK = ".toast-stack";
const EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";
const POP_MS = 125;
const TIP_MS = 80;
const STACK_MS = 250;
const ROW = ".list-toolbar, .list-filters, .wb-head, div.wb-run";
const ROW_ITEM = "button, .wb-split";
const SIZED = `${DIALOG} > :is(section, form, div), .ch-dialog, .task-panel`;
const SIZE_MS = 200;
const SIZE_MIN = 8;
const GROWS = ["height", "blockSize", "maxHeight", "minHeight", "gridTemplateRows"];
const LEAVE_MS = 160;
const ROW_MS = 200;
const GATHER_MS = 500;
const GATHER_FADE = 250;
const GATHER_MAX = 12;

export function stillMotion() {
  return typeof window === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function dialogOffset(x: number, y: number, width: number, height: number) {
  return { x: Math.round((x - width / 2) / 16), y: Math.round((y - height / 2) / 16) };
}

function aim(x: string, y: string) {
  const style = document.documentElement.style;
  style.setProperty("--dialog-x", x);
  style.setProperty("--dialog-y", y);
}

const scrolled = new WeakMap<Element, number>();

function copyOf(node: HTMLElement) {
  const copy = node.cloneNode(true) as HTMLElement;
  const before = [node, ...node.querySelectorAll<HTMLElement>("*")];
  const after = [copy, ...copy.querySelectorAll<HTMLElement>("*")];
  after.forEach((one, at) => {
    const from = before[at];
    if (from instanceof HTMLCanvasElement && one instanceof HTMLCanvasElement && from.width && from.height) {
      one.getContext("2d")?.drawImage(from, 0, 0);
    }
    if ((from instanceof HTMLInputElement && one instanceof HTMLInputElement) || (from instanceof HTMLTextAreaElement && one instanceof HTMLTextAreaElement)) {
      one.value = from.value;
    }
    for (const name of ["id", "role", "aria-modal", "autofocus", "name"]) one.removeAttribute(name);
  });
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("leaving");
  return { copy, settle: () => after.forEach((one, at) => {
    const top = scrolled.get(before[at]);
    if (top) one.scrollTop = top;
  }) };
}

function leave(node: HTMLElement, parent: Node, next: Node | null, ms: number, play: (copy: HTMLElement) => void) {
  const { copy, settle } = copyOf(node);
  parent.insertBefore(copy, next?.parentNode === parent ? next : null);
  settle();
  play(copy);
  window.setTimeout(() => copy.remove(), ms);
}

function squeeze(node: HTMLElement) {
  const look = getComputedStyle(node);
  const gap = parseFloat(getComputedStyle(node.parentElement ?? node).columnGap) || 0;
  return {
    shut: { maxWidth: "0px", minWidth: "0px", paddingLeft: "0px", paddingRight: "0px", marginLeft: `-${gap}px`, opacity: 0, overflow: "hidden" },
    open: {
      maxWidth: `${node.offsetWidth}px`,
      minWidth: "0px",
      paddingLeft: look.paddingLeft,
      paddingRight: look.paddingRight,
      marginLeft: look.marginLeft,
      opacity: look.opacity,
      overflow: "hidden",
    },
  };
}

function settleDialogs(gone: { node: HTMLElement; parent: Node; next: Node | null }[]) {
  if (!gone.length || document.querySelector(`${DIALOG}:not(.leaving)`)) return;
  for (const { node, parent, next } of gone) {
    leave(node, parent, next, LEAVE_MS, (copy) => {
      copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: "ease-out", fill: "forwards" });
      copy.firstElementChild?.animate([{ scale: 1 }, { scale: 0.97 }], { duration: LEAVE_MS, easing: "ease-out", fill: "forwards" });
    });
  }
}

const places = new WeakMap<Element, number>();

function slideOut(copy: HTMLElement) {
  const gap = parseFloat(getComputedStyle(copy.parentElement ?? copy).rowGap) || 0;
  const height = copy.offsetHeight;
  copy.style.overflow = "hidden";
  copy.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "100% 0", offset: 0.6 }, { opacity: 0, translate: "100% 0" }], {
    duration: STACK_MS,
    easing: "ease-out",
    fill: "forwards",
  });
  copy.animate(
    [
      { height: `${height}px`, minHeight: "0px", marginBottom: "0px" },
      { height: "0px", minHeight: "0px", paddingTop: "0px", paddingBottom: "0px", borderWidth: "0px", marginBottom: `-${gap}px` },
    ],
    { duration: STACK_MS, easing: GLIDE, fill: "forwards" },
  );
}

function settleStack(glide: boolean) {
  const stack = document.querySelector(STACK);
  if (!stack) return;
  for (const one of stack.children) {
    if (!(one instanceof HTMLElement)) continue;
    const before = places.get(one);
    const now = one.offsetTop;
    places.set(one, now);
    if (!glide || before === undefined || before === now || one.classList.contains("leaving")) continue;
    one.animate([{ translate: `0 ${before - now}px` }, { translate: "0 0" }], { duration: STACK_MS, easing: "ease-in-out" });
  }
}

type Size = { width: number; height: number; view: string; moving: boolean };
const sizes = new WeakMap<Element, Size>();

export function sizeJumps(before: { width: number; height: number }, now: { width: number; height: number }) {
  return Math.abs(before.width - now.width) >= SIZE_MIN || Math.abs(before.height - now.height) >= SIZE_MIN;
}

function growsInside(box: HTMLElement) {
  return box.getAnimations({ subtree: true }).some((one) => {
    if (one.playState !== "running" || !(one.effect instanceof KeyframeEffect) || one.effect.target === box) return false;
    return one.effect.getKeyframes().some((frame) => GROWS.some((name) => name in frame));
  });
}

function fitsWhole(box: HTMLElement) {
  return [...box.querySelectorAll<HTMLElement>(":scope > *, :scope > * > *, :scope > * > * > *")].filter(
    (one) => one.scrollHeight <= one.clientHeight && /auto|scroll/.test(getComputedStyle(one).overflowY),
  );
}

function resized(box: HTMLElement) {
  const now = { width: box.offsetWidth, height: box.offsetHeight, view: `${window.innerWidth}x${window.innerHeight}`, moving: false };
  const before = sizes.get(box);
  if (before?.moving) return;
  sizes.set(box, now);
  if (!before || !before.height || !now.height || before.view !== now.view || !sizeJumps(before, now)) return;
  if (stillMotion() || !box.matches(SIZED) || box.closest(".leaving") || growsInside(box)) return;
  const timing = { duration: SIZE_MS, easing: GLIDE };
  const still = fitsWhole(box).map((one) => one.animate([{ overflowY: "hidden" }, { overflowY: "hidden" }], timing));
  const size = (one: { width: number; height: number }) => ({
    width: `${one.width}px`,
    height: `${one.height}px`,
    minHeight: "0px",
    overflow: "hidden",
  });
  now.moving = true;
  const play = box.animate([size(before), size(now)], timing);
  const done = () => {
    now.moving = false;
    still.forEach((one) => one.cancel());
  };
  play.onfinish = done;
  play.oncancel = done;
}

const sizeWatch =
  typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver((entries) => {
        for (const { target } of entries) if (target instanceof HTMLElement) resized(target);
      });

function watchSizes() {
  document.querySelectorAll<HTMLElement>(SIZED).forEach((box) => sizeWatch?.observe(box));
}

function watchLeaving(records: MutationRecord[]) {
  if (records.some(({ addedNodes }) => addedNodes.length > 0)) watchSizes();
  if (stillMotion()) return;
  const fresh = new Set<Node>();
  for (const record of records) record.addedNodes.forEach((node) => fresh.add(node));
  const dialogs: { node: HTMLElement; parent: Node; next: Node | null }[] = [];
  for (const { target, addedNodes, removedNodes, nextSibling } of records) {
    if (!(target instanceof HTMLElement) || !target.isConnected || target.closest(".leaving")) continue;
    const row = target.matches(ROW);
    for (const node of removedNodes) {
      if (!(node instanceof HTMLElement) || node.isConnected || node.classList.contains("leaving")) continue;
      if (node.matches(DIALOG)) dialogs.push({ node, parent: target, next: nextSibling });
      else if (node.matches(POP)) {
        if (document.querySelector(`:is(${POP}):not(.leaving)`)) continue;
        leave(node, target, nextSibling, POP_MS, (copy) =>
          copy.animate([{ opacity: 1, scale: "1 1" }, { opacity: 0, scale: "0.9 0.3" }], { duration: POP_MS, easing: EXPO, fill: "forwards" }),
        );
      } else if (node.matches(TIP)) {
        leave(node, target, nextSibling, TIP_MS, (copy) =>
          copy.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 1.1 }], { duration: TIP_MS, easing: "ease-out", fill: "forwards" }),
        );
      } else if (node.matches(BAR)) {
        leave(node, target, nextSibling, LEAVE_MS, (copy) =>
          copy.animate([{ opacity: 1, scale: 1, translate: "0 0" }, { opacity: 0, scale: 0.96, translate: "0 4px" }], { duration: LEAVE_MS, easing: "ease", fill: "forwards" }),
        );
      } else if (target.matches(STACK)) {
        leave(node, target, nextSibling, STACK_MS, slideOut);
      } else if (row && node.matches(ROW_ITEM)) {
        leave(node, target, nextSibling, ROW_MS, (copy) => {
          const { shut, open } = squeeze(copy);
          copy.animate([open, shut], { duration: ROW_MS, easing: GLIDE, fill: "forwards" });
        });
      }
    }
    if (!row || [...fresh].some((node) => node !== target && node.contains(target)) || fresh.has(target)) continue;
    for (const node of addedNodes) {
      if (!(node instanceof HTMLElement) || !node.isConnected || !node.matches(ROW_ITEM) || node.classList.contains("leaving")) continue;
      const { shut, open } = squeeze(node);
      node.animate([shut, open], { duration: ROW_MS, easing: GLIDE });
    }
  }
  settleDialogs(dialogs);
  const stacked = records.filter(({ target }) => target instanceof Element && target.matches(STACK));
  if (stacked.length) settleStack(!stacked.some(({ removedNodes }) => removedNodes.length > 0));
}

export function watchMotion() {
  document.addEventListener(
    "pointerdown",
    (event) => {
      const from = dialogOffset(event.clientX, event.clientY, window.innerWidth, window.innerHeight);
      aim(`${from.x}px`, `${from.y}px`);
    },
    true,
  );
  document.addEventListener("keydown", () => aim("0px", "6px"), true);
  document.addEventListener(
    "scroll",
    (event) => {
      if (event.target instanceof HTMLElement && event.target.closest(DIALOG)) scrolled.set(event.target, event.target.scrollTop);
    },
    true,
  );
  new MutationObserver(watchLeaving).observe(document.body, { childList: true, subtree: true });
}

export function turnPage(way: "next" | "back", change: () => void) {
  const root = document.documentElement;
  if (stillMotion() || !document.startViewTransition || document.hidden) {
    change();
    return;
  }
  root.dataset.turning = way;
  const turn = document.startViewTransition(() => flushSync(change));
  void turn.finished.finally(() => {
    if (root.dataset.turning === way) delete root.dataset.turning;
  });
}

export function gatherTo(sources: HTMLElement[], x: number, y: number, dx = 0, dy = 0) {
  if (stillMotion() || sources.length < 2) return;
  const layer = document.createElement("div");
  layer.className = "gather-layer";
  layer.setAttribute("aria-hidden", "true");
  const parts = sources.slice(0, GATHER_MAX).map((source, at) => {
    const rect = source.getBoundingClientRect();
    const copy = source.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.style.width = `${rect.width}px`;
    copy.style.height = `${rect.height}px`;
    layer.append(copy);
    return { copy, at, left: rect.left, top: rect.top, half: rect.width / 2, tall: rect.height / 2 };
  });
  document.body.append(layer);
  const pointer = { x, y };
  const follow = (event: PointerEvent) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  };
  const start = performance.now();
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("pointermove", follow);
    window.removeEventListener("pointerup", stop);
    layer.remove();
  };
  const step = (now: number) => {
    const passed = now - start;
    layer.style.opacity = String(Math.min(1, Math.max(0, (GATHER_MS - passed) / GATHER_FADE)));
    for (const part of parts) {
      const share = Math.min(1, Math.max(0, (passed - part.at * 10) / GATHER_MS));
      const eased = 1 - (1 - share) ** 4;
      const left = part.left + (pointer.x + dx - part.half - part.left) * eased;
      const top = part.top + (pointer.y + dy - part.tall - part.top) * eased;
      part.copy.style.transform = `translate3d(${left}px, ${top}px, 0) scale(${1 - 0.7 * eased})`;
    }
    if (passed < GATHER_MS) frame = requestAnimationFrame(step);
    else stop();
  };
  window.addEventListener("pointermove", follow);
  window.addEventListener("pointerup", stop);
  step(start);
}
