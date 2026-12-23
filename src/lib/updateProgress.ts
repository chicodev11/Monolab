export function downloadPercent(received: number, total: number | null | undefined): number | undefined {
  if (!total || total <= 0) return undefined;
  return Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
}
