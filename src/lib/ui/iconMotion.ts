const KICKS: [string, string][] = [
  ["lucide-refresh-cw", "icon-spin"],
  ["lucide-rotate-ccw", "icon-spin-back"],
  ["lucide-history", "icon-spin-back"],
  ["lucide-copy", "icon-pop"],
  ["lucide-trash-2", "icon-shake"],
  ["lucide-download", "icon-drop"],
  ["lucide-cloud-upload", "icon-lift"],
  ["lucide-upload", "icon-lift"],
  ["lucide-bell", "icon-ring"],
  ["lucide-play", "icon-nudge"],
  ["lucide-power", "icon-pop"],
];
const LOOPING = new Set(["icon-spin", "icon-spin-back"]);

function quiet() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function waiting(button: Element) {
  return button.matches(":disabled, [aria-busy='true'], .busy, .loading");
}

function kick(icon: SVGElement, name: string, button: Element) {
  if (icon.classList.contains(name)) return;
  icon.classList.add(name);
  const started = Date.now();
  const done = () => {
    icon.classList.remove(name);
    icon.removeEventListener("animationend", done);
    icon.removeEventListener("animationiteration", turned);
  };
  const turned = () => {
    if (!icon.isConnected || !waiting(button) || Date.now() - started > 60_000) done();
  };
  icon.addEventListener(LOOPING.has(name) ? "animationiteration" : "animationend", LOOPING.has(name) ? turned : done);
}

export function watchIconMotion() {
  document.addEventListener(
    "click",
    (event) => {
      if (quiet()) return;
      const button = (event.target as Element | null)?.closest?.("button, [role='button'], a");
      if (!button) return;
      const icon = button.querySelector<SVGElement>("svg.lucide");
      if (!icon) return;
      const found = KICKS.find(([mark]) => icon.classList.contains(mark));
      if (found) kick(icon, found[1], button);
    },
    true,
  );
}
