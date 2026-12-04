import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import { coreLabel } from "../lib/kinds";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { DependencyDialog } from "../components/dialogs/DependencyDialog";
import { t, tr } from "../lib/i18n";
import { statusInfo, shownStatus } from "../lib/format";
import type { AppController } from "./useAppController";

/** Inside a server: its header and the open tab. */
export function ServerScreen({ app }: { app: AppController }) {
  const { browseOpen, browsePage, depAsk, dialogBusy, forceStop, hostChip, manage, openRunMenu, openServerFolder, renameInstance, restartInstance, runInstall, selected, serverIcons, setDepAsk, setPage, setSelectedId, toggle, tool } = app;
  // Only drawn inside a server, so a server is always picked here.
  if (!selected) return null;
  return (
<>
            <header className="topbar instance-topbar">
              <div className="instance-logo" data-tip={coreLabel(selected.core, selected.version)}>
                {serverIcons[selected.id] ? (
                  <img className="server-icon card" src={serverIcons[selected.id]} alt="" />
                ) : (
                  <CoreIcon core={selected.core} />
                )}
              </div>
              <div className="instance-title">
                <h1>{selected.name}</h1>
                <p>
                  <span className="chip" data-core={selected.core}>
                    <CoreIcon core={selected.core} />
                    {selected.core}
                  </span>
                  {selected.version && <span className="chip subtle">{selected.version}</span>}
                  <span className="chip subtle">:{selected.port}</span>
                  {hostChip(selected)}
                  <span className={`status-badge ${statusInfo(shownStatus(selected)).tone}`}>
                    <span className={`status-dot status-${shownStatus(selected)}`} />
                    {statusInfo(shownStatus(selected)).label}
                  </span>
                </p>
              </div>
              <div className="instance-actions">
                <button aria-label={t("card.folder")}
                  className="icon-button"
                  data-tip={t("card.folder")}
                  onClick={() => void openServerFolder(selected)}
                >
                  <Icon name="folder" />
                </button>
                <button aria-label={t("card.rename")}
                  className="icon-button"
                  data-tip={t("card.rename")}
                  onClick={() => void renameInstance(selected)}
                >
                  <Icon name="pencil" />
                </button>
                {selected.status !== "stopped" && (
                  <>
                    <button aria-label={tr("Restart")}
                      className="icon-button"
                      data-tip={tr("Stops the server, then starts it again.")}
                      onClick={() => void restartInstance(selected)}
                    >
                      <Icon name="refresh" />
                    </button>
                    <button aria-label={tr("More ways to stop")}
                      className="icon-button"
                      data-tip={tr("More ways to stop")}
                      onClick={(event) => openRunMenu(event, [{ label: tr("Force stop"), icon: "force-stop", danger: true, onSelect: () => void forceStop(selected) }])}
                    >
                      <Icon name="dots" />
                    </button>
                  </>
                )}
                <button
                  className={`run-button run-pill ${selected.status === "running" ? "stop" : ""} ${selected.status === "stopping" ? "busy" : ""}`}
                  disabled={selected.status === "stopping" || (selected.status === "stopped" && (!!selected.checking || !!selected.unreachable))} data-tip={(selected.status === "stopping" || (selected.status === "stopped" && (!!selected.checking || !!selected.unreachable))) ? (selected.status === "stopping" ? tr("The server is stopping.") : selected.unreachable ? tr("The server folder can't be reached.") : selected.checking ? tr("Checking the server folder…") : undefined) : undefined}
                  onClick={() => void toggle(selected)}
                >
                  <Icon
                    name={selected.status === "running" ? "stop" : "play"}
                  />
                  {selected.status === "running"
                    ? t("card.stop")
                    : selected.status === "stopping"
                      ? t("status.stopping")
                      : t("card.start")}
                </button>
              </div>
            </header>
            <div className="workspace-body instance-body" key={tool}>
              <ErrorBoundary
                onReset={() => {
                  setPage("home");
                  setSelectedId(null);
                  
                }}
              >
                {browseOpen ? browsePage : manage}
                {depAsk && (
                  <DependencyDialog
                    title={depAsk.item.title}
                    dependencies={depAsk.plan.dependencies}
                    chosen={depAsk.chosen}
                    busy={dialogBusy}
                    onToggle={(projectId) =>
                      setDepAsk((open) =>
                        open
                          ? {
                              ...open,
                              chosen: open.chosen.includes(projectId)
                                ? open.chosen.filter((one) => one !== projectId)
                                : [...open.chosen, projectId],
                            }
                          : open,
                      )
                    }
                    onCancel={() => !dialogBusy && setDepAsk(null)}
                    onConfirm={() => void runInstall(depAsk.item, depAsk.chosen)}
                  />
                )}
              </ErrorBoundary>
            </div>
          </>
  );
}
