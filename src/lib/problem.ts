const EVENT = "monolab-problem";

export function tellProblem(cause: unknown) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: cause instanceof Error ? cause.message : String(cause) }));
}

export function onProblem(show: (message: string) => void) {
  const hear = (event: Event) => show((event as CustomEvent<string>).detail);
  window.addEventListener(EVENT, hear);
  return () => window.removeEventListener(EVENT, hear);
}
