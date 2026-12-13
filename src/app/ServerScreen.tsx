import { AddonsPage } from "./AddonsPage";
import { BrowsePage } from "./BrowsePage";
import { CoreIcon } from "../components/ui/CoreIcon";
import { coreLabel, has } from "../lib/kinds";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { DependencyDialog } from "../components/dialogs/DependencyDialog";
import { tr } from "../lib/i18n";
import { dragOut } from "../components/ui/SplitRow";
import { MAIN_ONLY_TOOLS } from "../lib/split";
import { statusInfo, shownStatus, used, bytes } from "../lib/format";
import { DropdownMenu } from "../components/primitives";
import { Icon } from "../components/ui/Icon";
import type { AppController } from "./useAppController";

const MAIN_TABS = new Set<string>(["overview", "console", "players", "worlds", "files", "addons", "backups", "properties"]);

export function ServerScreen({ app }: { app: AppController }) {
  const { browseOpen, depAsk, dialogBusy, hostChip, loadTool, pings, railOn, railSlots, resources, runControls, runInstall, selected, serverIcons, setDepAsk, setPage, setSelectedId, split, tool } = app;
  if (!selected) return null;
  const live = selected.status === "running" || selected.status === "stopping";
  const res = resources[selected.id];
  const ping = pings[selected.id];
  const up = selected.uptimeSeconds;
  const slots = railSlots(selected);
  const main = slots.filter(({ slot, group }) => MAIN_TABS.has(slot.id) || group === "app");
  const extra = slots.filter((one) => !main.includes(one));
  const extraOn = extra.find(({ slot }) => railOn(slot.id));
  const lockedTip = selected.panelHost ? tr("This tab isn't available for panel servers yet.") : tr("Not available for SSH servers yet.");
  const tab = ({ slot, label, group, locked }: (typeof slots)[number]) => (
    <button
      key={slot.id}
      type="button"
      className={`${railOn(slot.id) ? "on" : ""} ${group === "app" ? "end" : ""}`}
      disabled={locked}
      aria-current={railOn(slot.id) ? "page" : undefined}
      data-tip={locked ? lockedTip : undefined}
      onPointerDown={(event) => !locked && !MAIN_ONLY_TOOLS.has(slot.id) && dragOut(event, split, { kind: "server", id: selected.id, tool: slot.id }, `${selected.name} · ${label}`)}
      onClick={() => void loadTool(slot.id)}
    >
      {label}
    </button>
  );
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
                {live && (
                  <p className="srv-hero-stats">
                    <button type="button" onClick={() => void loadTool("monitor")}>
                      CPU <b>{res?.cpuPercent != null ? `${Math.round(res.cpuPercent)}%` : "—"}</b>
                    </button>
                    <button type="button" onClick={() => void loadTool("monitor")}>
                      {tr("Memory")} <b>{res ? used(res.memoryMib) : "—"}</b>
                      {has(selected.core, "java") && <small>/ {bytes(selected.maxMemoryMib)}</small>}
                    </button>
                    {has(selected.core, "ping") && (
                      <button type="button" onClick={() => void loadTool("players")}>
                        {tr("Players")} <b>{ping ? ping.online : "—"}</b>
                        {ping && <small>/ {ping.max}</small>}
                      </button>
                    )}
                    {up != null && (
                      <span>
                        {tr("Uptime")} <b>{up >= 3600 ? tr("{0} h {1} min", [Math.floor(up / 3600), Math.floor((up % 3600) / 60)]) : tr("{0} min", [Math.floor(up / 60)])}</b>
                      </span>
                    )}
                  </p>
                )}
              </div>
              <div className="srv-hero-actions">
                {runControls}
              </div>
            </header>
            <nav className="srv-tabs" aria-label={tr("Server tools")}>
              {main.filter(({ group }) => group !== "app").map(tab)}
              {extra.length > 0 && (
                <DropdownMenu
                  align="start"
                  trigger={
                    <button type="button" className={`srv-tabs-more ${extraOn ? "on" : ""}`} aria-current={extraOn ? "page" : undefined}>
                      {extraOn ? extraOn.label : tr("More")}
                      <Icon name="chevron" />
                    </button>
                  }
                  items={extra.map(({ slot, label, locked }) => ({
                    label,
                    icon: slot.icon,
                    disabled: locked,
                    checked: railOn(slot.id),
                    hint: locked ? lockedTip : undefined,
                    onSelect: () => void loadTool(slot.id),
                  }))}
                />
              )}
              {main.filter(({ group }) => group === "app").map(tab)}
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
