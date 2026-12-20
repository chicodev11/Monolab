const STOPS = [2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128].map((gb) => gb * 1024);

export function memoryMarks(top: number): number[] {
  const out: number[] = [];
  for (const one of [...STOPS].reverse()) {
    if (one >= top || (top - one) / top < 0.08) continue;
    if (out.length && (out[out.length - 1] - one) / top < 0.06) continue;
    out.push(one);
  }
  return out.reverse();
}

export function snapMemory(mib: number, top: number): number {
  const near = memoryMarks(top).find((one) => Math.abs(one - mib) <= (top - 512) * 0.015);
  return near ?? mib;
}
