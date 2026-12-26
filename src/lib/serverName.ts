import { tr } from "./i18n";

const DEFAULT = /^(?:Server|\uC11C\uBC84) (\d+)$/;

export function shownServerName(name: string, named?: boolean | null): string {
  if (named) return name;
  const match = DEFAULT.exec(name);
  return match ? tr("Server {0}", [match[1]]) : name;
}

export function withShownNames<T extends { name: string; named?: boolean | null }>(list: T[]): T[] {
  return list.map((one) => {
    const shown = shownServerName(one.name, one.named);
    return shown === one.name ? one : { ...one, name: shown };
  });
}

export function wholeMinutes<T extends { uptimeSeconds?: number | null }>(list: T[]): T[] {
  return list.map((one) => (one.uptimeSeconds && one.uptimeSeconds % 60 ? { ...one, uptimeSeconds: Math.floor(one.uptimeSeconds / 60) * 60 } : one));
}

type Pace = { status: string; ready?: boolean | null; checking?: boolean | null; remoteHost?: string | null; panelHost?: string | null };

export function listPace(list: Pace[]): number | null {
  if (list.some((one) => one.status === "stopping" || (one.status === "running" && !one.ready) || one.checking)) return 1_500;
  if (list.some((one) => one.remoteHost || one.panelHost)) return 3_000;
  return list.some((one) => one.status === "running") ? 5_000 : null;
}
