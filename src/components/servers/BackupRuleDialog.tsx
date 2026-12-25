import { useEffect, useState, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import type { Task as GenTask } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr } from "../../lib/i18n";
import { SegmentedControl, Switch } from "../primitives";
import { Icon } from "../ui/Icon";
import { TimePicker } from "../ui/TimePicker";
import "./BackupRuleDialog.css";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Task = Sent<GenTask>;
type Scope = "all" | "worlds" | "picked";
type Entry = { name: string; path: string; isDir: boolean };

export function blankBackupRule(serverId: string, name: string): Task {
  return {
    id: `task-${Date.now()}`,
    name,
    enabled: true,
    serverId,
    kind: "backup",
    command: "",
    message: "",
    schedule: "daily",
    intervalMinutes: 360,
    dailyTime: "04:00",
    lastRunAt: 0,
    weekdays: [],
    warnMinutes: 0,
    warnAt: [],
    warnStyle: "say",
    finalMessage: "",
    timeWords: [],
    lastResult: "",
    lastOk: false,
    backupScope: "all",
    backupPaths: [],
    onlyWhenRunning: false,
    keepCount: 0,
    whenKind: "",
    whenMinutes: 30,
    whenTps: 15,
    whenText: "",
    whenGapMinutes: 30,
    then: [],
  };
}

export function ruleWhen(task: Task): string {
  if (task.schedule === "when") return tr("On a condition");
  if (task.schedule === "interval") {
    const minutes = task.intervalMinutes;
    return minutes % 60 === 0 ? tr("Every {0} h", [minutes / 60]) : tr("Every {0} min", [minutes]);
  }
  if (task.schedule === "weekly") {
    const days = (task.weekdays ?? []).length === 7 ? tr("Daily") : (task.weekdays ?? []).map((one) => tr(DAYS[one])).join("·");
    return tr("Every {0} at {1}", [days, task.dailyTime]);
  }
  return tr("Daily at {0}", [task.dailyTime]);
}

export function ruleWhat(task: Task, worldsDefault: boolean): string {
  const scope = task.backupScope || (worldsDefault ? "worlds" : "all");
  if (scope === "worlds") return tr("Worlds only");
  if (scope === "picked") {
    const paths = task.backupPaths ?? [];
    return paths.length <= 2 ? paths.join(", ") : tr("{0} and {1} more", [paths.slice(0, 2).join(", "), paths.length - 2]);
  }
  return tr("Whole server");
}

async function entriesAt(serverId: string, path: string): Promise<Entry[]> {
  const page = await commands.browseServerFiles(serverId, path, null, null);
  return page.entries
    .filter((one) => !one.name.startsWith(".monolab"))
    .map((one) => ({ name: one.name, path: path ? `${path}/${one.name}` : one.name, isDir: one.isDir }))
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
}

function PathTree({ serverId, picked, onToggle }: { serverId: string; picked: string[]; onToggle: (path: string) => void }) {
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<string[]>([]);
  const [failed, setFailed] = useState("");
  const load = async (path: string) => {
    if (children[path]) return;
    try {
      const entries = await entriesAt(serverId, path);
      setChildren((was) => ({ ...was, [path]: entries }));
    } catch (cause) {
      setFailed(String(cause));
    }
  };
  useEffect(() => {
    let gone = false;
    entriesAt(serverId, "").then(
      (entries) => !gone && setChildren({ "": entries }),
      (cause) => !gone && setFailed(String(cause)),
    );
    return () => {
      gone = true;
    };
  }, [serverId]);
  const covered = (path: string) => picked.some((one) => one !== path && path.startsWith(`${one}/`));
  const rows = (path: string, depth: number): ReactNode =>
    (children[path] ?? []).map((one) => {
      const expanded = open.includes(one.path);
      const inherited = covered(one.path);
      return (
        <div key={one.path}>
          <div className="br-tree-row" style={{ paddingLeft: depth * 20 }}>
            {one.isDir ? (
              <button
                type="button"
                className={`br-tree-fold ${expanded ? "open" : ""}`}
                aria-label={expanded ? tr("Collapse") : tr("Expand")}
                onClick={() => {
                  if (!expanded) void load(one.path);
                  setOpen((was) => (expanded ? was.filter((item) => item !== one.path) : [...was, one.path]));
                }}
              >
                <Icon name="chevron" />
              </button>
            ) : (
              <span className="br-tree-fold" />
            )}
            <label className="br-tree-pick">
              <input type="checkbox" checked={inherited || picked.includes(one.path)} disabled={inherited} onChange={() => onToggle(one.path)} />
              <Icon name={one.isDir ? "folder" : "file"} />
              <span>{one.name}</span>
            </label>
          </div>
          {expanded && rows(one.path, depth + 1)}
        </div>
      );
    });
  if (failed) return <p className="field-help">{failed}</p>;
  return <div className="br-tree">{rows("", 0)}</div>;
}

export function BackupRuleDialog({
  draft,
  serverId,
  remote,
  onChange,
  onCancel,
  onSave,
  busy,
}: {
  draft: Task;
  serverId: string;
  remote: boolean;
  onChange: (task: Task) => void;
  onCancel: () => void;
  onSave: () => void;
  busy: boolean;
}) {
  const set = (change: Partial<Task>) => onChange({ ...draft, ...change });
  const scope = (draft.backupScope || "all") as Scope;
  const paths = draft.backupPaths ?? [];
  const hours = draft.schedule === "interval" && draft.intervalMinutes % 60 === 0;
  const [unit, setUnit] = useState<"min" | "h">(hours ? "h" : "min");
  const amount = unit === "h" ? draft.intervalMinutes / 60 : draft.intervalMinutes;
  const ready = draft.name.trim() && (scope !== "picked" || paths.length > 0) && (draft.schedule !== "weekly" || (draft.weekdays ?? []).length > 0);
  return (
    <div className="modal-backdrop roomy" onClick={() => !busy && onCancel()} role="presentation">
      <div className="add-modal backup-rule-dialog" role="dialog" aria-modal="true" aria-label={tr("Automatic backup")} onClick={(event) => event.stopPropagation()}>
        <div className="tool-top">
          <p>
            <strong>{tr("Automatic backup")}</strong>
          </p>
          <div className="modal-top-actions">
            <button className="close in-flow" aria-label={tr("Close")} disabled={busy} onClick={onCancel}>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <div className="br-body">
          <label className="field-block">
            <span className="field-label">{tr("Name")}</span>
            <input autoFocus value={draft.name} placeholder={tr("e.g. Hourly worlds")} onChange={(event) => set({ name: event.target.value })} />
          </label>
          <div className="field-block">
            <span className="field-label">{tr("What to back up")}</span>
            <SegmentedControl
              value={scope}
              onChange={(next) => set({ backupScope: next })}
              options={[
                { value: "all", label: tr("Whole server") },
                { value: "worlds", label: tr("Worlds only") },
                { value: "picked", label: tr("Pick files and folders") },
              ]}
            />
            {scope === "picked" && (
              <>
                <PathTree
                  serverId={serverId}
                  picked={paths}
                  onToggle={(path) => set({ backupPaths: paths.includes(path) ? paths.filter((one) => one !== path) : [...paths.filter((one) => !one.startsWith(`${path}/`)), path] })}
                />
                <small className="field-help">{paths.length ? paths.join(", ") : tr("Pick at least one file or folder.")}</small>
              </>
            )}
          </div>
          <div className="field-block">
            <span className="field-label">{tr("When")}</span>
            <SegmentedControl
              value={draft.schedule as "interval" | "daily" | "weekly"}
              onChange={(schedule) => set({ schedule, weekdays: schedule === "weekly" && !(draft.weekdays ?? []).length ? [0, 1, 2, 3, 4, 5, 6] : draft.weekdays })}
              options={[
                { value: "daily", label: tr("Daily") },
                { value: "weekly", label: tr("On days") },
                { value: "interval", label: tr("Repeat") },
              ]}
            />
            {draft.schedule === "weekly" && (
              <div className="task-days" role="group">
                {DAYS.map((day, index) => {
                  const on = (draft.weekdays ?? []).includes(index);
                  return (
                    <button
                      type="button"
                      key={day}
                      className={`task-day ${on ? "on" : ""}`}
                      aria-pressed={on}
                      onClick={() => set({ weekdays: on ? draft.weekdays.filter((one) => one !== index) : [...draft.weekdays, index].sort() })}
                    >
                      {tr(day)}
                    </button>
                  );
                })}
              </div>
            )}
            {draft.schedule === "interval" ? (
              <div className="br-every">
                <span>{tr("Every")}</span>
                <input
                  type="number"
                  min="1"
                  max={unit === "h" ? 720 : 43200}
                  value={amount}
                  onChange={(event) => {
                    const value = Math.max(1, Number(event.target.value) || 1);
                    set({ intervalMinutes: unit === "h" ? value * 60 : value });
                  }}
                />
                <SegmentedControl
                  value={unit}
                  onChange={(next) => {
                    setUnit(next);
                    set({ intervalMinutes: next === "h" ? Math.max(1, Math.round(draft.intervalMinutes / 60)) * 60 : draft.intervalMinutes });
                  }}
                  options={[
                    { value: "min", label: tr("Minutes") },
                    { value: "h", label: tr("Hours") },
                  ]}
                />
              </div>
            ) : (
              <label className="field-inline">
                <span>{tr("Time")}</span>
                <TimePicker value={draft.dailyTime} onChange={(dailyTime) => set({ dailyTime })} />
              </label>
            )}
          </div>
          <label className="br-switch">
            <span>
              <strong>{tr("Only while the server is running")}</strong>
              <small>{tr("Skips the backup when the server is off, since nothing changed.")}</small>
            </span>
            <Switch checked={draft.onlyWhenRunning} onChange={(event) => set({ onlyWhenRunning: event.target.checked })} />
          </label>
          <div className="br-switch">
            <span>
              <strong>{tr("Backups to keep")}</strong>
              <small>
                {remote
                  ? tr("For SSH servers, old backups follow the retention period in Settings.")
                  : tr("Only the newest ones made by this rule are kept. 0 follows the retention in Settings.")}
              </small>
            </span>
            <input
              type="number"
              className="br-keep"
              min="0"
              max="1000"
              disabled={remote}
              aria-label={tr("Backups to keep")}
              value={draft.keepCount}
              onChange={(event) => set({ keepCount: Math.min(1000, Math.max(0, Number(event.target.value) || 0)) })}
            />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="button ghost" disabled={busy} onClick={onCancel}>
            {tr("Cancel")}
          </button>
          <button type="button" className="button primary" disabled={!ready || busy} data-tip={!ready ? tr("Fill in the name and what to back up first.") : undefined} onClick={onSave}>
            {busy ? tr("Saving…") : tr("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}
