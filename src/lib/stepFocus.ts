export function stepFocus(event: KeyboardEvent, box: HTMLElement) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = [...box.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  if (!items.length) return;
  const typing = event.target instanceof HTMLInputElement;
  if (typing && (event.key === "Home" || event.key === "End")) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? at + 1 : at < 0 ? items.length - 1 : at - 1;
  items[(next + items.length) % items.length].focus();
}
