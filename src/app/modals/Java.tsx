import { Icon } from "../../components/ui/Icon";
import { tr, trBack } from "../../lib/i18n";
import { List, ListRow, EmptyState } from "../../components/primitives";
import type { AppController } from "../useAppController";

export function JavaModal({ app }: { app: AppController }) {
  const { javaProcs, killJavaProc, modal, refreshJavaProcs } = app;
  return (
<>
{modal === "java" && (
              <>
                <div className="panel-head">
                  <div>
                    <h2>{tr("Running Java processes")}</h2>
                    <p className="modal-copy">
                      {tr("Uses the command line to")}{" "}<b>{tr("identify the server")}</b>{tr(". Servers the app doesn't recognize appear here too.")}{" "}<b>{tr("Servers outside the app")}</b>{tr(": shown in yellow.")}</p>
                  </div>
                  <button
                    className="button secondary"
                    onClick={() => void refreshJavaProcs()}
                  >
                    <Icon name="refresh" />
                    {tr("Refresh")}</button>
                </div>
                <div className="java-page">
                  {javaProcs.length ? (
                    <List label={tr("Java processes")}>
                    {javaProcs.map((proc) => (
                      <ListRow
                        className={`java-proc-row ${proc.orphan ? "orphan" : ""}`}
                        key={proc.pid}
                        leading={
                          <span className="java-mark">
                            <Icon name={proc.orphan ? "alert" : "server"} />
                          </span>
                        }
                        title={trBack(proc.label)}
                        subtitle={
                          <>
                            {proc.detail ? `${trBack(proc.detail)} · ` : ""}
                            {proc.pid}{tr("suffix.times")}{proc.orphan ? tr(" · running outside the app") : ""}
                          </>
                        }
                        meta={`${proc.memoryMib}MB`}
                        actions={
                        <button
                          className="button secondary small"
                          onClick={() => void killJavaProc(proc)}
                        >
                          {tr("Terminate")}</button>
                        }
                      />
                    ))}
                    </List>
                  ) : (
                    <EmptyState
                      icon="java"
                      title={tr("No Java processes are running.")}
                      hint={tr("Servers appear here when they start. You can also end servers the app lost track of after restarting.")}
                    />
                  )}
                </div>
              </>
            )}
</>
  );
}
