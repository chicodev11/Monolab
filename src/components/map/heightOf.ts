export function heightOf(wanted: number, low: number, high: number): number | null {
  return wanted >= high ? null : Math.max(low, wanted);
}
