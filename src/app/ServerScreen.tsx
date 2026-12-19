import { useEffect, useRef, useState } from "react";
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
import type { AppController } from "./useAppController";

export function ServerScreen({ app }: { app: AppController }) {
  const { browseOpen, depAsk, dialogBusy, hostChip, loadTool, pings, railOn, railSlots, resources, runControls, runInstall, selected, serverIcons, setDepAsk, setPage, setSelectedId, split, tool } = app;
  const tabs = useRef<HTMLElement>(null);
  const [turn, setTurn] = useState({ tool, way: "", order: [] as string[] });
  useEffect(() => {
    tabs.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [tool, selected?.id]);
  if (!selected) return null;
  const live = selected.status === "running" || selected.status === "stopping";
  const res = resources[selected.id];
  const ping = pings[selected.id];
  const up = selected.uptimeSeconds;
  const slots = railSlots(selected);
  const order = [...slots.filter(({ group }) => group !== "app"), ...slots.filter(({ group }) => group === "app")].map(({ slot }) => slot.id);
  if (turn.tool !== tool) {
    const from = turn.order.indexOf(turn.tool);
    const to = order.indexOf(tool);
    setTurn({ tool, way: from < 0 || to < 0 || from === to ? "" : to > from ? "next" : "back", order });
  } else if (turn.order.length !== order.length) setTurn({ ...turn, order });
  const lockedTip = selected.panelHost ? tr("This tab isn't available for panel servers yet.") : tr("Not available for SSH servers yet.");
  const tab = ({ slot, label, group, locked }: (typeof slots)[number]) => (
    <button
      key={slot.id}
      type="button"
      data-tool={slot.id}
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
                  {live && up != null && (
                    <span className="srv-hero-up" data-tip={tr("Uptime")}>{up >= 3600 ? tr("{0} h {1} min", [Math.floor(up / 3600), Math.floor((up % 3600) / 60)]) : tr("{0} min", [Math.floor(up / 60)])}</span>
                  )}
                  {hostChip(selected)}
                </p>
              </div>
              <div className={`srv-hero-stats ${live ? "" : "off"}`}>
                <button type="button" onClick={() => void loadTool("monitor")}>
                  <span>CPU</span>
                  <b>{live && res?.cpuPercent != null ? `${Math.round(res.cpuPercent)}%` : "—"}</b>
                </button>
                <button type="button" onClick={() => void loadTool("monitor")}>
                  <span>{tr("Memory")}</span>
                  <b>
                    {live && res ? used(res.memoryMib) : "—"}
                    {live && res && has(selected.core, "java") && <small> / {bytes(selected.maxMemoryMib)}</small>}
                  </b>
                </button>
                {has(selected.core, "ping") && (
                  <button type="button" onClick={() => void loadTool("players")}>
                    <span>{tr("Players")}</span>
                    <b>
                      {live && ping ? ping.online : "—"}
                      {live && ping && <small> / {ping.max}</small>}
                    </b>
                  </button>
                )}
              </div>
              <div className="srv-hero-actions">
                {runControls}
              </div>
            </header>
            <nav ref={tabs} className="srv-tabs" onWheel={(event) => { event.currentTarget.scrollLeft += event.deltaY; }} aria-label={tr("Server tools")}>
              {slots.filter(({ group }) => group !== "app").map(tab)}
              {slots.filter(({ group }) => group === "app").map(tab)}
            </nav>
            <div className="workspace-body instance-body" key={tool} data-way={turn.way || undefined}>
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
