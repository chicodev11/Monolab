export function keepSameLive<T extends { at: number } | null>(old: T, next: T): T {
  if (!old || !next) return next;
  try {
    return JSON.stringify({ ...old, at: 0 }) === JSON.stringify({ ...next, at: 0 }) ? old : next;
  } catch {
    return next;
  }
}

export function keepSame<T>(old: T, next: T): T {
  if (old === next) return old;
  try {
    return JSON.stringify(old) === JSON.stringify(next) ? old : next;
  } catch {
    return next;
  }
}
