import { useEffect, useMemo, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { relativeTime } from "../../lib/format";
import { EmptyState } from "../primitives";
import { Icon } from "../ui/Icon";
import { dayLabel } from "./RewindPage";

type BackupFile = Awaited<ReturnType<typeof commands.listBackups>>[number];

type Item = { key: string; at: number; icon: string; title: string; detail: string; kind: "backup" | "change" | "commit"; open: () => void; action: string };

/**
 * One undo timeline (F7): backups, file changes the app recorded and Git commits, newest first, each with where to go
 * back from. Restoring itself stays in the Backups and Change history screens, which show what would change first.
 */
export function Timeline({ serverId, backups, onOpenBackup, onOpenHistory }: { serverId: string; backups: BackupFile[]; onOpenBackup: (fileName: string) => void; onOpenHistory?: () => void }) {
  const [changes, setChanges] = useState<Awaited<ReturnType<typeof commands.rewindList>>>([]);
  const [commits, setCommits] = useState<Awaited<ReturnType<typeof commands.gitLog>>>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let gone = false;
    void Promise.all([
      commands.rewindList(serverId, null, 200).catch(() => []),
      commands
        .gitState(serverId)
        .then((state) => (state.repo ? commands.gitLog(serverId, 50) : []))
        .catch(() => []),
    ]).then(([rewind, git]) => {
      if (gone) return;
      setChanges(rewind);
      setCommits(git);
      setLoading(false);
    });
    return () => {
      gone = true;
    };
  }, [serverId]);

  const items = useMemo<Item[]>(() => {
    const kindWord: Record<string, string> = { added: tr("Added"), changed: tr("Changed"), deleted: tr("Deleted"), restored: tr("Restored") };
    const out: Item[] = [
      ...backups.map((one) => ({
        key: `b-${one.fileName}`,
        at: one.createdAt,
        icon: "backup",
        title: one.worldsOnly ? tr("Backup: worlds only") : tr("Backup: whole server"),
        detail: one.note || one.fileName,
        kind: "backup" as const,
        open: () => onOpenBackup(one.fileName),
        action: tr("See files"),
      })),
      ...changes.map((one) => ({
        key: `c-${one.id}`,
        at: one.at,
        icon: "file",
        title: `${kindWord[one.kind] ?? one.kind}: ${one.path}`,
        detail: one.by ? tr("Changed by {0}", [one.by]) : "",
        kind: "change" as const,
        open: () => onOpenHistory?.(),
        action: tr("Compare"),
      })),
      ...commits.map((one) => ({
        key: `g-${one.hash}`,
        at: one.at,
        icon: "git",
        title: one.message || one.short,
        detail: tr("Git · {0}", [one.author]),
        kind: "commit" as const,
        open: () => onOpenHistory?.(),
        action: tr("Open"),
      })),
    ];
    return out.sort((a, b) => b.at - a.at);
  }, [backups, changes, commits, onOpenBackup, onOpenHistory]);

  if (!loading && !items.length)
    return <EmptyState icon="clock" title={tr("Nothing to go back to yet")} hint={tr("Backups and file changes show up here as they happen.")} />;

  return (
    <ol className="timeline">
      {items.map((one, index) => {
        const day = dayLabel(one.at);
        const head = index === 0 || day !== dayLabel(items[index - 1].at);
        return (
          <li key={one.key} className={`timeline-item ${one.kind}`}>
            {head && <h3 className="timeline-day">{day}</h3>}
            <div className="timeline-row">
              <span className="timeline-mark" aria-hidden>
                <Icon name={one.icon} />
              </span>
              <span className="timeline-text">
                <strong>{one.title}</strong>
                <small>{[relativeTime(one.at), one.detail].filter(Boolean).join(" · ")}</small>
              </span>
              {(one.kind === "backup" || onOpenHistory) && (
                <button type="button" className="button ghost small" onClick={one.open}>
                  {one.action}
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
