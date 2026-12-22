export type Open = { kind: string; id: string; text: string; hash: string; edited: string | null };

export function edited(now: Open | null, next: string): Open | null {
  return now && { ...now, edited: next === now.text ? null : next };
}

export function isDirty(now: Open | null): boolean {
  return now !== null && now.edited !== null && now.edited !== now.text;
}

export function afterSave(now: Open | null, sent: Open, hash: string): Open | null {
  if (!now || now.kind !== sent.kind || now.id !== sent.id || sent.edited === null) return now;
  const typed = now.edited ?? now.text;
  return { ...now, text: sent.edited, hash, edited: typed === sent.edited ? null : typed };
}
