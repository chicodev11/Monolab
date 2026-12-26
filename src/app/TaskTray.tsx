import { tellProblem } from "../lib/problem";
import { copyText } from "../lib/ui/copy";
import { CopyIcon } from "../components/ui/CopyIcon";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CoreIcon } from "../components/ui/CoreIcon";
import { Icon } from "../components/ui/Icon";
import { relativeTime } from "../lib/format";
import { tr, trBack } from "../lib/i18n";
import { isCancelled } from "../lib/jobs";
import { clearTaskLog, forgetTask, logTask, retryTask, useTaskLog, type TaskRecord } from "../lib/taskLog";
import { taskRows, type TaskRow } from "./taskRows";
import type { AppController } from "./useAppController";
import "./TaskTray.css";

const SETTLE_MS = 500;

function timeLeft(began: { at: number; percent: number } | undefined, percent: number | null) {
  if (!began || percent === null || percent - began.percent < 2 || percent >= 100) return "";
  const seconds = Math.round(((Date.now() - began.at) / 1000 / (percent - began.percent)) * (100 - percent));
  if (seconds < 1) return "";
  return seconds < 60 ? tr("{0} s left", [seconds]) : tr("{0} min left", [Math.ceil(seconds / 60)]);
}

function Mark({ one }: { one: { icon?: string; core?: string } }) {
  return <span className="task-mark">{one.core ? <CoreIcon core={one.core} /> : <Icon name={one.icon ?? "box"} />}</span>;
}

export function TaskTray({ app }: { app: AppController }) {
  const rows = taskRows(app);
  const records = useTaskLog();
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState({ right: 12, top: 56, origin: "50% 0" });
  const [copied, setCopied] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const errorNow = useRef(app.error);
  errorNow.current = app.error;
  const before = useRef<TaskRow[]>([]);
  const began = useRef(new Map<string, { at: number; percent: number }>());

  useEffect(() => {
    for (const one of rows) {
      const start = began.current.get(one.id);
      if (one.percent === null) began.current.delete(one.id);
      else if (!start || one.percent < start.percent) began.current.set(one.id, { at: Date.now(), percent: one.percent });
    }
    const gone = before.current.filter((one) => !one.quiet && !rows.some((row) => row.id === one.id));
    before.current = rows;
    for (const one of gone) {
      began.current.delete(one.id);
      if (one.cancelling) continue;
      window.setTimeout(() => {
        const error = errorNow.current ?? undefined;
        if (!isCancelled(error)) logTask({ title: one.noun ?? one.title, line: one.core ? tr("Server creation") : "", icon: one.icon, core: one.core, error, retry: one.id === "create" ? app.retryCreate : undefined });
      }, SETTLE_MS);
    }
  });

  const failed = records.filter((one) => one.error);
  const done = records.filter((one) => !one.error);
  const shown = rows.length > 0 || records.length > 0;

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = button.current?.getBoundingClientRect();
      if (!box) return;
      const width = panel.current?.offsetWidth ?? 360;
      const middle = box.left + box.width / 2;
      const right = Math.max(12, Math.min(window.innerWidth - middle - width / 2, window.innerWidth - width - 12));
      setSpot({ right, top: box.bottom + 12, origin: `${middle - (window.innerWidth - right - width)}px -24px` });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  if (!shown) return null;
  const now = rows[0];
  const label = now?.title ?? (failed.length ? tr("Needs attention") : tr("All done"));

  const recordRow = (one: TaskRecord) => (
    <li key={one.id}>
      <Mark one={one} />
      <div className="task-row-text">
        <strong>{one.title}</strong>
        <small>{[one.line, relativeTime(Math.floor(one.at / 1000))].filter(Boolean).join(" · ")}</small>
        {one.error && <p>{trBack(one.error)}</p>}
      </div>
      {one.retry && (
        <button
          type="button"
          className="icon-button"
          disabled={one.line === tr("Server creation") && app.creating}
          aria-label={tr("Try again")}
          data-tip={tr("Try again")}
          onClick={() => retryTask(one)}
        >
          <Icon name="refresh" />
        </button>
      )}
      {one.error && (
        <button
          type="button"
          className="icon-button"
          aria-label={tr("Copy error")}
          data-tip={tr("Copy error")}
          onClick={() => {
            void copyText(one.error ?? "").then(() => setCopied(one.id), tellProblem);
            window.setTimeout(() => setCopied(""), 1400);
          }}
        >
          <CopyIcon done={copied === one.id} />
        </button>
      )}
      <button type="button" className="icon-button" aria-label={tr("Remove from history")} data-tip={tr("Remove from history")} onClick={() => forgetTask(one.id)}>
        <Icon name="close" />
      </button>
    </li>
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`task-tray ${now ? "busy" : ""} ${!now && failed.length ? "failed" : ""}`}
        aria-label={`${tr("Tasks")}: ${label}`}
        aria-expanded={open}
        data-tip={open ? undefined : tr("Tasks")}
        onClick={() => setOpen((was) => !was)}
      >
        <Icon name={now ? "refresh" : failed.length ? "alert" : "check"} />
        {(now || failed.length > 0) && <span className="task-tray-name" key={label}>{label}</span>}
        {now?.percent != null && <b>{now.percent}%</b>}
        {now && (
          <i className={now.percent === null ? "waiting" : ""} aria-hidden>
            <u style={now.percent === null ? undefined : { transform: `scaleX(${now.percent / 100})` }} />
          </i>
        )}
      </button>
      {open &&
        createPortal(
          <div ref={panel} className="task-panel" role="dialog" aria-label={tr("Tasks")} style={{ right: spot.right, top: spot.top, transformOrigin: spot.origin }}>
            {rows.length > 0 && (
              <section aria-label={tr("In progress")}>
                <h4>{tr("In progress")}</h4>
                <ul>
                  {rows.map((one) => (
                    <li key={one.id}>
                      <Mark one={one} />
                      <div className="task-row-text">
                        <strong>{one.title}</strong>
                        {one.line && <small>{one.line}</small>}
                        <div className={`task-bar ${one.percent === null ? "waiting" : ""}`}>
                          <i style={one.percent === null ? undefined : { width: `${one.percent}%` }} />
                        </div>
                        {one.percent !== null && <small className="task-row-left">{[`${one.percent}%`, timeLeft(began.current.get(one.id), one.percent)].filter(Boolean).join(" · ")}</small>}
                      </div>
                      {one.onCancel && (
                        <button type="button" className="icon-button" disabled={one.cancelling} aria-label={tr("Cancel {0}", [one.title])} data-tip={one.cancelling ? tr("Cancelling…") : tr("Cancel")} onClick={one.onCancel}>
                          <Icon name="close" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {failed.length > 0 && (
              <section aria-label={tr("Needs attention")}>
                <h4>
                  {tr("Needs attention")}
                  <button type="button" onClick={() => clearTaskLog(true)}>{tr("Clear list")}</button>
                </h4>
                <ul className="bad">{failed.map(recordRow)}</ul>
              </section>
            )}
            {done.length > 0 && (
              <section aria-label={tr("Done")}>
                <h4>
                  {tr("Done")}
                  <button type="button" onClick={() => clearTaskLog(false)}>{tr("Clear list")}</button>
                </h4>
                <ul>{done.map(recordRow)}</ul>
              </section>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
