export type Limits = { least?: number; most?: number; whole?: boolean };

export function within(value: number, { least, most, whole }: Limits): number {
  const read = whole ? Math.round(value) : value;
  return Math.min(most ?? Number.MAX_SAFE_INTEGER, Math.max(least ?? -Number.MAX_SAFE_INTEGER, read));
}

export function typedNumber(raw: string, limits: Limits): { value: number; fits: boolean } | null {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) return null;
  const kept = within(value, limits);
  return { value: kept, fits: kept === (limits.whole ? Math.round(value) : value) };
}

export function namesFrom(text: string): string[] {
  return text
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);
}

export const tidyNames = (text: string) => namesFrom(text).join(", ");

export function pipeLines(text: string): string[] {
  return text.split("|").map((one) => one.trim());
}

function rowsOf(text: string): string[][] {
  return text
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([first]) => first);
}

export function enchantsFrom(text: string): Record<string, number> {
  return Object.fromEntries(rowsOf(text).map(([name, level]) => [name.toLowerCase(), Math.max(1, Math.round(Number(level) || 1))]));
}

export function layersFrom(text: string): { block: string; height: number }[] {
  return rowsOf(text).map(([block, height]) => ({ block, height: Math.max(1, Math.round(Number(height) || 1)) }));
}

export function rulesFrom(text: string): Record<string, string | number | boolean> {
  return Object.fromEntries(
    rowsOf(text).map(([name, value = ""]) => [name, value === "true" ? true : value === "false" ? false : value !== "" && Number.isFinite(Number(value)) ? Number(value) : value]),
  );
}

export const pairsText = (pairs: Record<string, unknown>) =>
  Object.entries(pairs)
    .map(([name, value]) => `${name} ${String(value)}`)
    .join("\n");

export const layersText = (layers: { block: string; height: number }[]) => layers.map((one) => `${one.block} ${one.height}`).join("\n");
