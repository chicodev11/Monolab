import { tellProblem } from "../../lib/problem";
import { flashRow, rowOf } from "../../lib/ui/flashRow";
import { copyText } from "../../lib/ui/copy";
import { Suspense, lazy, useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { onRetried } from "../../lib/jobs";
import type { Task as GenTask } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr, trBack } from "../../lib/i18n";
import { date, relativeTime, isOff } from "../../lib/format";
import { has } from "../../lib/kinds";
import { useServices } from "../../lib/services";
import { DropdownMenu, EmptyState, FilterTabs, List, ListGroup, ListRow, SearchField, Switch } from "../primitives";
import { BACKUP_NAME_MAX, backupNameIssue } from "../../lib/backupName";
import { Timeline } from "./Timeline";
import { WaitingChanges, waitingName } from "./WaitingChanges";
import type { WaitingAddon } from "../../app/shared";
import { Icon } from "../ui/Icon";
import { BackupRuleDialog, blankBackupRule, ruleWhat, ruleWhen } from "./BackupRuleDialog";

const shownName = (one: { note: string }) => trBack(one.note.replace(/ (worlds only|picked)$/, "")) || tr("Backup");

const sizeText = (mib: number) => (mib >= 1024 ? `${(mib / 1024).toFixed(1)} GB` : `${mib.toFixed(1)} MB`);

const BackupBrowser = lazy(() => import("../files/BackupBrowser").then((module) => ({ default: module.BackupBrowser })));

type Task = Sent<GenTask>;

type BackupFile = Awaited<ReturnType<typeof commands.listBackups>>[number];
type BackupServer = { id: string; name: string; core: string; status: string; panelHost?: string | null; remoteHost?: string | null };

export function BackupsPage({
  server,
  open,
  onOpen,
  adminOnly,
  onSchedule,
  onHistory,
  onRestart,
  worldsDefault = false,
}: {
  server: BackupServer;
  open: string | null;
  onOpen: (fileName: string | null) => void;
  adminOnly?: string;
  onSchedule?: () => void;
  onHistory?: () => void;
  onRestart?: () => void;
  worldsDefault?: boolean;
}) {
  const [view, setView] = useState<"backups" | "timeline">("backups");
  const { onError, onNotice, confirm, ask, call } = useServices();
  const [backupList, setBackupList] = useState<BackupFile[]>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupPick, setBackupPick] = useState<{ entries: { name: string; isDir: boolean }[]; picked: string[] } | null>(null);
  const waits = !isOff(server.status) && !server.panelHost;
  const [waiting, setWaiting] = useState<WaitingAddon[]>([]);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (server.panelHost) return;
    let gone = false;
    commands.listPendingAddons(server.id).then(
      (list) => !gone && setWaiting(list.filter((one) => one.action === "restore")),
      () => !gone && setWaiting([]),
    );
    return () => {
      gone = true;
    };
  }, [server.id, server.status, server.panelHost, asked]);
  async function cancelWaiting(one: WaitingAddon) {
    await call(() => commands.cancelPendingAddon(server.id, one.id), tr("Removed {0} from the queue.", [waitingName(one)]));
    setAsked((at) => at + 1);
  }
  useEffect(() => {
    let gone = false;
    commands.listBackups(server.id).then((list) => !gone && setBackupList(list), () => !gone && setBackupList([]));
    return () => {
      gone = true;
    };
  }, [server.id, waiting.length]);
  useEffect(
    () => onRetried((id) => id === server.id && void commands.listBackups(server.id).then(setBackupList, tellProblem)),
    [server.id],
  );
  const [rules, setRules] = useState<Task[]>([]);
  const [ruleDraft, setRuleDraft] = useState<Task | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  useEffect(() => {
    let gone = false;
    commands
      .listTasks()
      .then((list) => !gone && setRules(list.filter((one) => one.kind === "backup") as Task[]))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [server.id]);
  const ownRules = rules.filter((one) => one.serverId === server.id);
  const sharedRule = rules.find((one) => !one.serverId && one.enabled !== false) ?? null;
  async function saveRule(task: Task) {
    setRuleBusy(true);
    try {
      const list = await commands.saveTask({ ...task, name: task.name.trim() });
      setRules(list.filter((one) => one.kind === "backup") as Task[]);
      setRuleDraft(null);
      onNotice(tr("Saved {0}.", [task.name.trim()]));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setRuleBusy(false);
    }
  }
  async function toggleRule(task: Task, enabled: boolean) {
    try {
      const list = await commands.saveTask({ ...task, enabled });
      setRules(list.filter((one) => one.kind === "backup") as Task[]);
    } catch (cause) {
      onError(String(cause));
    }
  }
  async function deleteRule(task: Task) {
    if (!(await confirm(tr("Delete {0}?", [task.name]), tr("Backups it already made stay."), tr("Delete"), true))) return;
    try {
      const list = await commands.deleteTask(task.id);
      setRules(list.filter((one) => one.kind === "backup") as Task[]);
    } catch (cause) {
      onError(String(cause));
    }
  }
  function newRule() {
    const base = blankBackupRule(server.id, ownRules.length ? "" : tr("{0} automatic backup", [server.name]));
    setRuleDraft({ ...base, backupScope: worldsDefault ? "worlds" : "all" });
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
    const running = instance.status === "running";
    const taken = backupList.map(shownName);
    const name = await ask({
      title: running ? tr("The server is running. Back up anyway?") : tr("Back up now?"),
      body: running
        ? tr("World files may still be saving, so the last few minutes of a restored backup could be inconsistent. Stop the server before backing up for a reliable backup.")
        : what,
      confirmLabel: running ? tr("Back up as is") : tr("Back up"),
      input: instance.remoteHost
        ? undefined
        : {
            label: tr("Name (optional)"),
            value: "",
            placeholder: trBack("Manual"),
            optional: true,
            maxLength: BACKUP_NAME_MAX,
            check: (value) => {
              const issue = backupNameIssue(value, taken);
              if (issue === "auto") return { text: tr("Names starting with Auto are for automatic backups, which get cleaned up."), stop: true };
              if (issue === "kind") return { text: tr("This ending marks partial backups. Pick another name."), stop: true };
              if (issue === "same") return { text: tr("There's already a backup with this name.") };
              return null;
            },
          },
    });
    if (name === null) return;
    const note = instance.remoteHost ? "Manual" : name || "Manual";
    setBackupBusy(true);
    await call(
      async () => {
        const made = await commands.createBackup(instance.id, note, worldsOnly, paths);
        if (paths.length) setBackupPick(null);
        setBackupList(
          await commands.listBackups(instance.id),
        );
        flashRow(rowOf("backup", made.fileName));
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
        waits ? tr("Restore on the next start") : tr("Restore"),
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
      waits ? tr("The backup is restored when the server starts next.") : tr("Restored from the backup!"),
      waits ? undefined : tr("Restoring the backup…"),
    );
    setBackupBusy(false);
    setAsked((at) => at + 1);
  }

  async function deleteBackup(one: BackupFile) {
    const instance = server;
    if (
      !(await confirm(
        tr("Delete this backup?"),
        tr("Deleted backups cannot be recovered."),
        tr("Delete"),
        true,
        [`${shownName(one)} · ${date(one.createdAt)}`],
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

  async function deletePicked() {
    const targets = backupList.filter((one) => picked.includes(one.fileName));
    if (
      !targets.length ||
      !(await confirm(
        tr("Delete {0, plural, one {# backup} other {# backups}}?", [targets.length]),
        tr("Deleted backups cannot be recovered."),
        tr("Delete"),
        true,
        targets.map((one) => `${shownName(one)} · ${date(one.createdAt)}`),
      ))
    )
      return;
    setBackupBusy(true);
    await call(async () => {
      try {
        for (const one of targets) await commands.deleteBackup(server.id, one.fileName);
      } finally {
        const left = await commands.listBackups(server.id);
        setBackupList(left);
        setPicked((was) => was.filter((name) => left.some((one) => one.fileName === name)));
      }
    }, tr("Deleted {0, plural, one {# backup} other {# backups}}.", [targets.length]));
    setBackupBusy(false);
  }

  async function restoreBackupPaths(one: BackupFile, paths: string[]) {
    const instance = server;
    if (
      !(await confirm(
        tr("Put back {0, plural, one {# item} other {# items}} from {1}?", [paths.length, date(one.createdAt)]),
        tr("Only the chosen files and folders are replaced. Their current versions are backed up first."),
        waits ? tr("Restore on the next start") : tr("Restore"),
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
      waits ? tr("The chosen files are restored when the server starts next.") : tr("Restored the chosen files!"),
      waits ? undefined : tr("Restoring the chosen files…"),
    );
    setBackupBusy(false);
    setAsked((at) => at + 1);
    return done;
  }

  if (backupOpen)
    return (
      <Suspense fallback={null}>
        <BackupBrowser
          key={backupOpen.fileName}
          serverId={server.id}
          backup={backupOpen}
          busy={backupBusy}
          waits={waits}
          onBack={() => onOpen(null)}
          onRestore={(paths) => restoreBackupPaths(backupOpen, paths)}
          refused={adminOnly}
        />
      </Suspense>
    );
    const worldsOk = !server.panelHost && has(server.core, "worlds");
    const actions = (
      <div className="bk-actions">
        <span className="wb-split">
          <button
            className="button secondary"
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
                <button type="button" className="button secondary wb-split-more" disabled={backupBusy} aria-label={tr("What to back up")} data-tip={backupBusy ? tr("Wait until it finishes.") : tr("What to back up")}>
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
  const total = backupList.reduce((sum, one) => sum + (one.sizeMib ?? 0), 0);
  return (
    <>
    <div className="tool-content backup-page">
      <div className="wb-head backup-head">
        <FilterTabs
          label={tr("View")}
          value={view}
          onChange={setView}
          options={[
            { value: "backups", label: tr("Backups") },
            { value: "timeline", label: tr("Timeline") },
          ]}
        />
        {view === "backups" && backupList.length > 0 ? (
          <SearchField className="backup-search" value={query} onChange={setQuery} placeholder={tr("Search backups")} />
        ) : (
          <span className="live-spacer" />
        )}
        {view === "backups" && backupList.length > 0 && (
          <span className="props-note" data-tip={date(backupList[0].createdAt)}>
            {sizeText(total)} · {tr("last {0}", [relativeTime(backupList[0].createdAt)])}
          </span>
        )}
        {view === "backups" && actions}
      </div>
      <div className="page-body">
      <WaitingChanges waiting={waiting} onCancel={(one) => void cancelWaiting(one)} onRestart={server.status === "running" ? onRestart : undefined} />
      {view === "timeline" ? (
        <Timeline serverId={server.id} backups={backupList} onOpenBackup={(name) => onOpen(name)} onOpenHistory={onHistory} />
      ) : (() => {
        const kindOf = (one: (typeof backupList)[number]) => (one.worldsOnly ? "worlds" : /picked$/.test(one.note) ? "picked" : "full");
        const kindLabel = { full: tr("Whole server"), worlds: tr("Worlds only"), picked: tr("Picked files") };
        const kindIcon = { full: "archive", worlds: "map", picked: "check" };
        const byDay = new Map<string, typeof backupList>();
        const words = query.trim().toLowerCase();
        const found = words
          ? backupList.filter((one) => [shownName(one), kindLabel[kindOf(one)], date(one.createdAt), one.fileName].some((text) => text.toLowerCase().includes(words)))
          : backupList;
        for (const one of found) {
          const day = new Date(one.createdAt * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
          byDay.set(day, [...(byDay.get(day) ?? []), one]);
        }
        return (
          <>
            {!server.panelHost && (
              <section className="ov-list bk-rules" aria-label={tr("Automatic backup")}>
                <div className="ov-row">
                  <div className="ov-name">
                    <strong>{tr("Automatic backup")}</strong>
                    <small>
                      {sharedRule
                        ? tr("A rule for all servers also runs: {0}.", [ruleWhen(sharedRule)])
                        : ownRules.length
                          ? tr("Monolab also backs up before upgrades.")
                          : tr("Add a rule to back up on a schedule. Monolab also backs up before upgrades.")}
                    </small>
                  </div>
                  <div className="ov-control">
                    {sharedRule && onSchedule && (
                      <button type="button" className="button ghost small" onClick={onSchedule}>
                        {tr("Change")}
                      </button>
                    )}
                    <button type="button" className="button secondary small" onClick={newRule}>
                      <Icon name="plus" />
                      {tr("Add rule")}
                    </button>
                  </div>
                </div>
                {ownRules.map((rule) => (
                  <div key={rule.id} className={`ov-row ${rule.enabled ? "" : "off"}`}>
                    <div className="ov-name">
                      <strong>{rule.name}</strong>
                      <small>
                        {[
                          ruleWhat(rule, worldsDefault),
                          ruleWhen(rule),
                          rule.onlyWhenRunning ? tr("only while running") : "",
                          rule.keepCount ? tr("keeps {0}", [rule.keepCount]) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                      {rule.lastRunAt > 0 && rule.lastResult && (
                        <small className={rule.lastOk ? "" : "bad"} data-tip={rule.lastResult}>
                          {relativeTime(rule.lastRunAt)} · {rule.lastResult}
                        </small>
                      )}
                    </div>
                    <div className="ov-control">
                      <DropdownMenu
                        align="end"
                        trigger={
                          <button type="button" className="icon-button" aria-label={tr("More")} data-tip={tr("More")}>
                            <Icon name="dots" />
                          </button>
                        }
                        items={[
                          { label: tr("Edit"), icon: "pencil", onSelect: () => setRuleDraft({ ...rule, backupScope: rule.backupScope || (worldsDefault ? "worlds" : "all") }) },
                          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => void deleteRule(rule) },
                        ]}
                      />
                      <Switch checked={rule.enabled} aria-label={tr("Enable")} onChange={(event) => void toggleRule(rule, event.target.checked)} />
                    </div>
                  </div>
                ))}
              </section>
            )}
            {backupList.length > 0 && !found.length ? (
              <EmptyState icon="search" title={tr("No backups match your search.")} />
            ) : backupList.length ? (
              <List className="bk-days" label={tr("Backups")}>
                {[...byDay.entries()].map(([day, list]) => (
                  <ListGroup key={day} title={day}>
                      {list.map((one) => {
                        const kind = kindOf(one);
                        return (
                          <ListRow
                            key={one.fileName}
                            data-backup={one.fileName}
                            selected={picked.includes(one.fileName)}
                            leading={
                              <>
                                <input
                                  type="checkbox"
                                  checked={picked.includes(one.fileName)}
                                  aria-label={tr("Select {0}", [shownName(one)])}
                                  onChange={() => setPicked((was) => (was.includes(one.fileName) ? was.filter((name) => name !== one.fileName) : [...was, one.fileName]))}
                                />
                                <span className="bk-mark">
                                  <Icon name={kindIcon[kind]} />
                                </span>
                              </>
                            }
                            title={shownName(one)}
                            subtitle={
                              <>
                                <span data-tip={date(one.createdAt)}>{new Date(one.createdAt * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
                                {" · "}
                                {kindLabel[kind]}
                                {" · "}
                                {one.wholeMib == null ? sizeText(one.sizeMib ?? 0) : tr("{0} new of {1}", [sizeText(one.sizeMib ?? 0), sizeText(one.wholeMib)])}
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
                                disabled={backupBusy || (!isOff(server.status) && !waits) || !!adminOnly}
                                data-tip={
                                  adminOnly ??
                                  (waits
                                    ? tr("Applies on the next start.")
                                    : !isOff(server.status)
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
                                      void copyText(one.fileName);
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
              />
            )}
          </>
        );
      })()}
      </div>
      {view === "backups" && picked.length > 0 && (
        <div className="file-float" role="toolbar" aria-label={tr("Selected items")}>
          <strong>{tr("{0} selected", [picked.length])}</strong>
          <button type="button" className="button small" onClick={() => setPicked([])}>
            {tr("Clear")}
          </button>
          <button type="button" className="button small" onClick={() => setPicked(backupList.map((one) => one.fileName))}>
            {tr("Select all")}
          </button>
          <span className="file-float-gap" />
          <button type="button" className="button danger small" disabled={backupBusy || !!adminOnly} data-tip={adminOnly ?? (backupBusy ? tr("Wait until it finishes.") : undefined)} onClick={() => void deletePicked()}>
            <Icon name="trash" />
            {tr("Delete")}
          </button>
        </div>
      )}
    </div>
    {ruleDraft && (
      <BackupRuleDialog
        draft={ruleDraft}
        serverId={server.id}
        remote={!!server.remoteHost}
        busy={ruleBusy}
        onChange={setRuleDraft}
        onCancel={() => setRuleDraft(null)}
        onSave={() => void saveRule(ruleDraft)}
      />
    )}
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
