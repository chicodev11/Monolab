type Start = { button: number; clientX: number; clientY: number };

const inside = (path: string, folder: string) => folder === path || folder.startsWith(`${path}/`);
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

export function canDropInto(paths: readonly string[], folder: string) {
  return paths.some((one) => parentOf(one) !== folder) && !paths.some((one) => inside(one, folder));
}

export function dragRows(start: Start, label: string, paths: string[], drop: (folder: string) => void) {
  if (start.button !== 0) return;
  let ghost: HTMLElement | null = null;
  let over: HTMLElement | null = null;
  const mark = (next: HTMLElement | null) => {
    if (over === next) return;
    if (over) delete over.dataset.drop;
    over = next;
    if (over) over.dataset.drop = "";
  };
  const move = (event: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) return;
      ghost = document.createElement("div");
      ghost.className = "sftp-ghost";
      ghost.style.left = ghost.style.top = "0";
      ghost.textContent = label;
      document.body.append(ghost);
      document.body.classList.add("dragging-card");
    }
    ghost.style.translate = `${event.clientX + 12}px ${event.clientY + 12}px`;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-folder]") ?? null;
    mark(row && canDropInto(paths, row.dataset.folder ?? "") ? row : null);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("keydown", key, true);
    ghost?.remove();
    document.body.classList.remove("dragging-card");
    mark(null);
  };
  const up = () => {
    const folder = over?.dataset.folder;
    if (ghost) {
      const hush = (event: MouseEvent) => event.stopPropagation();
      window.addEventListener("click", hush, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", hush, true), 0);
    }
    stop();
    if (folder !== undefined) drop(folder);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !ghost) return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("keydown", key, true);
}
