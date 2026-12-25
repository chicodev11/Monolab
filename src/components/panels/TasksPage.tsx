import { useState } from "react";
import type { Step as GenStep, Task as GenTask } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { relativeTime } from "../../lib/format";
import { tr, trBack } from "../../lib/i18n";
import type { Sent } from "../../lib/sent";
import { EmptyState, List, ListRow, SegmentedControl, Switch, LongText } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { TimePicker } from "../ui/TimePicker";

type Task = Sent<GenTask>;
type Step = Sent<GenStep>;
type Kind = "command" | "backup" | "update" | "restart" | "start" | "stop" | "notify";
type Server = { id: string; name: string; core: string; version: string; far?: boolean };
const MOST_STEPS = 8;

function KINDS(): { value: Kind; label: string }[] {
  return [
    { value: "command", label: tr("Command") },
    { value: "backup", label: tr("Backups") },
    { value: "update", label: tr("Updates") },
    { value: "restart", label: tr("Restart") },
    { value: "start", label: tr("Start") },
    { value: "stop", label: tr("Stop server") },
    { value: "notify", label: tr("Alerts") },
  ];
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MARKS = [1800, 900, 600, 300, 180, 60, 30, 10, 5];

function legacyMarks(minutes: number) {
  const out: number[] = [];
  let left = Math.min(30, minutes);
  while (left > 0) {
    out.push(left * 60);
    left -= left > 5 ? left - 5 : left > 1 ? left - 1 : 1;
  }
  return out;
}

function warnMarks(task: Task) {
  return task.warnAt.length ? task.warnAt : legacyMarks(task.warnMinutes);
}

function markLabel(seconds: number) {
  return seconds >= 60 && seconds % 60 === 0 ? tr("{0} min", [seconds / 60]) : tr("{0} sec", [seconds]);
}

function warnPreview(task: Task, seconds: number) {
  const fallback = task.kind === "stop" ? tr("The server stops in {time}.") : tr("The server restarts in {time}.");
  const template = task.message.trim() || fallback;
  return template
    .replaceAll("{time}", markLabel(seconds))
    .replaceAll("{minutes}", String(Math.ceil(seconds / 60)))
    .replaceAll("{seconds}", String(seconds));
}
const POWER = new Set<string>(["restart", "start", "stop"]);

function blankTask(change: Partial<Task> = {}): Task {
  return {
    id: `task-${Date.now()}`,
    name: "",
    enabled: true,
    serverId: "",
    kind: "command",
    command: "",
    message: "",
    schedule: "daily",
    intervalMinutes: 60,
    dailyTime: "04:00",
    lastRunAt: 0,
    weekdays: [],
    warnMinutes: 0,
    warnAt: [300, 60, 10],
    warnStyle: "say",
    finalMessage: "",
    timeWords: [],
    lastResult: "",
    lastOk: false,
    backupScope: "",
    backupPaths: [],
    onlyWhenRunning: false,
    keepCount: 0,
    whenKind: "",
    whenMinutes: 30,
    whenTps: 15,
    whenText: "",
    whenGapMinutes: 30,
    then: [],
    ...change,
  };
}

function blankStep(kind: Kind = "command"): Step {
  return { kind, command: "", message: "", backupScope: "" };
}

const TEMPLATES: { label: string; make: () => Partial<Task> }[] = [
  { label: "Back up daily at 4 AM", make: () => ({ name: tr("Nightly backup"), kind: "backup", schedule: "daily", dailyTime: "04:00" }) },
  { label: "Restart daily at 5 AM", make: () => ({ name: tr("Daily restart"), kind: "restart", schedule: "daily", dailyTime: "05:00", warnAt: [300, 60, 10] }) },
  { label: "Update plugins every night", make: () => ({ name: tr("Nightly updates"), kind: "update", schedule: "daily", dailyTime: "04:30" }) },
  { label: "Save every 30 min", make: () => ({ name: tr("Auto save"), kind: "command", command: "save-all", schedule: "interval", intervalMinutes: 30 }) },
  { label: "Back up, update and restart at 4 AM", make: () => ({ name: tr("Nightly care"), kind: "backup", schedule: "daily", dailyTime: "04:00", then: [blankStep("update"), blankStep("restart")] }) },
  { label: "Stop when nobody is on", make: () => ({ name: tr("Stop when empty"), kind: "stop", schedule: "when", whenKind: "empty", whenMinutes: 30, warnAt: [] }) },
  { label: "Start on weekend mornings", make: () => ({ name: tr("Start on weekends"), kind: "start", schedule: "weekly", weekdays: [5, 6], dailyTime: "09:00" }) },
];

function minutesOf(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
}

function nextRun(task: Task, now = new Date()): Date | null {
  if (!task.enabled || task.schedule === "when") return null;
  if (task.schedule === "interval") {
    const last = task.lastRunAt ? task.lastRunAt * 1000 : now.getTime();
    return new Date(Math.max(now.getTime(), last + task.intervalMinutes * 60000));
  }
  const at = minutesOf(task.dailyTime);
  if (at === null) return null;
  for (let ahead = 0; ahead < 8; ahead += 1) {
    const day = new Date(now);
    day.setDate(now.getDate() + ahead);
    day.setHours(Math.floor(at / 60), at % 60, 0, 0);
    const weekday = (day.getDay() + 6) % 7;
    if (task.schedule === "weekly" && !task.weekdays.includes(weekday)) continue;
    if (day.getTime() > now.getTime()) return day;
  }
  return null;
}

function whenText(task: Task) {
  if (task.schedule === "when") {
    switch (task.whenKind) {
      case "empty":
        return tr("When nobody is on for {0} min", [task.whenMinutes]);
      case "lag":
        return tr("When TPS stays under {0} for {1} min", [task.whenTps, task.whenMinutes]);
      case "log":
        return tr("When the log says \"{0}\"", [task.whenText]);
      default:
        return tr("When the server crashes");
    }
  }
  if (task.schedule === "interval") return tr("Every {0} min", [task.intervalMinutes]);
  if (task.schedule === "weekly") {
    const days = task.weekdays.length === 7 ? tr("Daily") : task.weekdays.map((one) => tr(DAYS[one])).join("·");
    return tr("Every {0} at {1}", [days, task.dailyTime]);
  }
  return tr("Daily at {0}", [task.dailyTime]);
}

function whatText(task: Task, server: string) {
  switch (task.kind) {
    case "command":
      return tr("/{1} on {0}", [server, task.command]);
    case "backup":
      return tr("{0} backup", [server]);
    case "update":
      return tr("Update plugins on {0}", [server]);
    case "restart":
      return warnMarks(task).length ? tr("Restart {0} · warns {1} before", [server, warnMarks(task).map(markLabel).join(", ")]) : tr("Restart {0}", [server]);
    case "start":
      return tr("Start {0}", [server]);
    case "stop":
      return warnMarks(task).length ? tr("Stop {0} · warns {1} before", [server, warnMarks(task).map(markLabel).join(", ")]) : tr("Stop {0}", [server]);
    default:
      return task.message;
  }
}

function resultText(result: string) {
  return result.split(" → ").map(trBack).join(" → ");
}

function kindLabel(kind: string) {
  return KINDS().find((one) => one.value === kind)?.label ?? kind;
}

function nextText(date: Date | null, task: Task) {
  if (!date) return task.enabled && task.schedule === "when" ? tr("Watching") : tr("Off");
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return tr("Next: today {0}", [time]);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return tr("Next: tomorrow {0}", [time]);
  return tr("Next: {0}", [date.toLocaleDateString(undefined, { month: "short", day: "numeric", weekday: "short" }) + " " + time]);
}

function StepsEditor({ steps, onChange }: { steps: Step[]; onChange: (steps: Step[]) => void }) {
  const edit = (index: number, change: Partial<Step>) => onChange(steps.map((one, at) => (at === index ? { ...one, ...change } : one)));
  return (
    <div className="field-block task-steps">
      <span className="field-label">{tr("Then")}</span>
      {steps.map((step, index) => (
        <div className="task-step" key={index}>
          <span className="task-step-number">{index + 2}</span>
          <Dropdown value={step.kind} onChange={(kind) => edit(index, { kind })} options={KINDS()} />
          {step.kind === "command" && (
            <input aria-label={tr("Command to send")} value={step.command} placeholder="save-all" onChange={(event) => edit(index, { command: event.target.value })} />
          )}
          {step.kind === "notify" && (
            <input aria-label={tr("Message")} value={step.message} placeholder={tr("e.g. Time to check the backups")} onChange={(event) => edit(index, { message: event.target.value })} />
          )}
          <button type="button" className="icon-button" aria-label={tr("Remove step")} data-tip={tr("Remove step")} onClick={() => onChange(steps.filter((_, at) => at !== index))}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      {steps.length < MOST_STEPS && (
        <button type="button" className="button ghost small" onClick={() => onChange([...steps, blankStep("restart")])}>
          <Icon name="plus" />
          {tr("Add step")}
        </button>
      )}
      {steps.length > 0 && <small className="field-help">{tr("Steps run in order on the same server. If one fails, the rest are not done and you get an alert.")}</small>}
    </div>
  );
}

function WhenEditor({ draft, far, set }: { draft: Task; far: boolean; set: (change: Partial<Task>) => void }) {
  return (
    <>
      <div className="field-block">
        <Dropdown
          value={draft.whenKind}
          placeholder={tr("Choose a condition")}
          onChange={(whenKind) => set({ whenKind })}
          options={[
            { value: "empty", label: tr("Nobody is on") },
            { value: "lag", label: tr("TPS is low") },
            { value: "log", label: tr("The log says something") },
            { value: "crash", label: tr("The server crashes") },
          ]}
        />
        {far && <small className="field-help">{tr("Conditions only work for servers that run on this PC.")}</small>}
      </div>
      {draft.whenKind === "lag" && (
        <label className="field-inline">
          <span>{tr("TPS under")}</span>
          <input type="number" min="1" max="20" step="0.5" value={draft.whenTps ?? 15} onChange={(event) => set({ whenTps: Number(event.target.value) || 1 })} />
        </label>
      )}
      {(draft.whenKind === "empty" || draft.whenKind === "lag") && (
        <label className="field-inline">
          <span>{tr("For at least")}</span>
          <input type="number" min="1" max="1440" value={draft.whenMinutes} onChange={(event) => set({ whenMinutes: Number(event.target.value) || 1 })} />
          {tr(" min")}
        </label>
      )}
      {draft.whenKind === "log" && (
        <label className="field-block">
          <span className="field-label">{tr("Text to look for")}</span>
          <input value={draft.whenText} placeholder="Can't keep up!" onChange={(event) => set({ whenText: event.target.value })} />
        </label>
      )}
      <label className="field-inline">
        <span>{tr("At most once every")}</span>
        <input type="number" min="1" max="43200" value={draft.whenGapMinutes} onChange={(event) => set({ whenGapMinutes: Number(event.target.value) || 1 })} />
        {tr(" min")}
      </label>
    </>
  );
}

function TaskForm({
  draft,
  servers,
  onChange,
  onCancel,
  onSave,
}: {
  draft: Task;
  servers: Server[];
  onChange: (task: Task) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const set = (change: Partial<Task>) => onChange({ ...draft, ...change });
  const kind = draft.kind as Kind;
  return (
    <div className="task-form">
      <section className="task-part">
      <label className="field-block">
        <span className="field-label">{tr("Name")}</span>
        <input autoFocus value={draft.name} placeholder={tr("e.g. Nightly autosave")} onChange={(event) => set({ name: event.target.value })} />
      </label>
      <div className="field-block">
        <span className="field-label">{tr("What would you like to do?")}</span>
        <SegmentedControl
          className="task-kinds"
          value={kind}
          onChange={(value) => set({ kind: value })}
          options={KINDS()}
        />
      </div>
      {(kind !== "notify" || draft.schedule === "when" || draft.then.length > 0) && (
        <label className="field-block">
          <span className="field-label">{tr("Server")}</span>
          <Dropdown
            value={draft.serverId}
            placeholder={tr("Choose a server")}
            onChange={(serverId) => set({ serverId })}
            options={servers.map((one) => ({ value: one.id, label: one.name, hint: `${one.core} ${one.version}` }))}
          />
        </label>
      )}
      {kind === "command" && (
        <label className="field-block">
          <span className="field-label">{tr("Command to send")}</span>
          <input value={draft.command} placeholder="save-all" onChange={(event) => set({ command: event.target.value })} />
          <small className="field-help">{tr("The leading / is optional. Skipped while the server is off.")}</small>
        </label>
      )}
      {kind === "update" && <p className="field-help"><LongText>{tr("Updates every plugin and mod that has a newer version. Ones that may not work with this server are skipped. If it's running, the new files apply on the next start.")}</LongText></p>}
      {kind === "backup" && <p className="field-help">{tr("If it's running, saving pauses while it packs. Old backups are removed after the retention period in Settings.")}</p>}
      {kind === "start" && <p className="field-help">{tr("Skipped if it's already running.")}</p>}
      {kind === "notify" && (
        <label className="field-block">
          <span className="field-label">{tr("Message")}</span>
          <input value={draft.message} placeholder={tr("e.g. Time to check the backups")} onChange={(event) => set({ message: event.target.value })} />
        </label>
      )}
      <StepsEditor steps={draft.then} onChange={(then) => set({ then })} />
      </section>
      <section className="task-part">
      <div className="field-block">
        <span className="field-label">{tr("When")}</span>
        <SegmentedControl
          value={draft.schedule as "interval" | "daily" | "weekly" | "when"}
          onChange={(schedule) => set({ schedule, whenKind: draft.whenKind || "empty", whenTps: draft.whenTps || 15, whenMinutes: draft.whenMinutes || 30, whenGapMinutes: draft.whenGapMinutes || 30, weekdays: schedule === "weekly" && !draft.weekdays.length ? [0, 1, 2, 3, 4, 5, 6] : draft.weekdays })}
          options={[
            { value: "daily", label: tr("Daily") },
            { value: "weekly", label: tr("On days") },
            { value: "interval", label: tr("Every few minutes") },
            { value: "when", label: tr("On a condition") },
          ]}
        />
      </div>
      {draft.schedule === "weekly" && (
        <div className="task-days" role="group">
          {DAYS.map((day, index) => {
            const on = draft.weekdays.includes(index);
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
      {draft.schedule === "when" ? (
        <WhenEditor draft={draft} far={!!servers.find((one) => one.id === draft.serverId)?.far} set={set} />
      ) : draft.schedule === "interval" ? (
        <label className="field-inline">
          <span>{tr("Interval")}</span>
          <input type="number" min="1" max="43200" value={draft.intervalMinutes} onChange={(event) => set({ intervalMinutes: Number(event.target.value) || 1 })} />
          {tr(" min")}
        </label>
      ) : (
        <label className="field-inline">
          <span>{tr("Time")}</span>
          <TimePicker value={draft.dailyTime} onChange={(dailyTime) => set({ dailyTime })} />
        </label>
      )}
      {(kind === "restart" || kind === "stop") && (() => {
        const marks = warnMarks(draft);
        const on = marks.length > 0;
        return (
          <div className="task-warn">
            <label className="task-warn-toggle">
              <Switch
                checked={on}
                onChange={(event) => set(event.target.checked ? { warnAt: [300, 60, 10], warnMinutes: 0 } : { warnAt: [], warnMinutes: 0 })}
              />
              <span>
                <strong>{tr("Warn players in game")}</strong>
                <small>{tr("Messages go out before it happens. On a daily or weekly schedule they start early, so it still happens at the set time.")}</small>
              </span>
            </label>
            {on && (
              <>
                <div className="field-block">
                  <span className="field-label">{tr("When to warn")}</span>
                  <div className="task-days" role="group">
                    {MARKS.map((seconds) => {
                      const picked = marks.includes(seconds);
                      return (
                        <button
                          type="button"
                          key={seconds}
                          className={`task-day ${picked ? "on" : ""}`}
                          aria-pressed={picked}
                          onClick={() => {
                            const next = picked ? marks.filter((one) => one !== seconds) : [...marks, seconds];
                            set({ warnAt: next.sort((a, b) => b - a), warnMinutes: 0 });
                          }}
                        >
                          {markLabel(seconds)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="field-block">
                  <span className="field-label">{tr("How to show it")}</span>
                  <SegmentedControl
                    className="page-tabs"
                    value={(draft.warnStyle || "say") as "say" | "tellraw" | "title"}
                    onChange={(warnStyle) => set({ warnStyle })}
                    options={[
                      { value: "say", label: tr("Chat ([Server])") },
                      { value: "tellraw", label: tr("Chat (no name)") },
                      { value: "title", label: tr("Big text on screen") },
                    ]}
                  />
                </div>
                <label className="field-block">
                  <span className="field-label">{tr("Warning text")}</span>
                  <input
                    value={draft.message}
                    placeholder={kind === "stop" ? tr("The server stops in {time}.") : tr("The server restarts in {time}.")}
                    onChange={(event) => set({ message: event.target.value })}
                  />
                  <small className="field-help">{tr("{time} becomes the time left, like 5 min or 10 sec.")}</small>
                </label>
                <label className="field-block">
                  <span className="field-label">{tr("Last message (optional)")}</span>
                  <input
                    value={draft.finalMessage}
                    placeholder={kind === "stop" ? tr("Stopping now.") : tr("Restarting now. Come back in a minute!")}
                    onChange={(event) => set({ finalMessage: event.target.value })}
                  />
                  <small className="field-help">{tr("Sent right before it happens. Leave empty to skip.")}</small>
                </label>
                <p className="task-warn-preview">
                  <span className="muted">{tr("Players will see")}</span>
                  {marks.slice(0, 3).map((seconds) => (
                    <code key={seconds}>{warnPreview(draft, seconds)}</code>
                  ))}
                  {draft.finalMessage.trim() && <code>{draft.finalMessage.trim()}</code>}
                </p>
              </>
            )}
          </div>
        );
      })()}
      </section>
      <div className="modal-actions">
        <button className="button ghost" onClick={onCancel}>
          {tr("Cancel")}
        </button>
        <button className="button primary" onClick={onSave}>
          {tr("Save")}
        </button>
      </div>
    </div>
  );
}

export function TasksPage({
  tasks,
  servers,
  draft,
  onDraft,
  onChanged,
  onNotice,
  onError,
  confirm,
}: {
  tasks: Task[];
  servers: Server[];
  draft: Task | null;
  onDraft: (task: Task | null) => void;
  onChanged: (list: Task[]) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
}) {
  const [running, setRunning] = useState<string | null>(null);
  const name = (id: string) => servers.find((one) => one.id === id)?.name ?? tr("Deleted server");

  const save = async (task: Task) => {
    try {
      const fallback = task.kind === "stop" ? tr("The server stops in {time}.") : task.kind === "restart" ? tr("The server restarts in {time}.") : "";
      onChanged(await commands.saveTask({ ...task, message: task.message.trim() || fallback, timeWords: [tr("{0} min"), tr("{0} sec")] }));
      onDraft(null);
      onNotice(tr("Saved {0}.", [task.name]));
    } catch (cause) {
      onError(String(cause));
    }
  };
  const toggle = async (task: Task, enabled: boolean) => {
    try {
      onChanged(await commands.saveTask({ ...task, enabled }));
    } catch (cause) {
      onError(String(cause));
    }
  };
  const remove = async (task: Task) => {
    if (!(await confirm(tr("Delete {0}?", [task.name]), tr("This task won't repeat. Its past actions won't be undone."), tr("Delete"), true))) return;
    try {
      onChanged(await commands.deleteTask(task.id));
    } catch (cause) {
      onError(String(cause));
    }
  };
  const runNow = async (task: Task) => {
    if (POWER.has(task.kind) && task.kind !== "start" && !(await confirm(tr("Do it now?"), whatText(task, name(task.serverId)), tr("Do it now")))) return;
    setRunning(task.id);
    try {
      onNotice(await commands.runTaskNow(task.id));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setRunning(null);
      onChanged(await commands.listTasks().catch(() => tasks));
    }
  };

  const ordered = [...tasks].sort((a, b) => (nextRun(a)?.getTime() ?? Infinity) - (nextRun(b)?.getTime() ?? Infinity));

  return (
    <div className="tasks-page">
      {!draft && (
        <div className="tasks-bar">
          <p className="modal-copy">{tr("The app does these on schedule. It needs to be running.")}</p>
          <button className="button primary" onClick={() => onDraft(blankTask())}>
            <Icon name="plus" />
            {tr("Add task")}
          </button>
        </div>
      )}
      {draft ? (
        <>
          {!tasks.some((one) => one.id === draft.id) && (
            <div className="task-templates">
              <span>{tr("Quick start")}</span>
              {TEMPLATES.map((one) => (
                <button key={one.label} type="button" className="chip-button" onClick={() => onDraft(blankTask({ ...one.make(), id: draft.id, serverId: draft.serverId || servers[0]?.id || "" }))}>
                  {tr(one.label)}
                </button>
              ))}
            </div>
          )}
          <TaskForm draft={draft} servers={servers} onChange={onDraft} onCancel={() => onDraft(null)} onSave={() => void save(draft)} />
        </>
      ) : tasks.length ? (
        <List className="task-list" label={tr("Tasks")}>
          {ordered.map((task) => {
            const next = nextRun(task);
            return (
              <ListRow
                className={`task-row ${task.enabled ? "" : "off"}`}
                key={task.id}
                title={task.name}
                subtitle={
                  <>
                    <span className="task-what">{[whatText(task, name(task.serverId)), ...task.then.map((step) => kindLabel(step.kind))].join(" → ")} · {whenText(task)}</span>
                    {task.lastRunAt > 0 && task.lastResult && (
                      <small className={`task-last ${task.lastOk ? "ok" : "bad"}`} data-tip={resultText(task.lastResult)}>
                        <Icon name={task.lastOk ? "check" : "alert"} />
                        {relativeTime(task.lastRunAt)} · {resultText(task.lastResult)}
                      </small>
                    )}
                  </>
                }
                meta={<span className="task-next">{nextText(next, task)}</span>}
                actions={
                <>
                <button className="button ghost small" disabled={running === task.id} data-tip={(running === task.id) ? tr("Wait until it finishes.") : undefined} onClick={() => void runNow(task)}>
                  {running === task.id ? tr("Running…") : tr("Do it now")}
                </button>
                <button className="icon-button" aria-label={tr("Edit")} data-tip={tr("Edit")} onClick={() => onDraft(task)}>
                  <Icon name="pencil" />
                </button>
                <button className="icon-button danger" aria-label={tr("Delete")} data-tip={tr("Delete")} onClick={() => void remove(task)}>
                  <Icon name="trash" />
                </button>
                  <label className="switch" aria-label={tr("Enable")}>
                    <input type="checkbox" checked={task.enabled} onChange={(event) => void toggle(task, event.target.checked)} />
                    <span />
                  </label>
                </>
                }
              />
            );
          })}
        </List>
      ) : (
        <EmptyState
          icon="schedule"
          title={tr("No tasks yet.")}
          hint={tr("Back up, restart or run commands on a schedule. For example: back up every day at 4 AM.")}
        />
      )}
    </div>
  );
}
