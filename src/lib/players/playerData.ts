export type AdvancementNode = { id: string; parent: string };
export type Spot = { x: number; y: number };
export type CalendarDay = { at: number; seconds: number; ahead: boolean };

export function bareId(id: string): string {
  return id.startsWith("minecraft:") ? id.slice(10) : id;
}

export function plainName(id: string): string {
  return bareId(id)
    .replace(/^.*[:/]/, "")
    .split("_")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

export function rootOf(id: string, byId: Map<string, AdvancementNode>): string {
  const seen = new Set<string>();
  let at = id;
  while (!seen.has(at)) {
    seen.add(at);
    const parent = byId.get(at)?.parent;
    if (!parent || !byId.has(parent)) return at;
    at = parent;
  }
  return id;
}

export function linked(id: string, byId: Map<string, AdvancementNode>, way: "before" | "after"): string[] {
  const above = (from: string) => {
    const path: string[] = [];
    let at = byId.get(from)?.parent;
    while (at && at !== from && byId.has(at) && !path.includes(at)) {
      path.push(at);
      at = byId.get(at)?.parent;
    }
    return path;
  };
  return way === "before" ? above(id).reverse() : [...byId.keys()].filter((one) => one !== id && above(one).includes(id));
}

type Branch = { id: string; y: number; low: number[]; high: number[]; kids: { branch: Branch; shift: number }[] };

export function treeSpots(root: string, nodes: AdvancementNode[]): { spots: Map<string, Spot>; columns: number; rows: number } {
  const kidsOf = new Map<string, string[]>();
  for (const one of nodes) {
    if (!one.parent || one.id === root) continue;
    kidsOf.set(one.parent, [...(kidsOf.get(one.parent) ?? []), one.id]);
  }
  const grow = (id: string): Branch => {
    const low: number[] = [];
    const high: number[] = [];
    const kids: Branch["kids"] = [];
    for (const kid of kidsOf.get(id) ?? []) {
      const branch = grow(kid);
      let shift = kids.length ? -Infinity : 0;
      if (kids.length) branch.low.forEach((value, depth) => {
        if (depth < high.length) shift = Math.max(shift, high[depth] + 1 - value);
      });
      branch.low.forEach((value, depth) => (low[depth] = Math.min(low[depth] ?? Infinity, value + shift)));
      branch.high.forEach((value, depth) => (high[depth] = Math.max(high[depth] ?? -Infinity, value + shift)));
      kids.push({ branch, shift });
    }
    const first = kids[0];
    const last = kids[kids.length - 1];
    const y = first ? (first.branch.y + first.shift + last.branch.y + last.shift) / 2 : 0;
    return { id, y, low: [y, ...low], high: [y, ...high], kids };
  };
  const tree = grow(root);
  const top = Math.min(...tree.low);
  const spots = new Map<string, Spot>();
  const place = (branch: Branch, x: number, shift: number) => {
    spots.set(branch.id, { x, y: branch.y + shift });
    for (const kid of branch.kids) place(kid.branch, x + 1, shift + kid.shift);
  };
  place(tree, 0, -top);
  return { spots, columns: tree.low.length, rows: Math.max(...tree.high) - top + 1 };
}

export function gameTime(text: string): number {
  const found = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2}):?(\d{2})$/.exec(text.trim());
  if (!found) return 0;
  const at = Date.parse(`${found[1]}T${found[2]}${found[3]}:${found[4]}`);
  return Number.isNaN(at) ? 0 : at;
}

function dayStart(at: number): Date {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day;
}

export function playCalendar(sessions: { start: number; end: number }[], now: number, weeks: number, openEnd: number): CalendarDay[][] {
  const perDay = new Map<number, number>();
  for (const one of sessions) {
    let from = one.start * 1000;
    const to = Math.min((one.end || openEnd) * 1000, now);
    while (from < to) {
      const day = dayStart(from);
      const next = new Date(day);
      next.setDate(next.getDate() + 1);
      const until = Math.min(to, next.getTime());
      perDay.set(day.getTime(), (perDay.get(day.getTime()) ?? 0) + (until - from) / 1000);
      from = until;
    }
  }
  const first = dayStart(now);
  first.setDate(first.getDate() - first.getDay() - (weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: 7 }, (_, at) => {
      const day = new Date(first);
      day.setDate(day.getDate() + week * 7 + at);
      return { at: day.getTime(), seconds: Math.round(perDay.get(day.getTime()) ?? 0), ahead: day.getTime() > now };
    }),
  );
}

export function playLevel(seconds: number): 0 | 1 | 2 | 3 | 4 {
  if (seconds <= 0) return 0;
  if (seconds < 1_800) return 1;
  if (seconds < 7_200) return 2;
  return seconds < 18_000 ? 3 : 4;
}
