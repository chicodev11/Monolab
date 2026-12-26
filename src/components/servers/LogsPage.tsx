import { tellProblem } from "../../lib/problem";
import { copyText } from "../../lib/ui/copy";
import { useEffect, useMemo, useState } from "react";
import { commands } from "../../lib/ipc";
import { tk, tr, trBack } from "../../lib/i18n";
import { date, relativeTime } from "../../lib/format";
import { type LogLevel, isEmptyFilter } from "../../lib/console/logFilter";
import { isNarrowed, narrowLogs, useLogNarrow } from "../../lib/console/logNarrow";
import { period, useAttention } from "../../lib/polling";
import { Banner, EmptyState, FilterTabs, IconButton, List, ListGroup, ListRow, SearchField } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { CrashPanel } from "../panels/CrashPanel";
import { LogFilters } from "../console/LogFilters";
import { LogNarrowMenu } from "../console/LogNarrowMenu";
import { LogLines, shownLogs } from "../console/ConsoleOutput";

type Of<T extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<T>>;
export type LogView = "read" | "events" | "crash" | "runs" | "audit";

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
  const [logNarrow, setLogNarrow] = useState({ from: "", to: "" });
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
  const narrow = useLogNarrow(serverId);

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

  const filtered = isNarrowed(narrow) || !isEmptyFilter({ ...logNarrow, source: "", name: "", query: logQuery, levels: logLevelView });

  async function shareLog(fileName: string) {
    if (!fileName) return;
    const only = filtered ? shownLogs(narrowLogs(logLines, narrow, logNarrow.from, logNarrow.to), logQuery, logLevelView.join()).map((log) => log.line) : null;
    if (only && !only.length) {
      onError(tr("No lines match this filter."));
      return;
    }
    let body = only
      ? tr("Uploads only the lines shown now from {0} to mclo.gs. Anyone with the link can read it.", [fileName])
      : tr("Uploads {0} to mclo.gs. Anyone with the link can read it.", [fileName]);
    try {
      const preview = await commands.previewShareLog(serverId, fileName, only);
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
      const url = await commands.shareLog(serverId, fileName, only);
      await copyText(url).catch(tellProblem);
      onNotice(tr("{0} — address copied.", [url]));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setSharingLog(false);
    }
  }

  const activity = useMemo(() => {
    const look: Record<string, { title: string; tone: string }> = {
      start: { title: tr("Started"), tone: "ok" },
      stop: { title: tr("Stopped"), tone: "" },
      crash: { title: tr("Crashed"), tone: "danger" },
      restart: { title: tr("Restarted"), tone: "warn" },
    };
    const starts = (runs ?? []).filter((one) => one.kind === "start").map((one) => one.at);
    const rows = [
      ...(runs ?? []).map((one, index) => ({ key: `run-${one.at}-${index}`, at: one.at, title: look[one.kind]?.title ?? one.kind, tone: look[one.kind]?.tone ?? "", detail: trBack(one.detail) })),
      ...auditEntries
        .filter((one) => !(one.action === "Server start" && starts.some((at) => Math.abs(at - one.createdAt) <= 5)))
        .map((one) => ({ key: `audit-${one.id}`, at: one.createdAt, title: trBack(one.action), tone: "plain", detail: trBack(one.detail) })),
    ].sort((a, b) => b.at - a.at);
    const days = new Map<string, typeof rows>();
    for (const one of rows) {
      const day = new Date(one.at * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
      days.set(day, [...(days.get(day) ?? []), one]);
    }
    return [...days.entries()];
  }, [runs, auditEntries]);

  return (
    <div className="tool-content log-page">
      <div className="wb-head log-head">
        <FilterTabs
          value={view === "audit" ? "runs" : view}
          onChange={onView}
          label={tr("Logs")}
          options={[
            { value: "read", label: tr("Logs") },
            { value: "events", label: tr("Summary") },
            { value: "crash", label: tr("Crashes"), dot: crashReports.length > 0 },
            { value: "runs", label: tr("Activity") },
          ]}
        />
        {view === "crash" && (
          <>
            <span className="live-spacer" />
            <IconButton
              icon="refresh"
              label={tr("Reload")}
              onClick={() => void commands.listCrashReports(serverId).then(setCrashReports).catch((cause) => onError(String(cause)))}
            />
          </>
        )}
        {view === "read" && (
        <>
        <LogFilters
          filter={{ ...logNarrow, source: "", name: "", query: logQuery, levels: logLevelView }}
          onChange={(next) => {
            setLogQuery(next.query);
            setLogLevelView(next.levels);
            setLogNarrow({ from: next.from, to: next.to });
          }}
        >
          <LogNarrowMenu serverId={serverId} logs={logLines} />
        </LogFilters>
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
          {sharingLog ? tr("Uploading…") : filtered ? tr("Share shown lines") : tr("Share as a link")}
        </button>
        </>
        )}
      </div>
      <div className="page-body">
      {(view === "runs" || view === "audit") && (
        <div className="log-view">
          {runs === null ? (
            <p className="muted tool-empty">{tr("Loading…")}</p>
          ) : activity.length === 0 ? (
            <EmptyState
              icon="clock"
              title={tr("Nothing yet.")}
              hint={tr("Starts, stops, crashes, settings and file saves, backups and upgrades are recorded here.")}
            />
          ) : (
            <List className="activity-list" label={tr("Activity")}>
              {activity.map(([day, rows]) => (
                <ListGroup key={day} title={day}>
                  {rows.map((one) => (
                    <ListRow
                      key={one.key}
                      leading={<span className={`run-mark ${one.tone}`} />}
                      title={one.title}
                      subtitle={one.detail || undefined}
                      meta={<time data-tip={date(one.at)}>{new Date(one.at * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>}
                    />
                  ))}
                </ListGroup>
              ))}
            </List>
          )}
        </div>
      )}
      {view === "crash" && (
        <CrashPanel
          reports={crashReports}
          openReport={crash}
          onToggle={onCrash}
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
      <LogLines
        serverId={serverId}
        logs={logLines}
        from={logNarrow.from}
        to={logNarrow.to}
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
                <strong>{day.date === "Today" ? tr("Today") : day.date}{dailyStats.filter((other) => other.date === day.date).length > 1 && /-(\d+)\.log/.test(day.fileName) ? ` #${day.fileName.match(/-(\d+)\.log/)?.[1]}` : ""}</strong>
                {day.uniquePlayers > 0 && <small>{tr("{0, plural, one {# player} other {# players}}", [day.uniquePlayers])}</small>}
              </span>
              <span className="summary-day-counts">
                {day.joins > 0 && <span>{tr("Joins")} <b>{day.joins}</b></span>}
                {day.chats > 0 && <span>{tr("Chat")} <b>{day.chats}</b></span>}
                {day.deaths > 0 && <span>{tr("Deaths")} <b>{day.deaths}</b></span>}
                {day.errors > 0 && <span className="has-errors">{tr("Errors")} <b>{day.errors}</b></span>}
                {day.joins + day.chats + day.deaths + day.errors === 0 && <span>{tr("Nothing happened")}</span>}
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

export function LogsPane(props: Omit<Parameters<typeof LogsPage>[0], "view" | "onView" | "crash" | "onCrash">) {
  const [view, setView] = useState<LogView>("read");
  const [crash, setCrash] = useState<string | null>(null);
  return <LogsPage {...props} view={view} onView={setView} crash={crash} onCrash={setCrash} />;
}
