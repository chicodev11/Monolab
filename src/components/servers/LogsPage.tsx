import { useEffect, useMemo, useState } from "react";
import { commands } from "../../lib/ipc";
import { tk, tr, trBack } from "../../lib/i18n";
import { date, relativeTime } from "../../lib/format";
import { type LogLevel, lineMatches } from "../../lib/logFilter";
import { period, useAttention } from "../../lib/polling";
import { Banner, EmptyState, FilterTabs, SearchField } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { CrashPanel } from "../panels/CrashPanel";
import { LogFilters } from "../console/LogFilters";
import { LogLines } from "../console/ConsoleOutput";

type Of<T extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<T>>;
export type LogView = "read" | "events" | "crash" | "runs" | "audit";

/** A server's Logs tool: log files, the daily summary, crashes, run history and the app's own log. */
export function LogsPage({
  serverId,
  running,
  view,
  onView,
  crash,
  onCrash,
  onError,
  onNotice,
  confirm,
}: {
  serverId: string;
  running: boolean;
  view: LogView;
  onView: (view: LogView) => void;
  /** The crash report open in the Crashes tab. */
  crash: string | null;
  onCrash: (fileName: string | null) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
}) {
  const attention = useAttention();
  const [logFiles, setLogFiles] = useState<Of<typeof commands.listLogFiles>>([]);
  const [readLogFile, setReadLogFile] = useState("latest.log");
  const [activeLogFile, setActiveLogFile] = useState("latest.log");
  const [logQuery, setLogQuery] = useState("");
  const [logLevelView, setLogLevelView] = useState<LogLevel[]>([]);
  const [logNarrow, setLogNarrow] = useState({ source: "", from: "", to: "", name: "" });
  const [parsedLogs, setParsedLogs] = useState<Of<typeof commands.listLogEntries>>([]);
  const [auditEntries, setAuditEntries] = useState<Of<typeof commands.listAuditEntries>>([]);
  const [crashReports, setCrashReports] = useState<Of<typeof commands.listCrashReports>>([]);
  const [dailyStats, setDailyStats] = useState<Of<typeof commands.summarizeLogs>>([]);
  const [timeline, setTimeline] = useState<Of<typeof commands.readLogTimeline>>([]);
  const [timelineKind, setTimelineKind] = useState("All");
  const [runs, setRuns] = useState<Of<typeof commands.listRuns> | null>(null);
  const [sharingLog, setSharingLog] = useState(false);

  const logLines = useMemo(
    () => parsedLogs.map((entry) => ({ serverId: "", line: entry.line, stream: "stdout", noise: false, ansi: "" })),
    [parsedLogs],
  );
  const narrowedLogLines = useMemo(
    () => (logNarrow.source || logNarrow.from || logNarrow.to ? logLines.filter((log) => lineMatches(log.line, { query: "", ...logNarrow })) : logLines),
    [logLines, logNarrow],
  );

  useEffect(() => {
    let gone = false;
    const keep = <T,>(set: (value: T) => void) => (value: T) => !gone && set(value);
    commands.listLogFiles(serverId).then(keep(setLogFiles), (cause) => onError(String(cause)));
    commands.listCrashReports(serverId).then(keep(setCrashReports), () => !gone && setCrashReports([]));
    commands.summarizeLogs(serverId).then(keep(setDailyStats), () => !gone && setDailyStats([]));
    commands.readLogTimeline(serverId, "latest.log", "All").then(keep(setTimeline), () => !gone && setTimeline([]));
    Promise.all([commands.listLogEntries(serverId, "", "All", "latest.log"), commands.listAuditEntries(serverId)]).then(
      ([entries, audit]) => {
        if (gone) return;
        setParsedLogs(entries);
        setAuditEntries(audit);
      },
      (cause) => onError(String(cause)),
    );
    return () => {
      gone = true;
    };
  }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The open latest.log follows a running server.
  useEffect(() => {
    if (view !== "read" || readLogFile !== "latest.log" || !running) return;
    const every = period(3000, attention);
    if (every === null) return;
    const timer = window.setInterval(() => {
      void commands.listLogEntries(serverId, "", "All", readLogFile).then(setParsedLogs).catch(() => {});
    }, every);
    return () => window.clearInterval(timer);
  }, [view, readLogFile, serverId, running, attention]);

  useEffect(() => {
    if (view !== "runs") return;
    setRuns(null);
    const pull = () => void commands.listRuns(serverId).then(setRuns, () => setRuns([]));
    pull();
    const timer = window.setInterval(pull, 10_000);
    return () => window.clearInterval(timer);
  }, [view, serverId]);

  async function refreshParsedLogs(level = "All", fileName = readLogFile) {
    try {
      const [entries, nextAuditEntries] = await Promise.all([commands.listLogEntries(serverId, "", level, fileName), commands.listAuditEntries(serverId)]);
      setParsedLogs(entries);
      setAuditEntries(nextAuditEntries);
    } catch (cause) {
      onError(String(cause));
    }
  }

  async function loadTimeline(fileName = activeLogFile, kind = timelineKind) {
    try {
      setActiveLogFile(fileName);
      setTimelineKind(kind);
      setTimeline(await commands.readLogTimeline(serverId, fileName, kind));
    } catch (cause) {
      onError(String(cause));
    }
  }

  async function shareLog(fileName: string) {
    if (!fileName) return;
    let body = tr("Uploads {0} to mclo.gs. Anyone with the link can read it.", [fileName]);
    try {
      const preview = await commands.previewShareLog(serverId, fileName);
      const hidden = preview.masked.ips + preview.masked.paths + preview.masked.secrets;
      body += "\n\n" + tr("{0, plural, one {# line} other {# lines}} · masking {1, plural, one {# IP} other {# IPs}}, {2, plural, one {# home path} other {# home paths}}, {3, plural, one {# secret} other {# secrets}}.", [
        preview.lines,
        preview.masked.ips,
        preview.masked.paths,
        preview.masked.secrets,
      ]);
      if (hidden > 0 && preview.sample.length) {
        body += "\n\n" + tr("Masked examples:") + "\n" + preview.sample.map((line) => `  ${line}`).join("\n");
      }
    } catch {
      body += "\n\n" + tr("IP addresses, home paths and secrets are masked before upload.");
    }
    const ok = await confirm(tr("Upload the log"), body, tr("Upload"));
    if (!ok) return;
    setSharingLog(true);
    try {
      const url = await commands.shareLog(serverId, fileName);
      await navigator.clipboard.writeText(url).catch(() => {});
      onNotice(tr("{0} — address copied.", [url]));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setSharingLog(false);
    }
  }

  return (
    <div className="tool-content log-page">
      <div className="wb-head log-head">
        <h1>{tr("Logs")}</h1>
        <FilterTabs
          value={view === "audit" ? "runs" : view}
          onChange={onView}
          label={tr("Logs")}
          options={[
            { value: "read", label: tr("Logs") },
            { value: "events", label: tr("Summary") },
            { value: "crash", label: tr("Crashes"), count: crashReports.length || null },
            { value: "runs", label: tr("Activity") },
          ]}
        />
        {view === "read" && (
        <>
        <span className="live-spacer" />
        <Dropdown
          value={readLogFile}
          onChange={(file) => {
            setReadLogFile(file);
            void refreshParsedLogs("All", file);
          }}
          options={
            logFiles.length
              ? logFiles.map((file) => ({
                  value: file.fileName,
                  label: file.fileName,
                  hint: file.compressed ? tr("Compression") : undefined,
                }))
              : [{ value: "latest.log", label: "latest.log" }]
          }
          placeholder={tr("Log file")}
        />
        <SearchField className="console-search" value={logQuery} onChange={setLogQuery} placeholder={tr("Search logs")} />
        <button
          className="button secondary small"
          disabled={sharingLog}
          data-tip={tr("Uploads {0} to mclo.gs and creates a link. IP addresses, home paths and secrets are masked.", [readLogFile])}
          onClick={() => void shareLog(readLogFile)}
        >
          {sharingLog ? tr("Uploading…") : tr("Share as a link")}
        </button>
        </>
        )}
      </div>
      <div className="page-body">
      {(view === "audit" || view === "runs") && (
        <div className="log-view audit">
      <section className="audit-center">
        <div className="audit-heading">
          <div>
            <strong>{tr("App activity")}</strong>
            <p>{tr("Records starts, stops, settings and file saves, backups and upgrades.")}</p>
          </div>
        </div>
        {auditEntries.length ? (
          <div className="audit-list">
            {auditEntries.map((entry) => (
              <article key={entry.id}>
                <b>{entry.category}</b>
                <div>
                  <strong>{trBack(entry.action)}</strong>
                  <p>{trBack(entry.detail)}</p>
                </div>
                <time>{date(entry.createdAt)}</time>
              </article>
            ))}
          </div>
        ) : (
          <p className="alert-empty">{tr("No audit entries for this server yet.")}</p>
        )}
      </section>
        </div>
      )}
      {(view === "runs" || view === "audit") && (
        <div className="log-view">
          {runs === null ? (
            <p className="muted tool-empty">{tr("Loading…")}</p>
          ) : runs.length === 0 ? (
            <EmptyState
              icon="clock"
              title={tr("No run history yet")}
              hint={tr("Starts, stops and crashes are recorded here from now on. SSH and panel servers are recorded while the app is open.")}
            />
          ) : (
            <div className="run-list">
              {runs.map((one, index) => {
                const look = {
                  start: { label: tr("Started"), tone: "ok" },
                  stop: { label: tr("Stopped"), tone: "muted" },
                  crash: { label: tr("Crashed"), tone: "danger" },
                  restart: { label: tr("Restarted"), tone: "warn" },
                }[one.kind] ?? { label: one.kind, tone: "muted" };
                return (
                  <article key={`${one.at}-${index}`} className={`run-${look.tone}`}>
                    <span className="run-mark" />
                    <strong>{look.label}</strong>
                    <p>{trBack(one.detail)}</p>
                    <time data-tip={date(one.at)}>{relativeTime(one.at)}</time>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
      {view === "crash" && (
        <CrashPanel
          reports={crashReports}
          openReport={crash}
          onToggle={onCrash}
          onReload={() => void commands.listCrashReports(serverId).then(setCrashReports).catch((cause) => onError(String(cause)))}
        />
      )}
      {view === "read" && (
        <div className="log-view read overview-console log-console">
      {crashReports.length > 0 && (
        <Banner
          tone="danger"
          action={
            <button className="button secondary small" onClick={() => { onView("crash"); onCrash(crashReports[0].fileName); }}>
              {tr("Details")}
            </button>
          }
        >
          <strong>{tr("Last crash")}</strong> · {relativeTime(crashReports[0].createdAt)} — {crashReports[0].description}
          {crashReports[0].exception && <code className="crash-inline">{crashReports[0].exception}</code>}
        </Banner>
      )}
      <LogFilters
        filter={{ ...logNarrow, query: logQuery, levels: logLevelView }}
        onChange={(next) => {
          setLogQuery(next.query);
          setLogLevelView(next.levels);
          setLogNarrow({ source: next.source, from: next.from, to: next.to, name: next.name });
        }}
      />
      <LogLines
        logs={narrowedLogLines}
        filter={logQuery}
        level={logLevelView}
        emptyText={tr("No logs to show.")}
      />
        </div>
      )}
      {view === "events" && (
        <div className={`log-view events ${dailyStats.length > 0 ? "with-days" : ""}`}>
      {dailyStats.length > 0 && (
        <nav className="summary-days" aria-label={tr("Daily summary")}>
          <span className="summary-days-head">{tr("Daily summary")}</span>
          {dailyStats.map((day) => (
            <button
              type="button"
              key={day.fileName}
              className={activeLogFile === day.fileName ? "on" : ""}
              aria-current={activeLogFile === day.fileName ? "true" : undefined}
              onClick={() => void loadTimeline(day.fileName, timelineKind)}
            >
              <span className="summary-day-top">
                <strong>{day.date}</strong>
                <small>{tr("{0, plural, one {# player} other {# players}}", [day.uniquePlayers])}</small>
              </span>
              <span className="summary-day-counts">
                <span>{tr("Joins")} <b>{day.joins}</b></span>
                <span>{tr("Chat")} <b>{day.chats}</b></span>
                <span>{tr("Deaths")} <b>{day.deaths}</b></span>
                <span className={day.errors ? "has-errors" : ""}>{tr("Errors")} <b>{day.errors}</b></span>
              </span>
              {/^[\w.*-]{1,20}$/.test(day.busiestPlayer) && <small className="summary-day-busy">{tr("Most active: {0}", [day.busiestPlayer])}</small>}
            </button>
          ))}
        </nav>
      )}
      <div className="timeline-panel">
        <div className="timeline-head">
          <Dropdown
            value={activeLogFile}
            onChange={(file) => void loadTimeline(file, timelineKind)}
            options={logFiles.map((file) => ({
              value: file.fileName,
              label: file.fileName,
              hint: file.compressed ? tr("Compression") : undefined,
            }))}
            placeholder={tr("File")}
          />
          <span className="live-spacer" />
          <div className="log-levels summary-kinds" role="group" aria-label={tr("Show")}>
            <Icon name="filter" />
            {[tk("All"), tk("Join"), tk("Leave"), tk("Chat"), tk("Command"), tk("Death"), tk("Error")].map((kind) => (
              <button
                key={kind}
                type="button"
                className={`log-level${timelineKind === kind ? " on" : ""}`}
                aria-pressed={timelineKind === kind}
                onClick={() => void loadTimeline(activeLogFile, kind)}
              >
                {tr(kind)}
              </button>
            ))}
          </div>
        </div>
        {timeline.length ? (
          <div className="timeline-list">
            {timeline.map((event, index) => (
              <div key={`${index}-${event.time}-${event.text}`}>
                <time>{event.time || "--:--:--"}</time>
                <b className={`event-${event.kind}`}>{trBack(event.kind)}</b>
                <span>{event.player ?? ""}</span>
                <p>{event.text}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted tool-empty">
            {tr("No matching events in this log.")}</p>
        )}
      </div>
        </div>
      )}
      </div>
    </div>
  );
}

/** The Logs tool on its own (a window pane): keeps its tab and open crash itself. */
export function LogsPane(props: Omit<Parameters<typeof LogsPage>[0], "view" | "onView" | "crash" | "onCrash">) {
  const [view, setView] = useState<LogView>("read");
  const [crash, setCrash] = useState<string | null>(null);
  return <LogsPage {...props} view={view} onView={setView} crash={crash} onCrash={setCrash} />;
}
