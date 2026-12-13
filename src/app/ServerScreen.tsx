import { Icon } from "../components/ui/Icon";
import { AddonsPage } from "./AddonsPage";
import { BrowsePage } from "./BrowsePage";
import { CoreIcon } from "../components/ui/CoreIcon";
import { coreLabel } from "../lib/kinds";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { DependencyDialog } from "../components/dialogs/DependencyDialog";
import { tr } from "../lib/i18n";
import { dragOut } from "../components/ui/SplitRow";
import { MAIN_ONLY_TOOLS } from "../lib/split";
import { statusInfo, shownStatus } from "../lib/format";
import type { AppController } from "./useAppController";

export function ServerScreen({ app }: { app: AppController }) {
  const { browseOpen, openBeside, depAsk, dialogBusy, hostChip, loadTool, railOn, railSlots, runControls, runInstall, selected, serverIcons, setDepAsk, setPage, setSelectedId, split, tool } = app;
  if (!selected) return null;
  return (
<>
            <header className="srv-hero">
              <div className="srv-hero-logo" data-tip={coreLabel(selected.core, selected.version)}>
                {serverIcons[selected.id] ? <img src={serverIcons[selected.id]} alt="" /> : <CoreIcon core={selected.core} />}
              </div>
              <div className="srv-hero-text">
                <h1>{selected.name}</h1>
                <p>
                  <span className={`srv-hero-state ${statusInfo(shownStatus(selected)).tone}`}>
                    <span className={`status-dot status-${shownStatus(selected)}`} />
                    {statusInfo(shownStatus(selected)).label}
                  </span>
                  <span>{selected.core}</span>
                  {selected.version && <span>{selected.version}</span>}
                  <span>:{selected.port}</span>
                  {hostChip(selected)}
                </p>
              </div>
              <div className="srv-hero-actions">
                <button type="button" aria-label={tr("Open in side pane")} className="icon-button" data-tip={tr("Open in side pane (Ctrl+\\)")} onClick={() => openBeside()}>
                  <Icon name="panel-right" />
                </button>
                {runControls}
              </div>
            </header>
            <nav className="srv-tabs" aria-label={tr("Server tools")}>
              {railSlots(selected).map(({ slot, label, group, locked }) => (
                <button
                  key={slot.id}
                  type="button"
                  className={`${railOn(slot.id) ? "on" : ""} ${group === "app" ? "end" : ""}`}
                  disabled={locked}
                  aria-current={railOn(slot.id) ? "page" : undefined}
                  data-tip={locked ? (selected.panelHost ? tr("This tab isn't available for panel servers yet.") : tr("Not available for SSH servers yet.")) : undefined}
                  onPointerDown={(event) => !locked && !MAIN_ONLY_TOOLS.has(slot.id) && dragOut(event, split, { kind: "server", id: selected.id, tool: slot.id }, `${selected.name} · ${label}`)}
                  onClick={() => void loadTool(slot.id)}
                >
                  {label}
                </button>
              ))}
            </nav>
            <div className="workspace-body instance-body" key={tool}>
              <ErrorBoundary
                onReset={() => {
                  setPage("home");
                  setSelectedId(null);
                  
                }}
              >
                {browseOpen ? <BrowsePage app={app} /> : <AddonsPage app={app} />}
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
