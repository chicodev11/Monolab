import { copyText } from "../../lib/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { relativeTime } from "../../lib/format";
import { tr, trBack } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import "./CrashBox.css";

type Report = Awaited<ReturnType<typeof commands.listCrashReports>>[number];

export function CrashBox({ server, onReport }: { server: { id: string; crashReason?: string | null; lastRunAt?: number }; onReport: (fileName: string | null) => void }) {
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
  const reason = server.crashReason ? trBack(server.crashReason) : "";
  const copy = () => {
    const text = [reason, report?.description, report?.exception, report?.suspects.join(", "), report?.excerpt].filter(Boolean).join("\n");
    void copyText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }, () => undefined);
  };
  return (
    <section className="crash-box" role="alert">
      <span className="crash-box-mark"><Icon name="alert" /></span>
      <div className="crash-box-text">
        <strong>{tr("The server stopped unexpectedly")}</strong>
        {reason && <p>{reason}</p>}
        {report && <p>{report.description} · {relativeTime(report.createdAt)}</p>}
        {report?.exception && <code className="crash-box-code">{report.exception}</code>}
        {report && report.suspects.length > 0 && (
          <div className="crash-box-suspects">
            <span>{tr("Possible causes")}</span>
            {report.suspects.map((one) => <code key={one}>{one}</code>)}
          </div>
        )}
      </div>
      <div className="crash-box-actions">
        <button type="button" className="icon-button" aria-label={tr("Copy error")} data-tip={tr("Copy error")} onClick={copy}>
          <CopyIcon done={copied} />
        </button>
        <button type="button" className="button secondary small" onClick={() => onReport(report?.fileName ?? null)}>
          {report ? tr("View report") : tr("View logs")}
        </button>
      </div>
    </section>
  );
}
