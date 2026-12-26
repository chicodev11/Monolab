const BUKKIT = /paper|folia|purpur|spigot|bukkit|leaf|pufferfish/i;
const ARMOR: Record<number, string> = { 100: "armor.feet", 101: "armor.legs", 102: "armor.chest", 103: "armor.head", [-106]: "weapon.offhand" };

export const MOST_GIVEN = 6400;

type Kind = { core: string; version: string };

export function slotPlace(slot: number, ender: boolean): string | null {
  if (!Number.isInteger(slot)) return null;
  if (ender) return slot >= 0 && slot < 27 ? `enderchest.${slot}` : null;
  if (slot >= 0 && slot < 9) return `hotbar.${slot}`;
  if (slot >= 9 && slot < 36) return `inventory.${slot - 9}`;
  return ARMOR[slot] ?? null;
}

export function checksSlots({ core, version }: Kind): boolean {
  if (/pumpkin/i.test(core)) return false;
  const [major, minor, patch] = version.split(/[.-]/).map(Number);
  return major > 1 || (major === 1 && (minor > 20 || (minor === 20 && (patch || 0) >= 5)));
}

const command = (kind: Kind, name: string) => (BUKKIT.test(kind.core) ? `minecraft:${name}` : name);
const goodName = (name: string) => /^[\w.*-]{1,32}$/.test(name);
export const goodItem = (id: string) => /^([a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(id);

export function takeLine(kind: Kind, player: string, item: { id: string; slot: number; count: number }, ender: boolean, count: number): string | null {
  if (!goodName(player) || !goodItem(item.id) || !Number.isInteger(count) || count < 1) return null;
  const place = slotPlace(item.slot, ender);
  if (place && checksSlots(kind)) {
    const same = `${command(kind, "execute")} if items entity ${player} ${place} ${item.id} run item`;
    if (count >= item.count) return `${same} replace entity ${player} ${place} with minecraft:air`;
    return `${same} modify entity ${player} ${place} {function:"minecraft:set_count",count:${-count},add:true}`;
  }
  return ender ? null : `${command(kind, "clear")} ${player} ${item.id} ${Math.min(count, item.count)}`;
}

export function giveLine(kind: Kind, player: string, id: string, count: number): string | null {
  if (!goodName(player) || !goodItem(id) || !Number.isInteger(count) || count < 1 || count > MOST_GIVEN) return null;
  return `${command(kind, "give")} ${player} ${id.includes(":") ? id : `minecraft:${id}`} ${count}`;
}
