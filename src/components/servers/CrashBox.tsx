import { CrashCheck } from "./AgentCheck";
import { copyText } from "../../lib/ui/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import { relativeTime } from "../../lib/format";
import { tr, trBack } from "../../lib/i18n";
import { useServerLogs } from "../../lib/console/logStore";
import { explainTrouble, findPluginTroubles, findTrouble, placeLabel, type TroublePlace } from "../../lib/trouble";
import { Icon } from "../ui/Icon";
import { FindCulprit } from "./FindCulprit";
import { addonKind } from "../../lib/kinds";
import "./CrashBox.css";

type Report = Awaited<ReturnType<typeof commands.listCrashReports>>[number];

type Crashed = { id: string; core?: string; remoteHost?: string; panelHost?: string; port?: number; crashReason?: string | null; lastRunAt?: number };
type Open = (place: TroublePlace) => void;

const START_LINES = 1500;
const dismissed = new Set<string>();

export function ServerTrouble({ server, onReport, onOpen, children }: { server: Crashed & { status: string; remoteHost?: string; panelHost?: string }; onReport: (fileName: string | null) => void; onOpen: Open; children?: ReactNode }) {
  const far = !!server.remoteHost || !!server.panelHost;
  const logs = useServerLogs(server.id);
  const stopped = server.status === "stopped" && far;
  const failed = useMemo(() => stopped && !!findTrouble(logs.map((one) => one.line)), [stopped, logs]);
  if (server.status === "crashed" || failed) return <CrashBox server={server} onReport={onReport} onOpen={onOpen} />;
  return (
    <>
      {server.status === "running" && <PluginTroubles serverId={server.id} onOpen={onOpen} />}
      {children}
    </>
  );
}

function PluginTroubles({ serverId, onOpen }: { serverId: string; onOpen: Open }) {
  const logs = useServerLogs(serverId);
  const [, redraw] = useState(0);
  const first = logs[0];
  const count = Math.min(logs.length, START_LINES);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const found = useMemo(() => findPluginTroubles(logs.slice(0, START_LINES).map((one) => one.line)), [serverId, first, count]);
  const key = `${serverId}:${found.map((one) => one.detail).join("|")}`;
  if (!found.length || dismissed.has(key)) return null;
  return (
    <section className="crash-box soft" role="status">
      <span className="crash-box-mark"><Icon name="alert" /></span>
      <div className="crash-box-text">
        {found.slice(0, 3).map((one) => {
          const said = explainTrouble(one);
          return (
            <div key={one.detail}>
              <strong>{said.title}</strong>
              <p>{said.fix}</p>
            </div>
          );
        })}
      </div>
      <div className="crash-box-actions">
        <button type="button" className="button secondary small" onClick={() => onOpen("addons")}>{placeLabel("addons")}</button>
        <button
          type="button"
          className="icon-button"
          aria-label={tr("Close")}
          data-tip={tr("Close")}
          onClick={() => {
            dismissed.add(key);
            redraw((now) => now + 1);
          }}
        >
          <Icon name="close" />
        </button>
      </div>
    </section>
  );
}

export function CrashBox({ server, onReport, onOpen }: { server: Crashed; onReport: (fileName: string | null) => void; onOpen?: Open }) {
  const logs = useServerLogs(server.id);
  const [report, setReport] = useState<Report | null>(null);
  const [copied, setCopied] = useState(false);
  const since = server.lastRunAt ?? 0;
  useEffect(() => {
    let gone = false;
    commands.listCrashReports(server.id).then(
      (list) => !gone && setReport(list.find((one) => one.createdAt >= since) ?? null),
      () => !gone && setReport(null),
    );
    return () => {
      gone = true;
    };
  }, [server.id, since]);
  const trouble = useMemo(
    () => findTrouble(logs.map((one) => one.line)) ?? (report ? findTrouble([report.exception, ...report.excerpt.split("\n")]) : null),
    [logs, report],
  );
  const said = trouble && explainTrouble(trouble, server.port);
  const reason = server.crashReason ? trBack(server.crashReason) : "";
  const copy = () => {
    const text = [said?.title, said?.fix, reason, report?.description, report?.exception, report?.suspects.join(", "), report?.excerpt].filter(Boolean).join("\n");
    void copyText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }, () => undefined);
  };
  return (
    <section className="crash-box" role="alert">
      <span className="crash-box-mark"><Icon name="alert" /></span>
      <div className="crash-box-text">
        <strong>{said ? said.title : tr("The server stopped unexpectedly")}</strong>
        {said && <p>{said.fix}</p>}
        {reason && <p className={said ? "crash-box-exit" : undefined}>{reason}</p>}
        {report && <p>{report.description} · {relativeTime(report.createdAt)}</p>}
        {report?.exception && <code className="crash-box-code">{report.exception}</code>}
        {report && report.suspects.length > 0 && (
          <div className="crash-box-suspects">
            <span>{tr("Possible causes")}</span>
            {report.suspects.map((one) => <code key={one}>{one}</code>)}
          </div>
        )}
        {!server.remoteHost && !server.panelHost && server.core && addonKind(server.core) && <FindCulprit serverId={server.id} />}
        {!server.panelHost && <CrashCheck serverId={server.id} since={since} />}
      </div>
      <div className="crash-box-actions">
        <button type="button" className="icon-button" aria-label={tr("Copy error")} data-tip={tr("Copy error")} onClick={copy}>
          <CopyIcon done={copied} />
        </button>
        <button type="button" className="button secondary small" onClick={() => onReport(report?.fileName ?? null)}>
          {report ? tr("View report") : tr("View logs")}
        </button>
        {said?.place && onOpen && (
          <button type="button" className="button secondary small" onClick={() => said.place && onOpen(said.place)}>
            {placeLabel(said.place)}
          </button>
        )}
      </div>
    </section>
  );
}
