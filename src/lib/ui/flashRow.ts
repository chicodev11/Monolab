export function flashRow(selector: string, wait = 4000) {
  const until = performance.now() + wait;
  const look = () => {
    const row = document.querySelector<HTMLElement>(selector);
    if (!row) {
      if (performance.now() < until) window.setTimeout(look, 80);
      return;
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    delete row.dataset.flash;
    void row.offsetWidth;
    row.dataset.flash = "";
    window.setTimeout(() => delete row.dataset.flash, 1800);
  };
  look();
}

export const rowOf = (name: string, value: string) => `[data-${name}="${CSS.escape(value)}"]`;
