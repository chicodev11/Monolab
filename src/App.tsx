import { Suspense } from "react";
// Components that App no longer names still load here, in their old order, so their CSS stays before App.css.
import "./components/servers/studioGlyphs";
import { monolinkHost, onMonolink, onWeb } from "./lib/bridge";
import "./components/ui/ContextMenu";
import "./components/dialogs/WebLogin";
import { Icon } from "./components/ui/Icon";
import { SplitRow } from "./components/ui/SplitRow";
import "./components/console/PaneConsole";
import "./components/ui/CoreIcon";
import "./components/ui/Dropdown";
import "./components/servers/PlayerPeek";
import "./components/servers/TeamLog";
import "./components/dialogs/AskDialog";
import "./components/panels/RemoteImport";
import "./components/panels/PanelHosts";
import "./components/panels/TasksPage";
import { coreLabel } from "./lib/kinds";
import "./components/panels/SshHosts";
import "./components/servers/EditingChip";
import "./components/panels/TeamStorage";
import "./components/servers/ProposalsPanel";
import "./components/ui/ErrorBoundary";
import { TitleBar } from "./components/panels/TitleBar";
import { Tooltip } from "./components/ui/Tooltip";
import { DragScroll } from "./components/ui/DragScroll";
import "./components/dialogs/DependencyDialog";
import "./components/dialogs/VersionDialog";
import "./components/dialogs/BringDialog";
import "./components/panels/DatapackPanel";
import "./components/dialogs/DiskDialog";
import "./components/dialogs/UpdateDialog";
import { tr } from "./lib/i18n";
import "./components/primitives";
import "./components/panels/QrCode";
import "./components/console/ConsoleOutput";
import "./components/console/SavedSearches";
import "./components/settings/DiscordAlerts";
import "./components/settings/TeamNoticeSettings";
import { ServerStats } from "./components/console/ServerStats";
import "./components/CommandPalette";
import { TodoBell } from "./components/TodoBell";
import "./components/FirstRunGuide";
import { Splitter, widthVar } from "./components/ui/Splitter";
import "./components/servers/MemoPage";
import "./components/servers/GitPage";
import "./components/servers/RewindPage";
import "./components/servers/DatabasesPage";
import "./components/servers/DbHosts";
import "./components/files/TrashBrowser";
import "./components/servers/StudioPage";
import "./components/servers/LogsPage";
import "./components/servers/BackupsPage";
import "./components/servers/OverviewPage";
import "./components/servers/PlayersPage";
import "./components/servers/WorldsPage";
import "./components/servers/NetworkPage";
import "./components/servers/MonitorPage";
import "./components/servers/PropertiesPage";
import "./components/servers/ConfigPage";
import "./components/servers/ShellTab";
import { ServicesContext } from "./lib/services";
import "./components/settings/RolesEditor";
import "./components/settings/MonolinkTeams";
import "./components/dialogs/TeamAgentAsks";
import "./components/files/FileRows";
import "./components/files/TextureView";
import "./components/files/NbtEditor";
import { ClientHome } from "./components/client/ClientHome";
import { shownStatus, statusInfo } from "./lib/format";
import { WebLogin } from "./components/dialogs/WebLogin";
import { useAppController } from "./app/useAppController";
import { AgentHome, modalShell } from "./app/shared";
import { AppHeader } from "./app/AppHeader";
import { HomeRail, ServerRail } from "./app/Rails";
import { ServerScreen } from "./app/ServerScreen";
import { ServerListScreen } from "./app/ServerListScreen";
import { PrecheckModal } from "./app/modals/Precheck";
import { JavaModal } from "./app/modals/Java";
import { WebAccountModal, WebPanelModal } from "./app/modals/WebPanel";
import { HydroModal } from "./app/modals/Hydro";
import { SftpModal } from "./app/modals/Sftp";
import { MonolinkModal } from "./app/modals/Monolink";
import { TasksModal } from "./app/modals/Tasks";
import { AppSettingsModal } from "./app/modals/AppSettings";
import { ModpackModal } from "./app/modals/Modpack";
import { ImportModal } from "./app/modals/Import";
import { CreateModpackStep, CreateWizard } from "./app/modals/CreateWizard";
import { Overlays } from "./app/Overlays";
import "./App.css";
import "./polish.css";

function App() {
  const app = useAppController();
  if (app.webReady === false) return <WebLogin onDone={() => void app.askWhoAmI()} />;
  if (app.webReady === null) return null;
  const { agentBeside, agentPane, backUpFromTodo, closeSide, confirmAction, creating, homeView, hostChip, instances, leaveMonolink, loadTool, modal, monolinkRoute, nativePane, navState, page, paneTitle, selected, services, setDiskOpen, setError, setModal, setNotice, setPaletteOpen, setTaskDraft, settings, sidePanel, split, statusPane, toggleAgentBeside, tool, travelTo, updateSettings, webAdmin, wide } = app;
  return (
    <ServicesContext.Provider value={services}>
    <main className="app-frame">
      <Tooltip />
      <DragScroll />
      <TitleBar
        title={onMonolink ? `${monolinkHost || "Monolink"} · Monolink` : "Monolab"}
        nav={{
          back: navState.back,
          forward: navState.forward,
          onBack: () => travelTo(-1),
          onForward: () => travelTo(1),
        }}
        extra={
          <>
              {!onWeb && (
                <TodoBell
                  servers={instances.map((one) => ({ id: one.id, name: one.name, local: !one.remoteHost && !one.panelHost }))}
                  onBackup={(id) => backUpFromTodo(id)}
                  onSchedule={() => setModal("tasks")}
                />
              )}
              <button type="button" className="icon-button" aria-label={tr("Find a command")} data-tip={tr("Find a command (Ctrl+K)")} onClick={() => setPaletteOpen(true)}>
                <Icon name="search" />
              </button>
          </>
        }
      />
      {!onWeb && !onMonolink && !settings.statsNoticeSeen && (
        <div className="monolink-bar stats-banner" role="status">
          <Icon name="info" />
          <span>{tr("Monolab sends anonymous usage counts (version, OS and which tabs are opened) to mnlab.cc. You can turn this off in Settings.")}</span>
          <button
            type="button"
            className="button secondary small"
            onClick={() => {
              void updateSettings({ statsNoticeSeen: true });
              setModal("settings");
            }}
          >
            {tr("Open app settings")}
          </button>
          <button type="button" className="button ghost small" onClick={() => void updateSettings({ statsNoticeSeen: true })}>
            {tr("Got it")}
          </button>
        </div>
      )}
      {onMonolink && (
        <div className="monolink-bar">
          <Icon name="users" />
          <span>{tr("You're on {0}'s servers through Monolink.", [monolinkHost || "Monolink"])}</span>
          {monolinkRoute && monolinkRoute !== "none" && (
            <small
              className={`monolink-route ${monolinkRoute}`}
              data-tip={
                monolinkRoute === "direct"
                  ? tr("Connected straight to their PC.")
                  : monolinkRoute === "relayed"
                    ? tr("A direct link couldn't be made, so it goes through a relay server.")
                    : tr("Going through the Monolab relay for now.")
              }
            >
              {monolinkRoute === "direct" ? tr("Direct") : tr("Relay")}
            </small>
          )}
          <button type="button" className="button secondary small" onClick={leaveMonolink}>
            <Icon name="arrow-left" />
            {tr("Back to Monolab")}
          </button>
        </div>
      )}
      <SplitRow split={split} titleOf={paneTitle} renderPane={nativePane} main={
      <div className={`app-shell wb ${selected && page === "instance" ? "in-server" : ""}`}>
      <AppHeader app={app} />
      <div className="wb-body">
        {/* The app menu stays as icons inside a server too, so other servers are one click away (S4, C5). */}
        <HomeRail app={app} />
        <ServerRail app={app} />
      <section className="workspace" key={selected && page === "instance" ? `in-${selected.id}` : "home"}>
        {selected && page === "instance" ? (
          <ServerScreen app={app} />
        ) : homeView === "agent" && !onWeb ? (
          <Suspense fallback={null}>
            <AgentHome
              servers={instances.filter((one) => !one.panelHost).map((one) => ({ id: one.id, name: one.name, detail: coreLabel(one.core, one.version) }))}
              onError={setError}
              confirm={confirmAction}
              webAdmin={webAdmin}
            />
          </Suspense>
        ) : homeView === "client" ? (
          <ClientHome
            onError={(message) => setError(message)}
            onNotice={(message) => setNotice(message)}
            confirm={confirmAction}
          />
        ) : (
          <ServerListScreen app={app} />
        )}
      </section>
        {selected && sidePanel && <Splitter pane={statusPane} side="right" label={tr("Resize the status panel")} className="wb-side-splitter" />}
        {selected && sidePanel && (
          <aside className="wb-side" aria-label={tr("Server status")} style={widthVar("--status-w", statusPane.width)}>
            {tool === "console" && wide && selected.status === "running" ? (
              <ServerStats
                bare
                server={{ id: selected.id, name: selected.name, panelHost: selected.panelHost, maxMemoryMib: selected.maxMemoryMib, port: selected.port, status: selected.status, uptimeSeconds: selected.uptimeSeconds }}
                onOpenPlayer={() => void loadTool("players")}
                onOpenTool={(next) => void (next === "disk" ? loadTool("monitor").then(() => setDiskOpen(true)) : loadTool(next))}
                onHide={() => closeSide(true)}
                extra={hostChip(selected)}
              />
            ) : (
              <>
              <div className="wb-side-head">
                <div className="wb-side-title">
                  <span className={`wb-state ${statusInfo(shownStatus(selected)).tone}`}>
                    <span className={`status-dot status-${shownStatus(selected)}`} />
                    {statusInfo(shownStatus(selected)).label}
                  </span>
                  <strong>{selected.name}</strong>
                  {tool === "console" && (
                    <small>
                      {`${coreLabel(selected.core, selected.version)}${selected.coreBuild ? ` · ${selected.coreBuild}` : ""} · :${selected.port}`}
                    </small>
                  )}
                </div>
                {tool === "console" && (
                  <button type="button" className="wb-icon ghost" aria-label={tr("Hide status panel")} data-tip={tr("Hide status panel")} onClick={() => closeSide(true)}>
                    <Icon name="panel-right" />
                  </button>
                )}
              </div>
              {hostChip(selected)}
              </>
            )}
          </aside>
        )}
        {selected && page === "instance" && agentBeside && !onWeb && webAdmin && !selected.panelHost && (
          <>
            <Splitter pane={agentPane} side="right" label={tr("Resize the agent")} className="wb-side-splitter" />
            <aside className="wb-agent" aria-label={tr("Agent")} style={widthVar("--agent-w", agentPane.width)}>
              <Suspense fallback={null}>
                <AgentHome
                  servers={instances.filter((one) => !one.panelHost).map((one) => ({ id: one.id, name: one.name, detail: coreLabel(one.core, one.version) }))}
                  focus={selected.id}
                  onClose={() => toggleAgentBeside(false)}
                  onError={setError}
                  confirm={confirmAction}
                  webAdmin={webAdmin}
                />
              </Suspense>
            </aside>
          </>
        )}
      </div>
      </div>
      } />
      {modal !== "none" && (
        <div
          className={`modal-backdrop ${modalShell[modal]}`}
          onClick={() => {
            if (creating) return;
            setModal("none");
            setTaskDraft(null);
          }}
        >
          <section
            key={modal}
            className={`add-modal modal-${modal}`}
            role="dialog"
            aria-modal={modalShell[modal] === "as-panel" ? undefined : "true"}
            onClick={(event) => event.stopPropagation()}
          >
            {(modalShell[modal] !== "as-panel" || modal === "create") && (
              <button aria-label={tr("Close")}
                className="close"
                data-tip={tr("Close")}
                onClick={() => {
                  if (creating) return;
                  setModal("none");
                  setTaskDraft(null);
                }}
              >
                <Icon name="close" />
              </button>
            )}
            <PrecheckModal app={app} />
            <JavaModal app={app} />
            <WebAccountModal app={app} />
            <WebPanelModal app={app} />
            <HydroModal app={app} />
            <SftpModal app={app} />
            <MonolinkModal app={app} />
            <TasksModal app={app} />
            <AppSettingsModal app={app} />
            <ModpackModal app={app} />
            <ImportModal app={app} />
            <CreateModpackStep app={app} />
            <CreateWizard app={app} />
          </section>
        </div>
      )}
      <Overlays app={app} />
    </main>
    </ServicesContext.Provider>
  );
}

export default App;
