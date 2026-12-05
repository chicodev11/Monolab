import { Suspense, lazy, useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import type { Task } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { date, relativeTime } from "../../lib/format";
import { has } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { DropdownMenu, EmptyState, FilterTabs, List, ListGroup, ListRow } from "../primitives";
import { Timeline } from "./Timeline";
import { Icon } from "../ui/Icon";
import { Dropdown } from "../ui/Dropdown";

const BackupBrowser = lazy(() => import("../files/BackupBrowser").then((module) => ({ default: module.BackupBrowser })));

function scheduleText(task: Task): string {
  const days = [tr("Mon"), tr("Tue"), tr("Wed"), tr("Thu"), tr("Fri"), tr("Sat"), tr("Sun")];
  if (task.schedule === "daily") return tr("Daily {0}", [task.dailyTime ?? ""]);
  if (task.schedule === "weekly") return tr("Every {0} {1}", [(task.weekdays ?? []).map((day) => days[day]).join(", "), task.dailyTime ?? ""]);
  if (task.intervalMinutes) return tr("Every {0} min", [task.intervalMinutes]);
  return tr("On");
}

type AutoChoice = "off" | "daily" | "720" | "360";

function autoChoice(task: Task | null): AutoChoice {
  if (!task || task.enabled === false) return "off";
  if (task.schedule === "interval" && (task.intervalMinutes === 720 || task.intervalMinutes === 360)) return String(task.intervalMinutes) as AutoChoice;
  return "daily";
}

function backupTask(serverId: string, name: string, base: Task | null): Task {
  return {
    id: base?.id ?? `task-${Date.now()}`,
    name: base?.name || name,
    enabled: true,
    serverId,
    kind: "backup",
    command: "",
    message: "",
    schedule: "daily",
    intervalMinutes: 60,
    dailyTime: base?.dailyTime || "04:00",
    lastRunAt: base?.lastRunAt ?? 0,
    weekdays: [],
    warnMinutes: 0,
    warnAt: [],
    warnStyle: "say",
    finalMessage: "",
    timeWords: [],
    lastResult: base?.lastResult ?? "",
    lastOk: base?.lastOk ?? false,
  };
}

type BackupFile = Awaited<ReturnType<typeof commands.listBackups>>[number];
type BackupServer = { id: string; name: string; core: string; status: string; panelHost?: string | null };

export function BackupsPage({
  server,
  open,
  onOpen,
  adminOnly,
  onSchedule,
  onHistory,
}: {
  server: BackupServer;
  open: string | null;
  onOpen: (fileName: string | null) => void;
  adminOnly?: string;
  onSchedule?: () => void;
  onHistory?: () => void;
}) {
  const [view, setView] = useState<"backups" | "timeline">("backups");
  const { onError, onNotice, confirm, call } = useServices();
  const [backupList, setBackupList] = useState<BackupFile[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupPick, setBackupPick] = useState<{ entries: { name: string; isDir: boolean }[]; picked: string[] } | null>(null);
  useEffect(() => {
    let gone = false;
    commands.listBackups(server.id).then((list) => !gone && setBackupList(list), () => !gone && setBackupList([]));
    return () => {
      gone = true;
    };
  }, [server.id]);
  const [autoBackup, setAutoBackup] = useState<Task | null>(null);
  useEffect(() => {
    let gone = false;
    commands
      .listTasks()
      .then((list) => !gone && setAutoBackup(list.find((one) => one.kind === "backup" && one.enabled !== false && (!one.serverId || one.serverId === server.id)) ?? null))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [server.id]);
  const [autoBusy, setAutoBusy] = useState(false);
  const ownAuto = autoBackup && autoBackup.serverId === server.id ? autoBackup : null;
  async function saveAuto(change: Partial<Task> | null) {
    setAutoBusy(true);
    try {
      const list =
        change === null
          ? await commands.deleteTask((ownAuto as Task).id)
          : await commands.saveTask({ ...backupTask(server.id, tr("{0} automatic backup", [server.name]), ownAuto), ...change });
      setAutoBackup(list.find((one) => one.kind === "backup" && one.enabled !== false && (!one.serverId || one.serverId === server.id)) ?? null);
    } catch (cause) {
      onError(String(cause));
    } finally {
      setAutoBusy(false);
    }
  }
  function pickAuto(choice: AutoChoice) {
    if (choice === "off") {
      if (ownAuto) void saveAuto(null);
      return;
    }
    void saveAuto(choice === "daily" ? { schedule: "daily" } : { schedule: "interval", intervalMinutes: Number(choice) });
  }
  const backupOpen = open ? backupList.find((one) => one.fileName === open) ?? null : null;

  async function openBackupPick() {
    try {
      const page = await commands.browseServerFiles(server.id, "", null, null);
      const entries = page.entries
        .filter((one) => !one.name.startsWith(".monolab"))
        .map((one) => ({ name: one.name, isDir: one.isDir }))
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
      setBackupPick({ entries, picked: [] });
    } catch (cause) {
      onError(String(cause));
    }
  }

  async function makeBackup(worldsOnly = false, paths: string[] = []) {
    const instance = server;
    const what = paths.length
      ? tr("{0, plural, one {# picked item from {1} is} other {# picked items from {1} are}} compressed and kept with its backups.", [paths.length, instance.name])
      : worldsOnly
        ? tr("The worlds of {0} are compressed and kept with its backups.", [instance.name])
        : tr("The whole {0} server folder is compressed and kept with its backups.", [instance.name]);
    const sure =
      instance.status === "running"
        ? await confirm(
            tr("The server is running. Back up anyway?"),
            tr("World files may still be saving, so the last few minutes of a restored backup could be inconsistent. Stop the server before backing up for a reliable backup."),
            tr("Back up as is"),
          )
        : await confirm(tr("Back up now?"), what, tr("Back up"));
    if (!sure) return;
    setBackupBusy(true);
    await call(
      async () => {
        await commands.createBackup(instance.id, "Manual", worldsOnly, paths);
        if (paths.length) setBackupPick(null);
        setBackupList(
          await commands.listBackups(instance.id),
        );
      },
      tr("Backed up!"),
    );
    setBackupBusy(false);
  }

  async function restoreBackup(one: BackupFile) {
    const instance = server;
    if (
      !(await confirm(
        tr("Restore the backup from {0}?", [date(one.createdAt)]),
        one.worldsOnly
          ? tr("Replaces only the worlds in this backup. Chunks made after it are deleted. The whole server is backed up first.")
          : tr("Replaces the server folder with this backup. The current state is backed up first, so you can restore it if you choose the wrong backup."),
        tr("Restore"),
      ))
    ) {
      return;
    }
    setBackupBusy(true);
    await call(
      async () => {
        await commands.restoreBackup(instance.id, one.fileName);
        setBackupList(
          await commands.listBackups(instance.id),
        );
      },
      tr("Restored from the backup!"),
      tr("Restoring the backup…"),
    );
    setBackupBusy(false);
  }

  async function deleteBackup(one: BackupFile) {
    const instance = server;
    if (
      !(await confirm(
        tr("Delete this backup?"),
        tr("Deleted backups cannot be recovered."),
        tr("Delete"),
        true,
      ))
    ) {
      return;
    }
    await call(
      async () => {
        await commands.deleteBackup(instance.id, one.fileName);
        setBackupList(
          await commands.listBackups(instance.id),
        );
      },
      tr("Backup deleted."),
    );
  }

  async function restoreBackupPaths(one: BackupFile, paths: string[]) {
    const instance = server;
    if (
      !(await confirm(
        tr("Put back {0, plural, one {# item} other {# items}} from {1}?", [paths.length, date(one.createdAt)]),
        tr("Only the chosen files and folders are replaced. Their current versions are backed up first."),
        tr("Restore"),
      ))
    ) {
      return false;
    }
    setBackupBusy(true);
    let done = false;
    await call(
      async () => {
        await commands.restoreBackupPaths(instance.id, one.fileName, paths);
        setBackupList(await commands.listBackups(instance.id));
        done = true;
      },
      tr("Restored the chosen files!"),
      tr("Restoring the chosen files…"),
    );
    setBackupBusy(false);
    return done;
  }

  if (backupOpen)
    return (
      <Suspense fallback={null}>
        <BackupBrowser
          key={backupOpen.fileName}
          serverId={server.id}
          backup={backupOpen}
          stopped={server.status === "stopped" && !backupBusy}
          onBack={() => onOpen(null)}
          onRestore={(paths) => restoreBackupPaths(backupOpen, paths)}
          refused={adminOnly}
        />
      </Suspense>
    );
  return (
    <>
    <div className="tool-content backup-page">
      <div className="page-body">
      <FilterTabs
        label={tr("View")}
        value={view}
        onChange={setView}
        options={[
          { value: "backups", label: tr("Backups") },
          { value: "timeline", label: tr("Timeline") },
        ]}
      />
      {view === "timeline" ? (
        <Timeline serverId={server.id} backups={backupList} onOpenBackup={(name) => onOpen(name)} onOpenHistory={onHistory} />
      ) : (() => {
        const total = backupList.reduce((sum, one) => sum + (one.sizeMib ?? 0), 0);
        const kindOf = (one: (typeof backupList)[number]) => (one.worldsOnly ? "worlds" : /picked$/.test(one.note) ? "picked" : "full");
        const kindLabel = { full: tr("Whole server"), worlds: tr("Worlds only"), picked: tr("Picked files") };
        const kindIcon = { full: "archive", worlds: "map", picked: "check" };
        const byDay = new Map<string, typeof backupList>();
        for (const one of backupList) {
          const day = new Date(one.createdAt * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
          byDay.set(day, [...(byDay.get(day) ?? []), one]);
        }
        const worldsOk = !server.panelHost && has(server.core, "worlds");
        const actions = (
          <div className="bk-actions">
            <span className="wb-split">
              <button
                className="button primary"
                data-tip={tr("Compresses and stores the entire server folder.")}
                disabled={backupBusy}
                onClick={() => void makeBackup()}
              >
                <Icon name="archive" />
                {backupBusy ? tr("Backing up…") : tr("Back up now")}
              </button>
              {!server.panelHost && (
                <DropdownMenu
                  trigger={
                    <button type="button" className="button primary wb-split-more" disabled={backupBusy} aria-label={tr("What to back up")} data-tip={backupBusy ? tr("Wait until it finishes.") : tr("What to back up")}>
                      <Icon name="chevron" />
                    </button>
                  }
                  items={[
                    { label: tr("Whole server"), icon: "archive", onSelect: () => void makeBackup() },
                    ...(worldsOk ? [{ label: tr("Worlds only"), icon: "map", hint: tr("Smaller and faster"), onSelect: () => void makeBackup(true) }] : []),
                    { label: tr("Choose files…"), icon: "folder", hint: tr("Pick folders and files"), onSelect: () => void openBackupPick() },
                  ]}
                />
              )}
            </span>
          </div>
        );
        return (
          <>
            <header className="bk-head">
              <div className="bk-summary">
                <p>
                  {tr("{0, plural, one {# backup} other {# backups}}", [backupList.length])}
                  {backupList.length > 0 && (
                    <>
                      {" · "}
                      {total >= 1024 ? `${(total / 1024).toFixed(1)} GB` : `${total.toFixed(1)} MB`}
                      {" · "}
                      <span data-tip={date(backupList[0].createdAt)}>{tr("last {0}", [relativeTime(backupList[0].createdAt)])}</span>
                    </>
                  )}
                </p>
                <small data-tip={tr("A backup is created automatically before upgrades. Backups are deleted after the configured retention period.")}>
                  <Icon name="info" />
                  {tr("Monolab also backs up before upgrades.")}
                </small>
              </div>
              {backupList.length > 0 && actions}
            </header>
            {!server.panelHost && (
              <div className="bk-auto">
                <Icon name="schedule" />
                <span>{tr("Automatic backup")}</span>
                {autoBackup && !autoBackup.serverId ? (
                  <>
                    <b>{scheduleText(autoBackup)}</b>
                    <small>{tr("Automatic backup is on for all servers.")}</small>
                    {onSchedule && (
                      <button type="button" className="button ghost small" onClick={onSchedule}>
                        {tr("Change")}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <Dropdown
                      value={autoChoice(ownAuto)}
                      disabled={autoBusy}
                      onChange={(next) => pickAuto(next as AutoChoice)}
                      options={[
                        { value: "off", label: tr("Off") },
                        { value: "daily", label: tr("Daily") },
                        { value: "720", label: tr("Every 12 hours") },
                        { value: "360", label: tr("Every 6 hours") },
                      ]}
                    />
                    {ownAuto && ownAuto.enabled !== false && ownAuto.schedule === "daily" && (
                      <input
                        type="time"
                        className="bk-auto-time"
                        aria-label={tr("Time")}
                        value={ownAuto.dailyTime || "04:00"}
                        disabled={autoBusy}
                        onChange={(event) => event.target.value && void saveAuto({ schedule: "daily", dailyTime: event.target.value })}
                      />
                    )}
                  </>
                )}
              </div>
            )}
            {backupList.length ? (
              <List className="bk-days" label={tr("Backups")}>
                {[...byDay.entries()].map(([day, list]) => (
                  <ListGroup key={day} title={day}>
                      {list.map((one) => {
                        const kind = kindOf(one);
                        return (
                          <ListRow
                            key={one.fileName}
                            leading={
                              <span className="bk-mark">
                                <Icon name={kindIcon[kind]} />
                              </span>
                            }
                            title={trBack(one.note.replace(/ (worlds only|picked)$/, "")) || tr("Backup")}
                            subtitle={
                              <>
                                <span data-tip={date(one.createdAt)}>{new Date(one.createdAt * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
                                {" · "}
                                {kindLabel[kind]}
                                {" · "}
                                {(one.sizeMib ?? 0) >= 1024 ? `${((one.sizeMib ?? 0) / 1024).toFixed(1)} GB` : `${(one.sizeMib ?? 0).toFixed(1)} MB`}
                              </>
                            }
                            actions={
                            <>
                              {!server.panelHost && (
                                <button
                                  className="button ghost small"
                                  data-tip={tr("See what is inside, compare it with the server now and put back only some files.")}
                                  onClick={() => onOpen(one.fileName)}
                                >
                                  <Icon name="search" />
                                  {tr("View files")}
                                </button>
                              )}
                              <button
                                className="button secondary small"
                                disabled={backupBusy || server.status !== "stopped" || !!adminOnly}
                                data-tip={
                                  adminOnly ??
                                  (server.status !== "stopped"
                                    ? tr("Stop the server first.")
                                    : tr("Overwrites the server folder with this snapshot."))
                                }
                                onClick={() => void restoreBackup(one)}
                              >
                                <Icon name="history" />
                                {tr("Restore")}
                              </button>
                              <DropdownMenu
                                trigger={
                                  <button className="icon-button" aria-label={tr("{0} menu", [one.fileName])}>
                                    <Icon name="dots" />
                                  </button>
                                }
                                items={[
                                  {
                                    label: tr("Copy file name"),
                                    icon: "copy",
                                    onSelect: () => {
                                      void navigator.clipboard.writeText(one.fileName);
                                      onNotice(tr("Copied."));
                                    },
                                  },
                                  { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => void deleteBackup(one) },
                                ]}
                              />
                            </>
                            }
                          />
                        );
                      })}
                  </ListGroup>
                ))}
              </List>
            ) : (
              <EmptyState
                icon="backup"
                title={tr("No backups yet")}
                hint={tr("A backup is a copy of the server folder you can go back to. Make one before big changes.")}
                action={
                  <button className="button primary" disabled={backupBusy} data-tip={(backupBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void makeBackup()}>
                    <Icon name="archive" />
                    {backupBusy ? tr("Backing up…") : tr("Back up now")}
                  </button>
                }
              />
            )}
          </>
        );
      })()}
      </div>
    </div>
    {backupPick && (
      <div className="modal-backdrop roomy" onClick={() => !backupBusy && setBackupPick(null)} role="presentation">
        <div className="add-modal backup-pick-dialog" role="dialog" aria-modal="true" aria-label={tr("Choose what to back up")} onClick={(event) => event.stopPropagation()}>
          <div className="tool-top">
            <p>
              <strong>{tr("Choose what to back up")}</strong> · {server.name}
            </p>
            <div className="modal-top-actions">
              <button className="close in-flow" aria-label={tr("Close")} disabled={backupBusy} data-tip={(backupBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => setBackupPick(null)}>
                <Icon name="close" />
              </button>
            </div>
          </div>
          <div className="backup-pick-grid">
            {backupPick.entries.map((one) => (
              <label key={one.name} className={`backup-pick-item ${backupPick.picked.includes(one.name) ? "on" : ""}`}>
                <input
                  type="checkbox"
                  checked={backupPick.picked.includes(one.name)}
                  onChange={() =>
                    setBackupPick((was) =>
                      was && { ...was, picked: was.picked.includes(one.name) ? was.picked.filter((name) => name !== one.name) : [...was.picked, one.name] },
                    )
                  }
                />
                <Icon name={one.isDir ? "folder" : "file"} />
                <span>{one.name}</span>
              </label>
            ))}
          </div>
          <div className="backup-pick-foot">
            <button type="button" className="button ghost small" onClick={() => setBackupPick((was) => was && { ...was, picked: was.picked.length === was.entries.length ? [] : was.entries.map((one) => one.name) })}>
              {backupPick.picked.length === backupPick.entries.length ? tr("Deselect") : tr("Select all")}
            </button>
            <span className="live-spacer" />
            <button type="button" className="button secondary small" disabled={backupBusy} data-tip={(backupBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => setBackupPick(null)}>
              {tr("Cancel")}
            </button>
            <button type="button" className="button primary small" disabled={!backupPick.picked.length || backupBusy} data-tip={(!backupPick.picked.length || backupBusy) ? (backupBusy ? tr("Wait until it finishes.") : tr("Pick at least one first.")) : undefined} onClick={() => void makeBackup(false, backupPick.picked)}>
              <Icon name="archive" />
              {backupBusy ? tr("Backing up…") : tr("Back up {0, plural, one {# item} other {# items}}", [backupPick.picked.length])}
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

export function BackupsPane(props: Omit<Parameters<typeof BackupsPage>[0], "open" | "onOpen">) {
  const [open, setOpen] = useState<string | null>(null);
  return <BackupsPage {...props} open={open} onOpen={setOpen} />;
}
