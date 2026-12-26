import { copyText } from "../../lib/ui/copy";
import { onWeb } from "../../lib/bridge";
import { tr } from "../../lib/i18n";
import type { ContextItem } from "../ui/ContextMenu";

type Watch = { name: string; eyes: boolean; drive?: boolean };

export function playerItems(name: string, watching: Watch | null, choose: (next: Watch | null) => void, onCopy: () => void, onInfo: () => void, places: ContextItem[] = []): ContextItem[] {
  const now = watching?.name === name ? watching : null;
  return [
    ...(onWeb ? [] : [{ label: now?.eyes ? tr("Leave first person") : tr("First person"), icon: "eye" as const, onSelect: () => choose(now?.eyes ? null : { name, eyes: true }) }]),
    { label: now && !now.eyes ? tr("Stop following") : tr("Follow"), icon: "compass", onSelect: () => choose(now && !now.eyes ? null : { name, eyes: false }) },
    ...(onWeb ? [] : [{ label: tr("Control this player"), icon: "gamepad" as const, onSelect: () => choose({ name, eyes: true, drive: true }) }]),
    ...(places.length ? [{ label: tr("Move to"), icon: "arrow", sub: places }] : []),
    "-",
    { label: tr("Player info"), icon: "user", onSelect: onInfo },
    { label: tr("Copy coordinates"), icon: "copy", onSelect: onCopy },
  ];
}

export type Sendable = { name: string; where?: string };

type Spot = { x: number; y: number | null; z: number };

export function spotItems({ x, y, z }: Spot, able: {
  players: Sendable[];
  onMark: (x: number, z: number, y?: number) => void;
  onSend: ((name: string, x: number, z: number, y?: number) => void) | null;
  onRollback: ((spot: { x: number; y: number; z: number }) => void) | null;
  onPregen: ((x: number, z: number) => void) | null;
  onDelete: ((x: number, z: number) => void) | null;
}): ContextItem[] {
  const { players, onMark, onSend, onRollback, onPregen, onDelete } = able;
  const items: ContextItem[] = [
    { label: tr("Copy coordinates"), icon: "copy", hint: [x, y, z].filter((one) => one !== null).join(" "), onSelect: () => copyText([x, y, z].filter((one) => one !== null).join(" ")) },
    { label: tr("Add a bookmark here"), icon: "bookmark", onSelect: () => onMark(x, z, y ?? undefined) },
  ];
  if (onSend && players.length) items.push({ label: tr("Move a player here"), icon: "user", sub: players.map(({ name, where }) => ({ label: name, icon: "user", hint: where, onSelect: () => onSend(name, x, z, y ?? undefined) })) });
  const more: ContextItem[] = [];
  if (onRollback && y !== null) more.push({ label: tr("Roll back blocks"), icon: "history", onSelect: () => onRollback({ x, y, z }) });
  if (onPregen) more.push({ label: tr("Pre-generate this area"), icon: "layers", onSelect: () => onPregen(x, z) });
  if (more.length) items.push("-", ...more);
  if (onDelete) items.push("-", { label: tr("Delete this chunk"), icon: "trash", danger: true, onSelect: () => onDelete(x, z) });
  return items;
}
