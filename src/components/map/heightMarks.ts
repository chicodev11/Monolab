const STEPS = [8, 16, 32, 64, 128, 256, 512];

export function heightMarks(low: number, high: number, most = 8): { y: number; at: number }[] {
  const span = high - low;
  if (span <= 0) return [];
  const step = STEPS.find((one) => span / one <= most) ?? STEPS[STEPS.length - 1];
  const marks = [];
  for (let y = Math.ceil(low / step) * step; y < high; y += step) marks.push({ y, at: (y - low) / span });
  return marks;
}
