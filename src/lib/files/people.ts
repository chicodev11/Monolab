import { useEffect, useSyncExternalStore } from "react";
import { call, onMonolink, onWeb } from "../bridge";
import { tr } from "../i18n";

export type Face = { who: string; handle: string; avatar: string | null };
export type Faces = ReadonlyMap<string, Face>;

const KEEP_MS = 60_000;
const NONE: Faces = new Map();
const COLORS = ["#e85d75", "#4d96ff", "#6bcb77", "#ffb84c", "#9d4edd", "#00b4d8", "#f28482", "#43aa8b"];
const held = new Map<string, { at: number; faces: Faces }>();
const watchers = new Set<() => void>();

export function personColor(who: string): string {
  let hash = 0;
  for (const char of who) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length];
}

export function loadFaces(serverId: string) {
  if (!serverId || (onWeb && !onMonolink)) return;
  const kept = held.get(serverId);
  if (kept && Date.now() - kept.at < KEEP_MS) return;
  held.set(serverId, { at: Date.now(), faces: kept?.faces ?? NONE });
  void call<Face[]>(onMonolink ? "__team_faces" : "team_faces", { id: serverId }).then(
    (list) => {
      held.set(serverId, { at: Date.now(), faces: new Map(list.map((one) => [one.who, one])) });
      watchers.forEach((tell) => tell());
    },
    () => {},
  );
}

export function faceOf(serverId: string, who: string): Face | undefined {
  return held.get(serverId)?.faces.get(who);
}

export function labelOf(who: string, face?: Face): string {
  if (who !== "host") return who;
  return face?.handle ? "@" + face.handle : tr("the host");
}

export function personName(serverId: string, who: string): string {
  return labelOf(who, faceOf(serverId, who));
}

function watch(tell: () => void) {
  watchers.add(tell);
  return () => void watchers.delete(tell);
}

export function useFaces(serverId: string, people = 0): Faces {
  useEffect(() => loadFaces(serverId), [serverId, people]);
  return useSyncExternalStore(watch, () => held.get(serverId)?.faces ?? NONE);
}
