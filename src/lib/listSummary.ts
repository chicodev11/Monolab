type Row = { id: string; core: string; status: string; maxMemoryMib: number };
type Load = { cpuPercent: number | null; memoryMib: number };
type Seats = { online: number; names: string[] };

export type ListSummary<T> = {
  all: number;
  live: T[];
  cpu: number;
  online: number;
  names: string[];
  memory: number;
  memoryTop: number;
};

export const isLive = (one: { status: string }) => one.status === "running" || one.status === "stopping";

export function summarize<T extends Row>(servers: T[], loads: Record<string, Load>, seats: Record<string, Seats>, capped: (core: string) => boolean): ListSummary<T> {
  const live = servers.filter(isLive);
  const sum = (list: T[], pick: (one: T) => number) => list.reduce((total, one) => total + pick(one), 0);
  return {
    all: servers.length,
    live,
    cpu: sum(live, (one) => loads[one.id]?.cpuPercent ?? 0),
    online: sum(live, (one) => seats[one.id]?.online ?? 0),
    names: [...new Set(live.flatMap((one) => seats[one.id]?.names ?? []))],
    memory: sum(live, (one) => loads[one.id]?.memoryMib ?? 0),
    memoryTop: sum(live.length ? live : servers, (one) => (capped(one.core) ? one.maxMemoryMib : 0)),
  };
}

export function atPlace(one: { remoteHost?: string | null; panelHost?: string | null }, place: string): boolean {
  if (place === "local") return !one.remoteHost && !one.panelHost;
  return place.startsWith("panel:") ? one.panelHost === place.slice(6) : one.remoteHost === place;
}
