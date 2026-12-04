import appIcon from "../assets/app-icon.png";
import { commands } from "../lib/ipc";
import { panelsName } from "../lib/panelKind";
import { onWeb, onMonolink } from "../lib/bridge";
import { type ContextItem } from "../components/ui/ContextMenu";
import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import { Dropdown } from "../components/ui/Dropdown";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { coreLabel, has } from "../lib/kinds";
import { tr, t, trBack } from "../lib/i18n";
import { SearchField, Button, EmptyState } from "../components/primitives";
import { FirstRunGuide } from "../components/FirstRunGuide";
import { useAdvancedMode } from "../lib/advanced";
import { statusInfo, shownStatus, relativeTime, used, bytes } from "../lib/format";
import { Instance, NO_GROUP, orDash } from "./shared";
import type { AppController } from "./useAppController";

/** The server list on the home screen. */
export function ServerListScreen({ app }: { app: AppController }) {
  const { creating, dragX, dragY, draggedInstanceId, draggedJustNow, duplicateInstance, filter, grabInstance, grabRef, groupShown, hostChip, instances, list, loadError, loading, openCreate, openManage, openRunMenu, panelHostViews, panelHosts, pickGroup, pings, place, placeMark, refresh, remotePlaces, renameGroup, renameInstance, resources, restartInstance, retrySsh, serverGroups, serverIcons, serverOwner, setError, setFilter, setModal, setPlace, setPlaceBar, showGroup, sshHosts, startGroup, stopGroup, summaryPills, toggle, trashInstance, webAdmin } = app;
  // Basic mode shows plain state, not CPU and memory numbers (R2).
  const advanced = useAdvancedMode();
  return (
<>
        <header className="topbar">
          <div className="topbar-title home-title">
            <h1>{tr("Server list")}</h1>
          {(remotePlaces.length > 0 || Object.keys(panelHosts).length > 0) && (
            <div className="place-tabs" role="tablist" ref={setPlaceBar}>
              <span
                className={`place-mark ${placeMark.ready ? "ready" : ""}`}
                style={{ left: `${placeMark.left}px`, width: `${placeMark.width}px` }}
                aria-hidden
              />
              {[
                {
                  id: "local",
                  label: tr("Local"),
                  count: instances.filter((one) => !one.remoteHost && !one.panelHost).length,
                },
                ...remotePlaces.map((id) => ({
                  id,
                  label: sshHosts[id] ?? tr("SSH"),
                  count: instances.filter((one) => one.remoteHost === id).length as number | null,
                })),
                ...Object.entries(panelHosts).map(([id, name]) => ({
                  id: `panel:${id}`,
                  label: name,
                  count: instances.filter((one) => one.panelHost === id).length as number | null,
                })),
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={place === tab.id}
                  className={place === tab.id ? "on" : ""}
                  onClick={() => setPlace(tab.id)}
                >
                  {tab.id.startsWith("panel:") ? <Icon name="cloud" /> : tab.id !== "local" && <Icon name="plug" />}
                  {tab.label}
                  {tab.count !== null && <b>{tab.count}</b>}
                </button>
              ))}
            </div>
          )}
          </div>
          {(
          <div className="topbar-actions">
            <SearchField value={filter} onChange={setFilter} placeholder={t("top.search")} />
            {serverGroups.length > 0 && (
              <Dropdown
                className="group-filter"
                value={groupShown}
                align="end"
                options={[
                  { value: "", label: tr("All groups") },
                  ...serverGroups.map((one) => ({ value: one, label: one, hint: String(instances.filter((item) => item.group === one).length) })),
                  { value: NO_GROUP, label: tr("No group") },
                ]}
                onChange={showGroup}
              />
            )}
            {!place.startsWith("panel:") && webAdmin && (
              <>
                <button
                  className="button secondary"
                  onClick={() => setModal("import")}
                >
                  <Icon name="import" />
                  {tr("Add an existing server folder")}</button>
                <button className="button primary" onClick={() => void openCreate()}>
                  <Icon name="plus" />
                  {t("top.create")}
                </button>
              </>
            )}
          </div>
          )}
        </header>
        <div className="workspace-body">
          {!loading && (
              <div className="place-row">
              {groupShown && groupShown !== NO_GROUP && (
                <div className="group-bar">
                  <strong>{groupShown}</strong>
                  <Button variant="secondary" size="sm" onClick={() => void startGroup(list)} disabled={!list.some((one) => one.status === "stopped")} data-tip={(!list.some((one) => one.status === "stopped")) ? tr("Every server here is already running.") : undefined}>
                    <Icon name="play" />
                    {tr("Start all")}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void stopGroup(list)} disabled={!list.some((one) => one.status === "running")} data-tip={(!list.some((one) => one.status === "running")) ? tr("No server here is running.") : undefined}>
                    <Icon name="stop" />
                    {tr("Stop all")}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void renameGroup(groupShown)}>
                    <Icon name="pencil" />
                    {tr("Rename group")}
                  </Button>
                </div>
              )}
              </div>
          )}
          {loading ? (
            <div className="booting">
              <span className="brand-mark">
            <img className="brand-img" src={appIcon} alt="" draggable={false} />
          </span>
              <strong>{tr("Loading servers")}</strong>
              <div className="booting-bar">
                <span />
              </div>
            </div>
          ) : place.startsWith("panel:") && !list.length ? (
            <EmptyState
              icon="cloud"
              title={filter ? tr("No matching servers") : tr("None of your servers are on this panel")}
              hint={tr("Your servers and shared servers are added automatically (synced every 5 minutes). An account API key is required. Find other users' servers in the {0} tab.", [panelsName(panelHostViews)])}
              action={
                <Button
                  variant="secondary"
                  icon="refresh"
                  onClick={() =>
                    void commands
                      .syncPanelServers()
                      .then((got) => {
                        void refresh();
                        if (got.failed.length) setError(got.failed.join("\n"));
                      })
                      .catch((cause) => setError(String(cause)))
                  }
                >
                  {tr("Sync now")}
                </Button>
              }
            />
          ) : list.length || creating ? (
            <>
            {!onWeb && (() => {
              const first = list[0];
              const running = list.find((one) => one.status === "running");
              return (
                !list.some((one) => one.lastRunAt) && <FirstRunGuide
                  made={list.length > 0}
                  started={!!running}
                  onCreate={openCreate}
                  onStart={first ? () => void toggle(first) : null}
                  onAddress={running ? () => openManage(running, "reach") : null}
                />
              );
            })()}
            {summaryPills && <div className="home-summary">{summaryPills}</div>}
            {(() => {
              // Every card the same (L4, C12): one start or stop button, and ⋯ for restart, rename, duplicate and trash.
              const serverActions = (item: Instance) => {
                const live = item.status === "running" || item.status === "stopping";
                const menu: ContextItem[] = [
                  ...(live ? [{ label: tr("Restart"), icon: "restart", disabled: item.status === "stopping", onSelect: () => void restartInstance(item) }] : []),
                  { label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(item) },
                  ...(!item.panelHost ? [{ label: t("card.duplicate"), icon: "copy", disabled: item.status !== "stopped", hint: item.status !== "stopped" ? tr("Stop it first") : undefined, onSelect: () => void duplicateInstance(item) }] : []),
                  ...(serverOwner
                    ? [
                        "-" as const,
                        {
                          label: item.linked || item.remoteHost ? tr("Remove from list") : t("card.trash"),
                          icon: "trash",
                          danger: true,
                          disabled: item.status !== "stopped",
                          hint: item.status !== "stopped" ? tr("Stop it first") : undefined,
                          onSelect: () => void trashInstance(item),
                        },
                      ]
                    : []),
                ];
                return (
                  <>
                    <button type="button" className="wb-icon ghost sc-tool sc-more" aria-label={tr("More")} data-tip={tr("More")} onClick={(event) => openRunMenu(event, menu)}>
                      <Icon name="dots" />
                    </button>
                    {!live && item.unreachable && item.remoteHost ? (
                      <button type="button" className="button secondary small wb-run" data-tip={tr("Retry connection")} onClick={() => void retrySsh(item.remoteHost)}>
                        <Icon name="refresh" />
                        {tr("Retry")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`sc-play ${live ? "stop" : ""}`}
                        aria-label={live ? t("card.stop") : t("card.start")}
                        data-tip={item.status === "stopping" ? t("status.stopping") : live ? t("card.stop") : item.unreachable ? tr("The server can't be reached right now.") : item.checking ? tr("Checking the server…") : t("card.start")}
                        disabled={item.status === "stopping" || (!live && (!!item.checking || !!item.unreachable))}
                        onClick={() => void toggle(item)}
                      >
                        <Icon name={live ? "stop" : "play"} />
                      </button>
                    )}
                  </>
                );
              };
              const card = (item: Instance) => {
                const live = item.status === "running" || item.status === "stopping";
                const res = resources[item.id];
                const info = statusInfo(shownStatus(item));
                const keep = (event: { stopPropagation: () => void }) => event.stopPropagation();
                return (
                  <article
                    className={`server-card wb-card ${live ? "live" : "off"} ${item.status} ${draggedInstanceId === item.id ? "dragging" : ""}`}
                    key={item.id}
                    data-server-id={item.id}
                    onClick={() => {
                      if (draggedJustNow.current) return;
                      openManage(item);
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label={item.name}
                    onKeyDown={(event) => {
                      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        openManage(item);
                      }
                    }}
                    onPointerDown={(event) => grabInstance(event, item.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      void pickGroup(item);
                    }}
                  >
                    <div className="sc-logo" data-tip={coreLabel(item.core, item.version)}>
                      {serverIcons[item.id] ? (
                        <img className="server-icon card" src={serverIcons[item.id]} alt="" />
                      ) : (
                        <CoreIcon core={item.core} />
                      )}
                    </div>
                    <div className="sc-body">
                      <p className="server-name">
                        <span className="server-name-text">{item.name}</span>
                        <span className={`wb-state ${info.tone}`}>
                          <span className={`status-dot status-${shownStatus(item)}`} />
                          {info.label}
                        </span>
                      </p>
                      <p className="sc-meta">
                        <span className="sc-meta-text">
                          {coreLabel(item.core, item.version)} · :{item.port}
                          {!live && item.lastRunAt ? ` · ${tr("Last run {0}", [relativeTime(item.lastRunAt)])}` : ""}
                        </span>
                        {place !== item.remoteHost && place !== `panel:${item.panelHost}` && hostChip(item)}
                      </p>
                    </div>
                    <div className="sc-side" onClick={keep} onPointerDown={keep}>
                      {serverActions(item)}
                    </div>
                    {live && (
                      <div className="sc-tiles">
                        {advanced && (<>
                        <div className="sc-link" onClick={(event) => { event.stopPropagation(); openManage(item, "monitor"); }}>
                          <span>CPU</span>
                          <strong>{res ? orDash(res.cpuPercent ?? 0, (v) => `${Math.round(v)}%`) : "—"}</strong>
                        </div>
                        <div className="sc-link" onClick={(event) => { event.stopPropagation(); openManage(item, "monitor"); }}>
                          <span>{tr("Memory")}</span>
                          <strong>
                            {res ? used(res.memoryMib) : "—"}
                            {has(item.core, "java") && <small> / {bytes(item.maxMemoryMib)}</small>}
                          </strong>
                        </div>
                        </>)}
                        {has(item.core, "ping") && (
                          <div className="player-peek-host sc-link" onClick={(event) => { event.stopPropagation(); openManage(item, "players"); }}>
                            <span>{tr("Players")}</span>
                            <strong>
                              {pings[item.id] ? (
                                <>
                                  {pings[item.id].online}
                                  <small> / {pings[item.id].max}</small>
                                </>
                              ) : (
                                "—"
                              )}
                            </strong>
                            {pings[item.id] && <PlayerPeek names={pings[item.id].names} online={pings[item.id].online} />}
                          </div>
                        )}
                        {item.uptimeSeconds != null && (
                          <div>
                            <span>{tr("Uptime")}</span>
                            <strong>
                              {item.uptimeSeconds >= 3600
                                ? tr("{0} h {1} min", [Math.floor(item.uptimeSeconds / 3600), Math.floor((item.uptimeSeconds % 3600) / 60)])
                                : tr("{0} min", [Math.floor(item.uptimeSeconds / 60)])}
                            </strong>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              };
              const liveList = list.filter((one) => one.status === "running" || one.status === "stopping");
              const offList = list.filter((one) => !(one.status === "running" || one.status === "stopping"));
              return (
                <>
                  {liveList.length > 0 && (
                    <section className="wb-live-section" aria-label={tr("Running servers")}>
                      <h2 className="wb-sec">
                        {tr("Running")} <b>{liveList.length}</b>
                      </h2>
                      <div className="server-layout cards wb-live">{liveList.map(card)}</div>
                    </section>
                  )}
                  {offList.length > 0 && (
                    <section className="wb-off" aria-label={tr("Stopped servers")}>
                      <h2 className="wb-sec">
                        {tr("Stopped")} <b>{offList.length}</b>
                      </h2>
                      <div className="server-layout cards wb-off-cards">{offList.map(card)}</div>
                    </section>
                  )}
                </>
              );
            })()}
            {draggedInstanceId && dragY !== null && grabRef.current && (
              <div className="server-layout cards drag-ghost-layer" aria-hidden>
                <article
                  className={`${grabRef.current.className} drag-ghost`}
                  style={{
                    top: dragY - grabRef.current.offsetY,
                    left: dragX !== null ? dragX - grabRef.current.offsetX : grabRef.current.left,
                    width: grabRef.current.width,
                  }}
                  dangerouslySetInnerHTML={{ __html: grabRef.current.html }}
                />
              </div>
            )}
            </>
          ) : filter ? (
            <div className="empty-state">
              <div className="empty-symbol">
                <Icon name="search" />
              </div>
              <h2>{t("empty.noMatch")}</h2>
              <p>{tr("Clear the search to see the full list.")}</p>
              <div className="empty-actions">
                <button
                  className="button secondary"
                  onClick={() => {
                    setFilter("");
                  }}
                >
                  {t("empty.clearSearch")}
                </button>
              </div>
            </div>
          ) : (
            <div className="empty-state welcome">
              <div className="empty-cores">
                {["Paper", "Fabric", "Vanilla", "Purpur", "NeoForge"].map(
                  (core) => (
                    <span
                      key={core}
                      className="core-mark"
                    >
                      <CoreIcon core={core} />
                    </span>
                  ),
                )}
              </div>
              <h2>{webAdmin ? t("empty.title") : loadError ? tr("Couldn't load the servers") : tr("No servers here yet")}</h2>
              <p>{webAdmin ? t("empty.body") : loadError ? trBack(loadError) : tr("The servers the host shares with you show up here.")}</p>
              {!webAdmin && onMonolink && (
                <div className="empty-actions">
                  <button className="button secondary" onClick={() => void refresh()}>
                    <Icon name="refresh" />
                    {tr("Try again")}
                  </button>
                </div>
              )}
              {webAdmin && (
              <div className="empty-actions">
                <button
                  className="button secondary"
                  onClick={() => setModal("import")}
                >
                  <Icon name="import" />
                  {t("top.import")}
                </button>
                <button
                  className="button primary"
                  onClick={() => void openCreate()}
                >
                  <Icon name="plus" />
                  {t("top.create")}
                </button>
              </div>
              )}
            </div>
          )}
        </div>
          </>
  );
}
