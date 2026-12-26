import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RollbackAsk, RollbackJob, RollbackResult, RollbackState } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { Dropdown } from "../ui/Dropdown";
import { TimePicker } from "../ui/TimePicker";
import { Checkbox } from "../primitives";
import { actorName, areaFor, blockName, followRollback, type RollbackStart } from "./rollback";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function moment(at: number) {
  return new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function dayText(at: number) {
  const day = new Date(at);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
}

function timeAt(day: string, time: string) {
  return new Date(`${day}T${time}:00`).getTime();
}

function spanOf(range: string, since: number | undefined, until: number | undefined, custom: { fromDay: string; from: string; toDay: string; to: string }) {
  const now = Date.now();
  if (range === "group" && since && until) return { from: since, to: until };
  if (range === "custom") return { from: timeAt(custom.fromDay, custom.from), to: timeAt(custom.toDay, custom.to) + MINUTE - 1 };
  return { from: range === "since" ? (since ?? now) : now - Number(range) * MINUTE, to: now };
}

export function RollbackDialog({
  server,
  start,
  players,
  days,
  onClose,
  onDone,
  onNotice,
}: {
  server: { id: string; name: string; status: string };
  start: RollbackStart;
  players: string[];
  days: string[];
  onClose: () => void;
  onDone: () => void;
  onNotice: (message: string) => void;
}) {
  const [player, setPlayer] = useState(start.player ?? "");
  const [range, setRange] = useState(start.until ? "group" : start.since ? "since" : "60");
  const [today] = useState(() => dayText(Date.now()));
  const [custom, setCustom] = useState({ fromDay: today, from: "00:00", toDay: today, to: "23:55" });
  const [area, setArea] = useState(start.cube ? "cube" : start.box ? "box" : start.spot ? "16" : "all");
  const [items, setItems] = useState(true);
  const [ready, setReady] = useState<{ ask: RollbackAsk; result: RollbackResult } | null>(null);
  const [work, setWork] = useState<{ kind: "preview" | "apply" | "undo"; state: RollbackState | null } | null>(null);
  const [error, setError] = useState("");
  const [jobs, setJobs] = useState<RollbackJob[]>([]);
  const alive = useRef(true);
  const running = server.status === "running";
  const busy = work !== null;

  const loadJobs = useCallback(() => {
    commands.blockRollbacks(server.id).then(
      (got) => alive.current && setJobs(got),
      () => undefined,
    );
  }, [server.id]);

  useEffect(() => {
    alive.current = true;
    loadJobs();
    return () => {
      alive.current = false;
    };
  }, [loadJobs]);

  const change = (apply: () => void) => {
    apply();
    setReady(null);
    setError("");
  };

  const run = async (kind: "preview" | "apply" | "undo", begin: () => Promise<number>) => {
    setError("");
    setWork({ kind, state: null });
    try {
      const nonce = await begin();
      const done = await followRollback(server.id, nonce, (state) => setWork({ kind, state }), () => alive.current);
      return done?.result ?? null;
    } catch (cause) {
      if (alive.current) setError(trBack(cause instanceof Error ? cause.message : String(cause)));
      return null;
    } finally {
      if (alive.current) setWork(null);
    }
  };

  const preview = async () => {
    const ask: RollbackAsk = { world: start.world, player, ...spanOf(range, start.since, start.until, custom), area: areaFor(start, area), items };
    const result = await run("preview", () => commands.startBlockRollback(server.id, ask, true));
    if (result) setReady({ ask, result });
  };

  const apply = async () => {
    if (!ready) return;
    const result = await run("apply", () => commands.startBlockRollback(server.id, ready.ask, false));
    setReady(null);
    loadJobs();
    if (!result) return;
    onNotice(result.itemsLeft ? tr("Rolled back. Some items had no room or were already gone.") : tr("Rolled back. You can undo it below."));
    onDone();
  };

  const undo = async (job: RollbackJob) => {
    const result = await run("undo", () => commands.undoBlockRollback(server.id, job.id ?? ""));
    setReady(null);
    loadJobs();
    if (!result) return;
    onNotice(result.changed ? tr("Undone. Blocks changed since the rollback were left alone.") : tr("Undone. The blocks are back to how they were before the rollback."));
    onDone();
  };

  const found = ready?.result;
  const nothing = !!found && !found.ready && !found.items;
  const total = work?.state?.total ?? 0;
  const why = !running ? tr("Start the server first.") : busy ? tr("Wait until it finishes.") : undefined;
  const dayOptions = Array.from(new Set([today, ...days])).map((day) => ({ value: day, label: day }));

  return createPortal(
    <div className="modal-backdrop roomy" onClick={() => !busy && onClose()}>
      <div className="add-modal rollback-dialog" role="dialog" aria-modal="true" aria-label={tr("Roll back blocks")} onClick={(event) => event.stopPropagation()}>
        <div className="tool-top">
          <p>
            <strong>{tr("Roll back blocks")}</strong> · {server.name}
          </p>
          <div className="modal-top-actions">
            <button className="close in-flow" aria-label={tr("Close")} disabled={busy} data-tip={busy ? tr("Wait until it finishes.") : undefined} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <p className="muted trim-lead">{tr("Puts blocks back to how they were before the chosen time. Blocks someone changed afterwards are left alone.")}</p>
        <div className="rollback-fields">
          <label>
            <span>{tr("Dimension")}</span>
            <code>{start.world}</code>
          </label>
          <label>
            <span>{tr("Who")}</span>
            <Dropdown
              value={player}
              disabled={busy}
              options={[{ value: "", label: tr("Everyone") }, ...Array.from(new Set([...(start.player ? [start.player] : []), ...players])).map((name) => ({ value: name, label: actorName(name) }))]}
              onChange={(next) => change(() => setPlayer(next))}
            />
          </label>
          <label>
            <span>{tr("Period")}</span>
            <Dropdown
              value={range}
              disabled={busy}
              options={[
                ...(start.until ? [{ value: "group", label: tr("Only this group") }] : []),
                ...(start.since ? [{ value: "since", label: tr("Since {0}", [moment(start.since)]) }] : []),
                { value: "10", label: tr("Last 10 minutes") },
                { value: "60", label: tr("Last hour") },
                { value: "360", label: tr("Last 6 hours") },
                { value: "1440", label: tr("Last 24 hours") },
                { value: String((7 * DAY) / MINUTE), label: tr("Last 7 days") },
                { value: "custom", label: tr("Pick a time") },
              ]}
              onChange={(next) => change(() => setRange(next))}
            />
          </label>
          <label>
            <span>{tr("Area")}</span>
            <Dropdown
              value={area}
              disabled={busy}
              options={[
                ...(start.cube ? [{ value: "cube", label: tr("Around this group") }] : []),
                ...(start.box ? [{ value: "box", label: tr("Selected area") }] : []),
                ...(start.spot ? ["8", "16", "32", "64"].map((reach) => ({ value: reach, label: tr("Within {0} blocks", [reach]) })) : []),
                { value: "all", label: tr("Whole dimension") },
              ]}
              onChange={(next) => change(() => setArea(next))}
            />
          </label>
        </div>
        {range === "custom" && (
          <div className="rollback-times">
            <span>{tr("From")}</span>
            <Dropdown value={custom.fromDay} disabled={busy} options={dayOptions} onChange={(fromDay) => change(() => setCustom({ ...custom, fromDay }))} />
            <TimePicker value={custom.from} disabled={busy} onChange={(from) => change(() => setCustom({ ...custom, from }))} />
            <span>{tr("Until")}</span>
            <Dropdown value={custom.toDay} disabled={busy} options={dayOptions} onChange={(toDay) => change(() => setCustom({ ...custom, toDay }))} />
            <TimePicker value={custom.to} disabled={busy} onChange={(to) => change(() => setCustom({ ...custom, to }))} />
          </div>
        )}
        <div className="rollback-items">
          <Checkbox label={tr("Put chest items back too")} checked={items} disabled={busy} onChange={(event) => change(() => setItems(event.target.checked))} />
          <small className="muted">{tr("Items a player still carries aren't taken back, so they can end up doubled.")}</small>
        </div>
        {error && <p className="modal-error">{error}</p>}
        {work && (
          <div className="trim-progress" role="status">
            <span>{work.kind === "preview" ? tr("Checking the blocks…") : work.kind === "apply" ? tr("Putting blocks back…") : tr("Undoing…")}</span>
            <div className="trim-bar">
              <div className="trim-bar-fill" style={{ width: `${total ? Math.min(100, ((work.state?.done ?? 0) / total) * 100) : 0}%` }} />
            </div>
          </div>
        )}
        {found && !work && (
          <>
            <div className="trim-report">
              <div>
                <span>{tr("Blocks to put back")}</span>
                <strong>{(found.ready ?? 0).toLocaleString()}</strong>
              </div>
              <div>
                <span>{tr("Items to move")}</span>
                <strong>{(found.items ?? 0).toLocaleString()}</strong>
              </div>
              <div>
                <span>{tr("Already the same")}</span>
                <strong>{(found.already ?? 0).toLocaleString()}</strong>
              </div>
              <div>
                <span>{tr("Changed since, left alone")}</span>
                <strong>{((found.changed ?? 0) + (found.missing ?? 0)).toLocaleString()}</strong>
              </div>
            </div>
            {found.full && <p className="muted trim-lead">{tr("There are too many changes for one rollback. Pick a smaller area or a shorter time.")}</p>}
            {!!found.skipped?.length && (
              <details className="rollback-skipped">
                <summary>{tr("Blocks left alone")}</summary>
                <ul>
                  {found.skipped.map((one) => (
                    <li key={`${one.x},${one.y},${one.z}`}>
                      <code>
                        {one.x}, {one.y}, {one.z}
                      </code>
                      <span>{tr("{0} now, was {1}", [blockName(one.now ?? ""), blockName(one.target ?? "")])}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        <div className="trim-actions">
          {!running && <span className="muted">{tr("Start the server first. Blocks are put back while it runs.")}</span>}
          {nothing && !work && <span className="muted">{tr("There is nothing to put back here.")}</span>}
          {ready && !nothing ? (
            <button className="button primary" disabled={busy || !running} data-tip={why} onClick={() => void apply()}>
              <Icon name="history" />
              {tr("Put blocks back")}
            </button>
          ) : (
            <button className="button primary" disabled={busy || !running} data-tip={why} onClick={() => void preview()}>
              <Icon name="eye" />
              {tr("Preview")}
            </button>
          )}
        </div>
        {jobs.length > 0 && (
          <div className="rollback-jobs">
            <strong>{tr("Recent rollbacks")}</strong>
            <div className="ov-list">
              {jobs.map((job) => (
                <div key={job.id} className={`ov-row ${job.undone ? "off" : ""}`}>
                  <div className="ov-name">
                    <strong>{moment(job.at ?? 0)}</strong>
                    <small>
                      {job.kind === "edit" ? [tr("Placed blocks"), blockName(job.what ?? "")].filter(Boolean).join(" · ") : job.player ? actorName(job.player) : tr("Everyone")} · {job.world} · {tr("{0} blocks", [(job.blocks ?? 0).toLocaleString()])}
                      {job.partial ? ` · ${tr("Stopped partway")}` : ""}
                    </small>
                  </div>
                  <button
                    className="button secondary small"
                    disabled={busy || !running || job.undone}
                    data-tip={job.undone ? undefined : why}
                    onClick={() => void undo(job)}
                  >
                    <Icon name="undo" />
                    {job.undone ? tr("Cancelled") : tr("Undo rollback")}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
