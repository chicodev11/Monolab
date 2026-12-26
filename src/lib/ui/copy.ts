export const COPIED = "monolab:copied";

export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
  window.dispatchEvent(new Event(COPIED));
}
