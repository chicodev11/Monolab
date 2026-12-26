export type Place = { x: number; y: number | null; z: number };

const LAVA_ROOM = 8;

export const nearPlace = (at: { x: number | null; z: number | null }, x: number, z: number) =>
  at.x !== null && at.z !== null && Math.abs(at.x - x) <= LAVA_ROOM + 4 && Math.abs(at.z - z) <= LAVA_ROOM + 4;

export function sendCommand(name: string, dimension: string, { x, y, z }: Place): string {
  const nether = dimension === "minecraft:the_nether";
  const move = y === null ? `spreadplayers ${x + 0.5} ${z + 0.5} 0 ${nether ? `${LAVA_ROOM} under 120` : 1} false ${name}` : `tp ${name} ${x + 0.5} ${y} ${z + 0.5}`;
  return `execute in ${dimension} run ${move}`;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

export function readPlace(x: string, y: string, z: string): Place | null {
  const [left, high, back] = [x, y, z].map((one) => one.trim());
  if (!NUMBER.test(left) || !NUMBER.test(back) || (high && !NUMBER.test(high))) return null;
  if (Math.abs(Number(left)) > 29_999_983 || Math.abs(Number(back)) > 29_999_983) return null;
  return { x: Math.floor(Number(left)), y: high ? Number(high) : null, z: Math.floor(Number(back)) };
}
