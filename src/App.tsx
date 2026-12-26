import { Suspense, lazy, useEffect, useReducer } from "react";
import "./styleOrder";
import { monolinkHost, onMonolink, onWeb } from "./lib/bridge";
import { Icon } from "./components/ui/Icon";
import { Snow, SnowButton } from "./components/ui/Snow";
import { SplitRow } from "./components/ui/SplitRow";
import { coreLabel } from "./lib/kinds";
import { TitleBar } from "./components/panels/TitleBar";
import { ServiceBar, TopBars } from "./components/staff/ServiceBar";
import { Tooltip } from "./components/ui/Tooltip";
import { DragScroll } from "./components/ui/DragScroll";
import { tr } from "./lib/i18n";
import { Splitter, widthVar } from "./components/ui/Splitter";
import { ServicesContext } from "./lib/services";
import { ClientHome } from "./components/client/ClientHome";
import { WebLogin } from "./components/dialogs/WebLogin";
import { useAppController } from "./app/useAppController";
import { loadPagesWhenIdle } from "./app/lazyPages";
import { AgentHome, CLIENT_ON, modalShell } from "./app/shared";
import { CommandPalette } from "./components/CommandPalette";
import { HomeRail } from "./app/Rails";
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
import { CreateWizard } from "./app/modals/CreateWizard";
import { Overlays } from "./app/Overlays";
import { PanelTitle, TitleCrumbs, TitleLive } from "./app/TitleParts";
import { TaskTray } from "./app/TaskTray";
import "./App.css";

const LangEditor = import.meta.env.DEV ? lazy(() => import("./components/dev/LangEditor")) : null;

function App() {
  const app = useAppController();
  useEffect(loadPagesWhenIdle, []);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  if (app.webReady === false) return <WebLogin onDone={() => void app.askWhoAmI()} />;
  if (app.webReady === null) return null;
  const { agentBeside, agentPane, confirmAction, creating, goBack, goForward, homeView, instances, leaveMonolink, modal, monolinkRoute, nativePane, navState, page, paneHead, paneTitle, selected, services, setError, setModal, setNotice, setPaletteOpen, setTaskDraft, settings, split, toggleAgentBeside, underModal, updateSettings, webAdmin } = app;
  return (
    <ServicesContext.Provider value={services}>
    <main className="app-frame">
      <Tooltip />
      {LangEditor && (
        <Suspense fallback={null}>
          <LangEditor onChanged={redraw} />
        </Suspense>
      )}
      <DragScroll />
      <Snow />
      <TitleBar
        title={onMonolink ? `${monolinkHost || "Monolink"} · Monolink` : "Monolab"}
        nav={{
          back: navState.back || modal === "settings",
          forward: navState.forward && modal !== "settings",
          onBack: goBack,
          onForward: goForward,
        }}
        crumbs={<TitleCrumbs app={app} />}
        extra={
          <>
              <TaskTray app={app} />
              <TitleLive app={app} />
              <SnowButton />
              <button type="button" className="icon-button" aria-label={tr("Find a command")} data-tip={tr("Find a command (Ctrl+K)")} onClick={() => setPaletteOpen(true)}>
                <Icon name="search" />
              </button>
          </>
        }
      />
      <TopBars>
      {!onWeb && !onMonolink && <ServiceBar appVersion={app.appVersion} />}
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
      </TopBars>
      <SplitRow split={split} titleOf={paneTitle} renderPane={nativePane} headOf={paneHead} main={
      <div className={`app-shell wb ${selected && page === "instance" ? "in-server" : ""}`}>
      {app.paletteOpen && <CommandPalette items={app.paletteItems()} onClose={() => app.setPaletteOpen(false)} />}
      <div className="wb-body">
        <HomeRail app={app} />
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
        ) : homeView === "client" && CLIENT_ON ? (
          <ClientHome
            onError={(message) => setError(message)}
            onNotice={(message) => setNotice(message)}
            confirm={confirmAction}
          />
        ) : (
          <ServerListScreen app={app} />
        )}
      </section>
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
      {[underModal, modal].filter((one) => one !== "none").map((layer) => (
        <div
          key={layer}
          className={`modal-backdrop ${modalShell[layer]}`}
          onClick={() => {
            if (creating) return;
            setModal("none");
            setTaskDraft(null);
          }}
        >
          <section
            className={`add-modal modal-${layer}`}
            role="dialog"
            aria-modal={modalShell[layer] === "as-panel" ? undefined : "true"}
            onClick={(event) => event.stopPropagation()}
          >
            {modalShell[layer] !== "as-panel" && (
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
            <PanelTitle app={layer === modal ? app : { ...app, modal: layer }} />
            <PrecheckModal app={layer === modal ? app : { ...app, modal: layer }} />
            <JavaModal app={layer === modal ? app : { ...app, modal: layer }} />
            <WebAccountModal app={layer === modal ? app : { ...app, modal: layer }} />
            <WebPanelModal app={layer === modal ? app : { ...app, modal: layer }} />
            <HydroModal app={layer === modal ? app : { ...app, modal: layer }} />
            <SftpModal app={layer === modal ? app : { ...app, modal: layer }} />
            <MonolinkModal app={layer === modal ? app : { ...app, modal: layer }} />
            <TasksModal app={layer === modal ? app : { ...app, modal: layer }} />
            <AppSettingsModal app={layer === modal ? app : { ...app, modal: layer }} />
            <ModpackModal app={layer === modal ? app : { ...app, modal: layer }} />
            <CreateWizard app={layer === modal ? app : { ...app, modal: layer }} />
          </section>
        </div>
      ))}
      <Overlays app={app} />
    </main>
    </ServicesContext.Provider>
  );
}

export default App;
