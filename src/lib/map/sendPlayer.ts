type Place = { x: number; y: number | null; z: number };

export function sendCommand(name: string, dimension: string, { x, y, z }: Place): string {
  const under = dimension === "minecraft:the_nether" ? "under 120 " : "";
  const move = y === null ? `spreadplayers ${x + 0.5} ${z + 0.5} 0 1 ${under}false ${name}` : `tp ${name} ${x + 0.5} ${y} ${z + 0.5}`;
  return `execute in ${dimension} run ${move}`;
}

export function readPlace(text: string): Place | null {
  const parts = text.trim().split(/[\s,]+/);
  if (parts.length < 2 || parts.length > 3 || parts.some((one) => !/^-?\d+(\.\d+)?$/.test(one))) return null;
  const numbers = parts.map(Number);
  const z = numbers[numbers.length - 1];
  if (Math.abs(numbers[0]) > 29_999_983 || Math.abs(z) > 29_999_983) return null;
  return { x: Math.floor(numbers[0]), y: numbers.length === 3 ? numbers[1] : null, z: Math.floor(z) };
}
