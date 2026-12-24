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
