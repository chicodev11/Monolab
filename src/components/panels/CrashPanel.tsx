import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { EmptyState, List, ListRow } from "../primitives";
import { date } from "../../lib/format";

type CrashReport = {
  fileName: string;
  createdAt: number;
  description: string;
  exception: string;
  suspects: string[];
  excerpt: string;
};

export function CrashPanel({
  reports,
  openReport,
  onToggle,
}: {
  reports: CrashReport[];
  openReport: string | null;
  onToggle: (fileName: string | null) => void;
}) {
  return (

<div className="tool-content crash-page">
  {reports.length ? (
    <List className="crash-list">
      {reports.map((report) => (
        <ListRow
          className={openReport === report.fileName ? "crash-row open" : "crash-row"}
          key={report.fileName}
          onClick={() => onToggle(openReport === report.fileName ? null : report.fileName)}
          mainProps={{ "aria-expanded": openReport === report.fileName }}
          title={report.description}
          subtitle={<>{date(report.createdAt)} · {report.fileName}</>}
          meta={<Icon name="chevron" />}
          detail={
          (report.suspects.length > 0 || openReport === report.fileName) && (
          <>
          {report.suspects.length > 0 && (
            <div className="crash-suspects">
              <span>{tr("Possible causes")}</span>
              {report.suspects.map((suspect) => (
                <code key={suspect}>{suspect}</code>
              ))}
            </div>
          )}
          {openReport === report.fileName && (
            <div className="crash-detail">
              {report.exception && <code>{report.exception}</code>}
              <pre>{report.excerpt}</pre>
            </div>
          )}
          </>
          )
          }
        />
      ))}
    </List>
  ) : (
    <EmptyState
      icon="check"
      title={tr("No crash reports.")}
      hint={tr("If the server stops unexpectedly, its report from crash-reports shows up here.")}
    />
  )}
</div>
  );
}
