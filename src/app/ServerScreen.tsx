import { useEffect, useRef, useState } from "react";
import { AddonsPage } from "./AddonsPage";
import { BrowsePage } from "./BrowsePage";
import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import { coreLabel, has } from "../lib/kinds";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { DependencyDialog } from "../components/dialogs/DependencyDialog";
import { tr } from "../lib/i18n";
import { showInRow } from "../lib/ui/wheelRows";
import { dragTab } from "../lib/ui/tabDrag";
import { moveTab, tabOrder } from "../lib/settings/prefs";
import { MAIN_ONLY_TOOLS, SPLIT_ON } from "../lib/ui/split";
import { statusInfo, shownStatus, used, bytes } from "../lib/format";
import { onWeb } from "../lib/bridge";
import { setAgentScreen } from "../lib/agent/agentScreen";
import type { AppController } from "./useAppController";

export function ServerScreen({ app }: { app: AppController }) {
  const { activeFile, agentBeside, toggleAgentBeside, webAdmin, browseOpen, depAsk, dialogBusy, hostChip, loadTool, pings, railOn, railSlots, resources, runControls, runInstall, selected, serverIcons, setContextMenu, setDepAsk, shownTabs, setPage, setSelectedId, split, tool } = app;
  const tabs = useRef<HTMLElement>(null);
  const [turn, setTurn] = useState({ tool, way: "", order: [] as string[] });
  useEffect(() => {
    showInRow(tabs.current);
  }, [tool, selected?.id]);
  const here = selected?.id ?? "";
  const label = selected ? (railSlots(selected).find(({ slot }) => slot.id === tool)?.label ?? tool) : "";
  const openFile = tool === "files" && activeFile ? activeFile : undefined;
  useEffect(() => {
    setAgentScreen(here ? { server: here, tab: tool, label, file: openFile } : null);
  }, [here, tool, label, openFile]);
  useEffect(() => () => setAgentScreen(null), []);
  if (!selected) return null;
  const live = selected.status === "running" || selected.status === "stopping";
  const res = resources[selected.id];
  const ping = pings[selected.id];
  const up = selected.uptimeSeconds;
  const slots = shownTabs(selected);
  const order = slots.map(({ slot }) => slot.id);
  const place = (id: string, to: number) => tabOrder.save(moveTab(order, tabOrder.read(), id, to));
  if (turn.tool !== tool) {
    const from = turn.order.indexOf(turn.tool);
    const to = order.indexOf(tool);
    setTurn({ tool, way: from < 0 || to < 0 || from === to ? "" : to > from ? "next" : "back", order });
  } else if (turn.order.length !== order.length) setTurn({ ...turn, order });
  const lockedTip = selected.panelHost ? tr("This tab isn't available for panel servers yet.") : tr("Not available for SSH servers yet.");
  const tab = ({ slot, label, locked }: (typeof slots)[number]) => (
    <button
      key={slot.id}
      type="button"
      data-tool={slot.id}
      className={`${railOn(slot.id) ? "on" : ""}`}
      disabled={locked}
      aria-current={railOn(slot.id) ? "page" : undefined}
      data-tip={locked ? lockedTip : undefined}
      onPointerDown={(event) =>
        tabs.current &&
        dragTab(
          event,
          tabs.current,
          slot.id,
          (to) => place(slot.id, to),
          !SPLIT_ON || locked || MAIN_ONLY_TOOLS.has(slot.id) ? undefined : (x, y) => split.startDrag({ kind: "server", id: selected.id, tool: slot.id }, `${selected.name} · ${label}`, x, y),
        )
      }
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const at = order.indexOf(slot.id);
        setContextMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            { label: tr("Move left"), icon: "arrow-left", disabled: at === 0, onSelect: () => place(slot.id, at - 1) },
            { label: tr("Move right"), icon: "arrow", disabled: at === order.length - 1, onSelect: () => place(slot.id, at + 1) },
            "-",
            { label: tr("Usual tab order"), icon: "undo", disabled: !tabOrder.read().length, onSelect: () => tabOrder.save([]) },
          ],
        });
      }}
      onClick={() => void loadTool(slot.id)}
    >
      <Icon name={slot.icon} />
      {label}
    </button>
  );
  return (
<>
            <header className="srv-hero">
              <div className="srv-hero-logo" data-tip={coreLabel(selected.core, selected.version)}>
                {serverIcons[selected.id] ? <img className="srv-hero-own" src={serverIcons[selected.id]} alt="" /> : <CoreIcon core={selected.core} />}
              </div>
              <div className="srv-hero-text">
                <div className="srv-hero-name">
                  <h1>{selected.name}</h1>
                  <span className={`srv-hero-state ${statusInfo(shownStatus(selected)).tone}`}>
                    <span className={`status-dot status-${shownStatus(selected)}`} />
                    {statusInfo(shownStatus(selected)).label}
                  </span>
                  {hostChip(selected)}
                </div>
                <p>
                  <span className="srv-hero-fact"><Icon name="box" />{selected.core}{selected.version && ` ${selected.version}`}</span>
                  <span className="srv-hero-fact" data-tip={tr("Port")}><Icon name="globe" />{selected.port}</span>
                  {live && up != null && (
                    <span className="srv-hero-fact" data-tip={tr("Uptime")}><Icon name="timer" />{up >= 3600 ? tr("{0} h {1} min", [Math.floor(up / 3600), Math.floor((up % 3600) / 60)]) : tr("{0} min", [Math.floor(up / 60)])}</span>
                  )}
                  {live && res?.cpuPercent != null && (
                    <button type="button" className="srv-hero-fact" data-tip="CPU" onClick={() => void loadTool("monitor")}><Icon name="cpu" />{Math.round(res.cpuPercent)}%</button>
                  )}
                  {live && res && (
                    <button type="button" className="srv-hero-fact" data-tip={tr("Memory")} onClick={() => void loadTool("monitor")}>
                      <Icon name="memory" />{used(res.memoryMib)}{has(selected.core, "java") && ` / ${bytes(selected.maxMemoryMib)}`}
                    </button>
                  )}
                  {live && ping && has(selected.core, "ping") && (
                    <button type="button" className="srv-hero-fact" data-tip={tr("Players")} onClick={() => void loadTool("players")}><Icon name="users" />{ping.online} / {ping.max}</button>
                  )}
                </p>
              </div>
              <div className="srv-hero-actions">
                {runControls}
                {!onWeb && webAdmin && !selected.panelHost && (
                  <button
                    type="button"
                    className={`wb-icon ghost srv-agent${agentBeside ? " on" : ""}`}
                    aria-label={tr("Agent")}
                    aria-pressed={agentBeside}
                    data-tip={agentBeside ? tr("Close the agent") : tr("Open the agent beside this server")}
                    onClick={() => toggleAgentBeside(!agentBeside)}
                  >
                    <Icon name="agent" />
                  </button>
                )}
              </div>
            </header>
            <nav ref={tabs} className="srv-tabs" aria-label={tr("Server tools")}>
              {slots.map(tab)}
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
