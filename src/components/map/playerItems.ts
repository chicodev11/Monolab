import { copyText } from "../../lib/copy";
import { tr } from "../../lib/i18n";
import type { ContextItem } from "../ui/ContextMenu";

type Watch = { name: string; eyes: boolean };

export function playerItems(name: string, watching: Watch | null, choose: (next: Watch | null) => void, onCopy: () => void, onInfo: () => void): ContextItem[] {
  const now = watching?.name === name ? watching : null;
  return [
    { label: now?.eyes ? tr("Leave first person") : tr("First person"), icon: "eye", onSelect: () => choose(now?.eyes ? null : { name, eyes: true }) },
    { label: now && !now.eyes ? tr("Stop following") : tr("Follow"), icon: "compass", onSelect: () => choose(now && !now.eyes ? null : { name, eyes: false }) },
    "-",
    { label: tr("Player info"), icon: "user", onSelect: onInfo },
    { label: tr("Copy coordinates"), icon: "copy", onSelect: onCopy },
  ];
}

type Spot = { x: number; y: number | null; z: number };

export function spotItems({ x, y, z }: Spot, able: {
  players: string[];
  onMark: (x: number, z: number, y?: number) => void;
  onSend: ((name: string, x: number, z: number, y?: number) => void) | null;
  onRollback: ((spot: { x: number; y: number; z: number }) => void) | null;
}): ContextItem[] {
  const { players, onMark, onSend, onRollback } = able;
  const items: ContextItem[] = [
    { label: tr("Copy coordinates"), icon: "copy", hint: [x, y, z].filter((one) => one !== null).join(" "), onSelect: () => copyText([x, y, z].filter((one) => one !== null).join(" ")) },
    { label: tr("Add a bookmark here"), icon: "bookmark", onSelect: () => onMark(x, z, y ?? undefined) },
  ];
  if (onSend && players.length) items.push({ label: tr("Move a player here"), icon: "user", sub: players.map((name) => ({ label: name, icon: "user", onSelect: () => onSend(name, x, z, y ?? undefined) })) });
  if (onRollback && y !== null) items.push("-", { label: tr("Roll back blocks"), icon: "history", onSelect: () => onRollback({ x, y, z }) });
  return items;
}
