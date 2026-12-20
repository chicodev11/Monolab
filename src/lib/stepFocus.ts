let typed = "";
let typedAt = 0;

export function stepFocus(event: KeyboardEvent, box: HTMLElement) {
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  const letter = !typing && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey;
  if (!letter && !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const inside = box.closest("[data-sub]");
  const items = [...box.querySelectorAll<HTMLElement>("button:not(:disabled)")].filter((one) => one.closest("[data-sub]") === inside);
  if (!items.length) return;
  if (typing && (event.key === "Home" || event.key === "End")) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (letter) {
    const key = event.key.toLowerCase();
    typed = event.timeStamp - typedAt < 600 && typed !== key ? typed + key : key;
    typedAt = event.timeStamp;
    const first = typed.length === 1 ? at + 1 : Math.max(at, 0);
    const turned = items.map((_, index) => items[(first + index) % items.length]);
    turned.find((one) => one.textContent?.trim().toLowerCase().startsWith(typed))?.focus();
    return;
  }
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? at + 1 : at < 0 ? items.length - 1 : at - 1;
  items[(next + items.length) % items.length].focus();
}
