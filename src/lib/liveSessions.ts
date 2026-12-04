import { onMonolink, onWeb } from "./bridge";

export const liveSupported = !onWeb || onMonolink;

export function cleanLivePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function liveKey(serverId: string, path: string): string {
  return JSON.stringify([serverId, cleanLivePath(path)]);
}

export const liveSessions = new Map<string, { saved: () => void }>();

export function liveSaved(serverId: string, path: string) {
  liveSessions.get(liveKey(serverId, path))?.saved();
}
