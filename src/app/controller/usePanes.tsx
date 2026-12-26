import type { useSplit } from "../../components/ui/SplitRow";
import type { Dispatch, SetStateAction } from "react";
import { TeamStorage, MemoPage, GitPage, RewindPage, DatabasesPage, StudioPage, PlayersPane, WorldsPage } from "../lazyPages";
import { useEffect, useRef, Suspense } from "react";
import type { SshHostView, PanelHostView } from "../../lib/bindings";
import { onWeb, onMonolink, monolinkTeam } from "../../lib/bridge";
import { MAIN_ONLY_TOOLS, type PaneView } from "../../lib/ui/split";
import { PaneConsole } from "../../components/console/PaneConsole";
import { Dropdown } from "../../components/ui/Dropdown";
import { addonKind, coreLabel } from "../../lib/kinds";
import { tr } from "../../lib/i18n";
import { EmptyState, Button } from "../../components/primitives";
import { LogsPane } from "../../components/servers/LogsPage";
import { BackupsPane } from "../../components/servers/BackupsPage";
import { OverviewPage } from "../../components/servers/OverviewPage";
import { NetworkPage } from "../../components/servers/NetworkPage";
import { MonitorPage } from "../../components/servers/MonitorPage";
import { PropertiesPane } from "../../components/servers/PropertiesPage";
import { AgentHome, Instance, RAIL_GROUP, REMOTE_TOOLS, Tool, homeTool, instanceNav, isHomeTool, panelNav, toolAllowed } from "../shared";
import { applyTextSize, inTabOrder, tabOrder, textSize } from "../../lib/settings/prefs";
import { pressed } from "../../lib/settings/shortcuts";

type PanesNeeds = {
  adminOnly: string | undefined;
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  consoleWatch: { id: string; until: number; } | null;
  dbHostsSeen: number;
  installAddon: (target?: Instance) => Promise<boolean>;
  instances: Instance[];
  onNode: boolean;
  openManage: (instance: Instance, tool?: Tool) => void;
  page: "home" | "instance";
  panelHostViews: PanelHostView[];
  reloadSshHosts: () => void;
  restartingId: string | null;
  retrySsh: (host: string) => Promise<void>;
  selected: Instance | null;
  serverIcons: Record<string, string>;
  setDbHostsOpen: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setServerIcons: Dispatch<SetStateAction<Record<string, string>>>;
  split: ReturnType<typeof useSplit>;
  sshHostViews: SshHostView[];
  startingServer: { id: string; name: string; at: number; done?: boolean; } | null;
  teamRole: string;
  tool: Tool;
  webAdmin: boolean;
};

export function usePanes({ adminOnly, askText, confirmAction, consoleWatch, dbHostsSeen, installAddon, instances, onNode, openManage, page, panelHostViews, reloadSshHosts, restartingId, retrySsh, selected, serverIcons, setDbHostsOpen, setError, setNotice, setServerIcons, split, sshHostViews, startingServer, teamRole, tool, webAdmin }: PanesNeeds) {
  function paneTitle(view: PaneView) {
    if (view.kind === "agent") return tr("Agent");
    const one = instances.find((item) => item.id === view.id);
    const at = one && view.tool ? paneTool(one, view) : view.tool;
    const toolLabel = at ? [...instanceNav(), ...panelNav()].find((item) => item.id === at)?.label : undefined;
    return [one?.name ?? tr("Server"), toolLabel].filter(Boolean).join(" · ");
  }
  function homeOf(one: Instance): Tool {
    const starting =
      startingServer?.id === one.id || restartingId === one.id || (consoleWatch?.id === one.id && one.status === "stopped");
    return homeTool(one, starting);
  }
  const savedTabs = tabOrder.use();
  const letters = textSize.use();
  useEffect(() => applyTextSize(letters), [letters]);
  function railSlots(server: Instance) {
    const out: { slot: ReturnType<typeof instanceNav>[number]; label: string; group?: string; line?: string; locked: boolean }[] = [];
    for (const item of server.panelHost ? panelNav() : instanceNav()) {
      if (!toolAllowed(server.core, item.id)) continue;
      if (isHomeTool(item.id) && item.id !== homeOf(server)) continue;
      if (onNode && !["console", "overview", "files", "addons", "backups"].includes(item.id)) continue;
      if (item.id === "databases" && onWeb && !server.panelHost) continue;
      if (item.id === "shell" && onWeb) continue;
      if (item.id === "config" && onWeb) continue;
      if (item.id === "storage" && !(onMonolink && monolinkTeam)) continue;
      if (item.id === "software" && (panelHostViews.find((one) => one.id === server.panelHost)?.kind ?? "hydrodactyl") !== "hydrodactyl") continue;
      const slot = item;
      const group = server.panelHost ? ("section" in item ? (item.section as string | undefined) : undefined) : RAIL_GROUP[slot.id];
      const locked = (!!server.remoteHost || !!server.panelHost) && !REMOTE_TOOLS.includes(slot.id);
      const label = slot.id === "addons" ? (addonKind(server.core) === "mod" ? tr("Mods") : tr("Plugins")) : slot.label;
      out.push({ slot, label, group, locked });
    }
    return out;
  }
  function shownTabs(server: Instance) {
    const slots = railSlots(server);
    return inTabOrder([...slots.filter(({ group }) => group !== "app"), ...slots.filter(({ group }) => group === "app")], ({ slot }) => slot.id, savedTabs);
  }
  function paneTool(one: Instance, view: { tool?: string }): Tool {
    const wanted = view.tool as Tool | undefined;
    if (wanted === "overview" && one.panelHost) return "startup";
    return !wanted || isHomeTool(wanted) ? homeOf(one) : wanted;
  }
  function paneHead(view: PaneView, go: (view: PaneView) => void): React.ReactNode | null {
    if (view.kind !== "server") return null;
    const one = instances.find((item) => item.id === view.id);
    if (!one) return null;
    const tool = paneTool(one, view);
    const options = railSlots(one)
      .filter(({ slot, locked }) => !locked && !MAIN_ONLY_TOOLS.has(slot.id))
      .map(({ slot, label }) => ({ value: slot.id, label }));
    return (
      <>
        <span className="split-pane-title">{one.name}</span>
        <Dropdown className="split-pane-tool" value={tool} options={options} onChange={(next) => go({ kind: "server", id: one.id, tool: next })} />
      </>
    );
  }
  function sideView(): PaneView | null {
    if (!selected) return null;
    return { kind: "server", id: selected.id, ...(page === "instance" && !MAIN_ONLY_TOOLS.has(tool) ? { tool } : {}) };
  }
  function openBeside(view: PaneView | null = sideView()) {
    if (!view) return;
    split.openBeside(view, paneTitle(view));
  }
  const splitKeyRef = useRef(openBeside);
  splitKeyRef.current = openBeside;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!pressed(event, "split")) return;
      event.preventDefault();
      splitKeyRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const setSplitCols = split.setCols;
  useEffect(() => {
    if (!instances.length) return;
    const gone = (col: { view: PaneView | "main" }) => col.view !== "main" && col.view.kind === "server" && !instances.some((one) => one.id === (col.view as { id: string }).id);
    setSplitCols((list) => (list.some(gone) ? list.filter((col) => !gone(col)) : list));
  }, [instances, setSplitCols]);
  function nativePane(view: PaneView): React.ReactNode | null {
    if (view.kind === "agent") {
      if (onWeb) return null;
      return (
        <Suspense fallback={null}>
          <AgentHome
            servers={instances.filter((one) => !one.panelHost).map((one) => ({ id: one.id, name: one.name, detail: coreLabel(one.core, one.version) }))}
            onError={setError}
            confirm={confirmAction}
            webAdmin={webAdmin}
          />
        </Suspense>
      );
    }
    const one = instances.find((item) => item.id === view.id);
    if (!one) return <EmptyState icon="server" title={tr("This server can't be found.")} />;
    const tool = paneTool(one, view);
    return (
      <div className="pane-server">
        <div className="pane-body">
          {toolPane(one, tool) ?? (
            <EmptyState
              icon="external"
              title={tr("This tool opens in the main view for now.")}
              action={<Button onClick={() => openManage(one, tool)}>{tr("Open in main view")}</Button>}
            />
          )}
        </div>
      </div>
    );
  }
  function toolPane(one: Instance, tool: Tool): React.ReactNode | null {
    switch (tool) {
      case "console":
        if (one.panelHost) return null;
        return <PaneConsole serverId={one.id} running={one.status === "running"} onError={setError} />;
      case "studio":
        return (
          <div className="tool-content git-tool">
            <StudioPage
              serverId={one.id}
              running={one.status === "running"}
              onError={setError}
              onNotice={setNotice}
              confirm={confirmAction}
              askText={askText}
              openAddons={() => openManage(one, "addon")}
            />
          </div>
        );
      case "memo":
        return (
          <MemoPage
            serverId={one.id}
            onError={setError}
            confirm={confirmAction}
          />
        );
      case "git":
        if (onWeb) return null;
        return (
          <div className="tool-content git-tool history-tool">
            <GitPage serverId={one.id} onSsh={!!one.remoteHost} onError={setError} onNotice={setNotice} confirm={confirmAction} />
          </div>
        );
      case "rewind":
        if (one.panelHost) return null;
        return (
          <div className="tool-content git-tool history-tool">
            <RewindPage serverId={one.id} onSsh={!!one.remoteHost} onError={setError} onNotice={setNotice} confirm={confirmAction} />
          </div>
        );
      case "worlds":
        return <WorldsPage key={one.id} server={one} onInstallAddon={() => installAddon(one)} />;
      case "players":
        return <PlayersPane key={one.id} server={one} />;
      case "reach":
        return <NetworkPage key={one.id} server={one} sshHosts={sshHostViews} onHostsChanged={reloadSshHosts} />;
      case "monitor":
        return <MonitorPage key={one.id} server={one} />;
      case "overview":
        return <OverviewPage key={one.id} server={one} onVersion={() => openManage(one, "overview")} />;
      case "properties":
        return (
          <PropertiesPane
            key={one.id}
            server={one}
            icon={serverIcons[one.id]}
            onIcon={(icon) => setServerIcons((current) => ({ ...current, [one.id]: icon }))}
            onRetry={(host) => void retrySsh(host)}
            onLaunch={homeOf(one) === "overview" ? () => openManage(one, "overview") : undefined}
          />
        );
      case "storage":
        if (!onMonolink || !monolinkTeam) return null;
        return (
          <div className="tool-content">
            <div className="page-body">
              <TeamStorage
                key={one.id}
                serverId={one.id}
                servers={[{ id: one.id, name: one.name }]}
                canTrash={teamRole === "admin" || teamRole === "owner"}
                canPut={teamRole !== "viewer"}
                onNotice={setNotice}
                onError={setError}
                confirm={confirmAction}
              />
            </div>
          </div>
        );
      case "backups":
        return <BackupsPane server={one} adminOnly={adminOnly} />;
      case "logs":
        return <LogsPane serverId={one.id} running={one.status === "running"} onError={setError} onNotice={setNotice} confirm={confirmAction} />;
      case "databases":
        if (one.panelHost) return null;
        return (
          <div className="tool-content">
            <DatabasesPage
              hostsSeen={dbHostsSeen}
              serverId={one.id}
              remoteHost={one.remoteHost}
              onOpenHosts={() => setDbHostsOpen(true)}
              onError={setError}
              onNotice={setNotice}
              confirm={confirmAction}
            />
          </div>
        );
      default:
        return null;
    }
  }
  return { homeOf, nativePane, openBeside, paneHead, paneTitle, railSlots, shownTabs, toolPane };
}
