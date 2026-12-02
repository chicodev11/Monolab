import { onMonolink, onWeb } from "./bridge";

/** F2 live: the small part the app needs without loading the editor (liveFile.ts holds the rest). */

/** Live editing runs in the app and in a teammate's window, not on the web panel. */
export const liveSupported = !onWeb || onMonolink;

export function cleanLivePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function liveKey(serverId: string, path: string): string {
  return JSON.stringify([serverId, cleanLivePath(path)]);
}

/** Open live editors by liveKey. */
export const liveSessions = new Map<string, { saved: () => void }>();

/** After a save of path: tells everyone editing it live that the file is saved, when this window was in sync. */
export function liveSaved(serverId: string, path: string) {
  liveSessions.get(liveKey(serverId, path))?.saved();
}
