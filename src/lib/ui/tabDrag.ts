type Start = { button: number; clientX: number; clientY: number };

const BAND = 28;

export function dragTab(start: Start, strip: HTMLElement, id: string, drop: (to: number) => void, leave?: (x: number, y: number) => void) {
  if (start.button !== 0) return;
  const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tool]")];
  const own = tabs.find((one) => one.dataset.tool === id);
  if (!own) return;
  const others = tabs.filter((one) => one !== own);
  let moving = false;
  let to = tabs.indexOf(own);
  const clear = () => {
    for (const one of tabs) delete one.dataset.drop;
    delete own.dataset.dragging;
  };
  const eat = () => {
    const hush = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("click", hush, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", hush, true), 300);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", stop);
    window.removeEventListener("keydown", key, true);
    clear();
  };
  const move = (event: PointerEvent) => {
    if (!moving && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 8) return;
    const box = strip.getBoundingClientRect();
    if (event.clientY < box.top - BAND || event.clientY > box.bottom + BAND) {
      if (!leave) return;
      stop();
      eat();
      leave(event.clientX, event.clientY);
      return;
    }
    moving = true;
    own.dataset.dragging = "";
    if (event.clientX > box.right - 32) strip.scrollLeft += 12;
    else if (event.clientX < box.left + 32) strip.scrollLeft -= 12;
    to = others.filter((one) => {
      const place = one.getBoundingClientRect();
      return event.clientX > place.left + place.width / 2;
    }).length;
    for (const one of others) delete one.dataset.drop;
    const next = others[to];
    if (next) next.dataset.drop = "before";
    else if (others.length) others[others.length - 1].dataset.drop = "after";
  };
  const up = () => {
    const done = moving && to !== tabs.indexOf(own);
    if (moving) eat();
    stop();
    if (done) drop(to);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !moving) return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", stop);
  window.addEventListener("keydown", key, true);
}
