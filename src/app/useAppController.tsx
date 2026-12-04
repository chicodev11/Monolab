import { keepSame, keepSameLive } from "../lib/same";
import { withShownNames } from "../lib/serverName";
import { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo, Suspense, Fragment, type CSSProperties, type ReactNode } from "react";
import { wantsPlayerName, usageSlot, ghostSuffix } from "../lib/console";
import { commands } from "../lib/ipc";
import { discordPresence } from "../lib/presence";
import { settingLabel, settingValue } from "../lib/settingsImport";
import { panelKindName } from "../lib/panelKind";
import { useJobs, startJobEvents, setServerNames, isCancelled } from "../lib/jobs";
import type { LagDiagnosis, SshHostView, PanelHostView, MarketUpdate, FileView, LagFinding, AppRelease } from "../lib/bindings";
import { lagLine, type LagAction } from "../lib/lag";
import { safeHtml } from "../lib/safeHtml";
import { liveSaved, liveSupported } from "../lib/liveSessions";
import { useServerGlyphs } from "../components/servers/studioGlyphs";
import { onWeb, onMonolink, monolinkHost, emitHere, listenTo, monolinkWhoAmI, webSession, monolinkTeam, monolinkPresence, monolinkPeer } from "../lib/bridge";
import { type ContextItem } from "../components/ui/ContextMenu";
import { pickFiles, offerDownload, uploadRaw, pickRawFiles } from "../lib/pickFile";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { Icon } from "../components/ui/Icon";
import type { PaneView } from "../lib/split";
import { useSplit } from "../components/ui/SplitRow";
import { PaneConsole } from "../components/console/PaneConsole";
import { Dropdown } from "../components/ui/Dropdown";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { type AskRequest } from "../components/dialogs/AskDialog";
import type { PanelView } from "../components/panels/PanelServerTools";
import { has, PUMPKIN_FORK, addonKind, coreLabel, versionLabel } from "../lib/kinds";
import { useOpenFiles, editorsOf, personLabel, EditingChip } from "../components/servers/EditingChip";
import { sha256Hex, isSavedOver } from "../lib/hash";
import { TeamStorage } from "../components/panels/TeamStorage";
import { ProposalsPanel } from "../components/servers/ProposalsPanel";
import { type AddonVersion, VersionDialog } from "../components/dialogs/VersionDialog";
import { BringDialog } from "../components/dialogs/BringDialog";
import { DatapackPanel } from "../components/panels/DatapackPanel";
import { DiskDialog } from "../components/dialogs/DiskDialog";
import { type UpdateRow, type UpdateChoice, UpdateDialog } from "../components/dialogs/UpdateDialog";
import { tr, languageNames, t, trBack, language, wordsFor, format, setLanguage } from "../lib/i18n";
import { logStore } from "../lib/logStore";
import { useAttention, period } from "../lib/polling";
import type { Category } from "../lib/properties";
import { EmptyState, Button, IconButton, SegmentedControl, List, ListRow, Card, Badge, FilterTabs, DropdownMenu, SearchField, Banner, ListHeader } from "../components/primitives";
import { consoleTokens } from "../lib/consoleTokens";
import { type ConsoleLevel, ConsoleLevels, ConsoleOutput } from "../components/console/ConsoleOutput";
import { SavedSearches } from "../components/console/SavedSearches";
import { type TeamNotice, wantsNotice, readSwitches } from "../lib/teamNotice";
import { ServerStats } from "../components/console/ServerStats";
import { type PaletteItem } from "../components/CommandPalette";
import { usePaneWidth, widthVar, Splitter } from "../components/ui/Splitter";
import { MemoPage } from "../components/servers/MemoPage";
import { GitPage } from "../components/servers/GitPage";
import { RewindPage } from "../components/servers/RewindPage";
import { DatabasesPage } from "../components/servers/DatabasesPage";
import { StudioPage } from "../components/servers/StudioPage";
import { LogsPane, LogsPage, type LogView } from "../components/servers/LogsPage";
import { BackupsPane, BackupsPage } from "../components/servers/BackupsPage";
import { OverviewPage } from "../components/servers/OverviewPage";
import { PlayersPane, PlayersPage } from "../components/servers/PlayersPage";
import { WorldsPage } from "../components/servers/WorldsPage";
import { NetworkPage } from "../components/servers/NetworkPage";
import { MonitorPage } from "../components/servers/MonitorPage";
import { PropertiesPane, PropertiesPage } from "../components/servers/PropertiesPage";
import { type ConfigTab, useConfigTabs, ConfigPane, ConfigPage } from "../components/servers/ConfigPage";
import { ShellTab } from "../components/servers/ShellTab";
import { useAdvancedMode, setAdvancedMode } from "../lib/advanced";
import { type Services } from "../lib/services";
import { useRoles, rolesChanged } from "../lib/roles";
import { fileIcon } from "../components/files/FileRows";
import { TextureView } from "../components/files/TextureView";
import { isNbtEditable, NbtEditor } from "../components/files/NbtEditor";
import type { Cursor } from "../components/files/CodeEditor";
import { languageName } from "../lib/fileLang";
import { type Theme, readTheme, readCompact, followSystem, applyTheme, applyCompact } from "../lib/theme";
import { used, bytes, statusInfo, shownStatus, isProxy, isImage, isViewable, realVersion, date, relativeTime, fileSize } from "../lib/format";
import { Addon, AddonReport, AddonStatus, AddonUpdate, AgentHome, AppSettings, ArchiveProgress, BASIC_TOOLS, BrowseEntry, CATALOG_CATEGORIES, CONSOLE_WAIT_MS, CatalogHit, CfPack, CodeEditor, CommandBook, CoreBuild, CoreBuildNews, DownloadProgress, Finding, GEYSER_CORES, InstallPlan, Instance, JavaProcess, JavaRuntime, LiveState, Log, MARKET, Modal, ModelView, MrpackEntry, NEW_GROUP, NO_CONFIG_SERVER, NO_GROUP, NavPoint, OWN_TITLE, PANEL_VIEWS, PanelServerTools, Ping, PlayitStatus, ProjectDetail, ProjectShot, ProjectVersion, RAIL_GROUP, REMOTE_TOOLS, Resource, SLASH_TAIL, SPARK_MODRINTH_ID, SWITCH_CORES, SshJob, Task, Tool, TrashEntry, TrashFile, UpgradeHistory, WaitingAddon, WebAccount, WebPanelView, compactCount, compareVersions, consoleCommands, fallbackVersions, hasWorlds, instanceNav, isClientOnly, isLoaderName, isNative, lanHost, loaderChip, modalShell, panelNav, pumpkinCommands, releaseVersions, samePlace, sayWhatHappened, sideLabel, sortLoaders, toolAllowed, usesMarket, versionSpan } from "./shared";

/** Everything App keeps: its state, effects and handlers. The screens in src/app take it as one "app" prop. */
export function useAppController() {
  const statusPane = usePaneWidth("status-panel", 300, 260, 560);
  // The agent beside a server: stays open across server tabs until closed.
  const agentPane = usePaneWidth("agent-beside", 460, 340, 960);
  const [agentBeside, setAgentBeside] = useState(() => {
    try {
      return localStorage.getItem("monolab-agent-beside") === "1";
    } catch {
      return false;
    }
  });
  const toggleAgentBeside = (on: boolean) => {
    setAgentBeside(on);
    try {
      localStorage.setItem("monolab-agent-beside", on ? "1" : "0");
    } catch {
      /* kept for this session only */
    }
  };
  const explorerPane = usePaneWidth("file-explorer", 248, 180, 480);
  const [instances, setInstances] = useState<Instance[]>([]);
  const jobs = useJobs();
  useEffect(() => {
    startJobEvents();
  }, []);
  useEffect(() => {
    setServerNames((id) => instances.find((one) => one.id === id)?.name ?? "");
  }, [instances]);
  const instancesRef = useRef<Instance[]>([]);
  instancesRef.current = instances;
  useEffect(() => {
    if (onWeb) return;
    let unlisten: (() => void) | undefined;
    /** Quit (tray, or X when the window closes instead of hiding): the checks closing used to run. */
    async function tryQuit() {
      if (!(await leaveEditorRef.current())) return;
      const alive = instancesRef.current.filter(
        (instance) =>
          !instance.remoteHost &&
          !instance.panelHost &&
          (instance.status === "running" || instance.status === "stopping"),
      );
      if (alive.length) {
        setCloseBlockedBy(alive);
        return;
      }
      const panel = await commands.webPanelState().catch(() => null);
      if (
        panel?.on &&
        !(await confirmAction(
          tr("The web panel is on"),
          tr("Closing the app turns off the web panel. People using it will lose access."),
          tr("Close anyway"),
        ))
      )
        return;
      await commands.quitApp();
    }
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow()
        .listen("quit-requested", () => void tryQuit())
        .then((stop) => { unlisten = stop; }),
    );
    return () => unlisten?.();
  }, []);
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const [closeBlockedBy, setCloseBlockedBy] = useState<Instance[]>([]);
  const [startingServer, setStartingServer] = useState<{ id: string; name: string; at: number; done?: boolean } | null>(null);
  const [useRcon] = useState(false);
  const [lagReport, setLagReport] = useState<LagDiagnosis | null>(null);
  const [sparkStartedAt, setSparkStartedAt] = useState<number | null>(null);
  /** A profile started without a time limit, running until Stop. */
  const [sparkOpen, setSparkOpen] = useState(false);

  const [updatePlan, setUpdatePlan] = useState<UpdateRow[] | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [versionPick, setVersionPick] = useState<{
    addon: Addon;
    projectId: string;
    title: string;
    iconUrl: string | null;
    list: AddonVersion[] | null;
  } | null>(null);
  const [depAsk, setDepAsk] = useState<{
    item: CatalogHit;
    plan: InstallPlan;
    chosen: string[];
  } | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [openCrash, setOpenCrash] = useState<string | null>(null);
  const [catalogHits, setCatalogHits] = useState<CatalogHit[]>([]);
  const [catalogPage, setCatalogPage] = useState(0);
  const [catalogMore, setCatalogMore] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogCategories, setCatalogCategories] = useState<string[]>([]);
  const catalogEnvironment = "server";
  const [catalogVersions, setCatalogVersions] = useState<string[]>([]);
  const [browseVersionList, setBrowseVersionList] = useState<string[]>([]);
  const [browseVersionsOpen, setBrowseVersionsOpen] = useState(false);
  const [projectView, setProjectView] = useState<{
    hit: CatalogHit;
    tab: "overview" | "gallery" | "versions" | "changelog";
    detail: ProjectDetail | null;
    versions: ProjectVersion[] | null;
  } | null>(null);
  const [projectShown, setProjectShown] = useState(40);
  const projectFromRef = useRef<"browse" | "installed">("browse");
  const [shotView, setShotView] = useState<{ list: ProjectShot[]; at: number } | null>(null);
  /** The Pumpkin Market entry an installed file came from (also when the file was turned off: `x.jar.disabled`). */
  function marketFileOf(one: Addon) {
    return marketFiles.find((file) => one.fileName === file.fileName || one.fileName.startsWith(`${file.fileName}.`));
  }
  function openInstalledProject(one: Addon) {
    const card = addonCards[one.fileName];
    if (!selected) return;
    const market = card?.projectId ? undefined : marketFileOf(one);
    if (market) {
      projectFromRef.current = "installed";
      setBrowseKind("addon");
      setBrowseOpen(true);
      // The market page fills the rest (title, picture, text) once its detail arrives.
      void openProject({
        source: MARKET,
        projectId: market.projectId,
        title: one.name,
        description: "",
        projectType: "plugin",
        installable: true,
        pageUrl: `https://market.pumpkinmc.org/plugin/${market.projectId}`,
        iconUrl: one.icon ?? null,
        author: null,
        downloads: null,
        follows: null,
        updatedAt: null,
        loaders: [],
        versions: [],
      });
      return;
    }
    if (!card?.projectId) return;
    projectFromRef.current = "installed";
    setBrowseKind("addon");
    setBrowseOpen(true);
    void openProject({
      source: "Modrinth",
      projectId: card.projectId,
      title: card.title || one.name,
      description: "",
      projectType: one.kind === "plugin" ? "plugin" : "mod",
      installable: true,
      pageUrl: `https://modrinth.com/project/${card.projectId}`,
      iconUrl: card.iconUrl ?? one.icon ?? null,
      author: null,
      downloads: null,
      follows: null,
      updatedAt: null,
      loaders: [],
      versions: [],
    });
  }
  function closeProject() {
    setProjectView(null);
    if (projectFromRef.current === "installed") setBrowseOpen(false);
    projectFromRef.current = "browse";
  }
  async function openProject(hit: CatalogHit) {
    if (!selected) return;
    if (hit.source === MARKET) {
      // Market plugins have one version and no changelog here: the page is the description.
      setProjectView({ hit, tab: "overview", detail: null, versions: [] });
      try {
        const detail = await commands.marketProjectDetail(hit.projectId);
        setProjectView((now) => (now && now.hit.projectId === hit.projectId ? { ...now, detail } : now));
      } catch (cause) {
        setError(String(cause));
        setProjectView(null);
      }
      return;
    }
    if (hit.source !== "Modrinth") return;
    setProjectView({ hit, tab: "overview", detail: null, versions: null });
    setProjectShown(40);
    try {
      const [detail, versions] = await Promise.all([
        commands.modrinthProjectDetail(hit.projectId),
        commands.listAddonVersions(selected.id, hit.projectId, hit.projectType).catch(() => [] as ProjectVersion[]),
      ]);
      setProjectView((now) => (now && now.hit.projectId === hit.projectId ? { ...now, detail, versions } : now));
    } catch (cause) {
      setError(String(cause));
      setProjectView(null);
    }
  }
  async function installVersion(hit: CatalogHit, version: ProjectVersion) {
    if (!selected) return;
    const installed = addons.find((one) => addonCards[one.fileName]?.projectId === hit.projectId);
    markInstalling(hit.projectId, true);
    await call(
      async () => {
        if (installed) await commands.deleteAddon(selected.id, installed.fileName, installed.kind);
        await commands.installModrinth(selected.id, hit.projectId, hit.projectType, version.id);
      },
      installed
        ? tr("Changed {0} to {1}.", [hit.title, version.name])
        : tr("Installed {0} {1}.", [hit.title, version.name]),
    );
    await refreshAddons(selected);
    markInstalling(hit.projectId, false);
  }
  function openBodyLink(event: React.MouseEvent) {
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!anchor) return;
    event.preventDefault();
    void openExternal(anchor.href);
  }
  const [browseOpen, setBrowseOpen] = useState(false);
  const lastSearchedRef = useRef<string | null>(null);
  const [addonReport, setAddonReport] = useState<AddonReport | null>(null);
  const [addonUpdates, setAddonUpdates] = useState<AddonUpdate[] | null>(null);
  const [waiting, setWaiting] = useState<WaitingAddon[]>([]);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [addonQuery, setAddonQuery] = useState("");
  const [addonView, setAddonView] = useState<"list" | "settings">("list");
  const [addonFilter, setAddonFilter] = useState("all");
  // Plugin groups: the user's own labels per server, kept in this PC's browser storage (like saved log searches).
  const [addonGroups, setAddonGroups] = useState<Record<string, string>>({});
  const [groupDraft, setGroupDraft] = useState<string | null>(null);
  const [addonTab, setAddonTab] = useState<"plugin" | "mod">("plugin");
  const [addonSort, setAddonSort] = useState("name");
  const [pickedAddons, setPickedAddons] = useState<string[]>([]);
  const addonDrag = useRef<{ index: number; base: string[]; on: boolean } | null>(null);
  const addonDragged = useRef(false);
  const [toolLoading, setToolLoading] = useState(false);
  const historyRef = useRef<NavPoint[]>([]);
  const historyAt = useRef(-1);
  const travelling = useRef(false);
  const travelEnd = useRef(0);
  const lastPlace = useRef(new Map<string, NavPoint>());
  const [navState, setNavState] = useState({ back: false, forward: false });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextItem[] } | null>(null);
  const contextBuilder = useRef<(target: HTMLElement) => ContextItem[]>(() => []);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  useEffect(() => {
    function open(event: MouseEvent) {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      event.preventDefault();
      const items = contextBuilder.current(target);
      if (!items.some((one) => one !== "-")) return;
      setContextMenu({ x: event.clientX, y: event.clientY, items });
    }
    document.addEventListener("contextmenu", open);
    return () => document.removeEventListener("contextmenu", open);
  }, []);
  const [serversRoot, setServersRoot] = useState("");
  const [taskList, setTaskList] = useState<Task[]>([]);
  const [taskDraft, setTaskDraft] = useState<Task | null>(null);
  const [javaProcs, setJavaProcs] = useState<JavaProcess[]>([]);
  const [addonCards, setAddonCards] = useState<
    Record<
      string,
      {
        title: string;
        iconUrl: string | null;
        compatibility: string;
        warn: boolean;
        projectId: string;
      }
    >
  >({});
  const [appVersion, setAppVersion] = useState("");
  const [updateState, setUpdateState] = useState<{
    stage:
      | "idle"
      | "checking"
      | "found"
      | "none"
      | "downloading"
      | "stopping"
      | "ready";
    version?: string;
    percent?: number;
  }>({ stage: "idle" });
  const [settings, setSettings] = useState<AppSettings>({
    autoBackupOnSave: false,
    openConsoleOnStart: true,
    defaultMemoryMib: 4096,
    keepBackupDays: 30,
    keepAutoBackups: 0,
    consoleLineLimit: 2000,
    backupRoot: "",
    backupWorldsOnly: false,
    backupIncludeGit: false,
    webPanel: false,
    webPanelPort: 25566,
    webDirect: false,
    webHttps: false,
    webBind: "",
    webAccounts: [],
    webInvites: [],
    customRoles: [],
    relayName: "",
    monolinkTeams: [],
    closeToTray: true,
    trayHintShown: false,
    discordPresence: false,
    updateChannel: "stable",
    anonymousStats: true,
    // True until the real settings arrive, so the first-run notice doesn't flash.
    statsNoticeSeen: true,
  });
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const navRef = useRef<HTMLElement>(null);
  const [navMark, setNavMark] = useState({ top: 0, height: 0, ready: false });
  const [trashEntries, setTrashEntries] = useState<TrashEntry[]>([]);
  const [filter, setFilter] = useState("");
  /** Why the server list couldn't load, kept on the empty screen (a toast alone is easy to miss in a team view). */
  const [loadError, setLoadError] = useState("");
  const [draggedInstanceId, setDraggedInstanceId] = useState<string | null>(
    null,
  );
  const [modal, setModal] = useState<Modal>("none");
  const [accountOpen, setAccountOpen] = useState(false);
  const openAccount = useCallback(() => setAccountOpen(true), []);
  const [settingsTab, setSettingsTab] = useState<"general" | "server" | "notify" | "trash" | "about">("general");
  const [createStep, setCreateStep] = useState<"core" | "version" | "modpack">("core");
  const [createPage, setCreatePage] = useState<"core" | "finish" | "confirm">("core");
  const [createVersionQuery, setCreateVersionQuery] = useState("");
  const [createVersionMore, setCreateVersionMore] = useState(false);
  const [createSnapshots, setCreateSnapshots] = useState(false);
  const [upgradeSnapshots, setUpgradeSnapshots] = useState(false);
  const [createWhere, setCreateWhere] = useState("local");
  const [createFree, setCreateFree] = useState<number | null>(null);
  const [packCreating, setPackCreating] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimer = useRef<number | null>(null);
  function flashCopied(key: string) {
    setCopiedKey(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopiedKey(null), 1400);
  }
  const fileDropRef = useRef({ browsePath: "", activeFile: null as string | null, locked: false });
  const [page, setPage] = useState<"home" | "instance">("home");
  /** Outside a server: the game client Home, or the server list. */
  // The app opens on My servers (L1); the game launcher is one click away.
  const [homeView, setHomeView] = useState<"client" | "servers" | "agent">("servers");
  const [allCores, setAllCores] = useState(false);
  // R5: the main screens count as tabs too (servers, agent, game launcher).
  useEffect(() => {
    if (!onWeb && page === "home") void commands.countTab(`home-${homeView}`).catch(() => {});
  }, [page, homeView]);
  // Server tool names stay shown unless the user folds the rail (S1, S3); the choice is kept.
  const [railPinned, setRailPinned] = useState(() => {
    try {
      const saved = localStorage.getItem("monolab.railPinned");
      if (saved !== null) return saved === "1";
    } catch {}
    return true;
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((was) => !was);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const toggleRail = () =>
    setRailPinned((was) => {
      try {
        localStorage.setItem("monolab.railPinned", was ? "0" : "1");
      } catch {}
      return !was;
    });
  /** The Monolink page: teams, or the log of what teammates did on this PC's servers. */
  const [monolinkView, setMonolinkView] = useState<"teams" | "log" | "roles">("teams");
  /** The server Settings page's tab: live settings, history, backups or the shell. */
  const [configTab, setConfigTab] = useState<ConfigTab>("history");
  const advanced = useAdvancedMode();
  // The server's Settings open as a dialog over the current tab (like the app's own Settings).
  const [historyView, setHistoryViewState] = useState<"auto" | "git">(() => {
    try {
      return localStorage.getItem("monolab.historyView") === "git" ? "git" : "auto";
    } catch {
      return "auto";
    }
  });
  // History opened on one file (the studio's "Change history"); cleared once History is left.
  const [historyFile, setHistoryFile] = useState("");
  const setHistoryView = useCallback((next: "auto" | "git") => {
    setHistoryViewState(next);
    try {
      localStorage.setItem("monolab.historyView", next);
    } catch {
      // Only remembers the choice.
    }
  }, []);
  // On the web panel only Admins get the game-client page; everyone else starts on their servers.
  const [webAdmin, setWebAdmin] = useState(!onWeb);
  /** A Monolink team window: the teammate's team role ("owner", "admin", "developer", "viewer"), else "". */
  const [teamRole, setTeamRole] = useState("");
  /** A Monolink window to a monolab-node: it only has the overview/console and files so far. */
  const [onNode, setOnNode] = useState(false);
  /** Teammates (`@handle`, or "host") on the open server right now, through a Monolink team. */
  const [teamHere, setTeamHere] = useState<string[]>([]);
  // Restoring backups and changing the core need a web panel Admin or a team Admin/Owner; the trash, a team Owner.
  const serverAdmin = webAdmin || teamRole === "admin" || teamRole === "owner";
  const serverOwner = webAdmin || teamRole === "owner";
  const adminOnly = serverAdmin ? undefined : tr("Only team admins and the owner can do this.");
  useEffect(() => {
    if (onMonolink) document.title = `${monolinkHost || "Monolink"} · Monolink`;
  }, []);
  useEffect(() => {
    if (!webAdmin) setHomeView("servers");
  }, [webAdmin]);
  const attention = useAttention();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("properties");
  const [loading, setLoading] = useState(true);
  const [webReady, setWebReady] = useState<boolean | null>(onWeb ? null : true);
  useEffect(() => {
    if (onWeb && !webReady) return;
    void commands.appVersion().then(setAppVersion).catch(() => {});
  }, [webReady]);
  const [sshHosts, setSshHosts] = useState<Record<string, string>>({});
  const [sshHostViews, setSshHostViews] = useState<SshHostView[]>([]);
  const reloadSshHosts = useCallback(() => {
    if (onWeb) return;
    void commands
      .listSshHosts()
      .then((found) => {
        setSshHosts(Object.fromEntries(found.map((one) => [one.id, one.name])));
        setSshHostViews(found);
      })
      .catch(() => {});
  }, []);
  useEffect(() => reloadSshHosts(), [reloadSshHosts]);
  const [sessionOpen, setSessionOpen] = useState<null | { tab: "ssh" | "panel"; adding: boolean }>(null);
  const [panelHosts, setPanelHosts] = useState<Record<string, string>>({});
  const [panelHostViews, setPanelHostViews] = useState<PanelHostView[]>([]);
  const reloadPanelHosts = useCallback(() => {
    if (onWeb) return;
    commands
      .listPanelHosts()
      .then((found) => {
        setPanelHosts(Object.fromEntries(found.map((one) => [one.id, one.name])));
        setPanelHostViews(found);
      })
      .catch(() => setPanelHosts({}));
  }, []);
  useEffect(() => reloadPanelHosts(), [reloadPanelHosts]);
  const hostChip = (instance: { remoteHost: string; panelHost?: string }) =>
    instance.panelHost ? (
      <span className="chip subtle host-chip" data-tip={tr("A server on a {0} panel", [panelKindName(panelHostViews.find((one) => one.id === instance.panelHost)?.kind)])}>
        <Icon name="cloud" />
        <span className="host-chip-name">{panelHosts[instance.panelHost] ?? tr("Panel")}</span>
      </span>
    ) : instance.remoteHost ? (
      <span className="chip subtle host-chip" data-tip={tr("Server on another computer (SSH)")}>
        <Icon name="plug" />
        <span className="host-chip-name">{sshHosts[instance.remoteHost] ?? tr("SSH server")}</span>
      </span>
    ) : null;
  const [remotePick, setRemotePick] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeLeaving, setNoticeLeaving] = useState(false);
  const [noticePending, setNoticePending] = useState(false);
  const [noticeMorph, setNoticeMorph] = useState<string | null>(null);
  function showPending(text: string) {
    setNoticeMorph(null);
    setNoticePending(true);
    setNotice(text);
  }
  function morphNotice(text: string) {
    setNoticePending(false);
    setNoticeMorph(text);
    setNotice((now) => now ?? text);
  }
  const stoppingRef = useRef<Map<string, string>>(new Map());
  const [errorLeaving, setErrorLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A job the user cancelled ends with "Cancelled."; that isn't an error to show.
  useLayoutEffect(() => {
    if (isCancelled(error)) setError(null);
  }, [error]);
  const [desktopAlertsEnabled, setDesktopAlertsEnabled] = useState(
    () => localStorage.getItem("monolab-desktop-alerts") === "enabled",
  );
  // Team invites sent to me: a notice wherever I am in the app, and a Windows notification while the
  // window isn't in front. Once per team per run; invites that came while the app was closed show at start.
  const invitesTold = useRef(new Set<string>());
  // Invites shown as cards in the top right, answered right there.
  const [invitePops, setInvitePops] = useState<{ team: string; name: string; by: string; busy?: boolean }[]>([]);
  async function answerInvite(team: string, accept: boolean) {
    const one = invitePops.find((pop) => pop.team === team);
    setInvitePops((now) => now.map((pop) => (pop.team === team ? { ...pop, busy: true } : pop)));
    try {
      await commands.accountApi("POST", `/v2/me/invites/${encodeURIComponent(team)}`, JSON.stringify({ accept }));
      setInvitePops((now) => now.filter((pop) => pop.team !== team));
      setNotice(accept ? tr("You joined {0}.", [one?.name ?? team]) : tr("Turned down the invite to {0}.", [one?.name ?? team]));
      // Team lists and the Account page read again.
      void emitHere("account-changed");
    } catch (cause) {
      setInvitePops((now) => now.map((pop) => (pop.team === team ? { ...pop, busy: false } : pop)));
      setError(String(cause));
    }
  }
  useEffect(() => {
    if (onWeb) return;
    let alive = true;
    async function tellInvite(team: string, by: string, name: string) {
      if (!alive || !team || invitesTold.current.has(team)) return;
      invitesTold.current.add(team);
      setInvitePops((now) => (now.some((pop) => pop.team === team) ? now : [...now, { team, name, by }]));
      if (document.hasFocus()) return;
      const text = tr("@{0} invited you to {1}.", [by || "?", name]);
      try {
        let allowed = await isPermissionGranted();
        if (!allowed) allowed = (await requestPermission()) === "granted";
        if (allowed) sendNotification({ title: "Monolab · Monolink", body: text });
      } catch {
        // The notice in the window is enough.
      }
    }
    function lookForInvites() {
      void commands
        .accountApi("GET", "/v2/me/invites", null)
        .then((text) => {
          const answer = JSON.parse(text) as { invites?: { team: string; name: string; by?: string | null }[] };
          for (const one of answer.invites ?? []) void tellInvite(one.team, one.by ?? "", one.name);
        })
        .catch(() => undefined);
    }
    lookForInvites();
    const live = listenTo<Record<string, unknown>>("account-live", (message) => {
      if (message.type !== "notice" || message.kind !== "invited") return;
      const data = (message.data ?? {}) as Record<string, string>;
      void tellInvite(data.team ?? "", data.by ?? "", data.name ?? "");
    });
    const changed = listenTo("account-changed", lookForInvites);
    return () => {
      alive = false;
      void live.then((stop) => stop());
      void changed.then((stop) => stop());
    };
  }, []);
  // Add-on and fork downloads that finished in the background (docs/updates-and-stats.md §2).
  useEffect(() => {
    if (onWeb || onMonolink) return;
    const off = listenTo<{ kind: string; version: number }>("app-updates-ready", (ready) => {
      setNotice(
        ready.kind === "fork"
          ? tr("PumpkinMC fork build {0} is ready. Servers use it the next time they start.", [ready.version])
          : tr("Add-on {0} is ready. Update it on each server.", [ready.version]),
      );
    });
    return () => {
      void off.then((stop) => stop());
    };
  }, []);
  /** Pumpkin plugins already asked about this session (server + plugin), and the questions waiting their turn. */
  const refusedAsked = useRef(new Set<string>());
  const refusedQueue = useRef<Promise<void>>(Promise.resolve());
  async function askRefusedPlugin(serverId: string, plugin: string) {
    const server = instancesRef.current.find((one) => one.id === serverId)?.name ?? "";
    let permissions: string[] = [];
    try {
      permissions = await commands.pumpkinRefusedPermissions(serverId, plugin);
    } catch {
      // Still say it wasn't loaded.
    }
    if (!permissions.length) {
      setError(tr("Pumpkin didn't load {0} on {1}: it asked for permissions and nobody could answer at the console.", [plugin, server]));
      return;
    }
    const ok = await confirmAction(
      tr("Let {0} load on {1}?", [plugin, server]),
      tr("Pumpkin didn't load it: the plugin asked for permissions at the console, and nobody is there when Monolab starts the server. It asked for: {0}. Allowing writes this to pumpkin.toml; it loads on the next start.", [permissions.join(", ")]),
      tr("Allow"),
    );
    if (!ok) return;
    try {
      await commands.allowPumpkinPlugin(serverId, plugin, permissions);
      setNotice(tr("{0} is allowed. Restart the server to load it.", [plugin]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  const askRefusedRef = useRef(askRefusedPlugin);
  askRefusedRef.current = askRefusedPlugin;
  /** Also a Windows notification when someone joins or leaves a server (needs Windows notifications on). This PC only. */
  const [playerAlertsEnabled, setPlayerAlertsEnabled] = useState(() => {
    try {
      return localStorage.getItem("monolab-player-alerts") === "enabled";
    } catch {
      return false;
    }
  });
  function setPlayerAlerts(on: boolean) {
    try {
      if (on) localStorage.setItem("monolab-player-alerts", "enabled");
      else localStorage.removeItem("monolab-player-alerts");
    } catch {
      // Kept for this session only.
    }
    setPlayerAlertsEnabled(on);
  }
  const [logView, setLogView] = useState("read");
  const [compareOpen, setCompareOpen] = useState<null | "props" | "addons">(null);
  const [diskOpen, setDiskOpen] = useState(false);
  const [command, setCommand] = useState("");
  const [hintAt, setHintAt] = useState(0);
  const [heldHints, setHeldHints] = useState<
    { text: string; hint: string }[] | null
  >(null);
  const [serverCommands, setServerCommands] = useState<CommandBook>({
    nodes: [],
    flat: [],
  });
  const [consoleFilter, setConsoleFilter] = useState("");
  const [railCompact] = useState(() => localStorage.getItem("monolab-rail") === "compact");
  useEffect(() => {
    const buttons = document.querySelectorAll<HTMLElement>(".sidebar button");
    for (const button of buttons) {
      if (railCompact) {
        if (!button.dataset.tip) {
          const label = (button.querySelector(".nav-label")?.textContent ?? button.textContent)?.replace(/\s+/g, " ").trim();
          if (label) {
            button.dataset.tip = label;
            button.dataset.tipAuto = "1";
          }
        }
      } else if (button.dataset.tipAuto) {
        delete button.dataset.tip;
        delete button.dataset.tipAuto;
      }
    }
  }, [railCompact, page, selectedId, instances, modal, tool]);
  const [consoleLevel, setConsoleLevel] = useState<ConsoleLevel>("all");
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [consoleHistory, setConsoleHistory] = useState<string[]>(() => {
    try {
      return JSON.parse(
        localStorage.getItem("monolab-console-history") || "[]",
      ) as string[];
    } catch {
      return [];
    }
  });
  const [propsTab, setPropsTab] = useState<Category>("General");
  const [propsReload, setPropsReload] = useState(0);
  const [launchGen, setLaunchGen] = useState(0);
  const [wide, setWide] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(min-width: 1280px)").matches);
  useEffect(() => {
    const query = window.matchMedia?.("(min-width: 1280px)");
    if (!query) return;
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const [resources, setResources] = useState<Record<string, Resource>>({});
  const [pings, setPings] = useState<Record<string, Ping>>({});
  /** The Players page: the search box, and whether the add form is open. */
  const [addons, setAddons] = useState<Addon[]>([]);
  const [geyserBusy, setGeyserBusy] = useState(false);
  const addonUpdateBy = useMemo(
    () => new Map((addonUpdates ?? []).map((one) => [one.fileName, one])),
    [addonUpdates],
  );
  const tabAddons = useMemo(() => addons.filter((one) => one.kind === addonTab), [addons, addonTab]);
  const groupKey = (one: Addon) => `${one.kind}:${one.name.toLowerCase()}`;
  const groupOf = (one: Addon) => addonGroups[groupKey(one)] ?? "";
  const addonGroupCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const one of tabAddons) {
      const group = addonGroups[`${one.kind}:${one.name.toLowerCase()}`];
      if (group) counts[group] = (counts[group] ?? 0) + 1;
    }
    return counts;
  }, [tabAddons, addonGroups]);
  const shownAddons = useMemo(() => {
    const needle = addonQuery.trim().toLowerCase();
    const list = tabAddons.filter((one) => {
      const card = addonCards[one.fileName];
      const title = (card?.title || one.name).toLowerCase();
      if (needle && !title.includes(needle) && !one.fileName.toLowerCase().includes(needle)) {
        return false;
      }
      const clientOnly = isClientOnly(one, card);
      switch (addonFilter) {
        case "update":
          return addonUpdateBy.has(one.fileName);
        case "off":
          return !one.enabled;
        case "client":
          return clientOnly;
        case "all":
          return true;
        default:
          if (addonFilter.startsWith("group:")) return addonGroups[`${one.kind}:${one.name.toLowerCase()}`] === addonFilter.slice(6);
          return one.kind === addonFilter;
      }
    });
    const nameOf = (one: Addon) => (addonCards[one.fileName]?.title || one.name).toLowerCase();
    return list.sort((a, b) => {
      if (addonSort === "name-desc") return nameOf(b).localeCompare(nameOf(a), "en");
      if (addonSort === "kind") {
        const byKind = a.kind.localeCompare(b.kind);
        if (byKind) return byKind;
      }
      return nameOf(a).localeCompare(nameOf(b), "en");
    });
  }, [tabAddons, addonCards, addonQuery, addonFilter, addonSort, addonUpdateBy, addonGroups]);
  useEffect(() => {
    if (!selectedId) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`monolab-addon-groups:${selectedId}`) ?? "{}") as unknown;
      setAddonGroups(saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Record<string, string>) : {});
    } catch {
      setAddonGroups({});
    }
    setGroupDraft(null);
  }, [selectedId]);
  function groupPicked(name: string) {
    if (!selectedId) return;
    const group = name.trim().slice(0, 32);
    const next = { ...addonGroups };
    for (const one of addons) {
      if (!pickedAddons.includes(one.fileName)) continue;
      if (group) next[groupKey(one)] = group;
      else delete next[groupKey(one)];
    }
    setAddonGroups(next);
    try {
      localStorage.setItem(`monolab-addon-groups:${selectedId}`, JSON.stringify(next));
    } catch {
      // No storage (private window): the groups last until the app closes.
    }
    if (addonFilter.startsWith("group:") && !Object.values(next).includes(addonFilter.slice(6))) setAddonFilter("all");
    setGroupDraft(null);
    setPickedAddons([]);
  }
  const [installing, setInstalling] = useState<Set<string>>(new Set());
  const [addonProgress, setAddonProgress] = useState<Record<string, { file: string; received: number; total: number | null }>>({});
  function installProgressLabel(projectId: string) {
    const one = addonProgress[projectId];
    if (!one) return "";
    const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    if (one.total) return `${Math.min(100, Math.round((one.received / one.total) * 100))}%`;
    return mb(one.received);
  }
  const markInstalling = (projectId: string, on: boolean) => {
    if (!on) setAddonProgress((now) => { const next = { ...now }; delete next[projectId]; return next; });
    setInstalling((current) => {
      const next = new Set(current);
      if (on) next.add(projectId);
      else next.delete(projectId);
      return next;
    });
  };
  // Pumpkin Market plugins the app installed, by file name; Modrinth doesn't know them.
  const [marketFiles, setMarketFiles] = useState<{ fileName: string; projectId: string }[]>([]);
  // Of those, the ones with a newer version on the market.
  const [marketUpdates, setMarketUpdates] = useState<MarketUpdate[]>([]);
  const [marketUpdating, setMarketUpdating] = useState(false);
  const marketCheckFor = useRef("");
  const installedProjectIds = useMemo(
    () =>
      new Set([
        ...Object.values(addonCards)
          .map((card) => card.projectId)
          .filter(Boolean),
        ...marketFiles
          .filter((one) => addons.some((addon) => addon.fileName === one.fileName || addon.fileName.startsWith(`${one.fileName}.`)))
          .map((one) => one.projectId),
      ]),
    [addonCards, marketFiles, addons],
  );
  const addonCounts = useMemo(() => {
    const kinds: Record<string, number> = {};
    let off = 0;
    let client = 0;
    for (const one of addons) {
      kinds[one.kind] = (kinds[one.kind] ?? 0) + 1;
      if (!one.enabled) off += 1;
      const card = addonCards[one.fileName];
      if (isClientOnly(one, card)) client += 1;
    }
    return { kinds, off, client, update: addonUpdates?.length ?? 0 };
  }, [addons, addonCards, addonUpdates]);

  const [addon, setAddon] = useState<AddonStatus | null>(null);

  const [backupOpen, setBackupOpen] = useState<string | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [theme, setThemeState] = useState<Theme>(readTheme);
  const [compact, setCompactState] = useState(readCompact);
  const [languageLabels, setLanguageLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    void languageNames().then(setLanguageLabels);
  }, []);
  const themeRef = useRef<Theme>(theme);
  const [playit, setPlayit] = useState<PlayitStatus | null>(null);
  const [playitBusy, setPlayitBusy] = useState(false);
  // This PC's public IP: looked up only when the user asks, and hidden until they choose to see it.
  const [live, setLive] = useState<LiveState | null>(null);
  const [addonSettingsOpen, setAddonSettingsOpen] = useState(false);
  const [sideClosed, setSideClosed] = useState(() => {
    try {
      return localStorage.getItem("monolab-console-side") === "closed";
    } catch {
      return false;
    }
  });
  function closeSide(closed: boolean) {
    setSideClosed(closed);
    try {
      localStorage.setItem("monolab-console-side", closed ? "closed" : "open");
    } catch {
      // Kept for this session only.
    }
  }
  const [upgradeHistory, setUpgradeHistory] = useState<UpgradeHistory[]>([]);
  const [upgradeVersion, setUpgradeVersion] = useState("");
  const [upgradeCore, setUpgradeCore] = useState("");
  const [upgradeVersions, setUpgradeVersions] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileImage, setFileImage] = useState<string | null>(null);
  const [fileView, setFileView] = useState<FileView | null>(null);
  const [modelShown, setModelShown] = useState(true);
  const [trashList, setTrashList] = useState<TrashFile[] | null>(null);
  const [trashLook, setTrashLook] = useState<TrashEntry | null>(null);
  useEffect(() => {
    if (modal !== "settings" || settingsTab !== "trash") setTrashLook(null);
  }, [modal, settingsTab]);
  const [dbHostsOpen, setDbHostsOpen] = useState(false);
  // Bumped when the hosts dialog closes, so the Databases page picks up new hosts.
  const [dbHostsSeen, setDbHostsSeen] = useState(0);
  const [trashBusy, setTrashBusy] = useState(false);
  const [browsePath, setBrowsePath] = useState("");
  const [browseEntries, setBrowseEntries] = useState<BrowseEntry[]>([]);
  const [serverIcons, setServerIcons] = useState<Record<string, string>>({});
  const [fileContent, setFileContent] = useState("");
  const [fileSaved, setFileSaved] = useState("");
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const tabBuffers = useRef(new Map<string, { content: string; saved: string; image: string | null; view?: FileView | null }>());
  /** Tabs open in the NBT editor: the backend session behind each and whether it has unsaved edits. */
  const nbtTabs = useRef(new Map<string, { session: string; dirty: boolean }>());
  const [, setNbtTick] = useState(0);
  function dropNbt(path?: string) {
    for (const [one, tab] of [...nbtTabs.current]) {
      if (path !== undefined && one !== path) continue;
      nbtTabs.current.delete(one);
      void commands.nbtClose(tab.session);
    }
  }
  const nbtDirty = (path: string) => !!nbtTabs.current.get(path)?.dirty;
  // The open file as of the last render, for handlers created by an older render.
  const editorNow = useRef({ path: null as string | null, content: "", saved: "" });
  editorNow.current = { path: activeFile, content: fileContent, saved: fileSaved };
  const filesOwner = useRef<string | null>(null);
  const leaveEditorRef = useRef<() => Promise<boolean>>(async () => true);
  const [editorCursor, setEditorCursor] = useState<Cursor>({ line: 1, column: 1, selected: 0, lines: 1 });
  useEffect(() => {
    if (activeFile) setOpenTabs((now) => (now.includes(activeFile) ? now : [...now, activeFile]));
  }, [activeFile]);
  const [pickedFiles, setPickedFiles] = useState<Set<string>>(new Set());
  const [fileQuery, setFileQuery] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [browseKind, setBrowseKind] = useState<"addon" | "modpack" | "datapack">("addon");
  const catalogLoader = "";
  const [webPanel, setWebPanel] = useState<WebPanelView>({
    on: false,
    port: 25566,
    key: "",
    address: "",
    accounts: 0,
    viewers: 0,
    direct: false,
    https: false,
    bind: "",
    fingerprint: "",
  });
  const [webAccounts, setWebAccounts] = useState<WebAccount[]>([]);
  const [webBinds, setWebBinds] = useState<{ address: string; label: string }[]>([]);
  useEffect(() => {
    if (onWeb || modal !== "web") return;
    void commands.webBindChoices().then(setWebBinds).catch(() => {});
  }, [modal]);
  const { roles: roleList } = useRoles();
  const [accountDraft, setAccountDraft] = useState<
    (WebAccount & { password: string; isNew: boolean }) | null
  >(null);
  useEffect(() => {
    if (modal !== "tasks") setTaskDraft(null);
    if (modal !== "web") setAccountDraft(null);
    setSessionOpen(null);
  }, [modal]);
  const [webBusy, setWebBusy] = useState(false);
  // A Monolink invite link the app was opened with (monolab://invite/…): shown on the Monolink page.
  const [monolinkInvite, setMonolinkInvite] = useState<string | null>(null);
  useEffect(() => {
    if (onWeb) return;
    const show = (code: string) => {
      setMonolinkInvite(code);
      setModal("none");
      setPage("home");
      setSelectedId(null);
      setModal("monolink");
    };
    void commands.takePendingInvite().then((code) => code && show(code), () => {});
    const off = listenTo<string>("monolink-invite", (code) => {
      void commands.takePendingInvite();
      show(code);
    });
    return () => void off.then((stop) => stop());
  }, []);
  const seenMonolinkInvite = useCallback(() => setMonolinkInvite(null), []);
  const [openDirect, setOpenDirect] = useState(false);
  const [versions, setVersions] = useState(fallbackVersions);
  const [versionsBusy, setVersionsBusy] = useState(false);
  const [coreBuilds, setCoreBuilds] = useState<CoreBuild[]>([]);
  const [buildNews, setBuildNews] = useState<CoreBuildNews | null>(null);
  const [versionOpen, setVersionOpen] = useState(false);
  const [upgradeBuilds, setUpgradeBuilds] = useState<CoreBuild[]>([]);
  const [upgradeBuild, setUpgradeBuild] = useState("");
  const [upgradeBuildsBusy, setUpgradeBuildsBusy] = useState(false);
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [buildsBusy, setBuildsBusy] = useState(false);
  const grabRef = useRef<{
    id: string;
    y: number;
    moved: boolean;
    offsetY: number;
    offsetX: number;
    left: number;
    width: number;
    html: string;
    className: string;
  } | null>(null);
  const [dragY, setDragY] = useState<number | null>(null);
  const [dragX, setDragX] = useState<number | null>(null);
  const [arrivingServerId, setArrivingServerId] = useState<string | null>(null);

  const draggedJustNow = useRef(false);
  const [javaList, setJavaList] = useState<JavaRuntime[]>([]);
  const ownedJavas = javaList.filter((one) => one.managed);
  const [creating, setCreating] = useState(false);
  const [suggestedName, setSuggestedName] = useState(tr("Server 1"));
  const [importing, setImporting] = useState(false);
  const [archive, setArchive] = useState<ArchiveProgress | null>(null);
  const [sshUpload, setSshUpload] = useState<SshJob | null>(null);
  const [importWhere, setImportWhere] = useState<"keep" | "managed">("keep");
  const [download, setDownload] = useState<DownloadProgress | null>(null);
  const [createOperationId, setCreateOperationId] = useState<string | null>(
    null,
  );
  const [mrpackPath, setMrpackPath] = useState("");
  const [packQuery, setPackQuery] = useState("");
  const [packHits, setPackHits] = useState<CatalogHit[]>([]);
  const [packBusy, setPackBusy] = useState(false);
  const [packSource, setPackSource] = useState<"modrinth" | "ftb">("modrinth");
  const [cfKeySet, setCfKeySet] = useState(false);
  const [cfKeyDraft, setCfKeyDraft] = useState("");
  useEffect(() => {
    if (onWeb || onMonolink) return;
    void commands.curseforgeKeySet().then(setCfKeySet).catch(() => {});
  }, []);
  const [packGetting, setPackGetting] = useState("");
  const [packSearched, setPackSearched] = useState(false);
  const [cfPack, setCfPack] = useState<CfPack | null>(null);
  const [mrpackEntries, setMrpackEntries] = useState<MrpackEntry[]>([]);
  const [includeClientOnlyMods, setIncludeClientOnlyMods] = useState(false);
  const [form, setForm] = useState({
    name: "",
    core: "Paper",
    version: "1.21.4",
    coreBuild: "",
    maxMemoryMib: 4096,
    eulaAccepted: false,
  });
  const selected = useMemo(
    () => instances.find((instance) => instance.id === selectedId) ?? null,
    [instances, selectedId],
  );
  const selectedStatus = selected?.status;
  const configTabs = useConfigTabs(selected ?? NO_CONFIG_SERVER, onWeb);
  // Who else has which file open, for the file tree's editing marks.
  const openFiles = useOpenFiles(tool === "files" ? selectedId || null : null);
  const fileGlyphs = useServerGlyphs(tool === "files" && selectedId ? selectedId : null);
  const glyphLooks = useMemo(() => Object.fromEntries(fileGlyphs.map((one) => [one.name, { url: one.url }])), [fileGlyphs]);
  useEffect(() => {
    if (tool !== "rewind") setHistoryFile("");
  }, [tool]);
  useEffect(() => setHistoryFile(""), [selectedId]);
  const addonShown = addon !== null;
  useEffect(() => {
    if (!selectedId || !addonShown) return;
    let stale = false;
    void commands
      .addonStatus(selectedId)
      .then((found) => {
        if (!stale) setAddon(found);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [selectedId, selectedStatus, addonShown]);
  const [place, setPlace] = useState("local");
  // A state ref: the bar only exists once servers load, and its size settles after fonts load.
  const [placeBar, setPlaceBar] = useState<HTMLDivElement | null>(null);
  const [placeMark, setPlaceMark] = useState({ left: 0, width: 0, ready: false });
  useEffect(() => {
    if (!placeBar) return;
    const measure = () => {
      const on = placeBar.querySelector<HTMLElement>("button.on");
      if (on && on.offsetWidth > 0) setPlaceMark({ left: on.offsetLeft, width: on.offsetWidth, ready: true });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(placeBar);
    placeBar.querySelectorAll("button").forEach((one) => watch.observe(one));
    return () => watch.disconnect();
  }, [placeBar, place, instances, sshHosts, panelHosts]);
  const [shownGroup, setShownGroup] = useState(() => {
    // A team view starts with every shared server shown; this PC's own group pick is for its own servers.
    if (onMonolink) return "";
    try {
      return localStorage.getItem("monolab-group-filter") ?? "";
    } catch {
      return "";
    }
  });
  const serverGroups = useMemo(
    () => [...new Set(instances.map((one) => one.group).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [instances],
  );
  const groupShown = shownGroup && (shownGroup === NO_GROUP || serverGroups.includes(shownGroup)) ? shownGroup : "";
  const list = useMemo(
    () =>
      instances.filter(
        (item) =>
          item.name.toLowerCase().includes(filter.toLowerCase()) &&
          (!groupShown || (groupShown === NO_GROUP ? !item.group : item.group === groupShown)) &&
          // A team view has no place tabs (SSH hosts and panels are the host's): every shared server shows.
          (onMonolink ||
          (place === "local"
            ? !item.remoteHost && !item.panelHost
            : place.startsWith("panel:")
              ? item.panelHost === place.slice(6)
              : item.remoteHost === place)),
      ),
    [instances, filter, place, groupShown],
  );
  function showGroup(next: string) {
    setShownGroup(next);
    if (onMonolink) return;
    try {
      localStorage.setItem("monolab-group-filter", next);
    } catch {
      // Kept for this session only.
    }
  }
  async function pickGroup(instance: Instance) {
    const choices = [
      ...serverGroups.filter((one) => one !== instance.group).map((one) => ({ value: one, label: one })),
      { value: NEW_GROUP, label: tr("New group…") },
      ...(instance.group ? [{ value: NO_GROUP, label: tr("Remove from group") }] : []),
    ];
    const picked = await askChoice(tr("Group of {0}", [instance.name]), tr("Groups gather servers on the home screen so you can start or stop them together."), choices, choices[0].value, tr("Move"));
    if (picked === null) return;
    let group = picked === NO_GROUP ? "" : picked;
    if (picked === NEW_GROUP) {
      const named = (await askText(tr("New group"), tr("Group name"), "", tr("Create")))?.trim();
      if (!named) return;
      group = named;
    }
    await call(
      () => commands.setServerGroup(instance.id, group),
      group ? tr("Moved {0} to {1}.", [instance.name, group]) : tr("Took {0} out of its group.", [instance.name]),
    );
  }
  async function startGroup(members: Instance[]) {
    const waiting = members.filter((one) => one.status === "stopped" && !one.checking && !one.missing && !one.unreachable);
    const skipped: string[] = [];
    await call(async () => {
      for (const one of waiting) {
        const found = await commands.precheckInstance(one.id).catch(() => [] as Finding[]);
        if (found.length) {
          skipped.push(one.name);
          continue;
        }
        await commands.startInstance(one.id);
      }
    }, tr("Started {0, plural, one {# server} other {# servers}}.", [waiting.length - skipped.length]));
    if (skipped.length) setError(tr("{0} need a check before starting. Start them one by one.", [skipped.join(", ")]));
  }
  async function stopGroup(members: Instance[]) {
    const running = members.filter((one) => one.status === "running");
    if (!running.length) return;
    if (!(await confirmAction(
      tr("Stop {0, plural, one {# server} other {# servers}}?", [running.length]),
      tr("{0} will be stopped. Players on them are disconnected.", [running.map((one) => one.name).join(", ")]),
      tr("Stop"),
      true,
    ))) return;
    await call(async () => {
      for (const one of running) await commands.stopInstance(one.id);
    }, tr("Stopping {0, plural, one {# server} other {# servers}}.", [running.length]));
  }
  async function renameGroup(group: string) {
    const next = (await askText(tr("Rename group"), tr("Group name"), group, tr("Rename")))?.trim();
    if (next === undefined || next === group) return;
    if (await call(() => commands.renameServerGroup(group, next), next ? tr("Renamed the group to {0}.", [next]) : tr("Removed the group."))) showGroup(next);
  }
  // Opened from a team's server list: go straight to the server that was picked.
  const openedLinked = useRef(false);
  useEffect(() => {
    if (!onMonolink || openedLinked.current || !instances.length) return;
    const wanted = new URLSearchParams(window.location.search).get("server");
    const one = wanted ? instances.find((item) => item.id === wanted) : undefined;
    openedLinked.current = true;
    if (one) openManage(one);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instances]);
  const remotePlaces = useMemo(
    () => [
      ...new Set([
        ...Object.keys(sshHosts),
        ...instances.map((one) => one.remoteHost).filter((id): id is string => Boolean(id)),
      ]),
    ],
    [sshHosts, instances],
  );
  const adoptRemoteServers = useCallback(
    async (hostId: string) => {
      try {
        const folders = await commands.scanRemoteServers(hostId);
        let added = 0;
        for (const one of folders) {
          try {
            await commands.importRemoteInstance(hostId, one.path);
            added += 1;
          } catch {}
        }
        if (added > 0) {
          setNotice(tr("Found {0, plural, one {# new server} other {# new servers}} in the SSH server folder and added them.", [added]));
          void refresh();
        }
      } catch {}
    },
    [],
  );
  useEffect(() => {
    if (place !== "local" && !place.startsWith("panel:") && remotePlaces.includes(place)) void adoptRemoteServers(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);
  useEffect(() => {
    const panelAlive = place.startsWith("panel:") && place.slice(6) in panelHosts;
    if (place !== "local" && !panelAlive && !remotePlaces.includes(place)) setPlace("local");
  }, [place, remotePlaces, panelHosts]);

  const summaryPills = (() => {
    const liveOnes = list.filter((one) => one.status === "running" || one.status === "stopping");
    const online = liveOnes.reduce((sum, one) => sum + (pings[one.id]?.online ?? 0), 0);
    const onlineNames = [...new Set(liveOnes.flatMap((one) => pings[one.id]?.names ?? []))];
    const ram = liveOnes.reduce((sum, one) => sum + (resources[one.id]?.memoryMib ?? 0), 0);
    const ramCap = liveOnes.reduce((sum, one) => sum + (has(one.core, "java") ? one.maxMemoryMib : 0), 0);
    // Only the servers of the session tab being shown (this PC, or one SSH host / panel), never added across them.
    const cpu = liveOnes.reduce((sum, one) => sum + (resources[one.id]?.cpuPercent ?? 0), 0);
    // A few servers say it all on their cards: one line is enough (L2).
    if (list.length && list.length <= 3)
      return (
        <p className="list-summary-line">
          {[tr("{0} servers", [list.length]), tr("{0} running", [liveOnes.length]), ...(liveOnes.length ? [tr("{0} players", [online])] : [])].join(" · ")}
        </p>
      );
    return list.length ? (
      <div className="monitor-grid list-summary">
        <div>
          <span>{tr("Server")}</span>
          <strong>{list.length}</strong>
        </div>
        <div>
          <span>{tr("Running")}</span>
          <strong className={liveOnes.length ? "on" : ""}>{liveOnes.length}</strong>
          {list.length <= 40 && (
            <span className="summary-seats" aria-hidden="true">
              {list.map((one) => (
                <i key={one.id} className={one.status === "running" || one.status === "stopping" ? "on" : undefined} />
              ))}
            </span>
          )}
        </div>
        <div>
          <span>CPU</span>
          <strong>{liveOnes.length ? `${Math.round(cpu)}%` : "—"}</strong>
          <span className="summary-bar" aria-hidden="true">
            <i style={{ width: `${liveOnes.length ? Math.min(100, Math.max(0, cpu)) : 0}%` }} />
          </span>
        </div>
        <div className="player-peek-host">
          <span>{tr("Players")}</span>
          <strong>{liveOnes.length ? online : "—"}</strong>
          <PlayerPeek names={onlineNames} online={online} />
        </div>
        <div>
          <span>{tr("Memory use")}</span>
          <strong>{liveOnes.length ? <>{used(ram)} <small>/ {bytes(ramCap)}</small></> : "—"}</strong>
          <span className="summary-bar" aria-hidden="true">
            <i style={{ width: `${liveOnes.length && ramCap > 0 ? Math.min(100, (ram / ramCap) * 100) : 0}%` }} />
          </span>
        </div>
      </div>
    ) : null;
  })();

  function backUpFromTodo(id: string) {
    const server = instances.find((one) => one.id === id);
    setNotice(tr("Backing up {0}…", [server?.name ?? id]));
    void commands.createBackup(id, "", false, []).then(
      () => setNotice(tr("Backup done.")),
      (cause) => setError(String(cause)),
    );
  }

  /** Everything Ctrl+K can find: the open server's tabs and actions, other servers, and app places. */
  function paletteItems(): PaletteItem[] {
    const out: PaletteItem[] = [];
    if (selected && page === "instance") {
      const here = selected;
      for (const { slot, label, locked } of railSlots(here, true)) {
        if (!locked) out.push({ id: `tool-${slot.id}`, label, group: here.name, icon: slot.icon, run: () => void loadTool(slot.id) });
      }
      const off = here.status === "stopped";
      out.push({ id: "act-toggle", label: off ? t("card.start") : t("card.stop"), group: here.name, icon: off ? "play" : "stop", run: () => void toggle(here) });
      if (!off) out.push({ id: "act-restart", label: tr("Restart"), group: here.name, icon: "restart", run: () => void restartInstance(here) });
      if (!here.remoteHost && !here.panelHost) out.push({ id: "act-backup", label: tr("Back up now"), group: here.name, icon: "backup", run: () => backUpFromTodo(here.id) });
    }
    for (const one of instances) out.push({ id: `srv-${one.id}`, label: one.name, group: tr("Servers"), icon: "server", hint: statusInfo(shownStatus(one)).label, run: () => openManage(one) });
    out.push({ id: "app-home", label: tr("My servers"), group: tr("App"), icon: "home", run: goHome });
    out.push({ id: "app-create", label: t("top.create"), group: tr("App"), icon: "plus", run: openCreate });
    if (!onWeb) {
      out.push({ id: "app-settings", label: tr("App settings"), group: tr("App"), icon: "settings", run: () => setModal("settings") });
      out.push({ id: "app-tasks", label: tr("Scheduled tasks"), group: tr("App"), icon: "clock", run: () => setModal("tasks") });
    }
    out.push({ id: "app-advanced", label: advanced ? tr("Turn off advanced mode") : tr("Turn on advanced mode"), group: tr("App"), icon: "sliders", run: () => setAdvancedMode(!advanced) });
    return out;
  }

  function confirmAction(
    title: string,
    body: string,
    confirmLabel: string,
    danger = false,
  ): Promise<boolean> {
    return new Promise((resolve) =>
      setAsk({
        title,
        body,
        confirmLabel,
        danger,
        resolve: (value) => resolve(value !== null),
      }),
    );
  }
  function askText(
    title: string,
    label: string,
    value: string,
    confirmLabel: string,
    danger = false,
  ): Promise<string | null> {
    return new Promise((resolve) =>
      setAsk({
        title,
        confirmLabel,
        danger,
        input: { label, value },
        resolve,
      }),
    );
  }
  function askChoice(
    title: string,
    body: string,
    choices: { value: string; label: string }[],
    value: string,
    confirmLabel = tr("Download"),
  ): Promise<string | null> {
    return new Promise((resolve) =>
      setAsk({ title, body, confirmLabel, choices, value, resolve }),
    );
  }
  async function refreshInstances() {
    try {
      const next = keepSame(instancesRef.current, withShownNames(await commands.listInstances()));
      instancesRef.current = next;
      setInstances(next);
    } catch {}
  }
  const NOTICE_LIFE = 10_000;
const ERROR_LIFE = 8_000;
  const [noticeKey, setNoticeKey] = useState(0);
  const lastNoticeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!notice) {
      lastNoticeRef.current = null;
      setNoticeMorph(null);
      setNoticePending(false);
      return;
    }
    if (notice !== lastNoticeRef.current) {
      lastNoticeRef.current = notice;
      setNoticeKey((key) => key + 1);
    }
    setNoticeLeaving(false);
    const life = noticePending ? 60_000 : NOTICE_LIFE;
    const fade = window.setTimeout(() => setNoticeLeaving(true), life - 220);
    const gone = window.setTimeout(() => setNotice(null), life);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(gone);
    };
  }, [notice, noticeMorph, noticePending]);
  useEffect(() => {
    for (const [id, name] of stoppingRef.current) {
      const one = instances.find((instance) => instance.id === id);
      if (!one || one.status === "stopped" || one.status === "crashed") {
        stoppingRef.current.delete(id);
        morphNotice(tr("Stopped {0}.", [name]));
      }
    }
  }, [instances]);
  useEffect(() => {
    if (!error) return;
    setErrorLeaving(false);
    // Errors go away on their own like notices, just a little later so there is time to read them.
    const fade = window.setTimeout(() => setErrorLeaving(true), ERROR_LIFE - 220);
    const gone = window.setTimeout(() => setError(null), ERROR_LIFE);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(gone);
    };
  }, [error]);
  function dismissError() {
    setErrorLeaving(true);
    window.setTimeout(() => setError(null), 220);
  }
  function dismissNotice() {
    setNoticeLeaving(true);
    window.setTimeout(() => setNotice(null), 220);
  }
  useEffect(() => {
    const move = (event: PointerEvent) => dragInstance(event);
    const up = () => dropInstance();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  });
  async function askWhoAmI() {
    if (!onWeb) return;
    // An invite link opens the join page even when someone is already signed in on this browser.
    if (/[#&]invite=/.test(window.location.hash)) {
      setWebReady(false);
      return;
    }
    if (onMonolink) {
      // Signed in by this device's key; there is no password page.
      try {
        const me = await monolinkWhoAmI();
        setWebAdmin(me.role === "Admin");
        setTeamRole((me.teamRole ?? "").toLowerCase());
        setOnNode(!!me.node);
      } catch (cause) {
        setError(String(cause));
      }
      setWebReady(true);
      return;
    }
    try {
      const answer = await fetch("/whoami", {
        method: "POST",
        headers: { "X-SE-Session": webSession() },
      });
      if (answer.ok) {
        const me = await answer.json().catch(() => ({}));
        setWebAdmin(me?.role === "Admin");
      }
      setWebReady(answer.ok);
    } catch {
      setWebReady(false);
    }
  }
  async function refresh() {
    try {
      setError(null);
      setLoadError("");
      const [nextInstances, nextTrash, nextRoot] = await Promise.all([
        commands.listInstances(),
        // Admins only on the web panel; other accounts just see no trash.
        commands.listTrashInstances().catch(() => []),
        commands.getServersRoot().catch(() => ""),
        commands.getAppSettings()
          .then((next) => setSettings((old) => keepSame(old, next)))
          .catch(() => undefined),
        commands.listTasks()
          .then((next) => setTaskList((old) => keepSame(old, next)))
          .catch(() => undefined),
      ]);
      const kept = keepSame(instancesRef.current, withShownNames(nextInstances));
      instancesRef.current = kept;
      setInstances(kept);
      setTrashEntries((old) => keepSame(old, nextTrash));
      if (nextRoot) setServersRoot(nextRoot);
    } catch (cause) {
      setError(String(cause));
      setLoadError(String(cause));
    } finally {
      setLoading(false);
    }
  }
  async function refreshResources(running: Instance[], withPing: boolean) {
    if (!running.length) {
      setResources({});
      setPings({});
      return;
    }
    const snapshots = await Promise.all(
      running.map(async (instance) => {
        const [resource, ping, live] = await Promise.allSettled([
          commands.getResourceSnapshot(instance.id),
          withPing && has(instance.core, "ping") ? commands.getServerPing(instance.id) : Promise.reject(new Error("skip")),
          instance.panelHost ? Promise.reject(new Error("skip")) : commands.readLive(instance.id),
        ]);
        return { instance, resource, ping, live };
      }),
    );
    const nextResources: Record<string, Resource> = {};
    for (const snapshot of snapshots) {
      if (snapshot.resource.status !== "fulfilled") continue;
      // Java heap in use, from the add-on, like the console side panel and the Resources tab.
      const heap = snapshot.live.status === "fulfilled" ? snapshot.live.value?.memoryMib : null;
      nextResources[snapshot.instance.id] = heap ? { ...snapshot.resource.value, memoryMib: heap } : snapshot.resource.value;
    }
    setResources((old) => keepSame(old, nextResources));
    if (withPing) {
      const nextPings: Record<string, Ping> = {};
      for (const snapshot of snapshots) {
        if (snapshot.ping.status === "fulfilled")
          nextPings[snapshot.instance.id] = snapshot.ping.value;
      }
      setPings((old) => keepSame(old, nextPings));
    }
  }
  useEffect(() => {
    void askWhoAmI();
  }, []);
  const hereId = page === "instance" ? (selected?.id ?? "") : "";
  useEffect(() => {
    setTeamHere([]);
    // The host's own window, and team windows; not the web panel (it has its own list of who is signed in).
    if (!hereId || (onWeb && !(onMonolink && monolinkTeam))) return;
    let alive = true;
    const look = () =>
      void (onWeb ? monolinkPresence(hereId) : commands.teamPresence(hereId)).then(
        (found) => alive && setTeamHere((was) => keepSame(was, found)),
        () => undefined,
      );
    look();
    const timer = window.setInterval(look, 15_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [hereId]);
  useEffect(() => {
    if (webReady !== true) return;
    let tries = 0;
    const load = () => {
      void refresh().then(() => {
        if (instancesRef.current.length || tries >= 4) return;
        tries += 1;
        window.setTimeout(load, 1200);
      });
    };
    load();
    const log = listenTo<Log[]>("log:batch", (batch) => logStore.append(batch));
    const status = listenTo("server-status", () => void refresh());
    const progress = listenTo<DownloadProgress>("server-download", (payload) =>
      setDownload(payload),
    );
    const addonPulls = listenTo<{ serverId: string; projectId: string; file: string; received: number; total: number | null }>(
      "addon-download",
      (payload) => setAddonProgress((now) => ({ ...now, [payload.projectId]: { file: payload.file, received: payload.received, total: payload.total } })),
    );
    const unpack = listenTo<ArchiveProgress>("archive-import", (payload) =>
      setArchive(payload),
    );
    const sshSend = listenTo<SshJob>("remote-upload", (payload) =>
      setSshUpload(payload.stage === "done" ? null : payload),
    );
    const alert = listenTo<{ kind: string; message: string }>(
      "server-alert",
      (payload) => {
        if (desktopAlertsEnabled)
          sendNotification({
            title: `Monolab · ${payload.kind}`,
            body: payload.message,
          });
      },
    );
    const refused = listenTo<{ serverId: string; plugin: string }>("pumpkin-permission-denied", (payload) => {
      // Pumpkin asks at its console, where nobody is when Monolab starts it: ask here instead, once per plugin
      // and server while the app is open, one question at a time.
      const key = `${payload.serverId}
${payload.plugin}`;
      if (refusedAsked.current.has(key)) return;
      refusedAsked.current.add(key);
      refusedQueue.current = refusedQueue.current.then(() => askRefusedRef.current(payload.serverId, payload.plugin));
    });
    const presence = listenTo<{ serverId: string; kind: string; player: string }>("player-presence", (payload) => {
      if (!desktopAlertsEnabled || !playerAlertsEnabled) return;
      const server = instancesRef.current.find((one) => one.id === payload.serverId)?.name ?? "";
      sendNotification({
        title: `Monolab · ${server}`,
        body: payload.kind === "Join" ? tr("{0} joined the server.", [payload.player]) : tr("{0} left the server.", [payload.player]),
      });
    });
    // F4: team notices meant for me (a to-do, a file I have open, new studio assets, proposals).
    const teamNotice = listenTo<TeamNotice>("team-notice", (payload) => {
      if (!wantsNotice(payload, myHandle.current, readSwitches())) return;
      const server = instancesRef.current.find((one) => one.id === payload.serverId)?.name ?? "";
      let text = "";
      if (payload.kind === "assigned") text = tr("{0} is yours now.", [payload.text]);
      else if (payload.kind === "assetAdded") text = tr("{0} was added to the studio of {1}.", [payload.text, server]);
      else if (payload.kind === "proposalNew") text = tr("A change to {0} waits for review on {1}.", [payload.text, server]);
      else if (payload.kind === "proposalDone") text = payload.text;
      else if (payload.kind === "savedOver") {
        // Only when I have that file open and didn't just save it myself.
        const path = payload.text.replace(/\\/g, "/").replace(/^\/+/, "");
        if (editorNow.current.path !== path || Date.now() - lastSaved.current < 5000) return;
        text = tr("Someone else saved {0}. Reload it to see their change.", [path.split("/").pop() ?? path]);
      }
      if (!text) return;
      setNotice(text);
      if (desktopAlertsEnabled) sendNotification({ title: server ? `Monolab · ${server}` : "Monolab", body: text });
    });
    const lag = listenTo<{ serverId: string; name: string; tps: number; findings: LagFinding[] }>(
      "server-lag",
      (payload) => {
        const why = payload.findings.map((one) => lagLine(one).title).join(" · ");
        const message =
          tr("{0} is lagging · {1} TPS", [payload.name, payload.tps.toFixed(1)]) +
          (why ? ` — ${why}` : ` — ${tr("See the lag diagnosis on the Monitor tab.")}`);
        setError(message);
        if (desktopAlertsEnabled)
          sendNotification({ title: `Monolab · ${tr("Lag")}`, body: message });
      },
    );
    return () => {
      void refused.then((remove) => remove());
      void teamNotice.then((remove) => remove());
      void presence.then((remove) => remove());
      void lag.then((remove) => remove());
      void log.then((remove) => remove());
      void status.then((remove) => remove());
      void progress.then((remove) => remove());
      void addonPulls.then((remove) => remove());
      void unpack.then((remove) => remove());
      void sshSend.then((remove) => remove());
      void alert.then((remove) => remove());
    };
  }, [desktopAlertsEnabled, playerAlertsEnabled, webReady]);
  useEffect(() => {
    if (!startingServer || startingServer.done) return;
    const current = instances.find((instance) => instance.id === startingServer.id);
    const settled = Date.now() - startingServer.at > 3_000;
    if (!current || ((current.status === "stopped" || current.status === "crashed") && settled)) {
      setStartingServer(null);
      morphNotice(tr("{0} stopped.", [startingServer.name]));
      return;
    }
    if (current.ready) {
      setStartingServer(null);
      morphNotice(tr("{0} started!", [startingServer.name]));
    }
  }, [instances, startingServer]);
  useEffect(() => {
    for (const instance of instances) {
      if (instance.id in serverIcons) continue;
      void commands.getServerIcon(instance.id)
        .then((icon) =>
          setServerIcons((current) => ({ ...current, [instance.id]: icon ?? "" })),
        )
        .catch(() => undefined);
    }
  }, [instances, serverIcons]);
  const javaPeriod = period(15_000, attention);
  useEffect(() => {
    // Only admins see the app's Java processes (friends on Monolink work on their servers only).
    if (javaPeriod === null || !webAdmin) return;
    void refreshJavaProcs();
    const timer = window.setInterval(() => void refreshJavaProcs(), javaPeriod);
    return () => window.clearInterval(timer);
  }, [javaPeriod, webAdmin]);
  useEffect(() => followSystem(() => themeRef.current), []);
  function setTheme(next: Theme) {
    themeRef.current = next;
    setThemeState(next);
    applyTheme(next);
  }
  function setCompact(next: boolean) {
    setCompactState(next);
    applyCompact(next);
  }
  const playitPeriod = period(4_000, attention);
  useEffect(() => {
    if (webReady !== true || page !== "instance") return;
    if (tool !== "overview" && tool !== "console" && tool !== "reach") return;
    void loadPlayit();
    if (playitPeriod === null) return;
    const timer = window.setInterval(() => void loadPlayit(), playitPeriod);
    return () => window.clearInterval(timer);
  }, [webReady, page, tool, playitPeriod]);
  const busyPeriod = period(1_500, attention);
  useEffect(() => {
    const busy = instances.some(
      (instance) =>
        instance.status === "stopping" || instance.status === "running" || instance.checking || !!instance.remoteHost || !!instance.panelHost,
    );
    if (!busy || busyPeriod === null) return;
    const timer = window.setInterval(() => void refreshInstances(), busyPeriod);
    return () => window.clearInterval(timer);
  }, [instances, busyPeriod]);
  const resourcePeriod = period(1_000, attention);
  const visibleRunning =
    modal !== "none"
      ? ""
      : page === "home"
        ? instances
            .filter((instance) => instance.status === "running")
            .map((instance) => instance.id)
            .join(",")
        : selected?.status === "running"
          ? selected.id
          : "";
  useEffect(() => {
    if (!visibleRunning) {
      setResources({});
      setPings({});
      return;
    }
    if (resourcePeriod === null) return;
    let tick = 0;
    const read = () => {
      tick += 1;
      const wanted = visibleRunning.split(",");
      const running = instancesRef.current.filter((instance) => instance.status === "running" && wanted.includes(instance.id));
      void refreshResources(running, tick % 4 === 1).catch(() => undefined);
    };
    read();
    const timer = window.setInterval(read, resourcePeriod);
    return () => window.clearInterval(timer);
  }, [visibleRunning, resourcePeriod]);
  async function call(work: () => Promise<unknown>, success?: string, pending?: string) {
    try {
      setError(null);
      if (pending) showPending(pending);
      await work();
      if (success) {
        if (pending) morphNotice(success);
        else setNotice(success);
      } else if (pending) dismissNotice();
      await refresh();
      return true;
    } catch (cause) {
      if (pending) dismissNotice();
      setError(String(cause));
      return false;
    }
  }
  function resetForm() {
    setForm({
      name: "",
      core: "",
      version: versions[0] ?? "1.21.4",
      coreBuild: "",
      maxMemoryMib: settings.defaultMemoryMib,
      eulaAccepted: false,
    });
    setCoreBuilds([]);
  }
  async function openCreate() {
    resetForm();
    setCreateStep("core");
    setCreatePage("core");
    setCreateVersionQuery("");
    setCreateVersionMore(false);
    setCreateSnapshots(false);
    setCreateWhere("local");
    setCreateFree(null);
    setModal("create");
    if (!onWeb) void commands.serversRootFreeBytes().then(setCreateFree).catch(() => setCreateFree(null));
    try {
      setSuggestedName(await commands.suggestServerName());
    } catch {
      setSuggestedName(tr("New server"));
    }
  }
  /** `pinned`: a version picked with the core (the PumpkinMC fork row), so there is no version step. */
  async function chooseCore(core: string, pinned?: string) {
    const versionless = !has(core, "versions");
    setForm({ ...form, core, version: versionless ? "latest" : pinned ?? "", coreBuild: "" });
    setCoreBuilds([]);
    if (versionless) return;
    if (pinned) {
      void loadCoreBuilds(core, pinned);
      return;
    }
    setVersionsBusy(true);
    try {
      // The fork has its own row in the core list, so Pumpkin's versions are the official releases only.
      const list = (await commands.listCoreVersions(core, createSnapshots)).filter((one) => one !== PUMPKIN_FORK);
      setVersions(list.length ? list : fallbackVersions);
    } catch (cause) {
      setError(String(cause));
      setVersions(fallbackVersions);
    } finally {
      setVersionsBusy(false);
    }
  }
  async function loadCoreBuilds(core: string, version: string) {
    if (!core || !version || isProxy(core)) {
      setCoreBuilds([]);
      return;
    }
    setBuildsBusy(true);
    try {
      const list = await commands.listCoreBuilds(core, version);
      setCoreBuilds(list);
      const first = list.find((one) => one.stable) ?? list[0];
      if (first) setForm((now) => ({ ...now, coreBuild: first.id }));
    } catch {
      setCoreBuilds([]);
    } finally {
      setBuildsBusy(false);
    }
  }
  async function refreshWebPanel() {
    try {
      const next = await commands.webPanelState();
      setWebPanel(next);
      setOpenDirect(next.direct);
    } catch {}
  }
  /** The stronger question before the panel is reachable from the internet (port forwarding). */
  function confirmInternet(port: number) {
    return confirmAction(
      tr("Open the web panel to the internet?"),
      (webPanel.https
        ? tr("Forward port {0} to this computer ({1}) in your router settings to allow external access. The app won't set this up for you. HTTPS encrypts the connection, but port-scanning bots can still find the panel, so use strong passwords.", [port, lanHost(webPanel.address)])
        : tr("Forward port {0} to this computer ({1}) in your router settings to allow external access. The app won't set this up for you. The connection isn't encrypted, so your password is sent over the internet in plain text and port-scanning bots can find the panel.", [port, lanHost(webPanel.address)])) +
        " " +
        tr("To reach your servers from elsewhere without this, use Monolink: it is encrypted and needs no open port."),
      tr("I understand, use it"),
      true,
    );
  }
  async function toggleWebPanel(on: boolean, port?: number) {
    if (on) {
      // Port forwarding gets the internet warning; the same Wi-Fi gets the network one.
      const ok = openDirect
        ? await confirmInternet(port ?? webPanel.port)
        : webPanel.https
          ? true
          : await confirmAction(
              tr("Others on the same Wi-Fi can see this"),
              tr("The web panel uses unencrypted HTTP. Anyone on the same network (Wi-Fi or router) could intercept traffic, including your login password. Only enable it on a trusted network, such as your home Wi-Fi."),
              tr("I understand, turn it on"),
            );
      if (!ok) return;
    }
    setWebBusy(on && openDirect);
    try {
      const next = await commands.setWebPanel(on, port ?? webPanel.port);
      setWebPanel(next);
      if (!on) {
        setNotice(tr("Web panel stopped."));
        return;
      }
      if (!openDirect) {
        setNotice(tr("Web panel started!"));
        return;
      }
      try {
        setWebPanel(await commands.setWebDirect(true));
        setNotice(tr("Web panel started! If port forwarding is set up on your router, it's also accessible from outside your network."));
      } catch (cause) {
        setError(String(cause));
        setNotice(tr("The web panel started, but public access failed."));
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function changeWebHttps(on: boolean) {
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebHttps(on));
      setNotice(on ? tr("HTTPS is on. Each browser warns about the certificate once.") : tr("HTTPS is off."));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function changeWebBind(bind: string) {
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebBind(bind));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  /** Where the panel listens and whether it speaks HTTPS; shown whether it is on or off. */
  function webOptions() {
    const known = webBinds.some((one) => one.address === webPanel.bind);
    return (
      <div className="web-options">
        {advanced && (
        <div className="setting-row">
          <div>
            <strong>{tr("Listen on")}</strong>
            <small>{tr("Which network can open the panel. This PC only works with a browser on this computer.")}</small>
          </div>
          <div className="setting-input theme-pick">
            <Dropdown
              value={webPanel.bind}
              disabled={webBusy} why={tr("Wait until it finishes.")}
              onChange={(next) => void changeWebBind(next)}
              options={[
                { value: "", label: tr("All networks") },
                { value: "127.0.0.1", label: tr("This PC only") },
                ...webBinds.map((one) => ({ value: one.address, label: `${one.label} · ${one.address}` })),
                ...(webPanel.bind && webPanel.bind !== "127.0.0.1" && !known
                  ? [{ value: webPanel.bind, label: tr("{0} (not connected)", [webPanel.bind]) }]
                  : []),
              ]}
            />
          </div>
        </div>
        )}
        <div className="setting-row">
          <div>
            <strong>{tr("HTTPS")}</strong>
            <small>
              {webPanel.https
                ? tr("Encrypted with a certificate this app made. Browsers warn about it once; check that the fingerprint matches.")
                : tr("Encrypts the connection with a certificate this app makes when you turn this on. Each browser warns about it once.")}
            </small>
            {webPanel.https && webPanel.fingerprint && (
              <code className="web-fingerprint" aria-label={tr("Certificate fingerprint (SHA-256)")}>{webPanel.fingerprint}</code>
            )}
          </div>
          <label className="switch">
            <input
              type="checkbox"
              aria-label={tr("HTTPS")}
              checked={webPanel.https}
              disabled={webBusy}
              onChange={(event) => void changeWebHttps(event.target.checked)}
            />
            <span />
          </label>
        </div>
      </div>
    );
  }
  async function toggleDirect(on: boolean) {
    if (on && !(await confirmInternet(webPanel.port))) return;
    setWebBusy(true);
    try {
      setWebPanel(await commands.setWebDirect(on));
      setNotice(on ? tr("Port-forwarding mode is on.") : tr("Port-forwarding mode is off."));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setWebBusy(false);
    }
  }
  async function refreshWebAccounts() {
    rolesChanged();
    try {
      setWebAccounts(await commands.listWebAccounts());
    } catch {}
  }
  async function saveWebAccount() {
    if (!accountDraft) return;
    try {
      await commands.saveWebAccount(accountDraft.name, accountDraft.password, accountDraft.role, accountDraft.servers);
      setAccountDraft(null);
      await refreshWebAccounts();
      await refreshWebPanel();
      setNotice(tr("Saved account {0}!", [accountDraft.name]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function deleteWebAccount(name: string) {
    const ok = await confirmAction(
      tr("Delete account {0}?", [name]),
      tr("This account will no longer be able to sign in. Anyone signed in with it will be signed out."),
      tr("Delete"),
      true,
    );
    if (!ok) return;
    try {
      await commands.deleteWebAccount(name);
      await refreshWebAccounts();
      await refreshWebPanel();
      setNotice(tr("Deleted account {0}.", [name]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function pickFolderToImport() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: tr("Choose the server folder"),
      });
      if (typeof picked !== "string") return;
      const copy = importWhere === "managed";
      if (copy) {
        setModal("none");
        setImporting(true);
        setArchive({ stage: "copying" });
      }
      try {
        const ok = await call(
          () => commands.importInstance(picked, copy),
          copy ? tr("Server copied to the app folder and imported.") : tr("Server imported."),
        );
        if (ok) setModal("none");
      } finally {
        if (copy) {
          setImporting(false);
          setArchive(null);
        }
      }
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function pickArchiveToImport() {
    try {
      const picked = await open({
        multiple: false,
        title: tr("Choose a server archive"),
        filters: [{ name: tr("Archive"), extensions: ["zip"] }],
      });
      if (typeof picked !== "string") return;
      const beside = SLASH_TAIL.test(picked)
        ? picked.replace(SLASH_TAIL, "")
        : "";
      let into: string | null = null;
      if (importWhere === "keep") {
        const chosen = await open({
          directory: true,
          multiple: false,
          title: tr("Choose where to extract the server"),
          defaultPath: beside || undefined,
        });
        if (typeof chosen !== "string") return;
        into = chosen;
      }
      setModal("none");
      setImporting(true);
      setArchive({ stage: "extracting" });
      await call(
        () => commands.importInstanceArchive(picked, into),
        tr("Imported the server from the archive."),
      );
    } catch (cause) {
      setError(String(cause));
    } finally {
      setImporting(false);
      setArchive(null);
    }
  }
  async function openServerFolder(instance: Instance) {
    if (onWeb || instance.remoteHost || instance.panelHost) {
      openManage(instance);
      void loadTool("files", instance);
      return;
    }
    try {
      await commands.openServerFolder(instance.id, null);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function createFromJar() {
    try {
      const picked = await open({
        multiple: false,
        title: tr("Choose a server core file"),
        filters: [{ name: tr("Server core"), extensions: ["jar"] }],
      });
      if (typeof picked !== "string") return;
      const name = suggestedName;
      setModal("none");
      const ok = await call(
        () => commands.createInstanceFromJar(picked),
        tr("Created {0}.", [name]),
      );
      if (ok) resetForm();
    } catch (cause) {
      setError(String(cause));
    }
  }
  const [autostart, setAutostart] = useState(false);
  useEffect(() => {
    if (onWeb || modal !== "settings") return;
    void commands.autostartEnabled().then(setAutostart).catch(() => {});
  }, [modal]);
  async function changeAutostart(on: boolean) {
    setAutostart(on);
    try {
      await commands.setAutostart(on);
    } catch (cause) {
      setAutostart(!on);
      setError(String(cause));
    }
  }
  async function updateSettings(patch: Partial<AppSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      setSettings(
        await commands.setAppSettings(next),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  useEffect(() => {
    if (onWeb || onMonolink) return;
    void commands.pendingCrash().then(async (report) => {
      if (!report) return;
      const detail = report.detail.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 8);
      const answer = await new Promise<string | null>((resolve) =>
        setAsk({
          title: report.kind === "ui" ? tr("A screen in Monolab broke last time") : tr("Monolab closed unexpectedly last time"),
          body: tr("Send this crash report to help fix it? It holds only what's below: no account, server names, addresses or files. Your user folder is masked."),
          lines: [report.message, `Monolab ${report.version} · ${report.os}`],
          code: detail.join("\n"),
          confirmLabel: tr("Send report"),
          cancelLabel: tr("Don't send"),
          resolve,
        }),
      );
      try {
        await commands.answerCrash(answer !== null);
        if (answer !== null) setNotice(tr("Thanks. The crash report was sent."));
      } catch (cause) {
        setError(trBack(String(cause)));
      }
    }).catch(() => {});
  }, []);
  const [discordAvailable, setDiscordAvailable] = useState(false);
  useEffect(() => {
    if (onWeb || onMonolink) return;
    void commands.discordPresenceAvailable().then(setDiscordAvailable).catch(() => {});
  }, []);
  const appStartedAt = useRef(Math.floor(Date.now() / 1000));
  const presenceKey = instances
    .filter((one) => !one.remoteHost && !one.panelHost && one.status === "running")
    .map((one) => `${one.core} ${one.version}`)
    .sort()
    .join("|");
  useEffect(() => {
    if (onWeb || onMonolink || !discordAvailable) return;
    if (!settings.discordPresence) {
      void commands.setDiscordPresence(null).catch(() => {});
      return;
    }
    const running = presenceKey ? presenceKey.split("|").map((one) => {
      const [core, ...rest] = one.split(" ");
      return { core, version: rest.join(" ") };
    }) : [];
    void commands.setDiscordPresence(discordPresence(running, appStartedAt.current)).catch(() => {});
  }, [settings.discordPresence, presenceKey, discordAvailable]);
  const [updateSnoozed, setUpdateSnoozed] = useState<string | null>(null);
  const [appReleases, setAppReleases] = useState<AppRelease[] | null>(null);
  const [pickedRelease, setPickedRelease] = useState("");
  useEffect(() => {
    if (onWeb || modal !== "settings" || appReleases) return;
    commands.appReleases().then(setAppReleases).catch(() => setAppReleases([]));
  }, [modal, appReleases]);
  async function installAppVersion(version: string) {
    const running = instances.filter(
      (instance) => !instance.remoteHost && !instance.panelHost && instance.status === "running",
    );
    const older = compareVersions(version, appVersion) < 0;
    const ok = await confirmAction(
      tr("Install version {0}?", [version]),
      [
        older ? tr("Older versions may not read settings or data saved by a newer version. Back up important servers first.") : "",
        running.length ? tr("{0} will be stopped before installing.", [running.map((instance) => instance.name).join(", ")]) : "",
        tr("The update notice keeps showing. Choose Later to hide it until the app restarts."),
      ].filter(Boolean).join(" "),
      tr("Install"),
    );
    if (!ok) return;
    setError(null);
    setUpdateState({ stage: "downloading", version, percent: 0 });
    const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) => {
      setUpdateState((current) => ({
        ...current,
        stage: "downloading",
        percent: payload.total ? Math.round((payload.received / payload.total) * 100) : 0,
      }));
    });
    try {
      await commands.installAppVersion(version);
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    } finally {
      stop();
    }
  }
  async function checkForUpdate(quiet = false) {
    setUpdateState({ stage: "checking" });
    try {
      if (settingsRef.current.updateChannel === "beta") {
        const version = await commands.checkBetaUpdate();
        if (!version) {
          setUpdateState({ stage: "none" });
          if (!quiet) setNotice(tr("You're on the latest version."));
          return;
        }
        setUpdateState({ stage: "found", version });
        return;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      const found = await check();
      if (!found) {
        setUpdateState({ stage: "none" });
        if (!quiet) setNotice(tr("You're on the latest version."));
        return;
      }
      setUpdateState({
        stage: "found",
        version: found.version,
      });
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      if (!quiet) setError(String(cause));
    }
  }
  async function installUpdate() {
    const running = instances.filter(
      (instance) => !instance.remoteHost && instance.status === "running",
    );
    if (running.length) {
      const ok = await confirmAction(
        tr("Updating now will stop the server"),
        tr("{0} is running. Before updating, the app sends a stop command and waits up to 25 s for the server to shut down. Players will be disconnected. Continue?", [running.map((instance) => instance.name).join(", ")]),
        tr("Update anyway"),
      );
      if (!ok) return;
    }
    try {
      setError(null);
      if (settingsRef.current.updateChannel === "beta") {
        setUpdateState((current) => ({ ...current, stage: "downloading", percent: 0 }));
        const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) => {
          setUpdateState((current) => ({
            ...current,
            stage: "downloading",
            percent: payload.total ? Math.round((payload.received / payload.total) * 100) : 0,
          }));
        });
        try {
          await commands.installBetaUpdate();
        } finally {
          stop();
        }
        return;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      const found = await check();
      if (!found) {
        setUpdateState({ stage: "none" });
        return;
      }
      let total = 0;
      let done = 0;
      setUpdateState((current) => ({ ...current, stage: "downloading", percent: 0 }));
      await found.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength;
          setUpdateState((current) => ({
            ...current,
            stage: "downloading",
            percent: total ? Math.round((done / total) * 100) : 0,
          }));
        } else if (event.event === "Finished") {
          setUpdateState((current) => ({ ...current, stage: "ready" }));
        }
      });
      if (running.length) setUpdateState((current) => ({ ...current, stage: "stopping" }));
      await commands.stopServersForUpdate();
      setUpdateState((current) => ({ ...current, stage: "ready" }));
      await found.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    }
  }
  async function restartInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Restart {0}?", [instance.name]),
        tr("Saves the world, then restarts the server. Players are briefly disconnected."),
        tr("Restart"),
      ))
    )
      return;
    await call(
      () => commands.restartInstance(instance.id),
      tr("Restarting {0}.", [instance.name]),
    );
  }
  async function forceStop(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Force quit {0}?", [instance.name]),
        tr("Stops the process immediately without saving. Recent progress may be lost. Only use this if a normal stop fails."),
        tr("End task"),
        true,
      ))
    )
      return;
    await call(
      () => commands.forceStopInstance(instance.id),
      tr("Terminated {0}.", [instance.name]),
    );
  }
  async function purgeTrash(entry: TrashEntry) {
    if (
      !(await confirmAction(
        tr("Permanently delete {0}?", [entry.name]),
        tr("The server folder and its worlds are permanently deleted. This cannot be undone."),
        tr("Delete permanently"),
        true,
      ))
    )
      return;
    try {
      setTrashEntries(
        await commands.purgeTrashInstance(entry.id),
      );
      setNotice(tr("Deleted {0}.", [entry.name]));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function emptyTrash() {
    if (
      !(await confirmAction(
        tr("Delete all {0, plural, one {# item} other {# items}} in the trash?", [trashEntries.length]),
        tr("The server folder and worlds are permanently deleted. This cannot be undone."),
        tr("Delete all"),
        true,
      ))
    )
      return;
    try {
      const count = await commands.emptyTrash();
      setTrashEntries([]);
      setNotice(tr("Deleted {0, plural, one {# item} other {# items}}.", [count]));
    } catch (cause) {
      setError(String(cause));
      void refresh();
    }
  }
  async function refreshJavaProcs() {
    try {
      setJavaProcs(await commands.listJavaProcesses());
    } catch {
      setJavaProcs([]);
    }
  }
  async function killJavaProc(proc: JavaProcess) {
    if (
      !(await confirmAction(
        tr("Terminate {0}?", [proc.label]),
        tr("Stops the process immediately without saving. The app didn't start this server, so it can't send a stop command."),
        tr("Terminate"),
        true,
      ))
    )
      return;
    try {
      await commands.killJavaProcess(proc.pid);
      setNotice(tr("Terminated {0}.", [proc.label]));
      await refreshJavaProcs();
      void refreshInstances();
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function pickServersRoot() {
    try {
      const picked = await open({ directory: true, title: tr("Choose a folder for servers") });
      if (typeof picked !== "string") return;
      const next = await commands.setServersRoot(picked);
      setServersRoot(next);
      setNotice(tr("New servers will be stored here."));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function resetServersRoot() {
    try {
      setServersRoot(await commands.resetServersRoot());
      setNotice(tr("Storage location reset to default."));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function removeJava(runtime: JavaRuntime) {
    if (
      !(await confirmAction(
        tr("Remove Java {0}?", [runtime.major]),
        tr("Only removes files downloaded by Monolab. Servers using this Java switch back to automatic selection. You can download it again from the server screen."),
        tr("Remove"),
        true,
      ))
    )
      return;
    try {
      setError(null);
      setNotice(
        await commands.removeJavaRuntime(runtime.path),
      );
      await refreshJavaList();
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function refreshJavaList() {
    try {
      setJavaList(await commands.listJavaRuntimes());
    } catch {
      setJavaList([]);
    }
  }
  async function pickMrpackFile() {
    try {
      let picked: string | null = null;
      if (onWeb) {
        const [file] = await pickFiles(".mrpack,.zip");
        if (!file) return;
        picked = await commands.stashUpload(file.name, file.data);
      } else {
        const chosen = await open({
          multiple: false,
          title: tr("Choose a modpack file"),
          filters: [
            { name: tr("Modpack"), extensions: ["mrpack", "zip"] },
          ],
        });
        picked = typeof chosen === "string" ? chosen : null;
      }
      if (typeof picked !== "string") return;
      setMrpackPath(picked);
      await previewPack(picked);
    } catch (cause) {
      setError(String(cause));
    }
  }
  function enrichAddons(instance: Instance) {
    return commands.enrichAddons(instance.id)
      .then((cards) =>
        setAddonCards(
          Object.fromEntries(
            cards.map((card) => [
              card.fileName,
              {
                title: card.title,
                iconUrl: card.iconUrl,
                compatibility: card.compatibility,
                warn: card.warn,
                projectId: card.projectId,
              },
            ]),
          ),
        ),
      )
      .catch(() => undefined);
  }
  function loadMarketFiles(instance: { id: string; core: string; version: string }, checkUpdates = false) {
    if (!usesMarket(instance) || onWeb) {
      marketCheckFor.current = "";
      setMarketUpdates([]);
      return setMarketFiles([]);
    }
    void commands.marketInstalled(instance.id).then(setMarketFiles).catch(() => setMarketFiles([]));
    if (checkUpdates) {
      marketCheckFor.current = instance.id;
      setMarketUpdates([]);
      void commands
        .marketUpdates(instance.id)
        .then((found) => {
          if (marketCheckFor.current === instance.id) setMarketUpdates(found);
        })
        .catch(() => undefined);
    }
  }
  /** Installs the market's newest version; a renamed plugin's old file goes to the trash. */
  async function updateMarketPlugins(list: MarketUpdate[]) {
    if (!selected || !list.length) return;
    const instance = selected;
    setMarketUpdating(true);
    try {
      for (const one of list) {
        markInstalling(one.projectId, true);
        const old = addons.find((addon) => addon.fileName === one.fileName || addon.fileName.startsWith(`${one.fileName}.`));
        await call(
          async () => {
            const name = await commands.installMarketPlugin(instance.id, one.projectId);
            if (old && old.fileName !== name) await commands.deleteAddon(instance.id, old.fileName, old.kind);
          },
          tr("Updated {0} to {1}.", [one.title, one.latest]) + (instance.status !== "stopped" ? " " + tr("Applies on the next start.") : ""),
        );
        markInstalling(one.projectId, false);
      }
    } finally {
      setMarketUpdating(false);
      await refreshAddons(instance);
      loadMarketFiles(instance, true);
    }
  }
  async function refreshAddons(instance = selected) {
    if (!instance) return;
    setAddons(await commands.scanAddons(instance.id));
    loadMarketFiles(instance);
    await enrichAddons(instance);
    void loadWaiting(instance);
  }
  async function switchLanguage(lang: string) {
    if (lang === language()) return;
    const table = await wordsFor(lang);
    const say = (key: string) => format(table[key] ?? key, { 0: languageLabels[lang] ?? lang });
    const words = { title: say("Switch to {0}?"), body: say("The app will reload."), ok: say("Change"), no: say("Cancel") };
    setAsk({
      title: words.title,
      body: words.body,
      confirmLabel: words.ok,
      cancelLabel: words.no,
      resolve: (value) => {
        if (value === null) return;
        setLanguage(lang);
        window.setTimeout(() => window.location.reload(), 200);
      },
    });
  }
  async function loadTool(next: Tool, instance = selected, keepBrowse = false) {
    if (!instance) return;
    // The agent moved to the main menu; old links to the server's agent tab open the overview.
    if (!toolAllowed(instance.core, next) || next === "claude") next = "overview";
    // Which tabs get used (R5): only the tab's name, and only while anonymous usage counts are on.
    if (!onWeb) void commands.countTab(next).catch(() => {});
    // Server settings: the old Settings tab is part of it now; its shell opens from the console, backups from App settings.
    if (next === "config" && (configTab === "shell" || configTab === "backups")) next = configTab === "shell" ? "shell" : "properties";
    if (page === "instance" && tool === "files" && (next !== "files" || instance.id !== selected?.id) && !(await leaveEditor())) return false;
    if (!keepBrowse) {
      setBrowseOpen(false);
      setProjectView(null);
      setLogView("read");
      setFileQuery("");
      setPickedFiles(new Set());
      setOpenCrash(null);
      setPlayerTab("all");
      setAddonQuery("");
      setAddonView("list");
      setAddonFilter("all");
      setPickedAddons([]);
      setShotView(null);
      setVersionOpen(false);
    }
    // History always opens on its automatic saves; Git is one click away.
    if (next === "rewind") setHistoryViewState("auto");
    setTool(next);
    setToolLoading(true);
    try {
      if (next === "studio") void commands.addonStatus(instance.id).then(setAddon).catch(() => {});
      if (next === "monitor") void commands.addonStatus(instance.id).then(setAddon).catch(() => {});
      if (next === "addons") {
        setAddonTab(addonKind(instance.core) ?? "plugin");
        setAddons(await commands.scanAddons(instance.id));
        loadMarketFiles(instance, true);
        setAddonUpdates(null);
        setAddonQuery("");
        setAddonFilter("all");
        setPickedAddons([]);
        void checkAddonUpdates(true);
        void loadWaiting(instance);
        void commands.inspectAddons(instance.id)
          .then(setAddonReport)
          .catch(() => setAddonReport(null));
        void enrichAddons(instance);
      }

      if (next === "files") {
        const page = await commands.browseServerFiles(instance.id, "", null, null);
        setBrowseEntries(page.entries);
        setBrowsePath("");
        setTreeKids((now) => ({ ...now, "": page.entries }));
        setTreeTotal((now) => ({ ...now, "": page.total }));
        if (filesOwner.current === instance.id) {
          stashActive();
        } else {
          setOpenTabs([]);
          tabBuffers.current.clear();
          dropNbt();
        }
        filesOwner.current = instance.id;
        editorNow.current = { path: null, content: "", saved: "" };
        setActiveFile(null);
        setFileContent("");
        setFileSaved("");
      }
      if (next === "addons") {
        setAddon(
          await commands.addonStatus(instance.id),
        );
        return;
      }
      if (next === "backups") {
        setBackupOpen(null);
        return;
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setToolLoading(false);
    }
  }
  const [serverTabs, setServerTabs] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("monolab-tabs") ?? "[]");
      return Array.isArray(saved) ? saved.filter((one): one is string => typeof one === "string") : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (page === "instance" && selectedId)
      setServerTabs((old) => (old.includes(selectedId) ? old : [...old, selectedId]));
  }, [page, selectedId]);
  useEffect(() => {
    try {
      localStorage.setItem("monolab-tabs", JSON.stringify(serverTabs));
    } catch {
      /* private window */
    }
  }, [serverTabs]);
  // When a remote server comes back, load the page that was waiting for it.
  const selectedUnreachable = !!selected?.unreachable;
  const wasUnreachable = useRef(selectedUnreachable);
  useEffect(() => {
    if (wasUnreachable.current && !selectedUnreachable && page === "instance" && ["properties", "rewind", "git"].includes(tool)) void loadTool(tool);
    wasUnreachable.current = selectedUnreachable;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUnreachable]);
  /** A remote server's page while its machine can't be reached. */
  function unreachableState() {
    if (!selected?.unreachable || !selected.remoteHost) return null;
    const host = selected.remoteHost;
    return (
      <div className="tool-content">
        <EmptyState
          icon="power-off"
          title={tr("Can't reach this server")}
          hint={tr("Monolab can't connect to the machine this server runs on. Check that it's on and online, then try again.")}
          action={<Button icon="refresh" onClick={() => void retrySsh(host)}>{tr("Retry connection")}</Button>}
        />
      </div>
    );
  }
  async function retrySsh(host: string) {
    await commands.retrySshHost(host).catch(() => {});
    setNotice(tr("Trying to connect again…"));
    window.setTimeout(() => void refresh(), 4000);
  }
  function goHome() {
    if (editorDirtyHere()) {
      void leaveEditor().then((ok) => ok && goHome());
      return;
    }
    setModal("none");
    setTaskDraft(null);
    setSessionOpen(null);
    setPage("home");
    setSelectedId(null);
    setHomeView("servers");
  }
  function goClient() {
    goHome();
    setHomeView("client");
  }
  // Servers by when they last ran (or were made), newest first: the home rail and Monolink sharing list them.
  const recentServers = useMemo(
    () => [...instances].sort((a, b) => (b.lastRunAt || b.createdAt) - (a.lastRunAt || a.createdAt)),
    [instances],
  );
  // How this window reaches the host: direct or through an iroh relay.
  const [monolinkRoute, setMonolinkRoute] = useState("");
  useEffect(() => {
    if (!onMonolink) return;
    let gone = false;
    const look = () =>
      void import("@tauri-apps/api/core")
        .then(({ invoke }) =>
          invoke<string>("monolink_team_route", { team: monolinkTeam, host: monolinkPeer }),
        )
        .then((route) => !gone && setMonolinkRoute(route))
        .catch(() => {});
    look();
    const timer = window.setInterval(look, 4000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);
  /** A team view lies over the Monolab window: leaving it closes the view, and Monolab is underneath. */
  function leaveMonolink() {
    void import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke("monolink_close", { peer: monolinkPeer, team: monolinkTeam }).catch((cause) => setError(String(cause))),
    );
  }
  // Window panes: any screen dragged to a side opens there, in its own copy of the app.
  const split = useSplit(openViewInMain);
  function openViewInMain(view: PaneView) {
    if (view.kind === "agent") {
      if (selected && page === "instance") toggleAgentBeside(true);
      else goAgent();
      return;
    }
    const one = instances.find((item) => item.id === view.id);
    if (one) openManage(one, view.tool as Tool | undefined);
  }
  function paneTitle(view: PaneView) {
    if (view.kind === "agent") return tr("Agent");
    const one = instances.find((item) => item.id === view.id);
    const toolLabel = view.tool === "console" ? tr("Console") : view.tool ? [...instanceNav, ...panelNav].find((item) => item.id === view.tool)?.label : undefined;
    return [one?.name ?? tr("Server"), toolLabel].filter(Boolean).join(" · ");
  }
  /** A pane drawn right here instead of a second copy of the app; null leaves it to the copy (whole server screens). */
  /** The tools a server's rail lists, in order; `line` names the section a divider starts before the tool. */
  function railSlots(server: Instance, all = false) {
    let lastGroup = "";
    const out: { slot: (typeof instanceNav)[number]; label: string; group?: string; line?: string; locked: boolean }[] = [];
    for (const item of server.panelHost ? panelNav : instanceNav) {
      if (!toolAllowed(server.core, item.id)) continue;
      // Basic mode (R2) keeps the everyday tabs; the one open stays so a link into another tab still shows where you are.
      if (!all && !advanced && !server.panelHost && !BASIC_TOOLS.has(item.id) && item.id !== tool) continue;
      // What a monolab-node answers today (doc: docs/monolab-node.md, "Requests").
      if (onNode && !["overview", "files", "addons", "backups"].includes(item.id)) continue;
      if (item.id === "rewind" && server.remoteHost && onWeb) continue;
      if (item.id === "databases" && onWeb && !server.panelHost) continue;
      if (item.id === "shell" && onWeb) continue;
      // This PC's own settings for its servers; the web panel has no settings screen.
      if (item.id === "config" && onWeb) continue;
      // F6: the team's Storage lives on the host; its window shows it in the team screen.
      if (item.id === "storage" && !(onMonolink && monolinkTeam)) continue;
      if (item.id === "software" && (panelHostViews.find((one) => one.id === server.panelHost)?.kind ?? "hydrodactyl") !== "hydrodactyl") continue;
      const live = server.status === "running" || server.status === "stopping";
      const slot =
        item.id === "overview" && live
          ? { id: "console" as Tool, label: tr("Console"), icon: server.panelHost ? "terminal" : "console" }
          : item;
      const group = server.panelHost ? ("section" in item ? (item.section as string | undefined) : undefined) : RAIL_GROUP[slot.id];
      const section = group && group !== lastGroup ? (group === "server" ? tr("Server") : group === "manage" ? tr("Manage") : group === "status" ? tr("Status") : group === "more" ? tr("More tools") : group) : undefined;
      const first = !lastGroup;
      if (group) lastGroup = group;
      const locked = (!!server.remoteHost || !!server.panelHost) && !REMOTE_TOOLS.includes(slot.id);
      const label = slot.id === "addons" ? (addonKind(server.core) === "mod" ? tr("Mods") : tr("Plugins")) : slot.label;
      out.push({ slot, label, group, line: section && !first && group !== "app" ? section : undefined, locked });
    }
    return out;
  }
  function nativePane(view: PaneView, go: (view: PaneView) => void): React.ReactNode | null {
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
    if (!one) return null;
    const live = one.status === "running" || one.status === "stopping";
    const tool: Tool = (view.tool as Tool | undefined) ?? (live && !one.panelHost ? "console" : "overview");
    return (
      <div className="pane-server">
        <nav className="pane-rail" aria-label={tr("Tools")}>
          {railSlots(one).map(({ slot, label, group, line, locked }) => (
            <Fragment key={slot.id}>
              {line && <span className="pane-rail-line" role="separator" aria-label={line} />}
              <button
                type="button"
                className={`${tool === slot.id ? "on" : ""} ${group === "app" ? "bottom" : ""}`}
                disabled={locked}
                aria-label={label}
                aria-current={tool === slot.id ? "page" : undefined}
                data-tip={label}
                data-tip-side="right"
                onClick={() => go({ kind: "server", id: one.id, tool: slot.id })}
              >
                <Icon name={slot.icon} />
              </button>
            </Fragment>
          ))}
        </nav>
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
  /** A tool of any server drawn in a pane, or null when it only works in the main view. */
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
              openAddons={() => {
                openManage(one, "monitor");
                setAddonSettingsOpen(true);
              }}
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
        if (one.remoteHost) return null;
        return (
          <div className="tool-content git-tool history-tool">
            <RewindPage serverId={one.id} onError={setError} onNotice={setNotice} confirm={confirmAction} />
          </div>
        );
      case "config":
        return <ConfigPane server={one} />;
      case "worlds":
        return <WorldsPage key={one.id} server={one} onInstallAddon={() => installAddon(one)} />;
      case "players":
        return <PlayersPane key={one.id} server={one} />;
      case "overview":
        return <OverviewPage key={one.id} server={one} panelName={one.panelHost ? panelHosts[one.panelHost] : undefined} onVersion={() => openManage(one, "overview")} />;
      case "reach":
        return <NetworkPage key={one.id} server={one} playit={playit} playitCard={playitCard(one)} sshHosts={sshHostViews} />;
      case "monitor":
        return <MonitorPage key={one.id} server={one} />;
      case "properties":
        return (
          <PropertiesPane
            key={one.id}
            server={one}
            icon={serverIcons[one.id]}
            onIcon={(icon) => setServerIcons((current) => ({ ...current, [one.id]: icon }))}
            onRetry={(host) => void retrySsh(host)}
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
  function goAgent() {
    goHome();
    setHomeView("agent");
  }
  // Server tabs can be put in another order: press, hold and move. The cursor changes only while moving.
  const tabGrab = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const tabDragged = useRef(false);
  const [draggingTab, setDraggingTab] = useState<string | null>(null);
  function grabTab(event: React.PointerEvent<HTMLDivElement>, id: string) {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".wb-tab-close")) return;
    tabGrab.current = { id, x: event.clientX, y: event.clientY, moved: false };
    const move = (moved: PointerEvent) => {
      const grab = tabGrab.current;
      if (!grab) return;
      if (Math.abs(moved.clientY - grab.y) > 40) {
        // Pulled down out of the tab bar: the server becomes a pane wherever it's dropped.
        const id = grab.id;
        const one = instances.find((item) => item.id === id);
        drop();
        tabDragged.current = true;
        window.setTimeout(() => {
          tabDragged.current = false;
        }, 0);
        if (!one) return;
        split.startDrag({ kind: "server", id, ...(id === selectedId ? { tool } : {}) }, one.name, moved.clientX, moved.clientY, (result) => {
          if (result === "pane") closeServerTab(id);
        });
        return;
      }
      if (!grab.moved) {
        if (Math.abs(moved.clientX - grab.x) < 6) return;
        grab.moved = true;
        setDraggingTab(grab.id);
        document.body.classList.add("dragging-tab");
        window.getSelection()?.removeAllRanges();
      }
      const over = (document.elementFromPoint(moved.clientX, moved.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
      if (!over || over === grab.id) return;
      setServerTabs((list) => {
        const from = list.indexOf(grab.id);
        const to = list.indexOf(over);
        if (from < 0 || to < 0 || from === to) return list;
        const next = [...list];
        next.splice(from, 1);
        next.splice(to, 0, grab.id);
        return next;
      });
    };
    const drop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      const grab = tabGrab.current;
      tabGrab.current = null;
      if (!grab?.moved) return;
      setDraggingTab(null);
      document.body.classList.remove("dragging-tab");
      // The click that ends a drag doesn't open the tab.
      tabDragged.current = true;
      window.setTimeout(() => {
        tabDragged.current = false;
      }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
  }
  function closeServerTab(id: string) {
    if (id === selectedId && editorDirtyHere()) {
      void leaveEditor().then((ok) => ok && closeServerTab(id));
      return;
    }
    const rest = serverTabs.filter((one) => one !== id);
    setServerTabs(rest);
    if (selectedId !== id) return;
    const next = rest
      .map((one) => instances.find((item) => item.id === one))
      .filter((one): one is Instance => !!one)
      .at(-1);
    if (next) openManage(next);
    else goHome();
  }
  function openManage(instance: Instance, tool?: Tool) {
    if (instance.id !== selected?.id && editorDirtyHere()) {
      void leaveEditor().then((ok) => ok && openManage(instance, tool));
      return;
    }
    setModal("none");
    setTaskDraft(null);
    setSelectedId(instance.id);
    void refreshJavaList();
    void loadConsoleLogs(instance);
    setUpgradeVersion(instance.version);
    setPage("instance");
    const remembered = tool ? undefined : lastPlace.current.get(instance.id);
    if (remembered) {
      void loadTool(remembered.tool, instance).then((ok) => { if (ok !== false) void restoreInside(remembered); });
      return;
    }
    void loadTool(tool ?? (instance.status === "running" || instance.status === "stopping" ? "console" : "overview"), instance);
  }
  async function loadConsoleLogs(instance: Instance) {
    try {
      const stored = await commands.getConsoleLogs(instance.id);
      logStore.replace(instance.id, stored);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function create() {
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    const name = suggestedName;
    setCreating(true);
    setCreateOperationId(operationId);
    setDownload({ stage: "resolving", core: form.core, version: form.version });
    setModal("none");
    const ok = await call(
      () =>
        commands.createInstance({
            ...form,
            minMemoryMib: form.maxMemoryMib,
            name: "",
            eulaAccepted: true,
            operationId,
          }),
      tr("Created {0}.", [name]),
    );
    setCreating(false);
    setCreateOperationId(null);
    setDownload(null);
    if (!ok) return;
    if (!(await moveToChosenHost(before, name))) return;
    celebrateCreatedServer(before);
    resetForm();
  }
  async function moveToChosenHost(before: Set<string>, name: string) {
    const host = createWhere;
    if (host === "local") return true;
    await refresh();
    const made = instancesRef.current.find((instance) => !before.has(instance.id));
    if (!made) return true;
    const moved = await call(() => commands.moveInstanceToHost(made.id, host), tr("Moved {0} to the SSH server.", [name]));
    await refresh();
    return !!moved;
  }
  async function createFromModpack(hit: CatalogHit) {
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    setCreating(true);
    setPackCreating(hit.title);
    setCreateOperationId(operationId);
    setDownload({ stage: "pack", core: "", version: "" });
    setModal("none");
    const ok = await call(
      () =>
        commands.createFromModpack({ projectId: hit.projectId, path: null, operationId, maxMemoryMib: form.maxMemoryMib }),
      tr("Created server {0}!", [hit.title]),
    );
    setCreating(false);
    setPackCreating(null);
    setCreateOperationId(null);
    setDownload(null);
    if (ok && (await moveToChosenHost(before, hit.title))) {
      celebrateCreatedServer(before);
      resetForm();
    }
  }
  function celebrateCreatedServer(before: Set<string>) {
    const created = instancesRef.current.find((instance) => !before.has(instance.id));
    if (!created) return;
    const ordered = [
      ...instancesRef.current.filter((instance) => instance.id !== created.id),
      created,
    ];
    instancesRef.current = ordered;
    setInstances(ordered);
    void commands.reorderInstances(ordered.map((instance) => instance.id));
    setPage("home");
    setArrivingServerId(created.id);
  }
  useEffect(() => {
    if (!arrivingServerId) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector(`[data-server-id="${CSS.escape(arrivingServerId)}"]`)?.scrollIntoView({ block: "nearest" });
      setArrivingServerId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [arrivingServerId]);
  async function createFromModpackFile() {
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    try {
      let path: string | null = null;
      if (onWeb) {
        const [file] = await pickFiles(".mrpack");
        if (!file) return;
        path = await commands.stashUpload(file.name, file.data);
      } else {
        const picked = await open({
          multiple: false,
          title: tr("Choose a modpack file"),
          filters: [{ name: tr("Modrinth modpack"), extensions: ["mrpack"] }],
        });
        path = typeof picked === "string" ? picked : null;
      }
      if (!path) return;
      const operationId = crypto.randomUUID();
      setCreating(true);
      setPackCreating(tr("Selected modpack"));
      setCreateOperationId(operationId);
      setDownload({ stage: "pack", core: "", version: "" });
      setModal("none");
      const ok = await call(
        () => commands.createFromModpack({ projectId: "", path, operationId, maxMemoryMib: form.maxMemoryMib }),
        tr("Modpack server created!"),
      );
      setCreating(false);
      setPackCreating(null);
      setCreateOperationId(null);
      setDownload(null);
      if (ok && (await moveToChosenHost(before, tr("Selected modpack")))) {
        celebrateCreatedServer(before);
        resetForm();
      }
    } catch (cause) {
      setCreating(false);
      setPackCreating(null);
      setCreateOperationId(null);
      setDownload(null);
      setError(String(cause));
    }
  }
  // A remote start whose console stays empty: close the console instead of leaving a blank screen.
  const [consoleWatch, setConsoleWatch] = useState<{ id: string; until: number } | null>(null);
  useEffect(() => {
    if (!consoleWatch) return;
    if (tool !== "console" || selected?.id !== consoleWatch.id) {
      setConsoleWatch(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setConsoleWatch(null);
      const now = instancesRef.current.find((one) => one.id === consoleWatch.id);
      if (logStore.get(consoleWatch.id).length > 0 || now?.status === "running") return;
      setStartingServer(null);
      void loadTool("overview");
      setNotice(tr("The console didn't come up in time, so it was closed. Check the server's status."));
    }, Math.max(0, consoleWatch.until - Date.now()));
    return () => window.clearTimeout(timer);
    // loadTool is a fresh function every render; the timer only needs the watch, the tool and the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consoleWatch, tool, selected?.id]);
  async function cancelCreate() {
    if (!createOperationId) return;
    await commands.cancelCreateDownload(createOperationId);
    setNotice(tr("Download cancellation requested."));
  }
  async function toggle(instance: Instance, skipCheck = false) {
    if (instance.checking) {
      setNotice(tr("Still checking whether {0} is running — try again in a moment.", [instance.name]));
      return;
    }
    if (instance.missing && instance.status !== "running") {
      setError(tr("The folder of {0} is missing. Put it back, or remove the server from the list.", [instance.name]));
      return;
    }
    const starting = instance.status !== "running";
    let jumped = false;
    if (starting && !skipCheck) {
      const found = await commands.precheckInstance(instance.id).catch(() => [] as Finding[]);
      if (found.length) {
        setFindings(found);
        setModal("precheck");
        return;
      }
    }
    if (starting) {
      setStartingServer({ id: instance.id, name: instance.name, at: Date.now() });
      logStore.clear(instance.id);
      // Show the console right away (an SSH start can take a while before it answers), unless this server is
      // already open on another page: then the start doesn't pull the user away from what they were doing.
      const elsewhere = page === "instance" && selected?.id === instance.id && tool !== "console" && tool !== "overview";
      if (!elsewhere) {
        jumped = true;
        void loadTool("console", instance);
        if (instance.remoteHost) setConsoleWatch({ id: instance.id, until: Date.now() + CONSOLE_WAIT_MS });
      }
    }
    if (!starting) stoppingRef.current.set(instance.id, instance.name);
    showPending(
      starting
        ? tr("Starting {0}…", [instance.name])
        : tr("Stopping {0}.", [instance.name]),
    );
    const ok = await call(() =>
      instance.status === "running"
        ? commands.stopInstance(instance.id)
        : commands.startInstance(instance.id),
    );
    if (!ok) {
      setStartingServer(null);
      stoppingRef.current.delete(instance.id);
      dismissNotice();
      if (starting) {
        setConsoleWatch(null);
        if (jumped) void loadTool("overview", instance);
      }
    }
  }
  async function renameInstance(instance: Instance) {
    const name = (
      await askText(tr("Rename server"), tr("New name"), instance.name, tr("Rename"))
    )?.trim();
    if (!name || name === instance.name) return;
    await call(
      () => commands.renameInstance({ id: instance.id, name }),
      tr("Renamed the server to {0}.", [name]),
    );
  }
  async function duplicateInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Duplicate {0}?", [instance.name]),
        tr("Copies the entire server folder except backups. Assigns the copy an unused port and saves it in the configuration."),
        tr("Duplicate"),
      ))
    )
      return;
    await call(
      () => commands.duplicateInstance(instance.id).then((copy) => setArrivingServerId(copy.id)),
      tr("Duplicate created!"),
      tr("Duplicating…"),
    );
  }
  async function trashInstance(instance: Instance) {
    if (instance.linked || instance.remoteHost) {
      if (!(await confirmAction(
        tr("Remove {0} from the list?", [instance.name]),
        tr("Only the entry is removed. The server folder and files stay where they are: {0}", [instance.path]),
        tr("Remove from list"),
      ))) return;
      const ok = await call(
        () => commands.trashInstance(instance.id),
        tr("Removed {0} from the list. The folder is untouched.", [instance.name]),
      );
      if (ok && selected?.id === instance.id) {
        setSelectedId(null);
        setPage("home");
      }
      return;
    }
    if (!(await confirmAction(
      tr("Move {0} to the trash?", [instance.name]),
      tr("Moves the server folder and settings to the trash. Restore them later in Settings, Trash."),
      tr("Move to trash"),
    ))) return;
    const ok = await call(
      () => commands.trashInstance(instance.id),
      tr("Server moved to the app's trash."),
    );
    if (ok && selected?.id === instance.id) {
      setSelectedId(null);
      setPage("home");
    }
  }
  async function restoreTrashInstance(entry: TrashEntry) {
    if (
      !(await confirmAction(
        tr("Restore {0}?", [entry.name]),
        tr("Restores the folder and registers the server again with its previous memory, JVM flags and backup schedule."),
        tr("Restore"),
      ))
    )
      return;
    let restored: Instance | null = null;
    const ok = await call(
      async () => {
        restored = await commands.restoreTrashInstance(entry.id);
      },
      tr("Restored {0}.", [entry.name]),
    );
    if (!ok || !restored) return;
    const view = restored as Instance;
    setPage("home");
    setArrivingServerId(view.id);
  }
  function grabInstance(event: React.PointerEvent, id: string) {
    if (event.button !== 0 || filter) return;
    if ((event.target as HTMLElement).closest("button:not(.list-main), a, input, label")) return;
    const row = event.currentTarget as HTMLElement;
    const rect = row.getBoundingClientRect();
    grabRef.current = {
      id,
      y: event.clientY,
      moved: false,
      offsetY: event.clientY - rect.top,
      offsetX: event.clientX - rect.left,
      left: rect.left,
      width: rect.width,
      html: row.innerHTML,
      className: row.className,
    };
  }
  function dragInstance(event: PointerEvent) {
    const grab = grabRef.current;
    if (!grab) return;
    if (!grab.moved) {
      if (Math.abs(event.clientY - grab.y) < 5 && Math.abs(event.clientX - (grab.left + grab.offsetX)) < 5) return;
      grab.moved = true;
      window.getSelection()?.removeAllRanges();
      document.body.classList.add("dragging-card");
      setDraggedInstanceId(grab.id);
    }
    setDragY(event.clientY);
    setDragX(event.clientX);
    const row = (
      document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
    )?.closest<HTMLElement>("[data-server-id]");
    const overId = row?.dataset.serverId;
    if (!overId || overId === grab.id) return;
    setInstances((current) => {
      const from = current.findIndex((one) => one.id === grab.id);
      const to = current.findIndex((one) => one.id === overId);
      if (from < 0 || to < 0 || from === to) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }
  function dropInstance() {
    const grab = grabRef.current;
    grabRef.current = null;
    if (!grab?.moved) return;
    document.body.classList.remove("dragging-card");
    setDraggedInstanceId(null);
    setDragY(null);
    setDragX(null);
    draggedJustNow.current = true;
    window.setTimeout(() => {
      draggedJustNow.current = false;
    }, 0);
    void saveInstanceOrder();
  }
  async function saveInstanceOrder() {
    try {
      await commands.reorderInstances(instancesRef.current.map((one) => one.id));
    } catch (cause) {
      setError(String(cause));
      void refresh();
    }
  }
  async function sendConsoleCommand(value = command) {
    if (!selected || !value.trim()) return;
    const typed = value.trim();
    const sent = typed.replace(/^\//, "");
    setHeldHints(null);
    setHintAt(0);
    const ok = await call(async () => {
      if (useRcon) {
        const output = await commands.sendRconCommand(selected.id, sent);
        logStore.append([
          { serverId: selected.id, line: sent, stream: "input", noise: false, ansi: "" },
          ...(output.trim()
            ? output
                .split("\n")
                .map((line) => ({
                  serverId: selected.id,
                  noise: false,
                  ansi: "",
                  line,
                  stream: "stdout",
                }))
            : []),
        ]);
        return;
      }
      await commands.sendConsoleCommand(selected.id, sent);
    });
    if (!ok) return;
    setCommand("");
    setConsoleHistory((current) => {
      const next = [sent, ...current.filter((item) => item !== sent)].slice(
        0,
        30,
      );
      localStorage.setItem(
        "monolab-console-history",
        JSON.stringify(next),
      );
      return next;
    });
  }
  // Who's online, for the console's name completion (the Monitor, Worlds and Players read their own).
  const livePeriod = period(5_000, attention);
  const liveId = selected?.status === "running" ? selected.id : null;
  useEffect(() => {
    if (tool !== "console" || !liveId) return;
    const read = () =>
      void commands.readLive(liveId)
        .then((next) => setLive((old) => keepSameLive(old, next)))
        .catch(() => setLive(null));
    read();
    if (livePeriod === null) return;
    const timer = window.setInterval(read, livePeriod);
    return () => window.clearInterval(timer);
  }, [tool, liveId, livePeriod]);
  const lagPeriod = period(15_000, attention);
  const selectedRunning = selected?.status === "running" ? selected.id : null;
  useEffect(() => {
    if (tool !== "monitor" || !selectedRunning) {
      setLagReport(null);
      return;
    }
    const read = () =>
      void commands.diagnoseLag(selectedRunning)
        .then(setLagReport)
        .catch(() => undefined);
    read();
    if (lagPeriod === null) return;
    const timer = window.setInterval(read, lagPeriod);
    return () => window.clearInterval(timer);
  }, [tool, selectedRunning, lagPeriod]);
  const sparkReport = lagReport?.spark?.report ?? null;
  const sparkBusy = sparkStartedAt !== null && !(sparkReport && sparkReport.at >= sparkStartedAt);
  useEffect(() => {
    // A stopped server or another server ends an open profile.
    setSparkOpen(false);
  }, [selectedRunning]);
  useEffect(() => {
    if (!sparkBusy || !selectedRunning || sparkOpen) return;
    const timer = window.setInterval(() => {
      if (sparkStartedAt !== null && Date.now() - sparkStartedAt > 90_000) {
        setSparkStartedAt(null);
        return;
      }
      void commands.diagnoseLag(selectedRunning).then(setLagReport).catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [sparkBusy, sparkStartedAt, selectedRunning, sparkOpen]);
  async function startSpark(timed = true) {
    if (!selectedRunning) return;
    setSparkStartedAt(Date.now());
    setSparkOpen(!timed);
    await sendConsoleCommand(timed ? "spark profiler start --timeout 30" : "spark profiler start");
    setNotice(
      timed
        ? tr("spark will profile for 30 seconds. A results button appears here when it finishes.")
        : tr("spark is profiling. Play as usual, then press Stop to get the results."),
    );
  }
  async function stopSpark() {
    if (!selectedRunning) return;
    setSparkOpen(false);
    setSparkStartedAt(Date.now());
    await sendConsoleCommand("spark profiler stop");
    setNotice(tr("spark is uploading the results. A results button appears here in a moment."));
  }
  const geyserInstalled =
    addons.some((one) => /geyser/i.test(`${one.name} ${one.fileName}`)) && addons.some((one) => /floodgate/i.test(`${one.name} ${one.fileName}`));
  async function installGeyser() {
    if (!selected) return;
    const target = selected;
    setGeyserBusy(true);
    setNotice(tr("Downloading Geyser and Floodgate."));
    try {
      setNotice(trBack(await commands.installGeyser(target.id)));
      setAddons(await commands.scanAddons(target.id));
    } catch (error) {
      setError(trBack(String(error)));
    } finally {
      setGeyserBusy(false);
    }
  }
  async function installSpark() {
    if (!selected) return;
    const ok = await call(
      () => commands.installModrinth(selected.id, SPARK_MODRINTH_ID, "mod", null),
      tr("spark installed. It applies on the next start."),
      tr("Downloading spark."),
    );
    if (ok && selectedRunning)
      void commands.diagnoseLag(selectedRunning).then(setLagReport).catch(() => undefined);
  }
  async function runLagAction(action: LagAction, key: string) {
    if (action.kind === "overview" || action.kind === "properties") {
      void loadTool(action.kind);
      return;
    }
    if (action.kind === "copy") {
      await navigator.clipboard.writeText(action.command).catch(() => {});
      flashCopied(key);
      setNotice(tr("Command copied! Paste it into the in-game chat."));
      return;
    }
    const ok = await confirmAction(tr("Remove entities?"), action.ask, tr("Remove"), true);
    if (!ok) return;
    await sendConsoleCommand(action.command);
    const id = selectedRunning;
    if (id)
      window.setTimeout(() => {
        void commands.diagnoseLag(id).then(setLagReport).catch(() => undefined);
      }, 2500);
  }
  async function addAddonFiles(paths: string[]) {
    if (!selected || !paths.length) return;
    const native = isNative(selected.core);
    const jars = paths.filter((one) => {
      const low = one.toLowerCase();
      return native
        ? low.endsWith(".wasm") || low.endsWith(".dll")
        : low.endsWith(".jar");
    });
    if (!jars.length) {
      setError(
        native
          ? tr("Only Pumpkin plugin (.wasm) files can be added.")
          : tr("Only .jar files can be added."),
      );
      return;
    }
    const instance = selected;
    await call(() =>
      commands.addAddonFiles(instance.id, jars).then((result) => setNotice(sayWhatHappened(result))),
    );
    await refreshAddons();
    void loadWaiting();
  }
  async function pickAddonFiles() {
    if (onWeb) {
      if (!selected) return;
      const files = await pickFiles(isNative(selected.core) ? ".wasm,.dll" : ".jar", true);
      if (!files.length) return;
      const instance = selected;
      await call(() =>
        commands.addAddonUpload(instance.id, files).then((result) => {
          setNotice(sayWhatHappened(result));
          void loadTool("addons", instance);
          void loadWaiting(instance);
        }),
      );
      return;
    }
    if (!selected) return;
    const picked = await open({
      multiple: true,
      filters: [
        isNative(selected.core)
          ? { name: tr("Pumpkin plugin"), extensions: ["wasm", "dll"] }
          : { name: tr("Mods & plugins"), extensions: ["jar"] },
      ],
    });
    if (!picked) return;
    await addAddonFiles(Array.isArray(picked) ? picked : [picked]);
  }
  /**
   * Pumpkin asks at its console before a plugin may use files, and nobody is there when Monolab starts it.
   * `null` = cancelled (nothing is installed).
   */
  function askPumpkinPermission(): Promise<boolean | null> {
    return new Promise((resolve) =>
      setAsk({
        title: tr("Let the Monolab add-on use its data folder?"),
        body: tr(
          "Pumpkin asks before a plugin may read and write files. Monolab keeps the map, monitor records and studio files in plugins/data/monolab. If you don't allow it, the plugin is installed but Pumpkin won't load it. You can change this later in the add-on settings.",
        ),
        confirmLabel: tr("Allow"),
        altLabel: tr("Don't allow"),
        resolve: (value) => resolve(value === null ? null : value !== "alt"),
      }),
    );
  }
  /** Installs or updates the add-on on the open server, or on `target` (a server shown in a pane). True once it's in. */
  async function installAddon(target?: Instance): Promise<boolean> {
    const instance = target ?? selected;
    if (!instance) return false;
    const here = instance.id === selected?.id;
    // Asked once, on the first install; updates keep the answer (the add-on settings can change it).
    const asks = instance.core === "Pumpkin" && !(here && addon?.installed);
    const allow = asks ? await askPumpkinPermission() : null;
    if (asks && allow === null) return false;
    let done = false;
    await call(
      async () => {
        const status = await commands.installAddon(instance.id);
        if (allow !== null) await commands.setPumpkinAddonAllowed(instance.id, allow);
        if (here) setAddon(status);
        done = true;
      },
      allow === false
        ? tr("Installed, but Pumpkin won't load it until you allow it in the add-on settings.")
        : tr("Installed Monolab {0}. Start the server to see data in the Monitor tab.", [addon?.kind ?? tr("add-on")]),
    );
    return done;
  }
  async function removeAddon() {
    if (!selected) return;
    const instance = selected;
    if (
      !(await confirmAction(
        tr("Remove Monolab {0}?", [addon?.kind ?? tr("add-on")]),
        tr("Only removes the installed file. TPS, player data and map positions will no longer be shown."),
        tr("Remove"),
      ))
    )
      return;
    await call(
      () =>
        commands.removeAddon(instance.id).then(setAddon),
      tr("Removed Monolab {0}.", [addon?.kind ?? tr("add-on")]),
    );
  }
  async function openVersionDialog() {
    if (!selected) return;
    const instance = selected;
    setVersionOpen(true);
    setBuildNews(null);
    void commands.checkCoreBuild(instance.id).then(setBuildNews).catch(() => setBuildNews(null));
    setUpgradeCore(instance.core);
    setUpgradeVersion(instance.version);
    setUpgradeBuilds([]);
    setUpgradeBuild("");
    void commands.listUpgradeHistory(instance.id).then(setUpgradeHistory).catch(() => setUpgradeHistory([]));
    setUpgradeSnapshots(false);
    void commands.listCoreVersions(instance.core, false).then(setUpgradeVersions).catch(() => setUpgradeVersions([]));
    void loadUpgradeBuilds(instance.version);
  }
  async function switchUpgradeCore(core: string) {
    if (!selected) return;
    setUpgradeCore(core);
    setUpgradeVersions([]);
    const list = await commands.listCoreVersions(core, upgradeSnapshots).catch(() => [] as string[]);
    setUpgradeVersions(list);
    const version = list.includes(upgradeVersion) ? upgradeVersion : (list[0] ?? "");
    setUpgradeVersion(version);
    if (version) void loadUpgradeBuilds(version, core);
  }
  async function loadUpgradeBuilds(version: string, core = upgradeCore || selected?.core || "") {
    if (!selected || isProxy(selected.core)) {
      setUpgradeBuilds([]);
      setUpgradeBuild("");
      return;
    }
    setUpgradeBuildsBusy(true);
    try {
      const list = await commands.listCoreBuilds(core, version);
      setUpgradeBuilds(list);
      const first = list.find((one) => one.stable) ?? list[0];
      setUpgradeBuild(first?.id ?? "");
    } catch {
      setUpgradeBuilds([]);
      setUpgradeBuild("");
    } finally {
      setUpgradeBuildsBusy(false);
    }
  }
  useEffect(() => {
    if (onWeb || !selected || (tool !== "addons" && tool !== "files") || modal === "sftp") {
      setDropping(false);
      return;
    }
    let stop: (() => void) | undefined;
    let gone = false;
    void (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "over") {
          setDropping(true);
        } else if (event.payload.type === "drop") {
          setDropping(false);
          if (tool === "files") void addDroppedFiles(event.payload.paths);
          else void addAddonFiles(event.payload.paths);
        } else {
          setDropping(false);
        }
      });
      if (gone) unlisten();
      else stop = unlisten;
    })();
    return () => {
      gone = true;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, tool, modal]);
  async function loadPlayit() {
    try {
      setPlayit(await commands.playitState());
    } catch {}
  }
  async function beginPlayitClaim() {
    setPlayitBusy(true);
    try {
      const url = await commands.playitClaim();
      await loadPlayit();
      await openExternal(url);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPlayitBusy(false);
    }
  }
  async function setPlayitExposed(on: boolean, selected: { id: string }) {
    if (
      on &&
      !(await confirmAction(
        tr("This server will be public"),
        tr("Anyone with the address can try to join. Keep the whitelist on and don't disable online-mode. This address only exposes the Minecraft port, not the web panel."),
        tr("I understand, open it"),
      ))
    ) {
      return;
    }
    setPlayitBusy(true);
    try {
      const next = await (on
        ? commands.playitExpose(selected.id)
        : commands.playitUnexpose(selected.id));
      setPlayit(next);
      setNotice(on ? tr("Public access enabled. Your address will appear shortly.") : tr("Public access disabled."));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPlayitBusy(false);
    }
  }
  async function forgetPlayit() {
    const yes = await confirmAction(
      tr("Unlink playit?"),
      tr("Deletes the secret key stored on this computer and stops the daemon. Public servers won't be accessible until you link again."),
      tr("Unlink"),
      true,
    );
    if (!yes) return;
    try {
      setPlayit(await commands.playitForget());
    } catch (cause) {
      setError(String(cause));
    }
  }
  function playitCard(selected: { id: string; port: number }) {
    return (
      <div className="setting-card">
        {(() => {
          const tunnel = playit?.tunnels.find((one) => one.localPort === selected.port);
          const claim = playit?.claim;
          const status = !playit
            ? tr("Loading…")
            : !playit.hasSecret
              ? claim?.state === "waiting"
                ? tr("Approve it in your browser.")
                : claim?.state === "rejected"
                  ? tr("Approval was declined in the browser. You can try again.")
                  : claim?.state === "expired"
                    ? tr("Approval timed out. Try again.")
                    : claim?.state === "error"
                      ? `${tr("Connection failed:")} ${claim.error}`
                      : tr("Connect playit.gg so friends can join without exposing your home IP or setting up port forwarding.")
              : tunnel
                ? tunnel.disabled
                  ? tr("This tunnel is disabled in the playit dashboard.")
                  : playit.running
                    ? tr("playit connected")
                    : tr("playit is off — starting a server turns it back on.")
                : tr("Public access is off. Enable it to get an address for friends to join.");
          // playit's error is a raw log line ("2026-…Z ERROR playit_agent_core::…: text"); show the text on its own line.
          const playitRaw = (playit?.error ?? "").replace(/^\S*\d{4}-\d\d-\d\dT\S+\s+/, "").replace(/^(ERROR|WARN|INFO|DEBUG)\s+[\w:]+:?\s*/, "");
          const playitError = !playitRaw ? "" : /ping|connect|timed? ?out|unreachable|dns/i.test(playitRaw) ? tr("Couldn't reach playit.gg. Check the internet connection.") : playitRaw.charAt(0).toUpperCase() + playitRaw.slice(1);
          return (
            <div className="setting-row playit-row">
              <div>
                <strong className="reach-card-title">
                  <span className="reach-icon">
                    <Icon name="cloud" />
                  </span>
                  {tr("Public address")}
                  <small className="muted"> playit.gg</small>
                </strong>
                {tunnel ? (
                  <button
                    className="playit-address"
                    disabled={!tunnel.address}
                    data-tip={tr("Click to copy")}
                    onClick={() => {
                      void navigator.clipboard.writeText(tunnel.address);
                      setNotice(tr("Address copied!"));
                    }}
                  >
                    <code>{tunnel.address || tr("Assigning an address…")}</code>
                    <Icon name="copy" />
                    <small>{status}</small>
                    {playitError && <small className="playit-error" data-tip={playit?.error}>{playitError}</small>}
                  </button>
                ) : (
                  <small data-tip={status}>
                    {status}
                    {claim?.state === "waiting" && (
                      <>
                        {" "}
                        <button className="playit-url" onClick={() => void openExternal(claim.url)}>
                          {claim.url}
                        </button>
                      </>
                    )}
                  </small>
                )}
                {!tunnel && playitError && <small className="playit-error" data-tip={playit?.error}>{playitError}</small>}
              </div>
              {playit && !playit.hasSecret && (
                <button
                  className="button secondary small"
                  disabled={playitBusy || claim?.state === "waiting"} data-tip={(playitBusy || claim?.state === "waiting") ? (playitBusy ? tr("Wait until it finishes.") : claim?.state === "waiting" ? tr("Finish linking in the browser first.") : undefined) : undefined}
                  onClick={() => void beginPlayitClaim()}
                >
                  <Icon name="cloud" />
                  {claim?.state === "waiting" ? tr("Waiting for approval…") : tr("Link playit")}
                </button>
              )}
              {playit?.hasSecret && (
                <>
                  <label className="switch-line">
                    <span>{playitBusy ? tr("One moment…") : tr("Public access")}</span>
                    <span className="switch">
                      <input type="checkbox" aria-label={tr("Public access")} checked={!!tunnel} disabled={playitBusy} onChange={(event) => void setPlayitExposed(event.target.checked, selected)} />
                      <span />
                    </span>
                  </label>
                  <IconButton
                    className="small"
                    label={tr("Unlink playit")}
                    icon="exit"
                    onClick={() => void forgetPlayit()}
                  />
                </>
              )}
            </div>
          );
        })()}
      </div>
    );
  }
  async function enableDesktopAlerts() {
    try {
      setError(null);
      let allowed = await isPermissionGranted();
      if (!allowed) {
        allowed = (await requestPermission()) === "granted";
      }
      if (!allowed) {
        setError(
          tr("Windows is blocking notifications. Enable Monolab under Settings > System > Notifications."),
        );
        return;
      }
      localStorage.setItem("monolab-desktop-alerts", "enabled");
      setDesktopAlertsEnabled(true);
      sendNotification({
        title: "Monolab",
        body: tr("This is a sample alert. Alerts appear when a server stops or a task sends a notification."),
      });
      setNotice(tr("Windows notifications are on."));
    } catch (cause) {
      setError(String(cause));
    }
  }
  function disableDesktopAlerts() {
    localStorage.removeItem("monolab-desktop-alerts");
    setDesktopAlertsEnabled(false);
    setNotice(tr("Windows notifications are off."));
  }

  const upgradeUnchanged =
    !!selected &&
    (upgradeCore || selected.core) === selected.core &&
    upgradeVersion === selected.version &&
    (!upgradeBuild || upgradeBuild === selected.coreBuild);
  async function upgradeInstance(backup: boolean) {
    if (!selected || !upgradeVersion || upgradeUnchanged) return;
    const instance = selected;
    const sameVersion = upgradeVersion === instance.version;
    const switching = !!upgradeCore && upgradeCore !== instance.core;
    const buildWord = upgradeBuild ? ` · ${tr("Build")} ${upgradeBuild}` : "";
    if (
      !(await confirmAction(
        switching
          ? tr("Switch {0} from {1} to {2}?", [instance.name, instance.core, `${upgradeCore} ${upgradeVersion}`])
          : sameVersion
          ? tr("Switch to build {0}?", [upgradeBuild])
          : tr("Update {0} to {1}?", [instance.name, upgradeVersion + buildWord]),
        backup
          ? tr("The entire server folder is backed up first, and the old core file is kept for rollback. Mods and plugins may not support the new version. Check compatibility before starting.")
          : tr("Replaces only the core file, without backing up the server folder. The old core file is kept for rollback, but worlds and settings aren't backed up. Mods and plugins may not support the new version; check before starting."),
        backup ? tr("Back up & change") : tr("Change"),
      ))
    )
      return;
    setUpgradeBusy(true);
    const ok = await call(
      () =>
        commands.upgradeInstance({
          id: instance.id,
          targetVersion: upgradeVersion,
          targetBuild: upgradeBuild || null,
          skipBackup: !backup,
          targetCore: switching ? upgradeCore : null,
        }),
      backup
        ? tr("Backed up the server and replaced the core file. Check mod and plugin compatibility before starting.")
        : tr("Core file replaced. Check mod and plugin compatibility before starting."),
      backup ? tr("Backing up and replacing the core…") : tr("Replacing the core…"),
    );
    setUpgradeBusy(false);
    if (ok) {
      setVersionOpen(false);
      await refresh();
      setBuildNews(null);
      void commands.checkCoreBuild(instance.id).then(setBuildNews).catch(() => setBuildNews(null));
    }
  }
  async function rollbackUpgrade() {
    if (!selected || !upgradeHistory.length) return;
    if (
      !(await confirmAction(
        tr("Roll back the latest upgrade?"),
        tr("Creates a full backup first, then restores the previous core file. Worlds and settings stay unchanged."),
        tr("Roll back"),
      ))
    )
      return;
    const ok = await call(
      () => commands.rollbackLastUpgrade(selected.id),
      tr("Backed up the current state and restored the previous jar."),
    );
    if (ok) {
      setVersionOpen(false);
      await refresh();
    }
  }
  // The Files explorer is a tree: each opened folder's rows, how many it has in all, and which folders are open.
  const [treeKids, setTreeKids] = useState<Record<string, BrowseEntry[]>>({});
  const [treeTotal, setTreeTotal] = useState<Record<string, number>>({});
  const [treeOpen, setTreeOpen] = useState<Set<string>>(new Set());
  const treeServer = selected?.id ?? null;
  useEffect(() => {
    setTreeKids({});
    setTreeTotal({});
    setTreeOpen(new Set());
  }, [treeServer]);
  /** Loads one folder's rows into the tree (the root is ""). */
  async function loadTreeFolder(path: string) {
    if (!selected) return null;
    const page = await commands.browseServerFiles(selected.id, path, null, null);
    setTreeKids((now) => ({ ...now, [path]: page.entries }));
    setTreeTotal((now) => ({ ...now, [path]: page.total }));
    return page;
  }
  async function browseTo(path: string) {
    if (!selected) return;
    try {
      setError(null);
      const page = await commands.browseServerFiles(selected.id, path, null, null);
      setBrowseEntries(page.entries);
      setBrowsePath(path);
      setFileQuery("");
      setPickedFiles((now) => new Set([...now].filter((one) => page.entries.some((entry) => entry.path === one))));
      setTreeKids((now) => ({ ...now, [path]: page.entries }));
      setTreeTotal((now) => ({ ...now, [path]: page.total }));
      // The folder and every folder above it are open in the tree, the ones not loaded yet load too.
      const pieces = path.split("/").filter(Boolean);
      const above = pieces.map((_, at) => pieces.slice(0, at + 1).join("/"));
      setTreeOpen((now) => new Set([...now, ...above]));
      for (const one of ["", ...above.slice(0, -1)]) if (!treeKids[one]) void loadTreeFolder(one).catch(() => undefined);
    } catch (cause) {
      setError(String(cause));
    }
  }
  /** Opens or closes a folder in the tree; opening makes it the folder new files go to. */
  async function toggleTreeFolder(path: string) {
    if (treeOpen.has(path)) {
      setTreeOpen((now) => {
        const next = new Set(now);
        for (const one of now) if (one === path || one.startsWith(`${path}/`)) next.delete(one);
        return next;
      });
      if (browsePath === path || browsePath.startsWith(`${path}/`)) setBrowsePath(path.split("/").slice(0, -1).join("/"));
      return;
    }
    await browseTo(path);
  }
  async function moreTreeRows(path: string) {
    if (!selected) return;
    try {
      const have = treeKids[path] ?? [];
      const page = await commands.browseServerFiles(selected.id, path, have.length, null);
      const seen = new Set(have.map((entry) => entry.path));
      setTreeKids((now) => ({ ...now, [path]: (now[path] ?? []).concat(page.entries.filter((entry) => !seen.has(entry.path))) }));
      setTreeTotal((now) => ({ ...now, [path]: page.total }));
      if (path === browsePath) setBrowseEntries((now) => now.concat(page.entries.filter((entry) => !seen.has(entry.path))));
    } catch (cause) {
      setError(String(cause));
    }
  }
  const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
  function stashActive() {
    const now = editorNow.current;
    if (now.path) tabBuffers.current.set(now.path, { content: now.content, saved: now.saved, image: fileImage, view: fileView });
  }
  function showBuffer(path: string) {
    const kept = tabBuffers.current.get(path);
    tabBuffers.current.delete(path);
    editorNow.current = { path, content: kept?.content ?? "", saved: kept?.saved ?? "" };
    setActiveFile(path);
    setFileContent(kept?.content ?? "");
    setFileSaved(kept?.saved ?? "");
    setFileImage(kept?.image ?? null);
    setFileView(kept?.view ?? null);
  }
  function clearActive() {
    editorNow.current = { path: null, content: "", saved: "" };
    setActiveFile(null);
    setFileImage(null);
    setFileView(null);
    setFileContent("");
    setFileSaved("");
  }
  function dirtyTabs(): string[] {
    const out: string[] = [];
    const now = editorNow.current;
    if (now.path && now.content !== now.saved) out.push(now.path);
    for (const [path, one] of tabBuffers.current) if (one.content !== one.saved) out.push(path);
    for (const [path, one] of nbtTabs.current) if (one.dirty && !out.includes(path)) out.push(path);
    return out;
  }
  async function mayLeaveFile(): Promise<boolean> {
    const dirty = dirtyTabs();
    if (!dirty.length) return true;
    return confirmAction(
      tr("Leave without saving?"),
      tr("Your changes to {0} will be lost.", [dirty.map((one) => one.split("/").pop()).join(", ")]),
      tr("Exit"),
      true,
    );
  }
  function editorDirtyHere() {
    return page === "instance" && tool === "files" && dirtyTabs().length > 0;
  }
  /** Before unsaved tabs are left behind: save them, drop the changes, or stay. */
  async function leaveEditor(): Promise<boolean> {
    const dirty = dirtyTabs();
    if (!dirty.length || !selected) return true;
    const answer = await new Promise<string | null>((resolve) =>
      setAsk({
        title: tr("Save changes?"),
        body: tr("{0} has unsaved changes.", [dirty.map((one) => one.split("/").pop()).join(", ")]),
        confirmLabel: tr("Save"),
        altLabel: tr("Don't save"),
        resolve,
      }),
    );
    if (answer === null) return false;
    const now = editorNow.current;
    if (answer === "alt") {
      const dropped = dirty.filter(nbtDirty);
      if (dropped.length) {
        dropped.forEach((one) => dropNbt(one));
        setOpenTabs((tabs) => tabs.filter((one) => !dropped.includes(one)));
        if (now.path && dropped.includes(now.path)) clearActive();
      }
      for (const one of tabBuffers.current.values()) one.content = one.saved;
      editorNow.current = { ...now, content: now.saved };
      setFileContent(now.saved);
      return true;
    }
    try {
      for (const path of dirty) {
        const nbt = nbtTabs.current.get(path);
        if (nbt?.dirty) {
          await commands.nbtSave(selected.id, nbt.session, false);
          nbt.dirty = false;
          continue;
        }
        const kept = path === now.path ? now : tabBuffers.current.get(path);
        if (!kept) continue;
        if (await saveChecked(selected.id, path, kept.content)) kept.saved = kept.content;
      }
    } catch (cause) {
      setError(String(cause));
      return false;
    }
    editorNow.current = { ...now };
    setFileSaved(now.content);
    setNotice(tr("File saved!"));
    return true;
  }
  leaveEditorRef.current = leaveEditor;
  async function goFolder(path: string) {
    await browseTo(path);
  }
  async function closeFile() {
    if (!(await mayLeaveFile())) return;
    tabBuffers.current.clear();
    dropNbt();
    setOpenTabs([]);
    clearActive();
  }
  function forgetTab(path: string) {
    dropNbt(path);
    const rest = openTabs.filter((one) => one !== path);
    setOpenTabs(rest);
    if (path !== activeFile) {
      tabBuffers.current.delete(path);
      return;
    }
    const at = openTabs.indexOf(path);
    const next = rest[Math.min(Math.max(at, 0), rest.length - 1)];
    if (next) showBuffer(next);
    else clearActive();
  }
  async function closeTab(path: string) {
    const kept = path === activeFile ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(path);
    if (
      ((kept && kept.content !== kept.saved) || nbtDirty(path)) &&
      !(await confirmAction(
        tr("Close without saving?"),
        tr("Your changes to {0} will be lost.", [path.split("/").pop() ?? path]),
        tr("Close"),
        true,
      ))
    )
      return;
    forgetTab(path);
  }
  async function closeOtherTabs(keep: string) {
    const others = openTabs.filter((one) => one !== keep);
    const dirty = others.filter((one) => {
      const kept = one === activeFile ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(one);
      return (!!kept && kept.content !== kept.saved) || nbtDirty(one);
    });
    if (dirty.length && !(await confirmAction(tr("Close without saving?"), tr("Your changes to {0} will be lost.", [dirty.map((one) => one.split("/").pop()).join(", ")]), tr("Close"), true))) return;
    if (keep !== activeFile) switchTab(keep);
    for (const one of others) tabBuffers.current.delete(one);
    setOpenTabs([keep]);
  }
  function switchTab(path: string) {
    if (path === editorNow.current.path) return;
    stashActive();
    showBuffer(path);
  }
  async function openFile(path: string) {
    if (!selected) return;
    if (path === editorNow.current.path) return;
    if (tabBuffers.current.has(path)) {
      switchTab(path);
      return;
    }
    try {
      if (isImage(path) && !path.includes("!/")) {
        const url = await commands.readServerImage(selected.id, path);
        stashActive();
        setActiveFile(path);
        setFileImage(url);
        setFileView(null);
        setFileContent("");
        setFileSaved("");
        return;
      }
      if (isNbtEditable(path) && !selected.remoteHost && !selected.panelHost) {
        const opened = await commands.nbtOpen(selected.id, path).catch(() => null);
        if (opened) {
          stashActive();
          nbtTabs.current.set(path, { session: opened.session, dirty: false });
          editorNow.current = { path, content: "", saved: "" };
          setActiveFile(path);
          setFileImage(null);
          setFileView(null);
          setFileContent("");
          setFileSaved("");
          return;
        }
      }
      if (isViewable(path)) {
        const view = await commands.viewServerFile(selected.id, path);
        const text = view.kind === "archive" || view.kind === "image" ? "" : view.text;
        stashActive();
        setActiveFile(path);
        setFileImage(null);
        setFileView(view);
        setFileContent(text);
        setFileSaved(text);
        return;
      }
      const text = await commands.readEditableFile(selected.id, path);
      void rememberOpened(selected.id, path, text);
      stashActive();
      setActiveFile(path);
      setFileImage(null);
      setFileView(null);
      setFileContent(text);
      setFileSaved(text);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function renameEntry(entry: BrowseEntry) {
    if (!selected) return;
    const next = await askText(
      tr("Rename"),
      tr("New name"),
      entry.name,
      tr("Change"),
    );
    if (next === null || next.trim() === entry.name) return;
    const instance = selected;
    const ok = await call(
      () =>
        commands.renameServerPath(instance.id, entry.path, next).then((path) => {
          const moved = (one: string) =>
            one === entry.path ? path : one.startsWith(`${entry.path}/`) ? path + one.slice(entry.path.length) : one;
          setOpenTabs((now) => now.map(moved));
          for (const [old, kept] of [...tabBuffers.current]) {
            if (moved(old) !== old) {
              tabBuffers.current.delete(old);
              tabBuffers.current.set(moved(old), kept);
            }
          }
          if (activeFile && moved(activeFile) !== activeFile) setActiveFile(moved(activeFile));
        }),
      tr("Renamed."),
    );
    if (ok) void browseTo(parentOf(entry.path));
  }
  async function trashEntry(entry: BrowseEntry) {
    if (!selected) return;
    if (
      !(await confirmAction(
        tr("Move {0} to the trash?", [entry.name]),
        entry.isDir
          ? tr("Moves the folder and all its contents to the app's storage folder. It's removed from the server folder.")
          : tr("Moves it to the app's storage folder instead of deleting it from disk. It's removed from the server folder."),
        tr("Move to trash"),
        true,
      ))
    )
      return;
    const instance = selected;
    const ok = await call(
      () => commands.trashServerPath(instance.id, entry.path),
      tr("Moved {0} to the trash.", [entry.name]),
    );
    if (ok) {
      for (const one of openTabs) if (one === entry.path || one.startsWith(`${entry.path}/`)) forgetTab(one);
      void browseTo(parentOf(entry.path));
    }
  }
  async function downloadEntry(entry: BrowseEntry) {
    if (!selected) return;
    const instance = selected;
    try {
      if (onWeb) {
        setError(null);
        const handed = await commands.readServerFileDownload(instance.id, entry.path);
        offerDownload(handed.name, handed.data);
        setNotice(tr("Downloaded {0}.", [entry.name]));
        return;
      }
      const target = await save({ title: tr("Save to another location"), defaultPath: entry.name });
      if (typeof target !== "string") return;
      await call(
        () => commands.copyServerFileOut(instance.id, entry.path, target),
        tr("Saved {0}.", [entry.name]),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function zipEntries(paths: string[]) {
    if (!selected || !paths.length) return;
    const first = paths[0].split("/").pop() ?? "archive";
    const here = parentOf(paths[0]);
    const guess = paths.length === 1 ? first.replace(/\.[^.]+$/, "") : (here.split("/").pop() || selected.name);
    const name = await askText(tr("Compress"), tr("Zip file name"), `${guess}.zip`, tr("Compress"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const ok = await call(
      () => commands.zipServerPaths(instance.id, paths, name).then((made) => setNotice(tr("Compressed to {0}.", [made]))),
    );
    if (ok) {
      setPickedFiles(new Set());
      void browseTo(here);
    }
  }
  async function unzipEntry(entry: BrowseEntry) {
    if (!selected) return;
    const instance = selected;
    const here = parentOf(entry.path);
    const ok = await call(
      () => commands.unzipServerPath(instance.id, entry.path).then((made) => setNotice(tr("Extracted to {0}.", [made]))),
    );
    if (ok) void browseTo(here);
  }
  async function trashPicked() {
    if (!selected || !pickedFiles.size) return;
    const list = [...pickedFiles];
    if (
      !(await confirmAction(
        tr("Move {0, plural, one {# item} other {# items}} to the trash?", [list.length]),
        tr("Moves it to the app's storage folder instead of deleting it from disk. It's removed from the server folder."),
        tr("Move to trash"),
        true,
      ))
    )
      return;
    const instance = selected;
    const here = parentOf(list[0]);
    let failed = 0;
    for (const one of list) {
      try {
        await commands.trashServerPath(instance.id, one);
      } catch (cause) {
        failed += 1;
        setError(String(cause));
      }
    }
    setNotice(tr("Moved {0, plural, one {# item} other {# items}} to the trash.", [list.length - failed]));
    setPickedFiles(new Set());
    for (const one of openTabs) if (list.includes(one)) forgetTab(one);
    void browseTo(here);
  }
  async function newFolderHere() {
    if (!selected) return;
    const name = await askText(tr("New folder"), tr("Folder name"), "", tr("Create"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const ok = await call(
      () => commands.createServerFolder(instance.id, browsePath, name),
      tr("Folder created."),
    );
    if (ok) void browseTo(browsePath);
  }
  async function openTrash() {
    if (!selected) return;
    setTrashList([]);
    setTrashBusy(true);
    try {
      setTrashList(await commands.listServerTrash(selected.id));
    } catch (cause) {
      setTrashList(null);
      setError(String(cause));
    } finally {
      setTrashBusy(false);
    }
  }
  async function reloadTrash() {
    if (!selected) return;
    setTrashList(await commands.listServerTrash(selected.id).catch(() => [] as TrashFile[]));
  }
  async function newFileHere() {
    if (!selected) return;
    const name = await askText(tr("New file"), tr("File name (e.g. config.yml)"), "", tr("Create"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const here = browsePath;
    try {
      setError(null);
      const path = await commands.createServerFile(instance.id, here, name);
      setNotice(tr("Created {0}.", [name.trim()]));
      await browseTo(here);
      stashActive();
      setActiveFile(path);
      setFileImage(null);
      setFileContent("");
      setFileSaved("");
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function askFolderMerge(instance: Instance, here: string, sources: string[]) {
    const there = await commands.foldersInTheWay(instance.id, here, sources);
    if (!there.length) return false;
    const ok = await confirmAction(
      tr("{0} already exists. Merge folders?", [there.join(", ")]),
      tr("Adds the folder's contents. Files with the same name are replaced. Existing files that aren't in the new folder are kept."),
      tr("Merge"),
    );
    return ok ? true : null;
  }
  async function addDroppedFiles(paths: string[]) {
    if (!selected || !paths.length) return;
    const { browsePath: here, activeFile: open, locked: shut } = fileDropRef.current;
    if (open || shut) return;
    const instance = selected;
    let merge = false;
    try {
      const asked = await askFolderMerge(instance, here, paths);
      if (asked === null) return;
      merge = asked;
    } catch (cause) {
      setError(String(cause));
      return;
    }
    const ok = await call(
      () => commands.addServerFiles(instance.id, here, paths, merge),
      tr("Files added."),
    );
    if (ok) await browseTo(here);
  }
  async function addDroppedWebFiles(files: File[]) {
    if (!selected || !files.length) return;
    const { browsePath: here, activeFile: open, locked: shut } = fileDropRef.current;
    if (open || shut) return;
    const instance = selected;
    try {
      const tokens: string[] = [];
      for (const [at, file] of files.entries()) {
        setNotice(tr("Uploading… {0}/{1} · {2}", [at + 1, files.length, file.name]));
        tokens.push(await uploadRaw(file, webSession()));
      }
      const ok = await call(
        () => commands.addServerUploads(instance.id, here, tokens),
        tr("Files added."),
      );
      if (ok) await browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function addFilesHere() {
    if (!selected) return;
    const instance = selected;
    const here = browsePath;
    try {
      if (onWeb) {
        const files = await pickRawFiles("*", true);
        if (!files.length) return;
        const tokens: string[] = [];
        for (const [at, file] of files.entries()) {
          setNotice(tr("Uploading… {0}/{1} · {2}", [at + 1, files.length, file.name]));
          tokens.push(await uploadRaw(file, webSession()));
        }
        const ok = await call(
          () => commands.addServerUploads(instance.id, here, tokens),
          tr("Files added."),
        );
        if (ok) void browseTo(here);
        return;
      }
      const picked = await open({ multiple: true, title: tr("Add files") });
      if (!picked) return;
      const sources = Array.isArray(picked) ? picked : [picked];
      const ok = await call(
        () => commands.addServerFiles(instance.id, here, sources, false),
        tr("Files added."),
      );
      if (ok) void browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function addFolderHere() {
    if (!selected) return;
    const instance = selected;
    const here = browsePath;
    try {
      const picked = await open({ multiple: true, directory: true, title: tr("Add folder") });
      if (!picked) return;
      const sources = Array.isArray(picked) ? picked : [picked];
      const merge = await askFolderMerge(instance, here, sources);
      if (merge === null) return;
      const count = await call(
        () => commands.addServerFolders(instance.id, here, sources, merge),
        merge ? tr("Merged the folder.") : tr("Added the folder."),
        tr("Adding the folder…"),
      );
      if (count !== null) void browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  /** F2: the hash of each file's text as this editor got it, so the host can refuse to save over someone else. */
  const openedHashes = useRef(new Map<string, string>());
  /** When this window last saved a file, so its own save doesn't come back as "someone else saved it". */
  const lastSaved = useRef(0);
  /** My `@handle` for team notices (F4): the Monolink account here, or who this teammate window is on the host. */
  const myHandle = useRef("");
  useEffect(() => {
    if (onMonolink) {
      void monolinkWhoAmI().then((who) => (myHandle.current = who.name), () => {});
      return;
    }
    if (onWeb) return;
    void commands.accountState().then((account) => {
      try {
        const handle = (JSON.parse(account.user ?? "{}") as { handle?: string }).handle;
        myHandle.current = handle ? `@${handle}` : "";
      } catch {
        myHandle.current = "";
      }
    }, () => {});
  }, []);
  async function rememberOpened(id: string, path: string, text: string) {
    openedHashes.current.set(`${id}\u0000${path}`, await sha256Hex(text));
  }
  /**
   * Saves with the opened hash. When someone saved the file meanwhile, asks: save anyway, reload theirs, or keep
   * editing. True when it saved.
   */
  async function saveChecked(id: string, path: string, content: string): Promise<boolean> {
    const key = `${id}\u0000${path}`;
    try {
      const answer = (await commands.saveEditableFile(id, path, content, openedHashes.current.get(key) ?? null)) as unknown;
      if (answer && typeof answer === "object" && "proposed" in answer) {
        setNotice(tr("Sent for review. It goes in once an admin merges it."));
        return false;
      }
    } catch (cause) {
      if (!isSavedOver(cause)) throw cause;
      const choice = await new Promise<string | null>((resolve) =>
        setAsk({
          title: tr("Someone else saved {0}", [path.split("/").pop() ?? path]),
          body: `${trBack(String(cause).replace(/^Error:\s*/, ""))} ${tr("Saving now replaces their changes. Reloading shows theirs and drops yours.")}`,
          confirmLabel: tr("Save anyway"),
          altLabel: tr("Reload theirs"),
          cancelLabel: tr("Keep editing"),
          danger: true,
          resolve,
        }),
      );
      if (choice === "alt") {
        const theirs = await commands.readEditableFile(id, path);
        await rememberOpened(id, path, theirs);
        if (editorNow.current.path === path) {
          setFileContent(theirs);
          setFileSaved(theirs);
        } else {
          const kept = tabBuffers.current.get(path);
          if (kept) tabBuffers.current.set(path, { ...kept, content: theirs, saved: theirs });
        }
        return false;
      }
      if (choice === null) return false;
      await commands.saveEditableFile(id, path, content, null);
    }
    await rememberOpened(id, path, content);
    lastSaved.current = Date.now();
    return true;
  }
  async function saveFile() {
    if (!selected || !activeFile) return;
    const kept = fileContent;
    let saved = false;
    const ok = await call(
      async () => {
        saved = await saveChecked(selected.id, activeFile, fileContent);
      },
    );
    if (ok && saved) setNotice(tr("File saved!"));
    if (!saved) return;
    liveSaved(selected.id, activeFile);
    if (ok) {
      setFileSaved(kept);
      void browseTo(browsePath);
    }
  }
  /** Saves every open text tab with changes (pictures and data views can't be edited). */
  async function saveAllTabs() {
    if (!selected) return;
    const id = selected.id;
    const now = editorNow.current;
    const jobs: { path: string; content: string; active: boolean }[] = [];
    if (now.path && now.content !== now.saved && !fileImage && !fileView) jobs.push({ path: now.path, content: now.content, active: true });
    for (const [path, one] of tabBuffers.current) {
      if (one.content !== one.saved && !one.image && !one.view) jobs.push({ path, content: one.content, active: false });
    }
    if (!jobs.length) return;
    const ok = await call(async () => {
      for (const job of jobs) {
        if (!(await saveChecked(id, job.path, job.content))) continue;
        if (job.active) {
          liveSaved(id, job.path);
          if (editorNow.current.path === job.path) editorNow.current = { ...editorNow.current, saved: job.content };
          setFileSaved(job.content);
        } else {
          const kept = tabBuffers.current.get(job.path);
          if (kept) tabBuffers.current.set(job.path, { ...kept, saved: job.content });
        }
      }
    }, tr("Saved {0, plural, one {# file} other {# files}}.", [jobs.length]));
    // Redraw the tab dots either way: some may have saved before a failure.
    setOpenTabs((tabs) => [...tabs]);
    if (ok) void browseTo(browsePath);
  }
  const [playerTab, setPlayerTab] = useState<"online" | "all" | "whitelist" | "operator" | "ban" | "permissions">("all");
  async function loadWaiting(instance = selected) {
    if (!instance) return;
    try {
      setWaiting(
        await commands.listPendingAddons(instance.id),
      );
    } catch {
      setWaiting([]);
    }
  }
  async function cancelWaiting(entry: WaitingAddon) {
    if (!selected) return;
    const ok = await call(
      () =>
        commands.cancelPendingAddon(selected.id, entry.id),
      tr("Removed {0} from the queue.", [entry.displayName]),
    );
    if (ok) void loadWaiting();
  }
  async function checkAddonUpdates(quiet = false) {
    if (!selected) return;
    setCheckingUpdates(true);
    try {
      if (!quiet) setError(null);
      const found = await commands.checkAddonUpdates(selected.id);
      setAddonUpdates(found);
    } catch (cause) {
      if (!quiet) setError(String(cause));
      setAddonUpdates(null);
    } finally {
      setCheckingUpdates(false);
    }
  }
  function openUpdatePlan() {
    const rows: UpdateRow[] = (addonUpdates ?? []).map((update) => {
      const card = addonCards[update.fileName];
      const addon = addons.find((one) => one.fileName === update.fileName);
      return {
        update,
        title: card?.title || update.displayName || addon?.name || update.fileName,
        iconUrl: card?.iconUrl ?? null,
        projectId: card?.projectId ?? null,
        kind: addon?.kind === "plugin" ? "plugin" : "mod",
      };
    });
    if (rows.length) setUpdatePlan(rows);
  }
  async function runUpdatePlan(choices: UpdateChoice[]) {
    if (!selected || !updatePlan) return;
    const latest = choices.filter((one) => one.versionId === null).map((one) => one.fileName);
    const pinned = choices.filter((one) => one.versionId !== null);
    if (pinned.length && selected.status !== "stopped") {
      setError(tr("Stop the server before choosing a version other than the latest."));
      return;
    }
    setUpdateBusy(true);
    try {
      if (latest.length) await applyAddonUpdates(latest, false);
      for (const one of pinned) {
        const row = updatePlan.find((item) => item.update.fileName === one.fileName);
        const addon = addons.find((item) => item.fileName === one.fileName);
        if (!row?.projectId || !addon || !one.versionId) continue;
        const versionId = one.versionId;
        await call(
          () =>
            commands.deleteAddon(selected.id, addon.fileName, addon.kind)
              .then(() => commands.installModrinth(selected.id, row.projectId!, row.kind, versionId)),
          tr("Changed {0} to {1}.", [row.title, one.versionName]),
        );
      }
      void refreshAddons();
    } finally {
      setUpdateBusy(false);
      setUpdatePlan(null);
    }
  }
  async function applyAddonUpdates(fileNames: string[], ask = true) {
    if (!selected || !fileNames.length) return;
    if (
      ask &&
      !(await confirmAction(
        fileNames.length === 1
          ? tr("Update to the latest version?")
          : tr("Update {0, plural, one {# item} other {# items}} to the latest version?", [fileNames.length]),
        selected.status === "stopped"
          ? tr("Downloads the new file and verifies its SHA‑512 hash before removing the old file. The old file is kept so you can roll back.")
          : tr("The server is running, so this can't be changed yet. The new file will be downloaded now and applied on the next start. The current version keeps running until then."),
        selected.status === "stopped" ? tr("Apply update") : tr("Download and queue"),
      ))
    )
      return;
    const done = await call(
      () =>
        commands.applyAddonUpdates(selected.id, fileNames).then((result) => {
          setNotice(
            result.queued
              ? tr("{0} downloaded. Will apply when the server restarts.", [result.queued])
              : tr("Update applied. The previous file was kept."),
          );
          return result;
        }),
    );
    if (done) {
      void refreshAddons();
      void loadWaiting();
    }
  }
  async function bulkToggleAddons(on: boolean) {
    if (!selected) return;
    const targets = addons.filter(
      (one) => pickedAddons.includes(one.fileName) && one.enabled !== on,
    );
    if (!targets.length) return;
    const ok = await call(async () => {
      for (const one of targets) {
        await commands.toggleAddon(selected.id, one.fileName, one.kind);
      }
    }, on ? tr("Turned on {0}.", [targets.length]) : tr("Turned off {0}.", [targets.length]));
    if (ok) {
      setPickedAddons([]);
      void refreshAddons();
    }
  }
  async function bulkDeleteAddons() {
    if (!selected || !pickedAddons.length) return;
    if (
      !(await confirmAction(
        tr("Move {0, plural, one {# item} other {# items}} to the trash?", [pickedAddons.length]),
        tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
      ))
    )
      return;
    const targets = addons.filter((one) => pickedAddons.includes(one.fileName));
    const ok = await call(async () => {
      for (const one of targets) {
        await commands.deleteAddon(selected.id, one.fileName, one.kind);
      }
    }, tr("Moved {0, plural, one {# item} other {# items}} to the trash.", [targets.length]));
    if (ok) {
      setPickedAddons([]);
      void refreshAddons();
    }
  }
  async function exportMrpack() {
    if (!selected) return;
    try {
      if (onWeb) {
        setError(null);
        const made = await commands.exportMrpackDownload(selected.id);
        offerDownload(made.name, made.data);
        setNotice(tr("Modpack exported."));
        return;
      }
      const target = await save({
        title: tr("Export as modpack"),
        defaultPath: `${selected.name}.mrpack`,
        filters: [{ name: tr("Modrinth modpack"), extensions: ["mrpack"] }],
      });
      if (typeof target !== "string") return;
      await call(
        () => commands.exportMrpack(selected.id, target),
        tr("Exported as a modpack."),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function exportSettings() {
    try {
      const target = await save({
        title: tr("Export settings"),
        defaultPath: "monolab-settings.json",
        filters: [{ name: tr("Config files"), extensions: ["json"] }],
      });
      if (typeof target !== "string") return;
      await call(
        () => commands.exportSettings(target, JSON.stringify({ theme, compact })),
        tr("Settings exported to a file."),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function importSettings() {
    try {
      const source = await open({
        multiple: false,
        title: tr("Import settings"),
        filters: [{ name: tr("Config files"), extensions: ["json"] }],
      });
      if (typeof source !== "string") return;
      const preview = await commands.previewSettingsImport(source);
      let display: { theme?: unknown; compact?: unknown } = {};
      try {
        display = preview.display ? (JSON.parse(preview.display) as typeof display) : {};
      } catch {
        display = {};
      }
      const themes: Theme[] = ["dark", "light", "oled", "system"];
      const nextTheme = themes.includes(display.theme as Theme) && display.theme !== theme ? (display.theme as Theme) : null;
      const nextCompact = typeof display.compact === "boolean" && display.compact !== compact ? display.compact : null;
      const lines = [
        ...preview.changes.map((change) => tr("{0}: {1} → {2}", [settingLabel(change.key), settingValue(change.from), settingValue(change.to)])),
        ...(nextTheme ? [tr("{0}: {1} → {2}", [tr("Theme"), theme, nextTheme])] : []),
        ...(nextCompact !== null ? [tr("{0}: {1} → {2}", [tr("Compact lists"), settingValue(String(compact)), settingValue(String(nextCompact))])] : []),
        ...(preview.newServers.length ? [tr("Adds servers: {0}", [preview.newServers.join(", ")])] : []),
        ...(preview.newBookmarks ? [tr("Adds {0} coordinate bookmarks", [preview.newBookmarks])] : []),
        ...(preview.skippedServers ? [tr("Skips {0} servers that already exist or have no folder here", [preview.skippedServers])] : []),
      ];
      if (!lines.length) {
        setNotice(tr("This file matches your settings. Nothing to import."));
        return;
      }
      const accepted = await new Promise<boolean>((resolve) =>
        setAsk({
          title: tr("Import settings?"),
          body: tr("These will change. Web panel accounts, invites, roles and Monolink teams are never in the file."),
          lines,
          confirmLabel: tr("Import"),
          resolve: (value) => resolve(value !== null),
        }),
      );
      if (!accepted) return;
      if (nextTheme) setTheme(nextTheme);
      if (nextCompact !== null) setCompact(nextCompact);
      const summary = await commands.importSettings(source);
      setSettings(await commands.getAppSettings());
      setNotice(
        tr("Imported {0, plural, one {# server} other {# servers}} and {1, plural, one {# bookmark} other {# bookmarks}}.{2}", [summary.instances, summary.bookmarks, summary.skipped ? " " + tr("Skipped {0} that already exist or have no folder.", [summary.skipped]) : ""]),
      );
      await refresh();
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function openExternal(url: string) {
    try {
      if (onWeb) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      await openUrl(url);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function openVersionPick(one: Addon) {
    if (!selected) return;
    const card = addonCards[one.fileName];
    const projectId = card?.projectId;
    if (!projectId) {
      setError(
        tr("Couldn't find {0} on Modrinth, so you can't change its version here. Download and add it manually.", [one.name]),
      );
      return;
    }
    const title = card?.title ?? one.name;
    setVersionPick({
      addon: one,
      projectId,
      title,
      iconUrl: card?.iconUrl ?? null,
      list: null,
    });
    try {
      const list = await commands.listAddonVersions(selected.id, projectId, one.kind === "plugin" ? "plugin" : "mod");
      setVersionPick((open) => (open ? { ...open, list } : open));
    } catch (cause) {
      setVersionPick(null);
      setError(String(cause));
    }
  }
  async function swapVersion(version: AddonVersion) {
    if (!selected || !versionPick) return;
    const { addon, projectId, title } = versionPick;
    setDialogBusy(true);
    await call(
      () =>
        commands.deleteAddon(selected.id, addon.fileName, addon.kind)
          .then(() =>
            commands.installModrinth(selected.id, projectId, addon.kind === "plugin" ? "plugin" : "mod", version.id),
          )
          .then(() => refreshAddons()),
      tr("Changed {0} to {1}.", [title, version.name]),
    );
    setDialogBusy(false);
    setVersionPick(null);
  }
  async function deleteAddon(one: Addon) {
    if (!selected) return;
    if (
      !(await confirmAction(
        tr("Move {0} to the trash?", [one.name]),
        tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
      ))
    )
      return;
    await call(
      () =>
        commands.deleteAddon(selected.id, one.fileName, one.kind).then(() => refreshAddons()),
      tr("Moved {0} to the trash.", [one.name]),
    );
  }
  useEffect(() => {
    if (!browseOpen || projectView) return;
    if (catalogQuery === lastSearchedRef.current) return;
    if (browseKind === "datapack") return;
    const timer = window.setTimeout(() => void (browseKind === "modpack" ? searchPacks(catalogQuery) : searchCatalog(catalogQuery, 0)), 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogQuery, browseOpen, browseKind, projectView]);
  useEffect(() => {
    if (modal !== "create" || createStep !== "modpack") return;
    if (packQuery === lastSearchedRef.current) return;
    const timer = window.setTimeout(() => void searchPacks(packQuery), 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packQuery, modal, createStep]);
  useEffect(() => {
    if (!browseOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      const box = document.querySelector<HTMLInputElement>(".browse-search input");
      if (!box) return;
      event.preventDefault();
      box.focus();
      box.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [browseOpen]);
  async function openBrowse() {
    if (!selected) return;
    setProjectView(null);
    const versions = realVersion(selected.version) ? [selected.version] : [];
    setCatalogQuery("");
    setCatalogHits([]);
    setCatalogCategories([]);
    setCatalogVersions(versions);
    setBrowseVersionList(versions);
    setBrowseKind("addon");
    setBrowseOpen(true);
    void searchCatalog("", 0, [], catalogEnvironment, versions, catalogLoader);
    const core = selected.core;
    void commands.listCoreVersions(core, false)
      .then((list) => {
        const merged =
          !realVersion(selected.version) || list.includes(selected.version)
            ? list
            : [selected.version, ...list];
        setBrowseVersionList(merged);
      })
      .catch(() => {});
  }
  async function installWithDependencies(item: CatalogHit) {
    if (!selected) return;
    if (item.source === MARKET) {
      // Market plugins name no dependencies, so there is nothing to plan.
      markInstalling(item.projectId, true);
      const ok = await call(
        () => commands.installMarketPlugin(selected.id, item.projectId),
        tr("Installed {0}.", [item.title]) + (selected.status !== "stopped" ? " " + tr("Applies on the next start.") : ""),
      );
      if (ok) await refreshAddons(selected);
      markInstalling(item.projectId, false);
      return;
    }
    let plan: InstallPlan;
    try {
      setError(null);
      plan = await commands.planAddonInstall(selected.id, item.projectId, [...installedProjectIds]);
    } catch (cause) {
      setError(String(cause));
      return;
    }
    const pending = plan.dependencies.filter(
      (dependency) => !dependency.alreadyInstalled,
    );
    if (!pending.length) {
      await runInstall(item, []);
      return;
    }
    setDepAsk({
      item,
      plan,
      chosen: pending
        .filter((dependency) => dependency.required)
        .map((dependency) => dependency.projectId),
    });
  }
  async function runInstall(item: CatalogHit, chosen: string[]) {
    if (!selected) return;
    setDialogBusy(true);
    markInstalling(item.projectId, true);
    const ok = await call(
      () =>
        commands.installAddonWithDependencies(selected.id, item.projectId, chosen, [...installedProjectIds]),
      (chosen.length
        ? tr("Installed {0} with {1} required dependencies.", [item.title, chosen.length])
        : tr("Installed {0}.", [item.title])) + (selected.status !== "stopped" ? " " + tr("Applies on the next start.") : ""),
    );
    setDialogBusy(false);
    setDepAsk(null);
    if (ok) await refreshAddons(selected);
    markInstalling(item.projectId, false);
  }
  async function searchCatalog(
    query = catalogQuery,
    page = 0,
    categories = catalogCategories,
    environment = catalogEnvironment,
    versions = catalogVersions,
    loader = catalogLoader,
  ) {
    if (!selected) return;
    try {
      setError(null);
      setCatalogBusy(true);
      lastSearchedRef.current = query;
      const result = await commands.searchAddonCatalog(selected.id, query, page, categories, environment, versions, loader);
      setCatalogHits(result.hits);
      setCatalogMore(result.hasMore);
      setCatalogPage(result.page);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setCatalogBusy(false);
    }
  }
  async function searchPacks(query = packQuery, source = packSource) {
    try {
      setError(null);
      setPackBusy(true);
      setPackSearched(true);
      lastSearchedRef.current = query;
      if (source === "ftb") {
        setPackHits(cfKeySet ? await commands.searchFtbPacks(query) : []);
        return;
      }
      const result = await commands.searchModpacks(query, 0);
      setPackHits(result.hits);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPackBusy(false);
    }
  }
  async function getPack(hit: CatalogHit) {
    try {
      setError(null);
      setPackGetting(hit.projectId);
      setMrpackEntries([]);
      setCfPack(null);
      const path = hit.source === "curseforge" ? await commands.downloadCurseforgePack(hit.projectId) : await commands.downloadModpack(hit.projectId);
      setMrpackPath(path);
      await previewPack(path);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPackGetting("");
    }
  }
  async function previewPack(path = mrpackPath) {
    if (!path.trim()) return;
    setCfPack(null);
    setMrpackEntries([]);
    setError(null);
    try {
      setMrpackEntries(
        await commands.previewMrpack(path.trim()),
      );
      return;
    } catch {}
    try {
      setCfPack(await commands.previewCfpack(path.trim()));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function importCfPack() {
    if (!selected || !cfPack) return;
    const target = selected;
    const fetchMods = cfKeySet && !target.remoteHost && !target.panelHost && cfPack.mods.length > 0;
    if (
      !(await confirmAction(
        tr("Import settings from {0}?", [cfPack.name]),
        fetchMods
          ? tr("{0, plural, one {# config file} other {# config files}} will overwrite the current settings, and {1, plural, one {# mod} other {# mods}} are downloaded with your CurseForge key. Mods whose authors block downloads outside CurseForge stay on a download list in the server folder. The entire server folder is backed up first.", [cfPack.overrideCount, cfPack.mods.length])
          : tr("{0, plural, one {# config file} other {# config files}} will overwrite the current settings. You'll need to download {1, plural, one {# mod} other {# mods}} from CurseForge manually. A download list is saved in the server folder. The entire server folder is backed up first.", [cfPack.overrideCount, cfPack.mods.length]),
        tr("Import settings"),
      ))
    )
      return;
    const ok = await call(
      () =>
        commands.importCfpack(target.id, mrpackPath.trim()),
      fetchMods ? tr("Settings imported. Downloading the mods…") : tr("Settings imported! Use the list to download the mods manually."),
    );
    if (ok && fetchMods) {
      try {
        const done = await commands.fetchCurseforgeMods(target.id, mrpackPath.trim());
        setNotice(
          done.left
            ? tr("Downloaded {0} mods. {1} must be downloaded by hand: see the list in the server folder.", [done.fetched, done.left])
            : tr("Downloaded all {0} mods. The modpack is ready to start.", [done.fetched]),
        );
      } catch (cause) {
        setError(trBack(String(cause)));
      }
    }
    if (ok) void refreshAddons();
  }
  async function saveCfKey(key: string) {
    try {
      const saved = await commands.setCurseforgeKey(key);
      setCfKeySet(saved);
      setCfKeyDraft("");
      setNotice(saved ? tr("CurseForge key saved.") : tr("CurseForge key removed."));
      if (saved && packSource === "ftb") {
        setPackBusy(true);
        setPackHits(await commands.searchFtbPacks(catalogQuery).finally(() => setPackBusy(false)));
      }
    } catch (cause) {
      setError(trBack(String(cause)));
    }
  }
  async function importMrpack() {
    if (!selected || !mrpackPath.trim() || !mrpackEntries.length) return;
    const clientOnly = mrpackEntries.filter(
      (entry) => entry.compatibility === "Client only",
    ).length;
    if (
      !(await confirmAction(
        tr("Import {0, plural, one {# item} other {# items}} from the modpack?", [mrpackEntries.length]),
        tr("Config files in the modpack overwrite the current ones. {0}", [includeClientOnlyMods ? tr("Client-only mods are installed too.") : tr("{0} client-only mods are left out.", [clientOnly])]),
        tr("Add modpack"),
      ))
    )
      return;
    const ok = await call(
      () =>
        commands.importMrpack({
            id: selected.id,
            path: mrpackPath.trim(),
            includeClientOnly: includeClientOnlyMods,
          }),
      tr("Modpack added!"),
    );
    if (ok) void refreshAddons();
  }
  const commandTyped = (() => {
    const typed = command.trimStart();
    return typed.startsWith("/") ? typed.slice(1) : typed;
  })();
  const putCommand = (text: string) => setCommand(text);
  const consoleHints = (() => {
    const typed = commandTyped;
    if (!typed) return [] as { text: string; hint: string }[];
    const nodes = serverCommands.nodes;
    const flat = serverCommands.flat;
    const describe = (name: string, extra?: string | null) =>
      consoleCommands.find((one) => one.name === name)?.hint ?? extra ?? "";
    const people = (prefix: string) =>
      (live?.players ?? [])
        .filter((who) => who.name.toLowerCase().startsWith(prefix))
        .map((who) => who.name);

    if (nodes.length) {
      const parts = typed.split(" ");
      const tail = (typed.endsWith(" ") ? "" : (parts.pop() ?? "")).toLowerCase();
      const done = parts.filter((one) => one.length > 0);
      const head = typed.slice(0, typed.length - tail.length);

      let at = 0;
      let lost = false;
      for (const word of done) {
        const node = nodes[at];
        if (!node) {
          lost = true;
          break;
        }
        const kids = node.children.length
          ? node.children
          : nodes[node.redirect ?? -1]
            ? nodes[node.redirect as number].children
            : [];
        const low = word.toLowerCase();
        const literal = kids.find(
          (kid) => nodes[kid]?.kind === "literal" && nodes[kid]?.name?.toLowerCase() === low,
        );
        const argument = kids.find((kid) => nodes[kid]?.kind === "argument");
        const next = literal ?? argument;
        if (next === undefined) {
          lost = true;
          break;
        }
        at = next;
      }
      if (lost) return [];

      const node = nodes[at];
      const kids = node?.children.length
        ? node.children
        : nodes[node?.redirect ?? -1]
          ? nodes[node!.redirect as number].children
          : [];
      const out: { text: string; hint: string }[] = [];
      for (const kid of kids) {
        const child = nodes[kid];
        if (!child) continue;
        if (child.kind === "literal") {
          const name = child.name ?? "";
          if (!name.toLowerCase().startsWith(tail)) continue;
          out.push({
            text: head + name,
            hint: at === 0 ? describe(name, child.from) : (child.from ?? ""),
          });
        } else if (wantsPlayerName(child.name)) {
          for (const who of people(tail)) {
            out.push({ text: head + who, hint: tr("Online") });
          }
        }
      }
      if (!out.length && !tail) {
        for (const kid of kids) {
          const child = nodes[kid];
          if (child?.kind === "argument") {
            return [{ text: "", hint: tr("Enter <{0}>", [child.name ?? tr("value")]) }];
          }
        }
      }
      return out.slice(0, 8);
    }

    const at = typed.lastIndexOf(" ");
    if (at < 0) {
      const low = typed.toLowerCase();
      const pool = flat.length
        ? flat.map((one) => ({ name: one.name, hint: describe(one.name, one.from ?? one.usage) }))
        : (selected?.core === "Pumpkin"
            ? [...consoleCommands, ...pumpkinCommands]
            : consoleCommands
          ).map((one) => ({ name: one.name, hint: one.hint }));
      return pool
        .filter((one) => one.name.startsWith(low))
        .slice(0, 8)
        .map((one) => ({ text: one.name, hint: one.hint }));
    }
    const head = typed.slice(0, at);
    const tail = typed.slice(at + 1).toLowerCase();
    const words = head.trim().split(/\s+/);
    const first = words[0].toLowerCase();
    const found = flat.find((one) => one.name === first);
    // Which argument is being typed: 0 is the first word after the command.
    const index = words.length - 1;
    const slot = usageSlot(found?.usage, index);
    const out: { text: string; hint: string }[] = [];
    const offered = new Set<string>();
    const offer = (word: string, hint: string) => {
      if (offered.has(word) || !word.toLowerCase().startsWith(tail)) return;
      offered.add(word);
      out.push({ text: `${head} ${word}`, hint });
    };
    if (found && index === 0) {
      for (const arg of found.args) offer(arg, found.from ?? "");
    }
    for (const word of slot.words) offer(word, found?.from ?? "");
    const wantsPlayer =
      slot.players ||
      consoleCommands.some(
        (one) => one.args === "player" && words.join(" ").toLowerCase() === one.name,
      );
    if (wantsPlayer) {
      for (const who of people(tail)) {
        if (!offered.has(who)) out.push({ text: `${head} ${who}`, hint: tr("Online") });
      }
    }
    return out.slice(0, 8);
  })();
  const shownHints = heldHints ?? consoleHints;
  const commandGhost = (() => {
    if (heldHints || selected?.status !== "running") return "";
    const pick = consoleHints.filter((one) => one.text)[hintAt];
    const rest = ghostSuffix(commandTyped, pick?.text);
    if (rest) return rest;
    // Nothing to complete but an argument is expected: show its name faintly, like Pumpkin does.
    const only = consoleHints[0];
    if (consoleHints.length === 1 && !only.text && command.endsWith(" ")) {
      const name = /<[^>]+>/.exec(only.hint)?.[0];
      return name ?? "";
    }
    return "";
  })();
  const commandGhostTakes = !!commandGhost && !commandGhost.startsWith("<");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const commandGhostRef = useRef<HTMLDivElement>(null);
  const syncCommandGhost = useCallback(() => {
    const input = commandInputRef.current;
    const ghost = commandGhostRef.current;
    if (!input || !ghost) return;
    const look = getComputedStyle(input);
    ghost.style.font = look.font;
    ghost.style.letterSpacing = look.letterSpacing;
    ghost.style.paddingLeft = look.paddingLeft;
    ghost.style.paddingRight = look.paddingRight;
    ghost.scrollLeft = input.scrollLeft;
  }, []);
  useLayoutEffect(syncCommandGhost, [command, commandGhost, syncCommandGhost]);
  const commandColored = command.length > 0 && selected?.status === "running";
  const takeCommandGhost = () => {
    if (!commandGhostTakes) return false;
    const pick = consoleHints.filter((one) => one.text)[hintAt];
    if (!pick) return false;
    putCommand(pick.text + (consoleHints.length === 1 ? " " : ""));
    setHintAt(0);
    return true;
  };
  useEffect(() => {
    if (tool !== "overview" || !selected) return;
    if (selected.status !== "running" && selected.status !== "stopping") return;
    void loadTool("console", selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, selected?.status]);
  useEffect(() => {
    if (tool !== "console" || !selected) return;
    void commands.serverCommands(selected.id)
      .then(setServerCommands)
      .catch(() => setServerCommands({ nodes: [], flat: [] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, selected?.id, selected?.status]);
  useEffect(() => {
    if (tool !== "console" || !selected) return;
    if (selected.status !== "stopped" && selected.status !== "crashed") return;
    // Just pressed Start: the console waits for the server instead of closing at once.
    if (startingServer?.id === selected.id && !startingServer.done) return;
    void loadTool("overview", selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, selected?.status, startingServer?.id]);
  useEffect(() => {
    // Escape acts like a click outside the topmost popup, so each popup keeps its own closing rules.
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".ask-backdrop, .dropdown-menu, .context-menu")) return;
      const popups = [...document.querySelectorAll<HTMLElement>(".modal-backdrop:not(.as-panel)")];
      popups.at(-1)?.click();
    };
    // A terminal swallows Escape, so Escape typed in one is caught on the way down and still closes its dialog.
    const fromTerminal = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Element) || !event.target.closest(".xterm")) return;
      if (document.querySelector(".ask-backdrop, .dropdown-menu, .context-menu")) return;
      const popups = [...document.querySelectorAll<HTMLElement>(".modal-backdrop:not(.as-panel)")];
      popups.at(-1)?.click();
    };
    document.addEventListener("keydown", close);
    document.addEventListener("keydown", fromTerminal, true);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("keydown", fromTerminal, true);
    };
  }, []);
  useEffect(() => {
    if (page !== "instance") return;
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>("button.selected");
    if (!nav) return;
    if (!active) {
      setNavMark((now) => ({ ...now, ready: false }));
      return;
    }
    setNavMark({
      top: active.offsetTop,
      height: active.offsetHeight,
      ready: true,
    });
  }, [tool, page]);
  function syncNavState() {
    setNavState({
      back: historyAt.current > 0,
      forward: historyAt.current < historyRef.current.length - 1,
    });
  }
  useEffect(() => {
    const point: NavPoint = {
      page,
      instanceId: selected?.id ?? null,
      tool,
      ...(page === "instance" && tool === "files" ? { browsePath, activeFile } : {}),
      ...(page === "instance" && tool === "addons"
        ? { browse: browseOpen, project: projectView?.hit ?? null }
        : {}),
      ...(modalShell[modal] === "as-panel" && modal !== "create" ? { panel: modal } : {}),
      ...(page === "instance" ? innerPlace() : { home: homeView }),
    };
    if (point.page === "instance" && point.instanceId) lastPlace.current.set(point.instanceId, { ...point, panel: undefined });
    const current = historyRef.current[historyAt.current];
    const same = !!current && samePlace(current, point) && current.panel === point.panel;
    if (
      travelling.current &&
      current &&
      current.page === "instance" &&
      point.page === "instance" &&
      current.instanceId === point.instanceId &&
      current.tool === "overview" &&
      point.tool === "console"
    ) {
      historyRef.current[historyAt.current] = point;
      travelling.current = false;
      syncNavState();
      return;
    }
    if (travelling.current) {
      // A travel can take a few renders (a tool loads, a folder opens): keep the entry it lands on
      // in step with what is shown, and let the timer end the travel so later moves are recorded.
      historyRef.current[historyAt.current] = point;
      if (same) travelling.current = false;
      syncNavState();
      return;
    }
    if (same) return;
    if (
      current &&
      current.page === "instance" &&
      point.page === "instance" &&
      current.instanceId === point.instanceId &&
      current.tool === "overview" &&
      point.tool === "console"
    ) {
      historyRef.current[historyAt.current] = point;
      travelling.current = false;
      syncNavState();
      return;
    }
    const next = [
      ...historyRef.current.slice(0, historyAt.current + 1),
      point,
    ].slice(-60);
    historyRef.current = next;
    historyAt.current = next.length - 1;
    if (onWeb) {
      try {
        if (next.length === 1) window.history.replaceState({ at: 0 }, "");
        else window.history.pushState({ at: historyAt.current }, "");
      } catch {}
    }
    syncNavState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, selected, tool, browsePath, activeFile, browseOpen, projectView?.hit, modal, logView, openCrash, propsTab, addonView, playerTab, backupOpen, homeView]);
  function innerPlace(): Pick<NavPoint, "view" | "item"> {
    if (tool === "logs") return { view: logView, item: openCrash ?? "" };
    if (tool === "properties") return { view: propsTab };
    if (tool === "addons") return { view: addonView };
    if (tool === "players") return { view: playerTab };
    if (tool === "backups") return { item: backupOpen ?? "" };
    return {};
  }
  function applyInner(point: NavPoint) {
    if (point.tool === "logs") {
      setLogView(point.view && point.view !== "team" ? point.view : "read");
      setOpenCrash(point.item || null);
    }
    if (point.tool === "properties" && point.view) setPropsTab(point.view as Category);
    if (point.tool === "addons") setAddonView(point.view === "settings" ? "settings" : "list");
    if (point.tool === "players" && point.view) setPlayerTab((point.view === "recent" ? "all" : point.view) as typeof playerTab);
    if (point.tool === "backups") setBackupOpen(point.item || null);
  }
  /** After loadTool: put back the folder, open file, catalog page and inner tab of a remembered place. */
  async function restoreInside(point: NavPoint) {
    applyInner(point);
    if (point.tool === "addons") {
      setBrowseOpen(!!point.browse);
      if (point.project) void openProject(point.project);
      return;
    }
    if (point.tool !== "files") return;
    if (point.browsePath) await browseTo(point.browsePath);
    if (point.activeFile) await openFile(point.activeFile);
  }
  useEffect(() => {
    if (!onWeb) return;
    function onPop(event: PopStateEvent) {
      const at = (event.state as { at?: number } | null)?.at;
      if (typeof at !== "number") return;
      const step = at - historyAt.current;
      if (step) travelTo(step);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  });
  contextBuilder.current = (target: HTMLElement) => {
    const items: ContextItem[] = [];
    const field = target.closest("input, textarea, [contenteditable='true'], .cm-content") as HTMLElement | null;
    const editable =
      !!field &&
      !(field instanceof HTMLInputElement && ["checkbox", "radio", "range", "button", "file"].includes(field.type)) &&
      !((field as HTMLInputElement).readOnly || (field as HTMLInputElement).disabled);
    const inputPick =
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
        : "";
    const picked = inputPick || (window.getSelection()?.toString() ?? "");
    if (editable) {
      field!.focus();
      items.push(
        { label: tr("Cut"), icon: "scissors", hint: "Ctrl+X", disabled: !picked, onSelect: () => document.execCommand("cut") },
        { label: tr("Copy"), icon: "copy", hint: "Ctrl+C", disabled: !picked, onSelect: () => document.execCommand("copy") },
        {
          label: tr("Paste"),
          icon: "paste",
          hint: "Ctrl+V",
          onSelect: () => {
            field!.focus();
            void navigator.clipboard
              .readText()
              .then((text) => {
                field!.focus();
                document.execCommand("insertText", false, text);
              })
              .catch(() => setError(tr("Press Ctrl+V to paste.")));
          },
        },
        { label: tr("Select all"), icon: "select-all", hint: "Ctrl+A", onSelect: () => { field!.focus(); document.execCommand("selectAll"); } },
        "-",
      );
    } else if (picked.trim()) {
      items.push({ label: tr("Copy"), icon: "copy", hint: "Ctrl+C", onSelect: () => void navigator.clipboard.writeText(picked) }, "-");
    }
    const link = target.closest("a[href]") as HTMLAnchorElement | null;
    if (link && /^https?:/.test(link.href)) {
      items.push(
        { label: tr("Open link"), icon: "external", onSelect: () => (onWeb ? void window.open(link.href, "_blank", "noopener") : void openUrl(link.href)) },
        { label: tr("Copy link"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(link.href) },
        "-",
      );
    }
    const inFiles = page === "instance" && tool === "files" && !!selected && modal === "none";
    const tabPath = inFiles ? (target.closest("[data-tab]") as HTMLElement | null)?.dataset.tab : undefined;
    const rowPath = inFiles && !editable ? (target.closest("[data-path]") as HTMLElement | null)?.dataset.path : undefined;
    const entry = rowPath ? (browseEntries.find((one) => one.path === rowPath) ?? Object.values(treeKids).flat().find((one) => one.path === rowPath)) : undefined;
    if (inFiles && editable && target.closest(".cm-content") && activeFile) {
      items.push({ label: tr("Save"), icon: "check", hint: "Ctrl+S", disabled: fileContent === fileSaved, onSelect: () => void saveFile() });
      return items;
    }
    if (tabPath) {
      const dirtyTab = tabPath === activeFile ? fileContent !== fileSaved : !!tabBuffers.current.get(tabPath) && tabBuffers.current.get(tabPath)!.content !== tabBuffers.current.get(tabPath)!.saved;
      if (tabPath === activeFile) items.push({ label: tr("Save"), icon: "check", hint: "Ctrl+S", disabled: !dirtyTab, onSelect: () => void saveFile() });
      items.push({ label: tr("Save all"), icon: "check", hint: "Ctrl+Shift+S", disabled: dirtyTabs().length === 0, onSelect: () => void saveAllTabs() });
      items.push(
        { label: tr("Close"), icon: "close", onSelect: () => void closeTab(tabPath) },
        { label: tr("Close others"), icon: "close", disabled: openTabs.length < 2, onSelect: () => void closeOtherTabs(tabPath) },
        { label: tr("Copy path"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(tabPath) },
      );
      return items;
    }
    if (entry) {
      const many = pickedFiles.has(entry.path) && pickedFiles.size > 1;
      const openable = entry.isDir || entry.editable || isImage(entry.name) || isViewable(entry.name);
      const local = !onWeb && !selected!.remoteHost && !selected!.panelHost;
      if (many) {
        items.push(
          { label: tr("Compress {0} items", [pickedFiles.size]), icon: "archive", onSelect: () => void zipEntries([...pickedFiles]) },
          { label: tr("Delete {0} items", [pickedFiles.size]), icon: "trash", danger: true, onSelect: () => void trashPicked() },
        );
        return items;
      }
      items.push({ label: entry.isDir ? (treeOpen.has(entry.path) ? tr("Collapse") : tr("Expand")) : entry.editable ? tr("Edit") : tr("View"), icon: entry.isDir ? "folder" : "file", disabled: !openable, onSelect: () => void (entry.isDir ? toggleTreeFolder(entry.path) : openFile(entry.path)) });
      if (local) items.push({ label: tr("Show in Explorer"), icon: "external", onSelect: () => void commands.openServerFolder(selected!.id, entry.isDir ? entry.path : entry.path.split("/").slice(0, -1).join("/") || null).catch((cause) => setError(String(cause))) });
      items.push("-", { label: tr("Rename"), icon: "pencil", onSelect: () => void renameEntry(entry) });
      if (!entry.isDir) items.push({ label: tr("Download"), icon: "import", onSelect: () => void downloadEntry(entry) });
      items.push({ label: tr("Compress"), icon: "archive", onSelect: () => void zipEntries([entry.path]) });
      if (!entry.isDir && entry.name.toLowerCase().endsWith(".zip")) items.push({ label: tr("Extract"), icon: "folder", onSelect: () => void unzipEntry(entry) });
      items.push(
        { label: tr("Copy path"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(entry.path) },
        { label: tr("Copy name"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(entry.name) },
        "-",
        { label: tr("Move to trash"), icon: "trash", danger: true, onSelect: () => void trashEntry(entry) },
      );
      return items;
    }
    if (inFiles && !editable && target.closest(".file-list, .ide-explorer")) {
      items.push(
        { label: tr("New file"), icon: "file", onSelect: () => void newFileHere() },
        { label: tr("New folder"), icon: "folder", onSelect: () => void newFolderHere() },
        { label: tr("Refresh"), icon: "refresh", onSelect: () => void browseTo(browsePath) },
      );
      if (!onWeb && !selected!.remoteHost && !selected!.panelHost) items.push({ label: tr("Show in Explorer"), icon: "external", onSelect: () => void commands.openServerFolder(selected!.id, browsePath || null).catch((cause) => setError(String(cause))) });
      if (browsePath) items.push({ label: tr("Up one folder"), icon: "arrow-up", onSelect: () => void browseTo(browsePath.split("/").slice(0, -1).join("/")) });
      return items;
    }
    const playerUuid = (target.closest("[data-player-uuid]") as HTMLElement | null)?.dataset.playerUuid;
    if (playerUuid && !editable) {
      items.push(
        "-",
        { label: tr("Copy UUID"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(playerUuid).then(() => setNotice(tr("UUID copied."))) },
      );
      return items;
    }
    const cardId = (target.closest("[data-server-id]") as HTMLElement | null)?.dataset.serverId;
    const server = cardId ? instances.find((one) => one.id === cardId) : page === "instance" && !editable ? selected : null;
    if (server) {
      const off = server.status === "stopped";
      const local = !onWeb && !server.remoteHost && !server.panelHost;
      if (cardId && !(page === "instance" && selected?.id === server.id)) {
        items.push({ label: tr("Open"), icon: "arrow", onSelect: () => openManage(server) });
      }
      items.push(
        off
          ? { label: t("card.start"), icon: "play", disabled: !!server.checking || !!server.unreachable || !!server.missing, onSelect: () => void toggle(server) }
          : { label: t("card.stop"), icon: "stop", disabled: server.status === "stopping", onSelect: () => void toggle(server) },
      );
      if (!off) {
        items.push({ label: tr("Restart"), icon: "refresh", disabled: server.status === "stopping", onSelect: () => void restartInstance(server) });
        items.push({
          label: tr("Console"),
          icon: "terminal",
          onSelect: () => {
            if (selected?.id !== server.id || page !== "instance") openManage(server);
            void loadTool("console", server);
          },
        });
      }
      if (local) items.push({ label: t("card.folder"), icon: "folder", onSelect: () => void openServerFolder(server) });
      items.push({ label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(server) });
      if (local) items.push({ label: tr("Duplicate"), icon: "copy", disabled: !off, onSelect: () => void duplicateInstance(server) });
      items.push({ label: tr("Copy name"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(server.name) });
      if (serverOwner) items.push({ label: tr("Move to trash"), icon: "trash", danger: true, disabled: !off, onSelect: () => void trashInstance(server) });
      items.push("-");
    }
    if (!editable) {
      items.push(
        { label: tr("Back"), icon: "arrow-left", disabled: !navState.back, onSelect: () => travelTo(-1) },
        { label: tr("Forward"), icon: "arrow", disabled: !navState.forward, onSelect: () => travelTo(1) },
        { label: tr("Refresh"), icon: "refresh", onSelect: () => { void refresh(); if (page === "instance" && selected && modal === "none") void loadTool(tool, selected, true); } },
        "-",
      );
      if (page === "home" && modal === "none" && webAdmin) {
        items.push(
          { label: tr("Create server"), icon: "plus", onSelect: () => void openCreate() },
          { label: tr("Add an existing server folder"), icon: "import", onSelect: () => setModal("import") },
        );
      }
      if (page === "instance" && modal === "none") items.push({ label: tr("My servers"), icon: "home", onSelect: goHome });
      if (!onWeb) items.push({ label: tr("App settings"), icon: "settings", onSelect: () => setModal("settings") });
    }
    return items;
  };
  function travelTo(step: number) {
    const target = historyAt.current + step;
    const point = historyRef.current[target];
    if (!point) return;
    if ((point.page !== "instance" || point.instanceId !== selected?.id || point.tool !== "files") && editorDirtyHere()) {
      void leaveEditor().then((ok) => ok && travelTo(step));
      return;
    }
    const from = historyRef.current[historyAt.current];
    historyAt.current = target;
    travelling.current = true;
    window.clearTimeout(travelEnd.current);
    travelEnd.current = window.setTimeout(() => {
      travelling.current = false;
    }, 900);
    setModal(point.panel ?? "none");
    if (point.page === "home" && point.home) setHomeView(point.home as typeof homeView);
    if (from && samePlace(from, point)) {
      syncNavState();
      return;
    }
    if (point.page === "home" || !point.instanceId) {
      setPage("home");
      setSelectedId(null);
      
      syncNavState();
      return;
    }
    const instance = instances.find((item) => item.id === point.instanceId);
    if (!instance) {
      setPage("home");
      setSelectedId(null);
      
      syncNavState();
      return;
    }
    setPage("instance");
    setSelectedId(instance.id);
    if (point.tool === tool && instance.id === selected?.id && point.tool !== "files") applyInner(point);
    if (point.tool === "addons" && tool === "addons" && instance.id === selected?.id) {
      setBrowseOpen(!!point.browse);
      if (point.project) {
        if (projectView?.hit.projectId !== point.project.projectId) void openProject(point.project);
      } else {
        setProjectView(null);
      }
      travelling.current = false;
      syncNavState();
      return;
    }
    if (point.tool === "files" && tool === "files" && instance.id === selected?.id) {
      void (async () => {
        try {
          if ((point.browsePath ?? "") !== browsePath) await browseTo(point.browsePath ?? "");
          if (point.activeFile) {
            await openFile(point.activeFile);
          } else {
            stashActive();
            setActiveFile(null);
            setFileImage(null);
            setFileContent("");
            setFileSaved("");
          }
        } catch (cause) {
          setError(String(cause));
          travelling.current = false;
        }
      })();
      syncNavState();
      return;
    }
    if (point.tool === tool && instance.id === selected?.id) {
      travelling.current = false;
      syncNavState();
      return;
    }
    void loadTool(point.tool, instance).then((ok) => { if (ok !== false) void restoreInside(point); });
    syncNavState();
  }
  /**
   * The mouse's back button: closes the topmost popup or menu first, steps back inside server
   * creation, and only then goes back in the app's history (from a server with no history left: home).
   */
  function goBack() {
    const escape = () => {
      const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    };
    if (document.querySelector(".dropdown-menu, .context-menu, .ask-backdrop, [role='dialog'][data-state='open']")) {
      escape();
      return;
    }
    if (modal === "create") {
      if (createStep !== "core") setCreateStep("core");
      else if (!creating) setModal("none");
      return;
    }
    const popups = [...document.querySelectorAll<HTMLElement>(".modal-backdrop:not(.as-panel)")];
    if (popups.length) {
      popups.at(-1)?.click();
      return;
    }
    if (navState.back) {
      travelTo(-1);
      return;
    }
    if (modal !== "none") setModal("none");
    else if (page === "instance") goHome();
  }
  useEffect(() => {
    function onMouse(event: MouseEvent) {
      if (onWeb) return;
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      if (event.button === 3) goBack();
      else travelTo(1);
    }
    function block(event: MouseEvent) {
      if (onWeb) return;
      if (event.button === 3 || event.button === 4) event.preventDefault();
    }
    window.addEventListener("mouseup", onMouse);
    window.addEventListener("mousedown", block);
    return () => {
      window.removeEventListener("mouseup", onMouse);
      window.removeEventListener("mousedown", block);
    };
  });
  const updateStageRef = useRef(updateState.stage);
  updateStageRef.current = updateState.stage;
  useEffect(() => {
    if (onWeb) return;
    const timer = setTimeout(() => void checkForUpdate(true), 4000);
    const again = setInterval(() => {
      if (updateStageRef.current === "idle" || updateStageRef.current === "none") void checkForUpdate(true);
    }, 10 * 60_000);
    return () => { clearTimeout(timer); clearInterval(again); };
  }, []);
  const browsePage = selected ? (
        <div className="tool-content browse-page">
            {projectView ? (
            <div className="project-page">
              <button className="rail-back page-back" onClick={() => closeProject()}>
                <Icon name="arrow" />
                {tr("Back to list")}</button>
              {(() => {
                const { hit, detail, versions, tab } = projectView;
                const title = detail?.title ?? hit.title;
                const icon = detail?.iconUrl ?? hit.iconUrl;
                const gameVersions = detail?.gameVersions ?? hit.versions;
                const supported = gameVersions.includes(selected.version);
                const newest = gameVersions.length ? [...releaseVersions(gameVersions)].sort(compareVersions).at(-1) : null;
                const isMarket = hit.source === MARKET;
                const marketUpdate = isMarket ? marketUpdates.find((one) => one.projectId === hit.projectId) : undefined;
                const installButton = marketUpdate && !installing.has(hit.projectId) ? (
                  <button className="button primary" disabled={marketUpdating} data-tip={(marketUpdating) ? tr("Wait until it finishes.") : undefined} onClick={() => void updateMarketPlugins([marketUpdate])}>
                    <Icon name="import" />
                    {tr("Update to {0}", [marketUpdate.latest])}</button>
                ) : installedProjectIds.has(hit.projectId) ? (
                  <span className="catalog-done">
                    {tr("Installed")}
                  </span>
                ) : installing.has(hit.projectId) ? (
                  <button className="button secondary installing" disabled>
                    {installProgressLabel(hit.projectId)
                      ? tr("Downloading {0}", [installProgressLabel(hit.projectId)])
                      : tr("Installing…")}</button>
                ) : isMarket && !hit.installable ? (
                  <button className="button secondary" onClick={() => void openExternal(hit.pageUrl)}>
                    <Icon name="external" />
                    {tr("Open its page")}</button>
                ) : (
                  <button className="button primary" onClick={() => void installWithDependencies(hit)}>
                    <Icon name="import" />
                    {tr("Install")}</button>
                );
                const links = detail
                  ? [
                      detail.sourceUrl && { label: tr("Source"), url: detail.sourceUrl, icon: "console" },
                      detail.issuesUrl && { label: tr("Issues"), url: detail.issuesUrl, icon: "alert" },
                      detail.wikiUrl && { label: tr("Wiki"), url: detail.wikiUrl, icon: "file" },
                      detail.discordUrl && { label: "Discord", url: detail.discordUrl, icon: "message" },
                      { label: isMarket ? tr("View on Pumpkin Market") : tr("View on Modrinth"), url: detail.pageUrl, icon: "arrow" },
                    ].filter((one): one is { label: string; url: string; icon: string } => !!one)
                  : [];
                return (
                  <>
                    <header className="pj-head" data-catalog-id={hit.projectId}>
                      {icon ? (
                        <img className="pj-icon" src={icon} alt="" />
                      ) : (
                        <span className="pj-icon empty"><Icon name="archive" /></span>
                      )}
                      <div className="pj-title">
                        <h2>{title}</h2>
                        <p>{detail?.description ?? hit.description}</p>
                      </div>
                      <div className="pj-actions">
                        {supported ? (
                          <span className="catalog-fit ok"><Icon name="check" />{tr("Supports {0}", [selected.version])}</span>
                        ) : newest ? (
                          <span className="catalog-fit warn"><Icon name="alert" />{tr("Up to {0}", [newest])}</span>
                        ) : null}
                        {installButton}
                      </div>
                    </header>
                    <div className="pj-layout">
                    <div className="pj-main">
                    <SegmentedControl
                      className="project-tabs"
                      value={tab}
                      onChange={(next) => setProjectView((now) => (now ? { ...now, tab: next } : now))}
                      options={
                        isMarket
                          ? [
                              { value: "overview", label: tr("Overview") },
                              { value: "gallery", label: `${tr("Gallery")}${detail ? ` ${detail.gallery.length}` : ""}` },
                            ]
                          : [
                              { value: "overview", label: tr("Overview") },
                              { value: "gallery", label: `${tr("Gallery")}${detail ? ` ${detail.gallery.length}` : ""}` },
                              { value: "versions", label: `${tr("Version")}${versions ? ` ${versions.length}` : ""}` },
                              { value: "changelog", label: tr("Changelog") },
                            ]
                      }
                    />
                    <div className={`pj-body pj-${tab}`}>
                      {!detail ? (
                        <div className="catalog-card skeleton project-skeleton" />
                      ) : tab === "overview" ? (
                        detail.bodyHtml ? (
                          <article className="md-body" onClick={openBodyLink} dangerouslySetInnerHTML={{ __html: safeHtml(detail.bodyHtml) }} />
                        ) : (
                          <p className="muted">{tr("No description.")}</p>
                        )
                      ) : tab === "gallery" ? (
                        detail.gallery.length ? (
                          <div className="project-gallery">
                            {detail.gallery.map((shot, index) => (
                              <figure key={shot.url} onClick={() => setShotView({ list: detail.gallery, at: index })}>
                                <img src={shot.url} alt={shot.title ?? ""} loading="lazy" />
                                {(shot.title || shot.description) && (
                                  <figcaption>
                                    {shot.title && <strong>{shot.title}</strong>}
                                    {shot.description && <span>{shot.description}</span>}
                                  </figcaption>
                                )}
                              </figure>
                            ))}
                          </div>
                        ) : (
                          <EmptyState icon="map" title={tr("The gallery is empty.")} />
                        )
                      ) : tab === "versions" ? (
                        versions?.length ? (
                          <>
                          <List className="project-versions" columns="88px 72px" actionsWidth="150px">
                            {versions.slice(0, projectShown).map((one) => (
                              <ListRow
                                className={one.fits ? "" : "dim"}
                                key={one.id}
                                title={
                                  <>
                                    {one.name}
                                    <span className={`chip subtle pv-${one.channel}`}>{one.channel}</span>
                                    {one.fits && addons.some((have) => addonCards[have.fileName]?.projectId === hit.projectId && have.version === one.name) && <span className="chip subtle">{tr("Now")}</span>}
                                  </>
                                }
                                subtitle={
                                  <>
                                    <span className="pv-games">{versionSpan(one.gameVersions)}</span>
                                    <span className="catalog-loaders">{one.loaders.map(loaderChip)}</span>
                                  </>
                                }
                                meta={[
                                  <span key="when" className="pv-meta" data-tip={date(Math.floor(Date.parse(one.published) / 1000))}>{relativeTime(Math.floor(Date.parse(one.published) / 1000))}</span>,
                                  <span key="dl" className="pv-meta"><Icon name="import" />{compactCount(one.downloads)}</span>,
                                ]}
                                actions={
                                <button
                                  className="button secondary small"
                                  disabled={!one.fits || installing.has(hit.projectId)}
                                  data-tip={one.fits ? undefined : tr("Not compatible with this server ({0} · {1}).", [selected.core, selected.version])}
                                  onClick={() => void installVersion(hit, one)}
                                >
                                  {installedProjectIds.has(hit.projectId) ? tr("Use this version") : tr("Install")}</button>
                                }
                              />
                            ))}
                          </List>
                            {versions.length > projectShown && (
                              <button className="button ghost small project-more" onClick={() => setProjectShown((n) => n + 40)}>
                                {tr("More ({0})", [versions.length - projectShown])}
                              </button>
                            )}
                          </>
                        ) : (
                          <EmptyState icon="tag" title={versions ? tr("No versions listed.") : tr("Searching…")} />
                        )
                      ) : versions?.some((one) => one.changelogHtml) ? (
                        <div className="project-changelog">
                          {versions.filter((one) => one.changelogHtml).slice(0, projectShown).map((one) => (
                            <section key={one.id}>
                              <h3>
                                {one.name}
                                <span className={`chip subtle pv-${one.channel}`}>{one.channel}</span>
                                <small>{relativeTime(Math.floor(Date.parse(one.published) / 1000))}</small>
                              </h3>
                              <article className="md-body" onClick={openBodyLink} dangerouslySetInnerHTML={{ __html: safeHtml(one.changelogHtml) }} />
                            </section>
                          ))}
                          {versions.filter((one) => one.changelogHtml).length > projectShown && (
                            <button className="button ghost small project-more" onClick={() => setProjectShown((n) => n + 40)}>
                              {tr("More ({0})", [versions.filter((one) => one.changelogHtml).length - projectShown])}
                            </button>
                          )}
                        </div>
                      ) : (
                        <EmptyState icon="file" title={tr("No changelog provided.")} />
                      )}
                    </div>
                    </div>
                    <aside className="pj-side" aria-label={tr("About this project")}>
                      <section>
                        <h4>{tr("Compatibility")}</h4>
                        <div className="pj-chips catalog-loaders">
                          {sortLoaders(detail?.loaders ?? hit.loaders, selected.core).map(loaderChip)}
                        </div>
                        {gameVersions.length > 0 && <p className="pj-line"><Icon name="tag" />{versionSpan(gameVersions)}</p>}
                        {detail && sideLabel(detail) && (
                          <p className="pj-line">
                            <Icon name={sideLabel(detail)!.icon} />
                            {sideLabel(detail)!.text}
                          </p>
                        )}
                      </section>
                      <section>
                        <h4>{tr("Details")}</h4>
                        <dl className="pj-facts">
                          {((detail?.team.length ?? 0) > 0 || hit.author) && (
                            <div><dt>{tr("By")}</dt><dd>{(detail?.team.length ?? 0) > 0 ? detail!.team.join(", ") : hit.author}</dd></div>
                          )}
                          {(detail?.downloads ?? hit.downloads) != null && <div><dt>{tr("Downloads")}</dt><dd>{compactCount(detail?.downloads ?? hit.downloads ?? 0)}</dd></div>}
                          {(detail?.followers ?? hit.follows) != null && <div><dt>{tr("Followers")}</dt><dd>{compactCount(detail?.followers ?? hit.follows ?? 0)}</dd></div>}
                          {detail?.updated && (
                            <div><dt>{tr("Updated")}</dt><dd data-tip={date(Math.floor(Date.parse(detail.updated) / 1000))}>{relativeTime(Math.floor(Date.parse(detail.updated) / 1000))}</dd></div>
                          )}
                          {detail?.license && <div><dt>{tr("License")}</dt><dd>{detail.license}</dd></div>}
                        </dl>
                      </section>
                      {(detail?.categories ?? []).some((one) => !isLoaderName(one)) && (
                        <section>
                          <h4>{tr("Categories")}</h4>
                          <div className="pj-chips">
                            {(detail?.categories ?? []).filter((one) => !isLoaderName(one)).map((one) => {
                              const known = CATALOG_CATEGORIES.find((row) => row.id === one);
                              return <span className="chip subtle" key={one}>{known ? tr(known.label) : one}</span>;
                            })}
                          </div>
                        </section>
                      )}
                      {links.length > 0 && (
                        <section>
                          <h4>{tr("Links")}</h4>
                          <div className="pj-links">
                            {links.map((one) => (
                              <button type="button" className="pj-link" key={one.url} onClick={() => void openExternal(one.url)}>
                                <Icon name={one.icon} />
                                <span>{one.label}</span>
                                <Icon name="external" />
                              </button>
                            ))}
                          </div>
                        </section>
                      )}
                    </aside>
                    </div>
                  </>
                );
              })()}
            </div>
            ) : (
            <>
            <div className="browse-head">
              <button
                type="button"
                className="browse-back"
                aria-label={tr("Back")}
                data-tip={tr("Back")}
                onClick={() => setBrowseOpen(false)}
              >
                <Icon name="arrow-left" />
              </button>
              <h2>
                {browseKind === "modpack"
                  ? tr("Browse modpacks")
                  : browseKind === "datapack"
                    ? tr("Browse datapacks")
                  : selected.core === "Pumpkin"
                    ? tr("Pumpkin Market")
                  : addonKind(selected.core) === "plugin"
                    ? tr("Browse plugins")
                    : tr("Browse mods")}
              </h2>
              <form
                className="search browse-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (browseKind === "modpack") {
                    void searchPacks(catalogQuery);
                    return;
                  }
                  if (browseKind === "datapack") return;
                  void searchCatalog(catalogQuery, 0);
                }}
              >
                <Icon name="search" />
                <input
                  autoFocus
                  value={catalogQuery}
                  placeholder={browseKind === "modpack" ? tr("Search modpacks by name") : browseKind === "datapack" ? tr("Search datapacks by name") : tr("Search by name or function · leave empty for popular results")}
                  onChange={(event) => setCatalogQuery(event.target.value)}
                />
              </form>
            </div>
            {hasWorlds(selected.core) && selected.core !== "Pumpkin" && (
            <div className="extras-tabs browse-kinds">
              {[
                { id: "addon" as const, label: addonKind(selected.core) === "plugin" ? tr("Plugins") : tr("Mods") },
                ...(addonKind(selected.core) === "plugin" ? [] : [{ id: "modpack" as const, label: tr("Modpack") }]),
                { id: "datapack" as const, label: tr("Datapacks") },
              ].map((one) => (
                <button
                  key={one.id}
                  className={browseKind === one.id ? "chosen" : ""}
                  onClick={() => {
                    setBrowseKind(one.id);
                    if (one.id === "modpack" && !packHits.length) {
                      void searchPacks("");
                    }
                  }}
                >
                  {one.label}
                </button>
              ))}
            </div>
            )}
            {browseKind === "addon" && GEYSER_CORES.includes(selected.core) && (
              <div className="browse-bedrock">
                <span>
                  <strong>{tr("Bedrock players")}</strong>
                  {geyserInstalled
                    ? tr("Geyser and Floodgate are installed. Bedrock players join on this server's address, port 19132 (UDP). Open that port too if friends join from outside.")
                    : tr("Geyser lets phones, consoles and Windows Bedrock join this server; Floodgate lets them in without a Java account. Older server versions get ViaVersion too.")}
                </span>
                {geyserInstalled ? (
                  <span className="browse-bedrock-done"><Icon name="check" />{tr("Installed")}</span>
                ) : (
                  <button type="button" className="button small secondary" disabled={geyserBusy} data-tip={(geyserBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void installGeyser()}>
                    <Icon name={geyserBusy ? "clock" : "import"} />
                    {geyserBusy ? tr("Installing…") : tr("Add Geyser + Floodgate")}
                  </button>
                )}
              </div>
            )}
            {browseKind === "datapack" ? (
              <DatapackPanel serverId={selected.id} query={catalogQuery} onNotice={setNotice} />
            ) : browseKind === "modpack" ? (
              <div className="browse-main packs">
                {!onWeb && !onMonolink && (
                  <div className="pack-source">
                    <SegmentedControl
                      value={packSource}
                      onChange={(next) => {
                        setPackSource(next);
                        setPackHits([]);
                        if (next === "ftb" && !cfKeySet) return;
                        void searchPacks(catalogQuery, next);
                      }}
                      options={[
                        { value: "modrinth", label: "Modrinth" },
                        { value: "ftb", label: tr("FTB (CurseForge)") },
                      ]}
                    />
                    {packSource === "ftb" && cfKeySet && (
                      <button type="button" className="button ghost small" onClick={() => void saveCfKey("")}>
                        {tr("Remove CurseForge key")}
                      </button>
                    )}
                  </div>
                )}
                {packSource === "ftb" && !cfKeySet ? (
                  <div className="cf-key">
                    <strong>{tr("FTB packs need a CurseForge API key")}</strong>
                    <p>
                      {tr("CurseForge only lets apps search and download with a key of your own. It's free:")}
                    </p>
                    <ol>
                      <li>{tr("Sign in at console.curseforge.com with a CurseForge account.")}</li>
                      <li>{tr("Open API keys, and copy your key.")}</li>
                      <li>{tr("Paste it here. It's sealed on this PC and only sent to CurseForge.")}</li>
                    </ol>
                    <form
                      className="cf-key-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (cfKeyDraft.trim()) void saveCfKey(cfKeyDraft);
                      }}
                    >
                      <input
                        type="password"
                        autoComplete="off"
                        value={cfKeyDraft}
                        aria-label={tr("CurseForge API key")}
                        placeholder={tr("CurseForge API key")}
                        onChange={(event) => setCfKeyDraft(event.target.value)}
                      />
                      <button type="submit" className="button primary small" disabled={!cfKeyDraft.trim()} data-tip={(!cfKeyDraft.trim()) ? tr("Fill this in first.") : undefined}>
                        {tr("Save key")}
                      </button>
                      <button type="button" className="button ghost small" onClick={() => void openExternal("https://console.curseforge.com/")}>
                        <Icon name="external" />{tr("Open CurseForge console")}
                      </button>
                    </form>
                  </div>
                ) : packBusy ? (
                  <div className="catalog-grid">
                    {[1, 2, 3, 4].map((k) => <div className="catalog-card skeleton" key={k} />)}
                  </div>
                ) : packHits.length ? (
                  <div className="catalog-grid">
                    {packHits.map((hit) => (
                      <article className="catalog-card" key={hit.projectId}>
                        {hit.iconUrl ? (
                          <img className="catalog-icon" src={hit.iconUrl} alt="" loading="lazy" />
                        ) : (
                          <span className="catalog-icon empty"><Icon name="archive" /></span>
                        )}
                        <div className="catalog-main">
                          <div className="catalog-title">
                            <strong>{hit.title}</strong>
                            {hit.author && <span>{tr("by {0}", [hit.author])}</span>}
                          </div>
                          <p>{hit.description}</p>
                          <div className="catalog-facts">
                            {hit.downloads != null && <span><Icon name="import" />{compactCount(hit.downloads)}</span>}
                            {hit.follows != null && <span><Icon name="heart" />{compactCount(hit.follows)}</span>}
                          </div>
                        </div>
                        <div className="catalog-side">
                          <span />
                          <button
                            className="button primary small"
                            disabled={!!packGetting} data-tip={(packGetting) ? tr("Wait until it finishes.") : undefined}
                            onClick={() => {
                              setBrowseOpen(false);
                              setModal("mrpack");
                              void getPack(hit);
                            }}
                          >
                            {packGetting === hit.projectId ? tr("Downloading…") : tr("Download")}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <EmptyState icon="search" title={tr("No matching modpack found.")} />
                )}
              </div>
            ) : (
            <div className={`browse-body ${selected.core === "Pumpkin" ? "solo" : ""}`}>
              {selected.core !== "Pumpkin" && (
              <aside className="browse-rail">
                <div className="rail-group">
                  <h4>{tr("Category")}</h4>
                  <button
                    className={`rail-pill ${catalogCategories.length === 0 ? "on" : ""}`}
                    onClick={() => { setCatalogCategories([]); void searchCatalog(catalogQuery, 0, []); }}
                  >
                    <Icon name="grid" />{tr("All")}
                  </button>
                  {CATALOG_CATEGORIES.map((one) => (
                    <button
                      key={one.id}
                      className={`rail-pill ${catalogCategories[0] === one.id ? "on" : ""}`}
                      onClick={() => { setCatalogCategories([one.id]); void searchCatalog(catalogQuery, 0, [one.id]); }}
                    >
                      <Icon name={one.icon} />{tr(one.label)}
                    </button>
                  ))}
                </div>
                <div className="rail-group">
                  <h4>{tr("Version")}</h4>
                  <div className={`rail-versions ${browseVersionsOpen ? "open" : ""}`}>
                    {(browseVersionsOpen ? browseVersionList : browseVersionList.slice(0, 8)).map((version) => {
                      const on = catalogVersions.includes(version);
                      return (
                        <label key={version} className={on ? "on" : ""}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => {
                              const next = on ? catalogVersions.filter((one) => one !== version) : [...catalogVersions, version];
                              setCatalogVersions(next);
                              void searchCatalog(catalogQuery, 0, catalogCategories, catalogEnvironment, next, catalogLoader);
                            }}
                          />
                          <span>{version}</span>
                          {version === selected.version && <small>{tr("this server")}</small>}
                        </label>
                      );
                    })}
                  </div>
                  {browseVersionList.length > 8 && (
                    <button className="button ghost small rail-more" onClick={() => setBrowseVersionsOpen((open) => !open)}>
                      {browseVersionsOpen ? tr("Collapse") : tr("More ({0})", [browseVersionList.length - 8])}
                    </button>
                  )}
                </div>
              </aside>
              )}
              <div className="browse-main">
                {catalogBusy ? (
                  <div className="catalog-grid">
                    {[1, 2, 3, 4].map((n) => <div className="catalog-card skeleton" key={n} />)}
                  </div>
                ) : catalogHits.length ? (
                  <div className="catalog-grid">
                    {catalogHits.map((item) => {
                      const supported = item.versions.includes(selected.version);
                      const newest = item.versions.length ? [...releaseVersions(item.versions)].sort(compareVersions).at(-1) : null;
                      return (
                        <article
                          className="catalog-card opens"
                          key={`${item.source}-${item.projectId}`}
                          data-catalog-id={item.projectId}
                          onClick={(event) => {
                            if ((event.target as HTMLElement).closest("button, a")) return;
                            void openProject(item);
                          }}
                        >
                          {item.iconUrl ? (
                            <img className="catalog-icon" src={item.iconUrl} alt="" loading="lazy" />
                          ) : (
                            <span className="catalog-icon empty"><Icon name="archive" /></span>
                          )}
                          <div className="catalog-main">
                            <div className="catalog-title">
                              <strong>{item.title}</strong>
                              {item.author && <span>{tr("by {0}", [item.author])}</span>}
                            </div>
                            <p>{item.description}</p>
                            <div className="catalog-facts">
                              {item.downloads != null && <span data-tip={tr("Downloads")}><Icon name="import" />{compactCount(item.downloads)}</span>}
                              {item.follows != null && <span data-tip={tr("Followers")}><Icon name="heart" />{compactCount(item.follows)}</span>}
                              {item.updatedAt != null && <span data-tip={date(item.updatedAt)}><Icon name="clock" />{relativeTime(item.updatedAt)}</span>}
                              {item.versions.length > 0 && <span data-tip={tr("Minecraft versions")}><Icon name="layers" />{versionSpan(item.versions)}</span>}
                            </div>
                            {item.loaders.length > 0 && (
                              <div className="catalog-loaders">
                                {sortLoaders(item.loaders, selected.core).slice(0, 5).map(loaderChip)}
                                {item.loaders.length > 5 && <b>+{item.loaders.length - 5}</b>}
                              </div>
                            )}
                          </div>
                          <div className="catalog-side">
                            {supported ? (
                              <span className="catalog-fit ok"><Icon name="check" />{tr("Supports {0}", [selected.version])}</span>
                            ) : newest ? (
                              <span className="catalog-fit warn"><Icon name="alert" />{tr("Up to {0}", [newest])}</span>
                            ) : (
                              <span />
                            )}
                            {installedProjectIds.has(item.projectId) ? (
                              <span className="catalog-done">
                                <Icon name="check" />
                                {tr("Installed")}
                              </span>
                            ) : installing.has(item.projectId) ? (
                              <button className="button secondary small installing" disabled>
                                {installProgressLabel(item.projectId)
                                  ? tr("Downloading {0}", [installProgressLabel(item.projectId)])
                                  : tr("Installing…")}</button>
                            ) : item.installable ? (
                              <button
                                className="button primary small"
                                onClick={() => void installWithDependencies(item)}
                              >
                                {tr("Install")}</button>
                            ) : (
                              <button
                                className="button ghost small"
                                onClick={() => void openExternal(item.pageUrl)}
                              >
                                {tr("Open page")}</button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <EmptyState
                    icon="search"
                    title={tr("No matching items found.")}
                    hint={tr("Try a shorter search or broaden the version and category filters on the left.")}
                  />
                )}
                <div className="browse-pager">
                  <button
                    className="button ghost small"
                    disabled={catalogPage === 0 || catalogBusy} data-tip={(catalogPage === 0 || catalogBusy) ? (catalogBusy ? tr("Wait until it finishes.") : catalogPage === 0 ? tr("This is the first page.") : undefined) : undefined}
                    onClick={() => void searchCatalog(catalogQuery, catalogPage - 1)}
                  >
                    {tr("Previous")}</button>
                  <span>{catalogPage + 1}{tr("suffix.page")}</span>
                  <button
                    className="button ghost small"
                    disabled={!catalogMore || catalogBusy} data-tip={(!catalogMore || catalogBusy) ? (catalogBusy ? tr("Wait until it finishes.") : !catalogMore ? tr("This is the last page.") : undefined) : undefined}
                    onClick={() => void searchCatalog(catalogQuery, catalogPage + 1)}
                  >
                    {tr("Next")}</button>
                </div>
              </div>
            </div>
            )}
            </>
            )}
        </div>
  ) : null;
  const percent =
    download?.stage === "installing"
      ? null
      : download?.total
        ? Math.min(
            100,
            Math.round(((download.received ?? 0) / download.total) * 100),
          )
        : null;

  const lagCardView = () => selected && (
    <Card
      className="lag-card"
      title={tr("Lag diagnosis")}
      aside={
        lagReport ? (
          !lagReport.hasLive ? (
            <Badge tone="subtle">{tr("No add-on")}</Badge>
          ) : lagReport.lagging ? (
            <Badge tone="danger">{tr("Lagging")}{lagReport.tps != null ? ` · ${lagReport.tps.toFixed(1)} TPS` : ""}</Badge>
          ) : (
            <Badge tone="ok">{tr("Smooth")}{lagReport.tps != null ? ` · ${lagReport.tps.toFixed(1)} TPS` : ""}</Badge>
          )
        ) : (
          <Badge tone="subtle">{tr("Checking")}</Badge>
        )
      }
    >
      {!lagReport ? (
        <p className="muted lag-note">{tr("Collecting server and system metrics.")}</p>
      ) : (
        <>
          {!lagReport.hasLive && (
            <p className="muted lag-note">
              {tr("Monolab {0} is required to view server details (entities, chunks and heap). Only memory settings and CPU have been checked.", [addon?.kind ?? tr("add-on")])}
            </p>
          )}
          {lagReport.findings.length === 0 ? (
            <p className="muted lag-note">
              {lagReport.lagging
                ? tr("No cause found inside the server. A plugin or mod may be responsible. Try disabling recent additions one at a time, or use the spark profiler to find what's slowing down ticks.")
                : tr("If TPS drops, the cause appears here.")}
            </p>
          ) : (
            <List variant="box" className="lag-list">
              {lagReport.findings.map((one, index) => {
                const line = lagLine(one);
                const action = line.action;
                const key = `lag-${index}`;
                return (
                  <ListRow
                    key={key}
                    className={`lag-row ${one.level}`}
                    leading={<span className="lag-mark" aria-hidden="true" />}
                    title={line.title}
                    subtitle={line.detail || undefined}
                    actions={action && (
                      <button
                        type="button"
                        className={`button small ${action.kind === "console" ? "danger" : "ghost"} ${action.kind === "copy" ? "copy-mark" : ""} ${copiedKey === key ? "done" : ""}`}
                        onClick={() => void runLagAction(action, key)}
                      >
                        {action.kind === "copy" && <Icon name={copiedKey === key ? "check" : "copy"} />}
                        {action.kind === "overview"
                          ? tr("Open overview")
                          : action.kind === "properties"
                            ? tr("Open server settings")
                            : action.kind === "copy"
                              ? tr("Copy command")
                              : tr("Remove")}
                      </button>
                    )}
                  />
                );
              })}
            </List>
          )}
          {lagReport.spark && (lagReport.spark.available || lagReport.spark.installable || selected.core === "Paper" || selected.core === "Purpur" || selected.core === "Folia" || selected.core === "Leaf") && (
            <div className="spark-row">
              <div className="lag-body">
                <strong>{tr("spark profiler")}</strong>
                <small>
                  {lagReport.spark.available
                    ? sparkOpen
                      ? tr("Profiling until you press Stop.")
                      : sparkBusy
                      ? tr("Profiling… The results link will appear here in 30 seconds.")
                      : tr("Profiles for 30 seconds to find plugins or mods slowing down ticks. View the results on the spark website.")
                    : lagReport.spark.installable
                      ? tr("Not installed yet. Install it to see which mods are slowing down ticks. Applies on the next start.")
                      : tr("Included with Paper 1.21 and later. For this version, add spark to the plugins folder manually.")}
                  {sparkReport && !sparkBusy && (
                    <> · {tr("Last result")} {relativeTime(Math.floor(sparkReport.at / 1000))}</>
                  )}
                </small>
              </div>
              {lagReport.spark.available ? (
                <div className="spark-actions">
                  {sparkReport && (
                    <button type="button" className="button small ghost" onClick={() => void openExternal(sparkReport.url)}>
                      <Icon name="arrow" />{tr("View results")}
                    </button>
                  )}
                  {sparkOpen ? (
                    <button type="button" className="button small secondary" onClick={() => void stopSpark()}>
                      <Icon name="stop" />{tr("Stop and get results")}
                    </button>
                  ) : (
                    <>
                      <button type="button" className="button small ghost" disabled={sparkBusy} data-tip={tr("Profile until you press Stop")} onClick={() => void startSpark(false)}>
                        <Icon name="play" />{tr("Start")}
                      </button>
                      <button type="button" className="button small secondary" disabled={sparkBusy} data-tip={(sparkBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void startSpark()}>
                        <Icon name={sparkBusy ? "clock" : "gauge"} />{sparkBusy ? tr("Profiling") : tr("Profile for 30 s")}
                      </button>
                    </>
                  )}
                </div>
              ) : lagReport.spark.installable ? (
                <button type="button" className="button small secondary" onClick={() => void installSpark()}>
                  <Icon name="import" />{tr("Install spark")}
                </button>
              ) : (
                <button type="button" className="button small ghost" onClick={() => void openExternal("https://spark.lucko.me/download")}>
                  {tr("Download")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );

  const sidePanel = page === "instance" && tool === "console" && !sideClosed;
  /** The add-on strip: install or update Monolab's add-on. Monitor and Studio both need it. */
  const addonStrip = (missing: string) =>
    addon?.supported && (!addon.installed || addon.needsUpdate) && (
            <div className="addon-strip">
              <span className="addon-strip-name">
                Monolab {addon.kind}
              </span>
              {addon.installed ? (
                <>
                  <span className="addon-on">
                    <Icon name="check" />v{addon.installedVersion}
                  </span>
                  {addon.needsUpdate && addon.running && <span className="muted">{tr("Stop the server to update the add-on.")}</span>}
                  {addon.needsUpdate && (
                    <button
                      className="button primary small"
                      disabled={addon.running} data-tip={(addon.running) ? tr("Stop the server first.") : undefined}
                      onClick={() => void installAddon()}
                    >
                      v{addon.latestVersion}{tr(": Update")}</button>
                  )}
                  <button aria-label={tr("Remove")}
                    className="icon-button"
                    disabled={addon.running}
                    data-tip={tr("Remove")}
                    onClick={() => void removeAddon()}
                  >
                    <Icon name="trash" />
                  </button>
                </>
              ) : (
                <>
                  <span className="muted">
                    {addon.running
                      ? tr("Stop the server first.")
                      : missing}
                  </span>
                  <button
                    className="button primary small"
                    disabled={addon.running} data-tip={(addon.running) ? tr("Stop the server first.") : undefined}
                    onClick={() => void installAddon()}
                  >
                    <Icon name="plus" />
                    {tr("Install")}</button>
                </>
              )}
            </div>
          );
  /** The ⋯ menu beside the run buttons: what the header doesn't need in view all the time. */
  const openRunMenu = (event: React.MouseEvent<HTMLElement>, items: ContextItem[]) => {
    const box = event.currentTarget.getBoundingClientRect();
    setContextMenu({ x: box.left, y: box.bottom + 4, items });
  };
  /** The rail button lit for the page shown: the rest of Server settings counts as Server settings, the terminal as the console. */
  const railOn = (id: Tool) => tool === id || (id === "properties" && tool === "config") || ((id === "console" || id === "overview") && tool === "shell");
  const settingsAreas =
    configTabs.length > 0 ? (
      <FilterTabs
        value={tool === "config" ? configTab : "game"}
        onChange={(next) => {
          if (next === "game") return void loadTool("properties");
          setConfigTab(next as ConfigTab);
          void loadTool("config");
        }}
        label={tr("Server settings")}
        options={[{ value: "game", label: tr("Game settings") }, ...configTabs]}
      />
    ) : null;
  const runControls = selected ? (
  <div className="wb-run">
    {onMonolink && teamHere.length > 0 && (
      <span className="wb-icon ghost share-button live team-here" role="status" data-tip={tr("On this server now: {0}", [teamHere.map((one) => (one === "host" ? tr("the host") : one)).join(", ")])}>
        <Icon name="users" />
        <b>{teamHere.length}</b>
      </span>
    )}
    {selected.status === "stopped" && selected.unreachable && selected.remoteHost ? (
      <button type="button" className="button secondary wb-pill" onClick={() => void retrySsh(selected.remoteHost)}>
        <Icon name="refresh" />
        {tr("Retry connection")}
      </button>
    ) : selected.status === "stopped" ? (
      <button
        type="button"
        className="button primary wb-pill"
        disabled={!!selected.checking || !!selected.unreachable || !!selected.missing}
        data-tip={
          selected.missing
            ? tr("The server folder is missing.")
            : selected.unreachable
              ? tr("The server can't be reached right now.")
              : selected.checking
                ? tr("Checking the server…")
                : undefined
        }
        onClick={() => void toggle(selected)}
      >
        <Icon name="play" />
        {t("card.start")}
      </button>
    ) : (
      <>
        <button
          type="button"
          className="button secondary wb-pill"
          disabled={selected.status === "stopping"}
          data-tip={selected.status === "stopping" ? tr("It's stopping already.") : tr("Stops the server, then starts it again.")}
          onClick={() => void restartInstance(selected)}
        >
          <Icon name="restart" />
          {tr("Restart")}
        </button>
        <span className="wb-split">
          <button
            type="button"
            className="button secondary wb-pill"
            disabled={selected.status === "stopping"}
            data-tip={selected.status === "stopping" ? tr("It's stopping already.") : undefined}
            onClick={() => void toggle(selected)}
          >
            <Icon name="stop" />
            {selected.status === "stopping" ? t("status.stopping") : t("card.stop")}
          </button>
          <button
            type="button"
            className="button secondary wb-pill wb-split-more"
            aria-label={tr("More ways to stop")}
            data-tip={tr("More ways to stop")}
            onClick={(event) =>
              openRunMenu(event, [
                {
                  label: tr("Force stop"),
                  icon: "force-stop",
                  danger: true,
                  onSelect: () => void forceStop(selected),
                },
              ])
            }
          >
            <Icon name="chevron" />
          </button>
        </span>
      </>
    )}
    {((!onWeb && !selected.remoteHost && !selected.panelHost) || !onNode) && (
      <button
        type="button"
        className="wb-icon ghost"
        aria-label={tr("More")}
        data-tip={tr("More")}
        onClick={(event) =>
          openRunMenu(event, [
            ...(!onWeb && !selected.remoteHost && !selected.panelHost ? [{ label: t("card.folder"), icon: "folder", onSelect: () => void openServerFolder(selected) }] : []),
            // A monolab-node starts and stops servers but can't rename them.
            ...(!onNode ? [{ label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(selected) }] : []),
          ])
        }
      >
        <Icon name="dots" />
      </button>
    )}
  </div>
  ) : null;

  const manage = selected && (
    <>
      {toolLoading && (
        <div className="tool-loading">
          {[1, 2, 3, 4].map((n) => (
            <div className="skeleton-row" key={n} />
          ))}
        </div>
      )}
      {updatePlan && selected && (
        <UpdateDialog
          rows={updatePlan}
          busy={updateBusy}
          listVersions={(projectId, kind) => commands.listAddonVersions(selected.id, projectId, kind)}
          onCancel={() => !updateBusy && setUpdatePlan(null)}
          onApply={(choices) => void runUpdatePlan(choices)}
        />
      )}
      {versionPick && selected && (
        <VersionDialog
          title={versionPick.title}
          iconUrl={versionPick.iconUrl}
          currentFile={versionPick.addon.fileName}
          versions={versionPick.list}
          gameVersion={selected.version}
          busy={dialogBusy}
          onCancel={() => !dialogBusy && setVersionPick(null)}
          onSwap={(version) => void swapVersion(version)}
        />
      )}
      {/* Every server page starts with its name (pages that draw their own head carry it there). */}
      {!toolLoading && !OWN_TITLE.has(tool) && (
        <div className="wb-head tool-title">
          <h1>{(selected.panelHost ? panelNav : instanceNav).find((one) => one.id === tool)?.label ?? ""}</h1>
        </div>
      )}
      {!toolLoading && tool === "console" && (
        <div className="tool-content overview-console">
          <div className="console-split">
          <div className="console-main">
          <div className="wb-head live-head">
            <h1>{tr("Console")}</h1>
            <ConsoleLevels serverId={selected.id} value={consoleLevel} onChange={setConsoleLevel} />
            <span className="live-spacer" />
            {!onWeb && !selected.panelHost && (
              <button type="button" className="button ghost small" data-tip={tr("A command line in the server folder")} onClick={() => void loadTool("shell")}>
                <Icon name="terminal" />
                {tr("Open terminal")}
              </button>
            )}
            <label className="search console-search wb-search-field">
              <Icon name="search" />
              <input
                value={consoleFilter}
                onChange={(event) => setConsoleFilter(event.target.value)}
                placeholder={tr("Search logs")}
              />
              <SavedSearches query={consoleFilter} onPick={setConsoleFilter} />
            </label>
            {sideClosed && (
              <button type="button" className="wb-icon" aria-label={tr("Show status panel")} data-tip={tr("Show status panel")} onClick={() => closeSide(false)}>
                <Icon name="panel-right" />
              </button>
            )}
          </div>
          <div className="wb-console-box">
          <ConsoleOutput serverId={selected.id} filter={consoleFilter} level={consoleLevel} />
          <form
            className="console-input wb-console-input"
            onSubmit={(event) => {
              event.preventDefault();
              setHistoryIndex(-1);
              void sendConsoleCommand();
            }}
          >
            <div className="console-command-field">
              <input
                ref={commandInputRef}
                value={command}
                className={commandColored ? "colored" : undefined}
                onScroll={syncCommandGhost}
                onSelect={syncCommandGhost}
                onChange={(event) => {
                  setCommand(event.target.value);
                  setHistoryIndex(-1);
                  setHeldHints(null);
                  setHintAt(0);
                }}
                onKeyDown={(event) => {
                  const list = shownHints.filter((one) => one.text);
                  const atEnd =
                    event.currentTarget.selectionStart === command.length &&
                    event.currentTarget.selectionEnd === command.length;
                  if (
                    // Tab takes the ghost when it is the only choice (several keep cycling below);
                    // → at the end of the line always takes it.
                    ((event.key === "Tab" && list.length === 1 && !heldHints) ||
                      (event.key === "ArrowRight" && atEnd)) &&
                    !event.shiftKey &&
                    takeCommandGhost()
                  ) {
                    event.preventDefault();
                    return;
                  }
                  if (event.key === "Tab" && list.length) {
                    event.preventDefault();
                    const next = heldHints ? (hintAt + 1) % list.length : hintAt;
                    setHeldHints(list);
                    setHintAt(next);
                    putCommand(list[next].text);
                    return;
                  }
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                  if (list.length) {
                    event.preventDefault();
                    const step = event.key === "ArrowUp" ? -1 : 1;
                    setHeldHints(list);
                    setHintAt((at) => (at + step + list.length) % list.length);
                    return;
                  }
                  if (!consoleHistory.length) return;
                  event.preventDefault();
                  const next =
                    event.key === "ArrowUp"
                      ? Math.min(historyIndex + 1, consoleHistory.length - 1)
                      : historyIndex - 1;
                  setHistoryIndex(next);
                  setCommand(next < 0 ? "" : consoleHistory[next]);
                }}
                placeholder={
                  tr("Type a command · Tab to autocomplete")
                }
                disabled={selected.status !== "running"} data-tip={(selected.status !== "running") ? tr("Start the server first.") : undefined}
              />
              {(commandGhost || commandColored) && (
                <div className="console-ghost" ref={commandGhostRef} aria-hidden="true">
                  {commandColored ? (
                    consoleTokens(command).map((one, at) => (
                      <span key={at} className={`console-token ${one.kind}`}>
                        {one.text}
                      </span>
                    ))
                  ) : (
                    <span className="console-ghost-typed">{command}</span>
                  )}
                  <span className="console-ghost-rest">{commandGhost}</span>
                </div>
              )}
            </div>
            {shownHints.length > 0 && selected.status === "running" && (
              <div className="console-hints">
                {shownHints.map((one, index) => (
                  <button
                    type="button"
                    key={one.text || one.hint}
                    className={index === hintAt && one.text ? "first" : ""}
                    disabled={!one.text} data-tip={(!one.text) ? tr("Fill this in first.") : undefined}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      setHeldHints(shownHints.filter((two) => two.text));
                      setHintAt(index);
                      putCommand(one.text);
                    }}
                  >
                    <span>{one.text}</span>
                    <em>{one.hint}</em>
                  </button>
                ))}
              </div>
            )}
            <button
              className="wb-send"
              aria-label={tr("Send")}
              data-tip={tr("Send")}
              disabled={selected.status !== "running"}
            >
              <Icon name="arrow-up" />
            </button>
          </form>
          </div>
          </div>
          {!wide && <ServerStats server={{ id: selected.id, name: selected.name, panelHost: selected.panelHost, maxMemoryMib: selected.maxMemoryMib, port: selected.port, status: selected.status, uptimeSeconds: selected.uptimeSeconds }} onOpenPlayer={() => void loadTool("players")} onOpenTool={(next) => void (next === "disk" ? loadTool("monitor").then(() => setDiskOpen(true)) : loadTool(next))} />}
          </div>
        </div>
      )}
      {!toolLoading && tool === "overview" && (
        <OverviewPage
          key={`${selected.id}:${launchGen}`}
          server={selected}
          panelName={selected.panelHost ? panelHosts[selected.panelHost] : undefined}
          onVersion={() => void openVersionDialog()}
        />
      )}
      {!toolLoading && tool === "properties" && (
        <PropertiesPage
          key={selected.id}
          server={selected}
          tab={propsTab}
          onTab={setPropsTab}
          icon={serverIcons[selected.id]}
          onIcon={(icon) => setServerIcons((current) => ({ ...current, [selected.id]: icon }))}
          onImport={() => setCompareOpen("props")}
          areas={settingsAreas}
          onRetry={(host) => void retrySsh(host)}
          reload={propsReload}
        />
      )}
      {!toolLoading && tool === "files" && (() => {
        const locked = false;
        const query = fileQuery.trim().toLowerCase();
        const treeSort = (list: readonly BrowseEntry[]) =>
          [...list].sort((left, right) => Number(right.isDir) - Number(left.isDir) || left.name.localeCompare(right.name));
        const rowDirty = (path: string) =>
          (path === activeFile && fileContent !== fileSaved) ||
          (() => {
            const kept = tabBuffers.current.get(path);
            return (!!kept && kept.content !== kept.saved) || nbtDirty(path);
          })();
        const treeRow = (entry: BrowseEntry, depth: number, sub?: string) => {
          const open = entry.isDir && treeOpen.has(entry.path);
          const openable = entry.isDir || entry.editable || isImage(entry.name) || isViewable(entry.name);
          return (
            <div
              key={entry.path}
              role="treeitem"
              aria-expanded={entry.isDir ? open : undefined}
              aria-selected={entry.path === activeFile}
              className={`ft-row${entry.path === activeFile ? " on" : ""}${pickedFiles.has(entry.path) ? " picked" : ""}${entry.isDir && entry.path === browsePath ? " here" : ""}${openable ? "" : " locked"}`}
              data-path={entry.path}
              style={{ "--depth": depth } as CSSProperties}
            >
              <button
                type="button"
                className="ft-main"
                title={openable ? entry.path : tr("This isn't a text file, so it can't be opened here. You can still download it.")}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey) {
                    setPickedFiles((now) => {
                      const next = new Set(now);
                      if (next.has(entry.path)) next.delete(entry.path);
                      else next.add(entry.path);
                      return next;
                    });
                    return;
                  }
                  setPickedFiles(new Set());
                  if (entry.isDir) void toggleTreeFolder(entry.path);
                  else if (openable) void openFile(entry.path);
                }}
              >
                <span className={`ft-chev${open ? " open" : ""}`} aria-hidden>{entry.isDir && <Icon name="chevron" />}</span>
                <Icon name={fileIcon(entry)} />
                <span className="ft-name">{entry.name}</span>
                {sub && <small className="ft-sub">{sub}</small>}
                {(() => {
                  const editors = editorsOf(openFiles, entry.path, entry.isDir);
                  if (!editors.length) return null;
                  const names = editors.map(personLabel).join(", ");
                  return (
                    <span
                      className={`ft-editing${entry.isDir ? " inside" : ""}`}
                      role="img"
                      aria-label={entry.isDir ? tr("Editing in this folder: {0}", [names]) : tr("Editing: {0}", [names])}
                      data-tip={entry.isDir ? tr("Editing in this folder: {0}", [names]) : tr("Editing: {0}", [names])}
                    >
                      <Icon name="pencil" />
                      {editors.length > 1 && <small>{editors.length}</small>}
                    </span>
                  );
                })()}
                {rowDirty(entry.path) && <i className="ide-dot" aria-label={tr("Unsaved")} />}
              </button>
            </div>
          );
        };
        const treeRows = (path: string, depth: number): ReactNode[] => {
          const kids = treeKids[path];
          if (!kids) return depth ? [<div key={`${path}:wait`} className="ft-note" style={{ "--depth": depth } as CSSProperties}>{tr("Loading…")}</div>] : [];
          if (!kids.length && depth) return [<div key={`${path}:empty`} className="ft-note" style={{ "--depth": depth } as CSSProperties}>{tr("Empty")}</div>];
          const out: ReactNode[] = [];
          for (const entry of treeSort(kids)) {
            out.push(treeRow(entry, depth));
            if (entry.isDir && treeOpen.has(entry.path)) out.push(...treeRows(entry.path, depth + 1));
          }
          const total = treeTotal[path] ?? kids.length;
          if (kids.length < total) {
            out.push(
              <button key={`${path}:more`} type="button" className="ft-more" style={{ "--depth": depth } as CSSProperties} onClick={() => void moreTreeRows(path)}>
                {tr("Show more · {0} left", [total - kids.length])}
              </button>,
            );
          }
          return out;
        };
        const found = query
          ? treeSort(Object.values(treeKids).flat().filter((entry) => entry.name.toLowerCase().includes(query))).slice(0, 300)
          : [];
        fileDropRef.current = { browsePath, activeFile, locked };
        const canDrop = !locked;
        return (
        <div
          className={`tool-content file-page ${dropping ? "dropping" : ""}`}
          onDragOver={(event) => {
            if (!onWeb || !canDrop) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!onWeb) return;
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDropping(false);
          }}
          onDrop={(event) => {
            if (!onWeb || !canDrop) return;
            event.preventDefault();
            setDropping(false);
            void addDroppedWebFiles([...event.dataTransfer.files]);
          }}
        >
          {dropping && canDrop && (
            <div className="drop-veil">
              <Icon name="import" />
              <strong>{tr("Drop here to add to this folder")}</strong>
              <small>{browsePath ? `/${browsePath}` : selected.name}</small>
            </div>
          )}
          <div className="ide files-ide with-split" style={widthVar("--side-w", explorerPane.width)}>
            <aside className="ide-explorer ft" aria-label={tr("Explorer")}>
              <div className="ide-explorer-head">
                <span>{tr("Explorer")}</span>
                {/* One "New ▾" for files, folders and uploads, then refresh; the rest under ⋯ (T7). */}
                <DropdownMenu
                  trigger={
                    <button className="button secondary small ft-new" disabled={locked} data-tip={locked ? tr("Files can't be changed while the server is busy.") : undefined}>
                      <Icon name="plus" />
                      {tr("Create new")}
                      <Icon name="chevron" />
                    </button>
                  }
                  items={[
                    { label: tr("New file"), icon: "file", onSelect: () => void newFileHere() },
                    { label: tr("New folder"), icon: "folder", onSelect: () => void newFolderHere() },
                    { label: tr("Upload files"), icon: "import", onSelect: () => void addFilesHere() },
                    ...(onWeb ? [] : [{ label: tr("Upload folder"), icon: "folder", onSelect: () => void addFolderHere() }]),
                  ]}
                />
                <DropdownMenu
                  trigger={
                    <button className="icon-button" aria-label={tr("More")} data-tip={tr("More")}>
                      <Icon name="dots" />
                    </button>
                  }
                  items={[
                    ...(onWeb || selected.remoteHost || selected.panelHost
                      ? []
                      : [{
                          label: tr("Open in Explorer"),
                          icon: "archive",
                          onSelect: () => {
                            void commands.openServerFolder(selected.id, browsePath || null).catch((cause) => setError(String(cause)));
                          },
                        }]),
                    { label: tr("Deleted files"), icon: "trash", hint: tr("Restore or delete for good"), onSelect: () => void openTrash() },
                  ]}
                />
                <button className="icon-button" aria-label={tr("Refresh")} data-tip={tr("Refresh")} onClick={() => void browseTo(browsePath)}>
                  <Icon name="refresh" />
                </button>
              </div>
              <SearchField className="ft-search" value={fileQuery} onChange={setFileQuery} placeholder={tr("Find a file")} />
              <button
                type="button"
                className={`ide-explorer-path ft-root${browsePath ? "" : " here"}`}
                title={browsePath ? tr("New files go to {0}", [`/${browsePath}`]) : selected.name}
                onClick={() => void browseTo("")}
              >
                <Icon name="home" />
                <span>{selected.name}</span>
                {browsePath && <small>/{browsePath}</small>}
              </button>
              <div className="ide-explorer-list ft-list" role="tree" aria-label={selected.name}>
                {query ? (
                  found.length ? (
                    found.map((entry) => treeRow(entry, 0, parentOf(entry.path) || undefined))
                  ) : (
                    <p className="muted ft-empty">{tr("No matching files among the open folders.")}</p>
                  )
                ) : treeKids[""] && !treeKids[""].length ? (
                  <p className="muted ft-empty">{tr("This folder is empty.")}</p>
                ) : (
                  treeRows("", 0)
                )}
              </div>
              {pickedFiles.size > 1 && (
                <div className="ft-picked" role="toolbar" aria-label={tr("Selected files")}>
                  <strong>{tr("{0} selected", [pickedFiles.size])}</strong>
                  <button className="icon-button" aria-label={tr("Compress")} data-tip={tr("Compress")} onClick={() => void zipEntries([...pickedFiles])}>
                    <Icon name="archive" />
                  </button>
                  <button className="icon-button danger" aria-label={tr("Move to trash")} data-tip={tr("Move to trash")} disabled={locked} onClick={() => void trashPicked()}>
                    <Icon name="trash" />
                  </button>
                  <button className="icon-button" aria-label={tr("Deselect")} data-tip={tr("Deselect")} onClick={() => setPickedFiles(new Set())}>
                    <Icon name="close" />
                  </button>
                </div>
              )}
            </aside>
            <Splitter pane={explorerPane} side="left" label={tr("Resize the explorer")} />
            {activeFile ? (
              <section className="ide-main">
                <EditingChip key={`${selected.id}:${activeFile}`} serverId={selected.id} path={activeFile} />
                <div className="ide-tabs" role="tablist">
                  {openTabs.map((path) => {
                    const on = path === activeFile;
                    const kept = on ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(path);
                    const dirty = (!!kept && kept.content !== kept.saved) || nbtDirty(path);
                    return (
                      <div
                        key={path}
                        role="tab"
                        aria-selected={on}
                        className={`ide-tab ${on ? "on" : ""} ${dirty ? "dirty" : ""}`}
                        data-tab={path}
                        title={path}
                        onClick={() => switchTab(path)}
                        onAuxClick={(event) => {
                          if (event.button === 1) void closeTab(path);
                        }}
                      >
                        <Icon name={isImage(path) ? "image" : "file"} />
                        <span>{path.split("/").pop()}</span>
                        <button
                          className="ide-tab-close"
                          aria-label={tr("Close")}
                          onClick={(event) => {
                            event.stopPropagation();
                            void closeTab(path);
                          }}
                        >
                          <i className="ide-dot" aria-hidden />
                          <Icon name="close" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="ide-crumbs">
                  <button onClick={() => void goFolder("")}>{selected.name}</button>
                  {activeFile
                    .split("!/")[0]
                    .split("/")
                    .slice(0, -1)
                    .map((piece, at, all) => (
                      <button key={`${piece}-${at}`} onClick={() => void goFolder(all.slice(0, at + 1).join("/"))}>
                        <Icon name="chevron" />
                        {piece}
                      </button>
                    ))}
                  <span>
                    <Icon name="chevron" />
                    {activeFile.includes("!/") ? activeFile.slice(activeFile.lastIndexOf("/", activeFile.indexOf("!/")) + 1) : activeFile.split("/").pop()}
                  </span>
                  {(locked || fileView) && <span className="chip subtle">{tr("Read-only")}</span>}
                  <span className="ide-crumbs-gap" />
                  {/\.bbmodel$/i.test(activeFile) && (
                    <button className="ide-action" onClick={() => setModelShown((now) => !now)}>
                      <Icon name={modelShown ? "file" : "box"} />
                      {modelShown ? tr("Show code") : tr("3D view")}
                    </button>
                  )}
                  {!fileImage && !fileView && !locked && fileContent !== fileSaved && (
                    <>
                      <button className="ide-action" onClick={() => setFileContent(fileSaved)}>
                        <Icon name="undo" />
                        {tr("Roll back")}
                      </button>
                      <button className="ide-action strong" onClick={() => void saveFile()} data-tip="Ctrl+S">
                        {tr("Save")}
                      </button>
                    </>
                  )}
                  {dirtyTabs().length > 1 && (
                    <button className="ide-action" onClick={() => void saveAllTabs()} data-tip="Ctrl+Shift+S">
                      {tr("Save all ({0})", [dirtyTabs().length])}
                    </button>
                  )}
                  <button
                    className="ide-action icon"
                    aria-label={tr("Close all files")}
                    data-tip={tr("Close all files")}
                    onClick={() => void closeFile()}
                  >
                    <Icon name="close" />
                  </button>
                </div>
                <div className="ide-body">
                  {nbtTabs.current.has(activeFile) ? (
                    <NbtEditor
                      key={nbtTabs.current.get(activeFile)?.session}
                      path={activeFile}
                      serverId={selected.id}
                      session={nbtTabs.current.get(activeFile)?.session ?? ""}
                      running={selected.status === "running" || selected.status === "starting"}
                      onDirty={(dirty) => {
                        const tab = nbtTabs.current.get(activeFile);
                        if (tab && tab.dirty !== dirty) {
                          tab.dirty = dirty;
                          setNbtTick((tick) => tick + 1);
                        }
                      }}
                      onError={(message) => setError(message)}
                      onNotice={(message) => setNotice(message)}
                      confirm={confirmAction}
                    />
                  ) : fileImage ? (
                    <TextureView serverId={selected.id} path={activeFile} src={fileImage} />
                  ) : modelShown && /\.bbmodel$/i.test(activeFile) ? (
                    <Suspense fallback={null}>
                      <ModelView source={fileContent} />
                    </Suspense>
                  ) : fileView?.kind === "image" ? (
                    <div className="file-view-image"><img src={fileView.text} alt={activeFile.split("/").pop()} /></div>
                  ) : fileView?.kind === "archive" ? (
                    <div className="file-view-archive">
                      <List variant="plain" density="compact">
                        {fileView.entries.map((entry) => (
                          <ListRow
                            key={entry.path}
                            onClick={() => void openFile(`${activeFile}!/${entry.path}`)}
                            leading={<Icon name={isImage(entry.path) ? "image" : /\.(jar|zip)$/i.test(entry.path) ? "archive" : "file"} />}
                            title={entry.path}
                            meta={fileSize(entry.size)}
                          />
                        ))}
                      </List>
                    </div>
                  ) : (
                    <Suspense fallback={null}>
                    <CodeEditor
                      key={activeFile}
                      path={fileView?.kind === "text" ? activeFile.replace(/\.gz$/i, "") : fileView ? `${activeFile}.view` : activeFile}
                      value={fileContent}
                      readOnly={locked || !!fileView}
                      onChange={setFileContent}
                      onSave={() => {
                        if (!locked && !fileView) void saveFile();
                      }}
                      onSaveAll={() => {
                        if (!locked) void saveAllTabs();
                      }}
                      onCursor={setEditorCursor}
                      glyphs={glyphLooks}
                live={!locked && !fileView && liveSupported && selected ? { serverId: selected.id, path: activeFile } : null}
                      onLiveSaved={(text) => {
                        if (!selected || editorNow.current.path !== activeFile) return;
                        setFileSaved(text);
                        void rememberOpened(selected.id, activeFile, text);
                      }}
                    />
                    </Suspense>
                  )}
                </div>
                {!nbtTabs.current.has(activeFile) && <div className="ide-status">
                  {fileImage || fileView?.kind === "image" ? (
                    <span>{tr("Image preview")}</span>
                  ) : fileView ? (
                    <span>
                      {fileView.kind === "archive"
                        ? tr("{0, plural, one {# file} other {# files}}", [fileView.entries.length])
                        : fileView.note === "decompiled"
                          ? tr("Decompiled with Vineflower. It may differ from the original source.")
                          : fileView.kind === "nbt"
                            ? tr("NBT data, read-only")
                            : fileView.kind === "hex"
                              ? tr("Not a text file, so it's shown as bytes.")
                              : tr("Read-only")}
                      {fileView.note === "truncated" && ` · ${tr("Only the beginning is shown.")}`}
                    </span>
                  ) : fileContent !== fileSaved && !locked ? (
                    <>
                      <span className="ide-status-dirty">
                        <i className="ide-dot" aria-hidden />
                        {tr("Unsaved changes")}
                      </span>
                    </>
                  ) : (
                    <span>{locked ? tr("Read-only") : tr("Saved")}</span>
                  )}
                  <span className="ide-status-gap" />
                  {!fileImage && (!fileView || fileView.kind === "text") && !(modelShown && /\.bbmodel$/i.test(activeFile)) && (
                    <>
                      <span>
                        {tr("Ln {0}, Col {1}", [editorCursor.line, editorCursor.column])}
                        {editorCursor.selected > 0 && ` (${tr("{0, plural, one {# char} other {# chars}} selected", [editorCursor.selected])})`}
                      </span>
                      <span>{tr("{0, plural, one {# line} other {# lines}}", [editorCursor.lines])}</span>
                      <span>UTF-8</span>
                      <span>{fileContent.includes("\r\n") ? "CRLF" : "LF"}</span>
                      <span>{languageName(activeFile)}</span>
                    </>
                  )}
                </div>}
              </section>
            ) : (
              <section className="ide-main ide-empty">
                <EmptyState icon="file" title={tr("Select a file")} hint={tr("Pick a file in the list on the left to open it here.")} />
              </section>
            )}
          </div>
        </div>
        );
      })()}
      {!toolLoading && tool === "worlds" && <WorldsPage key={selected.id} server={selected} onInstallAddon={() => installAddon()} />}
      {!toolLoading && tool === "storage" && onMonolink && monolinkTeam && (
        <div className="tool-content">
          <div className="page-body">
            <TeamStorage
              key={selected.id}
              serverId={selected.id}
              servers={[{ id: selected.id, name: selected.name }]}
              canTrash={teamRole === "admin" || teamRole === "owner"}
              canPut={teamRole !== "viewer"}
              onNotice={setNotice}
              onError={setError}
              confirm={confirmAction}
            />
          </div>
        </div>
      )}
      {!toolLoading && tool === "logs" && (
        <LogsPage
          key={selected.id}
          serverId={selected.id}
          running={selected.status === "running"}
          view={logView === "team" ? "read" : (logView as LogView)}
          onView={setLogView}
          crash={openCrash}
          onCrash={setOpenCrash}
          onError={setError}
          onNotice={setNotice}
          confirm={confirmAction}
        />
      )}
      {!toolLoading && tool === "config" && <ConfigPage key={selected.id} server={selected} tab={configTab} areas={settingsAreas} />}
      {!toolLoading && tool === "shell" && (
        <div className="tool-content config-page config-shell">
          <div className="wb-head">
            <h1>{tr("Terminal")}</h1>
            <span className="live-spacer" />
            <button type="button" className="button secondary small" onClick={() => void loadTool("console")}>
              <Icon name="arrow-left" />
              {tr("Back to the console")}
            </button>
          </div>
          <ShellTab key={selected.id} serverId={selected.id} remote={!!selected.remoteHost} onError={setError} />
        </div>
      )}
      {!toolLoading && tool === "backups" && (
        <BackupsPage key={selected.id} server={selected} open={backupOpen} onOpen={setBackupOpen} adminOnly={adminOnly} onSchedule={onWeb ? undefined : () => setModal("tasks")} onHistory={() => void loadTool("rewind")} />
      )}
      {!toolLoading && PANEL_VIEWS.includes(tool) && selected?.panelHost && (
        <Suspense fallback={null}>
        <PanelServerTools
          key={selected.id}
          view={tool as PanelView}
          instanceId={selected.id}
          panelName={panelHosts[selected.panelHost] ?? tr("Panel")}
          hostId={selected.panelHost}
          daemon={selected.panelDaemon}
          ident={selected.panelServer}
          name={selected.name}
          onError={setError}
          onNotice={setNotice}
          onRenamed={() => void commands.syncPanelServers().then(() => refresh()).catch(() => {})}
          confirm={confirmAction}
          ask={askText}
        />
        </Suspense>
      )}
      {!toolLoading && tool === "memo" && (
        <MemoPage
          key={selected.id}
          serverId={selected.id}
          onError={setError}
          confirm={confirmAction}
        />
      )}
      {!toolLoading && tool === "studio" && (
        <div className="tool-content git-tool">
          {addonStrip(tr("Not installed."))}
          <StudioPage
            key={selected.id}
            serverId={selected.id}
            running={selected.status === "running"}
            onError={setError}
            onNotice={setNotice}
            confirm={confirmAction}
            askText={askText}
            openAddons={() => void loadTool("monitor").then(() => setAddonSettingsOpen(true))}
            openHistory={
              selected.remoteHost || selected.panelHost
                ? undefined
                : (path) => {
                    setHistoryFile(path);
                    setHistoryView("auto");
                    void loadTool("rewind");
                  }
            }
          />
        </div>
      )}
      {!toolLoading && (tool === "rewind" || tool === "git") && (() => {
        // History: automatic saves (Rewind, this PC only) and Git (app only: it runs programs; SSH servers too).
        const away = unreachableState();
        if (away) return away;
        const canAuto = !selected.remoteHost;
        const canGit = !onWeb;
        const view = !canAuto ? "git" : !canGit ? "auto" : historyView;
        return (
          <div className="tool-content git-tool history-tool">
            <div className="wb-head">
              <h1>{tr("Change history")}</h1>
              {canAuto && canGit && (
                <FilterTabs
                  value={view}
                  onChange={setHistoryView}
                  label={tr("Change history")}
                  options={[
                    { value: "auto", label: tr("Auto saves") },
                    { value: "git", label: "Git" },
                  ]}
                />
              )}
            </div>
            {view === "git" ? (
              <GitPage key={selected.id} serverId={selected.id} onSsh={!!selected.remoteHost} onError={setError} onNotice={setNotice} confirm={confirmAction} />
            ) : (
              <>
                {(!onWeb || onMonolink) && (
                  <ProposalsPanel key={`p:${selected.id}`} serverId={selected.id} canAnswer={!onMonolink || teamRole === "admin" || teamRole === "owner"} onNotice={setNotice} onError={setError} />
                )}
                <RewindPage key={`${selected.id}:${historyFile}`} serverId={selected.id} file={historyFile || undefined} onError={setError} onNotice={setNotice} confirm={confirmAction} />
              </>
            )}
          </div>
        );
      })()}
      {!toolLoading && tool === "databases" && !selected.panelHost && (
        <div className="tool-content">
          <div className="wb-head">
            <h1>{tr("Databases")}</h1>
          </div>
          <DatabasesPage
            key={selected.id}
            hostsSeen={dbHostsSeen}
            serverId={selected.id}
            remoteHost={selected.remoteHost}
            onOpenHosts={() => setDbHostsOpen(true)}
            onError={setError}
            onNotice={setNotice}
            confirm={confirmAction}
          />
        </div>
      )}
      {!toolLoading && tool === "monitor" && (
        <MonitorPage
          key={selected.id}
          server={selected}
          addon={addon}
          top={addonStrip(tr("Not installed. Install it to see TPS, players and map positions."))}
          lagCard={lagCardView()}
          onDisk={() => setDiskOpen(true)}
          settingsOpen={addonSettingsOpen}
          onSettings={setAddonSettingsOpen}
          onUpdateAddon={async () => void (await installAddon())}
        />
      )}
      {!toolLoading && tool === "reach" && (
        <NetworkPage key={selected.id} server={selected} playit={playit} playitCard={playitCard(selected)} sshHosts={sshHostViews} />
      )}
      {diskOpen && selected && (
        <DiskDialog
          server={selected}
          confirm={confirmAction}
          onClose={() => setDiskOpen(false)}
          onDone={(message) => {
            setNotice(message);
            if (tool === "files") void browseTo(browsePath);
          }}
        />
      )}
      {compareOpen && selected && (
        <BringDialog
          current={selected}
          start={compareOpen}
          // Only servers of the same family: Pumpkin (pumpkin.toml, .wasm plugins) with Pumpkin, Java servers with Java servers.
          others={instances.filter((one) => one.id !== selected.id && isNative(one.core) === isNative(selected.core))}
          onClose={() => setCompareOpen(null)}
          onDone={(result) => {
            setCompareOpen(null);
            setNotice(result.message);
            if (result.props) setPropsReload((count) => count + 1);
            if (result.addons) void refreshAddons(selected).catch(() => {});
            // New launch settings: the Overview reads them again once the list has them.
            void refresh().then(() => result.launch && setLaunchGen((count) => count + 1));
          }}
        />
      )}
      {versionOpen && selected && (
        <div className="modal-backdrop roomy" onClick={() => setVersionOpen(false)}>
          <div
            className="add-modal version-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="tool-top">
              <p>
                <strong>{tr("Change core version")}</strong> · {selected.core} {selected.version}
                {selected.coreBuild ? ` · ${tr("Build")} ${selected.coreBuild}` : ""}
              </p>
              <div className="modal-top-actions">
                <button className="close in-flow" data-tip={tr("Close")} aria-label={tr("Close")} onClick={() => setVersionOpen(false)}>
                  <Icon name="close" />
                </button>
              </div>
            </div>
            {selected.status !== "stopped" && (
              <Banner tone="warn">{tr("The server is running. Stop it first to change the version.")}</Banner>
            )}
            {buildNews?.behind && (
              <Banner tone="info">
                {tr("A new build is available")} · {tr("Now")} <code>{buildNews.current || "?"}</code> → <code>{buildNews.newest}</code>
                {buildNews.channel ? ` (${buildNews.channel})` : ""}
              </Banner>
            )}
            <div className="version-pick">
              {(SWITCH_CORES.includes(selected.core) || selected.core === "Vanilla") && (
                <div className="version-field">
                  <span className="field-label">{tr("Core")}</span>
                  <Dropdown
                    value={upgradeCore || selected.core}
                    onChange={(core) => void switchUpgradeCore(core)}
                    options={[selected.core, ...SWITCH_CORES.filter((one) => one !== selected.core)].map((core) => ({
                      value: core,
                      label: core === selected.core ? tr("{0} (now)", [core]) : core,
                      hint: core === "Folia" && core !== selected.core ? tr("Many plugins don't run on Folia") : undefined,
                    }))}
                  />
                </div>
              )}
              <div className="version-field">
                <span className="field-label">
                  {tr("Minecraft version")}
                  <label className="wb-toggle small">
                    <span>{tr("Show versions in development")}</span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        checked={upgradeSnapshots}
                        onChange={(event) => {
                          const on = event.target.checked;
                          setUpgradeSnapshots(on);
                          void commands.listCoreVersions(upgradeCore || selected.core, on).then(setUpgradeVersions).catch(() => {});
                        }}
                      />
                      <span />
                    </span>
                  </label>
                </span>
                <Dropdown
                  value={upgradeVersion}
                  onChange={(version) => {
                    setUpgradeVersion(version);
                    void loadUpgradeBuilds(version);
                  }}
                  search={tr("Search versions")}
                  placeholder={upgradeVersions.length ? tr("Choose a version") : tr("Loading versions…")}
                  disabled={!upgradeVersions.length} why={tr("Loading…")}
                  options={upgradeVersions.map((version) => ({
                    value: version,
                    label: version === selected.version ? tr("{0} (now)", [versionLabel(version)]) : versionLabel(version),
                  }))}
                />
              </div>
              {!isProxy(selected.core) && (upgradeBuildsBusy || upgradeBuilds.length > 0) && (
                <div className="version-field">
                  <span className="field-label">
                    {(upgradeCore || selected.core) === "Fabric" ? tr("Loader version") : tr("Core build")}
                  </span>
                  <Dropdown
                    className="mono"
                    search={tr("Search builds")}
                    disabled={upgradeBuildsBusy} why={tr("Loading…")}
                    value={upgradeBuild}
                    placeholder={upgradeBuildsBusy ? tr("Loading builds…") : tr("Choose a build")}
                    options={upgradeBuilds.map((build) => ({
                      value: build.id,
                      label:
                        build.id === selected.coreBuild && upgradeVersion === selected.version
                          ? tr("{0} (now)", [build.label])
                          : build.label,
                      hint: build.channel || undefined,
                    }))}
                    onChange={setUpgradeBuild}
                  />
                </div>
              )}
            </div>
            <p className="muted">
              {tr("The current core file is kept for rollback. Mods and plugins may not support the new version. Back up & change backs up the entire server folder first.")}
            </p>
            <div className="modal-actions">
              <button
                className="button secondary"
                disabled={upgradeBusy || upgradeUnchanged || selected.status !== "stopped" || upgradeBuildsBusy || !serverAdmin}
                data-tip={adminOnly}
                onClick={() => void upgradeInstance(true)}
              >
                {tr("Back up & change")}
              </button>
              <button
                className="button primary"
                disabled={upgradeBusy || upgradeUnchanged || selected.status !== "stopped" || upgradeBuildsBusy || !serverAdmin}
                data-tip={adminOnly}
                onClick={() => void upgradeInstance(false)}
              >
                {upgradeBusy ? tr("Changing…") : tr("Change")}
              </button>
            </div>
            {upgradeHistory.length > 0 && (
              <p className="upgrade-rollback">
                <button
                  className="button ghost small"
                  disabled={upgradeBusy || selected.status !== "stopped" || !serverAdmin}
                  data-tip={adminOnly ?? `${upgradeHistory[0].toVersion} → ${upgradeHistory[0].fromVersion} · ${date(upgradeHistory[0].createdAt)}`}
                  onClick={() => void rollbackUpgrade()}
                >
                  <Icon name="undo" />
                  {tr("Restore previous core")}
                </button>
              </p>
            )}
          </div>
        </div>
      )}
      {!toolLoading && tool === "players" && (
        <PlayersPage
          key={selected.id}
          server={selected}
          tab={playerTab}
          onTab={setPlayerTab}
          onOpenFile={(path) => void loadTool("files").then((ok) => {
            if (ok !== false) void openFile(path);
          })}
        />
      )}
      {!toolLoading && tool === "addons" && (
        <div className={`tool-content addon-page ${dropping ? "dropping" : ""}`}>
          {dropping && (
            <div className="drop-veil">
              <Icon name="import" />
              <strong>
                {selected.status === "stopped"
                  ? tr("Drop here to install")
                  : tr("Drop here to queue for the next restart")}
              </strong>
              <small>
                {tr(".jar files only · existing plugins are replaced with the new version")}</small>
            </div>
          )}
          {addonReport && addonReport.conflicts.length > 0 && (
            <div className="conflict-box">
              <p>
                <Icon name="settings" />
                {tr("Duplicates")}{" "}{addonReport.conflicts.length}{tr("suffix.count")}</p>
              {addonReport.conflicts.map((conflict) => (
                <div key={conflict.message}>
                  <strong>{conflict.message}</strong>
                  <span>{conflict.files.join(", ")}</span>
                </div>
              ))}
            </div>
          )}
          <div className="wb-head addon-bar">
            <h1>{addonKind(selected.core) === "mod" ? tr("Mods") : tr("Plugins")}</h1>
          </div>
          <div className="list-toolbar">
            {tabAddons.length > 0 && (
              <SearchField className="addon-search list-search" value={addonQuery} onChange={setAddonQuery} placeholder={tr("Search {0, plural, one {# item} other {# items}}…", [tabAddons.length])} />
            )}
            {!addonKind(selected.core) && tabAddons.length === 0 && (
              <p className="muted addon-note">
                {isNative(selected.core)
                  ? usesMarket(selected) && !onWeb
                    ? tr("Add .wasm files, or install from Pumpkin Market.")
                    : tr("Uses its own plugin system. Add files manually.")
                  : tr("This core doesn't support automatic installation. Add the file manually.")}
              </p>
            )}
            {tabAddons.length === 0 && <span className="live-spacer" />}
            {(() => {
              // One "Add" button (T10): search and install, a file from this PC, or copy from another server.
              const canCopy = instances.some((one) => one.id !== selected.id && isNative(one.core) === isNative(selected.core));
              const running = selected.status !== "stopped";
              const kind = addonKind(selected.core);
              const canBrowse = isNative(selected.core) ? usesMarket(selected) && !onWeb : !!kind && addonTab === kind;
              const fromFile = () => (running ? setError(tr("Stop the server first, then add the file.")) : void pickAddonFiles());
              const label = isNative(selected.core) ? tr("Add plugin") : addonTab === "plugin" ? tr("Add plugin") : tr("Add mod");
              const items: ContextItem[] = [
                ...(canBrowse ? [{ label: isNative(selected.core) ? tr("Pumpkin Market") : tr("Search and install"), icon: "search", onSelect: () => void openBrowse() }] : []),
                { label: tr("From a file on this PC"), icon: "import", hint: running ? tr("Stop the server first") : undefined, onSelect: fromFile },
                ...(canCopy ? [{ label: tr("Copy from another server"), icon: "copy", onSelect: () => setCompareOpen("addons") }] : []),
              ];
              return (
                <>
                  {!isNative(selected.core) && kind !== "plugin" && (
                    <button
                      className="button ghost small"
                      disabled={!kind}
                      data-tip={kind ? tr("Unpack a Modrinth modpack (.mrpack) or bundle the installed mods.") : tr("This core doesn't use mods.")}
                      onClick={() => {
                        setMrpackEntries([]);
                        setModal("mrpack");
                      }}
                    >
                      <Icon name="archive" />
                      {tr("Modpack")}
                    </button>
                  )}
                  <span className="wb-split">
                    <button className="button primary wb-pill" onClick={() => (canBrowse ? void openBrowse() : fromFile())}>
                      <Icon name="plus" />
                      {label}
                    </button>
                    <button
                      className="button primary wb-pill wb-split-more"
                      aria-label={tr("More ways to add")}
                      data-tip={tr("More ways to add")}
                      onClick={(event) => openRunMenu(event, items)}
                    >
                      <Icon name="chevron" />
                    </button>
                  </span>
                </>
              );
            })()}
          </div>
          {tabAddons.length > 0 && (
          <div className="list-filters">
            {tabAddons.length > 0 && (
              <Dropdown
                className="addon-sort"
                label={tr("Sort by")}
                value={addonSort}
                onChange={setAddonSort}
                options={[
                  { value: "name", label: "A → Z" },
                  { value: "name-desc", label: "Z → A" },
                  { value: "kind", label: tr("By type") },
                ]}
              />
            )}
            <FilterTabs
              value={addonFilter}
              onChange={setAddonFilter}
              label={tr("Filter")}
              options={[
                { id: "all", label: tr("All"), count: tabAddons.length },
                ...Object.entries(addonCounts.kinds).map(([kind, count]) => ({
                  id: kind,
                  label: kind === "plugin" ? tr("Plugins") : tr("Mods"),
                  count,
                })),
                ...Object.entries(addonGroupCounts)
                  .sort(([a], [b]) => a.localeCompare(b, "en"))
                  .map(([group, count]) => ({ id: `group:${group}`, label: group, count })),
                { id: "update", label: tr("Update"), count: addonCounts.update },
                { id: "off", label: tr("Off"), count: addonCounts.off },
                {
                  id: "client",
                  label: tr("Client only"),
                  count: addonCounts.client,
                },
              ]
                .filter(
                  (chip) =>
                    chip.id === "all" ||
                    (chip.count > 0 &&
                      !(
                        Object.keys(addonCounts.kinds).length < 2 &&
                        chip.id in addonCounts.kinds
                      )),
                )
                .map((chip) => ({ value: chip.id, label: chip.label, count: chip.count }))}
            />
            <span className="live-spacer" />
            {addonCounts.update > 0 && (
              <button
                className="button ghost small"
                data-tip={selected.status !== "stopped" && !selected.panelHost ? tr("Downloads now and applies when the server restarts.") : undefined}
                onClick={openUpdatePlan}
              >
                <Icon name="import" />
                {selected.status === "stopped" || selected.remoteHost ? tr("Update all") : tr("Download and queue")}{" "}
                {addonCounts.update}
              </button>
            )}
            {tabAddons.length > 0 && (
              <button
                className="button ghost small"
                disabled={checkingUpdates}
                aria-label={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                data-tip={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                onClick={() => void loadTool("addons")}
              >
                <Icon name="refresh" />
                {checkingUpdates ? tr("Checking…") : tr("Refresh")}
              </button>
            )}
          </div>
          )}

          {marketUpdates.length > 0 && usesMarket(selected) && !onWeb && (
            <div className="addon-waiting">
              <div className="addon-waiting-head">
                <Icon name="import" />
                <strong>{tr("Pumpkin Market updates")}</strong>
                <span className="muted">{tr("{0, plural, one {# plugin has} other {# plugins have}} a newer version.", [marketUpdates.length])}</span>
                <span className="live-spacer" />
                {marketUpdates.length > 1 && (
                  <button className="button ghost small" disabled={marketUpdating} data-tip={(marketUpdating) ? tr("Wait until it finishes.") : undefined} onClick={() => void updateMarketPlugins(marketUpdates)}>
                    {tr("Update all")}
                  </button>
                )}
              </div>
              <List variant="plain" density="compact">
              {marketUpdates.map((one) => (
                <ListRow
                  key={one.fileName}
                  title={one.title || one.fileName}
                  subtitle={`${one.version || tr("Current version")} → ${one.latest}`}
                  actions={
                  <button
                    className="button ghost small"
                    disabled={marketUpdating || installing.has(one.projectId)} data-tip={(marketUpdating || installing.has(one.projectId)) ? tr("Wait until it finishes.") : undefined}
                    onClick={() => void updateMarketPlugins([one])}
                  >
                    {installing.has(one.projectId) ? tr("Installing…") : tr("Update")}
                  </button>
                  }
                />
              ))}
              </List>
            </div>
          )}

          {waiting.length > 0 && (
            <div className="addon-waiting">
              <div className="addon-waiting-head">
                <Icon name="refresh" />
                <strong>{tr("Applied on restart")}</strong>
                <span className="muted">
                  {waiting.length}{tr(" downloaded and waiting")}</span>
              </div>
              <List variant="plain" density="compact">
              {waiting.map((one) => (
                <ListRow
                  key={one.id}
                  title={one.displayName}
                  subtitle={
                    <>
                      {one.replaces
                        ? `${one.fromVersion || tr("Current version")} → ${one.toVersion || tr("New version")}`
                        : tr("New")}
                      {" · "}
                      {one.source}
                    </>
                  }
                  actions={
                  <button
                    className="button ghost small"
                    onClick={() => void cancelWaiting(one)}
                  >
                    {tr("Remove")}</button>
                  }
                />
              ))}
              </List>
            </div>
          )}

          {pickedAddons.length > 0 && (
            <div className="file-float" role="toolbar" aria-label={tr("Selected items")}>
              <strong>{tr("{0} selected", [pickedAddons.length])}</strong>
              <button className="icon-button" aria-label={tr("Enable")} data-tip={tr("Enable")} onClick={() => void bulkToggleAddons(true)}>
                <Icon name="power" />
              </button>
              <button className="icon-button" aria-label={tr("Disable")} data-tip={tr("Disable")} onClick={() => void bulkToggleAddons(false)}>
                <Icon name="power-off" />
              </button>
              <button className="icon-button" aria-label={tr("Put in a group")} data-tip={tr("Put in a group")} onClick={() => setGroupDraft(groupDraft === null ? "" : null)}>
                <Icon name="layers" />
              </button>
              <button className="icon-button danger" aria-label={tr("Move to trash")} data-tip={tr("Move to trash")} onClick={() => void bulkDeleteAddons()}>
                <Icon name="trash" />
              </button>
              {groupDraft !== null && (
                <form
                  className="addon-group-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    groupPicked(groupDraft);
                  }}
                >
                  <input
                    autoFocus
                    value={groupDraft}
                    maxLength={32}
                    list="addon-group-names"
                    placeholder={tr("Group name, empty = no group")}
                    aria-label={tr("Group name")}
                    onChange={(event) => setGroupDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setGroupDraft(null);
                    }}
                  />
                  <datalist id="addon-group-names">
                    {Object.keys(addonGroupCounts).map((group) => (
                      <option key={group} value={group} />
                    ))}
                  </datalist>
                  <button type="submit" className="button small">
                    {groupDraft.trim() ? tr("Put in group") : tr("Remove from group")}
                  </button>
                </form>
              )}
              <span className="file-float-gap" />
              <button className="icon-button" aria-label={tr("Deselect")} data-tip={tr("Deselect")} onClick={() => setPickedAddons([])}>
                <Icon name="close" />
              </button>
            </div>
          )}

          <div className="addon-drop">
          {tabAddons.length ? (
            <List
              className="addon-list"
              columns="minmax(150px, 240px)"
              actionsWidth="184px"
              label={addonTab === "plugin" ? tr("Plugins") : tr("Mods")}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const target = event.target as HTMLElement;
                if (target.closest("button:not(.list-main), a, .switch, .addon-ver, .addon-head")) return;
                const index = Number(target.closest<HTMLElement>("[data-addon-index]")?.dataset.addonIndex);
                const names = shownAddons.map((one) => one.fileName);
                if (!Number.isFinite(index) || !names[index]) return;
                addonDrag.current = { index, base: pickedAddons, on: !pickedAddons.includes(names[index]) };
                addonDragged.current = false;
                let scroller: HTMLElement | null = event.currentTarget.parentElement;
                while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
                  scroller = scroller.parentElement;
                }
                const onMove = (move: PointerEvent) => {
                  const start = addonDrag.current;
                  if (!start) return;
                  const here = Number(
                    document
                      .elementFromPoint(move.clientX, move.clientY)
                      ?.closest<HTMLElement>("[data-addon-index]")?.dataset.addonIndex,
                  );
                  if (!Number.isFinite(here) || (here === start.index && !addonDragged.current)) return;
                  addonDragged.current = true;
                  window.getSelection()?.removeAllRanges();
                  const [from, to] = here < start.index ? [here, start.index] : [start.index, here];
                  const span = names.slice(from, to + 1);
                  setPickedAddons(
                    start.on
                      ? [...new Set([...start.base, ...span])]
                      : start.base.filter((name) => !span.includes(name)),
                  );
                  if (scroller) {
                    const edge = scroller.getBoundingClientRect();
                    if (move.clientY > edge.bottom - 28) scroller.scrollTop += 14;
                    else if (move.clientY < edge.top + 28) scroller.scrollTop -= 14;
                  }
                };
                const onUp = () => {
                  window.removeEventListener("pointermove", onMove);
                  addonDrag.current = null;
                  if (addonDragged.current) window.setTimeout(() => { addonDragged.current = false; }, 0);
                };
                window.addEventListener("pointermove", onMove);
                window.addEventListener("pointerup", onUp, { once: true });
                window.addEventListener("pointercancel", onUp, { once: true });
              }}
              onClickCapture={(event) => {
                if (!addonDragged.current) return;
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <ListHeader
                className="addon-head"
                leading={
                <>
                <label className="addon-pick" data-tip={tr("Select all visible")}>
                  <input
                    type="checkbox"
                    checked={
                      shownAddons.length > 0 &&
                      shownAddons.every((one) =>
                        pickedAddons.includes(one.fileName),
                      )
                    }
                    onChange={(event) =>
                      setPickedAddons(
                        event.target.checked
                          ? shownAddons.map((one) => one.fileName)
                          : [],
                      )
                    }
                  />
                  <span>
                    <Icon name="check" />
                  </span>
                </label>
                <span className="addon-icon-space" />
                </>
                }
                title={tr("Project")}
                meta={tr("Version")}
                actions={<span className="addon-head-tasks">{tr("Actions")}</span>}
              />
              {shownAddons.map((one, index) => {
                const card = addonCards[one.fileName];
                const fit = card?.compatibility ?? one.compatibility;
                const clientOnly = isClientOnly(one, card);
                const mismatch = !clientOnly && !!card?.warn;
                const update = addonUpdateBy.get(one.fileName);
                const picked = pickedAddons.includes(one.fileName);
                return (
                  <ListRow
                    className={`addon-row ${one.enabled ? "" : "off"} ${clientOnly ? "client-only" : ""}`}
                    selected={picked}
                    key={`${one.kind}-${one.fileName}`}
                    data-addon-index={index}
                    onClick={card?.projectId || marketFileOf(one) ? () => openInstalledProject(one) : undefined}
                    leading={
                    <>
                    <label className="addon-pick">
                      <input
                        type="checkbox"
                        checked={picked}
                        onChange={() =>
                          setPickedAddons((current) =>
                            current.includes(one.fileName)
                              ? current.filter((name) => name !== one.fileName)
                              : [...current, one.fileName],
                          )
                        }
                      />
                      <span>
                        <Icon name="check" />
                      </span>
                    </label>
                    {one.icon || card?.iconUrl ? (
                      <img
                        className="addon-icon"
                        src={one.icon || card!.iconUrl!}
                        alt=""
                      />
                    ) : (
                      <span className="addon-icon empty">
                        <Icon name="puzzle" />
                      </span>
                    )}
                    </>
                    }
                    title={
                      <>
                        {card?.title || one.name}
                        {groupOf(one) && <span className="chip subtle addon-group-chip">{groupOf(one)}</span>}
                      </>
                    }
                    subtitle={
                      <>
                        {Object.keys(addonCounts.kinds).length > 1 && <span>{one.kind === "plugin" ? tr("Plugins") : tr("Mods")} · </span>}
                        {fit ? (
                          <span className={clientOnly || mismatch ? "warn" : ""}>{trBack(fit)}</span>
                        ) : (
                          <span className="addon-file">{one.fileName.replace(/\.disabled$/, "")}</span>
                        )}
                      </>
                    }
                    meta={
                    <div
                      className={`addon-ver ${card?.projectId ? "opens" : ""}`}
                      data-tip={card?.projectId ? tr("Change version") : one.fileName.replace(/\.disabled$/, "")}
                      onClick={() => { if (card?.projectId) void openVersionPick(one); }}
                    >
                      <strong>
                        {one.version || "—"}
                        {update && (
                          <button
                            className="addon-new"
                            data-tip={tr("Change version")}
                            onClick={(event) => {
                              event.stopPropagation();
                              void openVersionPick(one);
                            }}
                          >
                            {tr("New version")}{" "}{update.newVersion}
                          </button>
                        )}
                      </strong>
                    </div>
                    }
                    actions={
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={tr("Change version")}
                        data-tip={tr("Change version")}
                        onClick={() => void openVersionPick(one)}
                      >
                        <Icon name="tag" />
                      </button>
                      {!onWeb && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={tr("Show in folder")}
                          data-tip={tr("Show in folder")}
                          onClick={() =>
                            void revealItemInDir(
                              `${selected.path}\\${one.kind === "plugin" ? "plugins" : "mods"}\\${one.fileName}`,
                            ).catch(() => undefined)
                          }
                        >
                          <Icon name="folder" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button danger"
                        aria-label={tr("Move to trash")}
                        data-tip={tr("Move to trash")}
                        onClick={() => void deleteAddon(one)}
                      >
                        <Icon name="trash" />
                      </button>
                      <label
                        className="switch"
                        data-tip={one.enabled ? tr("Disable") : tr("Enable")}
                      >
                        <input
                          type="checkbox"
                          checked={one.enabled}
                          onChange={() =>
                            void call(
                              () =>
                                commands.toggleAddon(selected.id, one.fileName, one.kind).then((renamed) => {
                                  setAddons((list) =>
                                    list.map((it) =>
                                      it.fileName === one.fileName
                                        ? { ...it, fileName: renamed, enabled: !it.enabled }
                                        : it,
                                    ),
                                  );
                                  setAddonCards((cards) => {
                                    const { [one.fileName]: moved, ...rest } = cards;
                                    return moved ? { ...rest, [renamed]: moved } : cards;
                                  });
                                }),
                              one.enabled
                                ? tr("Disabled {0}.", [card?.title || one.name])
                                : tr("Enabled {0}.", [card?.title || one.name]),
                            )
                          }
                        />
                        <span />
                      </label>
                    </>
                    }
                  />
                );
              })}
              {!shownAddons.length && (
                <li className="list-row addon-none">
                <p className="muted tool-empty">
                  {tr("Nothing matches your filters.")}</p>
                </li>
              )}
            </List>
          ) : (
            <EmptyState
              icon="archive"
              title={
                addonTab === "plugin"
                  ? tr("No plugins installed")
                  : tr("No mods installed")
              }
              hint={
                onWeb
                  ? tr("Install from Browse, or upload a file using Add file.")
                  : tr("Install from Browse, or drag and drop a file onto this window.")
              }
            />
          )}
          </div>
          {addonReport?.offline && (
            <p className="muted addon-note">
              {tr("Can't connect to the internet. Only information from the jar files is shown. You can check for updates once you're online.")}</p>
          )}
        </div>
      )}
    </>
  );
  const services: Services = { onError: (message) => setError(message), onNotice: (message) => setNotice(message), confirm: confirmAction, askText, askChoice, call, refresh, settings, updateSettings, onWeb };
  return {
    ERROR_LIFE,
    NOTICE_LIFE,
    accountDraft,
    accountOpen,
    activeFile,
    addAddonFiles,
    addDroppedFiles,
    addDroppedWebFiles,
    addFilesHere,
    addFolderHere,
    addon,
    addonCards,
    addonCounts,
    addonDrag,
    addonDragged,
    addonFilter,
    addonGroupCounts,
    addonGroups,
    addonProgress,
    addonQuery,
    addonReport,
    addonSettingsOpen,
    addonShown,
    addonSort,
    addonStrip,
    addonTab,
    addonUpdateBy,
    addonUpdates,
    addonView,
    addons,
    adminOnly,
    adoptRemoteServers,
    advanced,
    agentBeside,
    agentPane,
    allCores,
    answerInvite,
    appReleases,
    appStartedAt,
    appVersion,
    applyAddonUpdates,
    applyInner,
    archive,
    arrivingServerId,
    ask,
    askChoice,
    askFolderMerge,
    askPumpkinPermission,
    askRefusedPlugin,
    askRefusedRef,
    askText,
    askWhoAmI,
    attention,
    autostart,
    backUpFromTodo,
    backupOpen,
    beginPlayitClaim,
    browseEntries,
    browseKind,
    browseOpen,
    browsePage,
    browsePath,
    browseTo,
    browseVersionList,
    browseVersionsOpen,
    buildNews,
    buildsBusy,
    bulkDeleteAddons,
    bulkToggleAddons,
    busyPeriod,
    call,
    cancelCreate,
    cancelWaiting,
    catalogBusy,
    catalogCategories,
    catalogEnvironment,
    catalogHits,
    catalogLoader,
    catalogMore,
    catalogPage,
    catalogQuery,
    catalogVersions,
    celebrateCreatedServer,
    cfKeyDraft,
    cfKeySet,
    cfPack,
    changeAutostart,
    changeWebBind,
    changeWebHttps,
    checkAddonUpdates,
    checkForUpdate,
    checkingUpdates,
    chooseCore,
    clearActive,
    closeBlockedBy,
    closeContextMenu,
    closeFile,
    closeOtherTabs,
    closeProject,
    closeServerTab,
    closeSide,
    closeTab,
    command,
    commandColored,
    commandGhost,
    commandGhostRef,
    commandGhostTakes,
    commandInputRef,
    commandTyped,
    compact,
    compareOpen,
    configTab,
    configTabs,
    confirmAction,
    confirmInternet,
    consoleFilter,
    consoleHints,
    consoleHistory,
    consoleLevel,
    consoleWatch,
    contextBuilder,
    contextMenu,
    copiedKey,
    copiedTimer,
    coreBuilds,
    create,
    createFree,
    createFromJar,
    createFromModpack,
    createFromModpackFile,
    createOperationId,
    createPage,
    createSnapshots,
    createStep,
    createVersionMore,
    createVersionQuery,
    createWhere,
    creating,
    dbHostsOpen,
    dbHostsSeen,
    deleteAddon,
    deleteWebAccount,
    depAsk,
    desktopAlertsEnabled,
    dialogBusy,
    dirtyTabs,
    disableDesktopAlerts,
    discordAvailable,
    diskOpen,
    dismissError,
    dismissNotice,
    download,
    downloadEntry,
    dragInstance,
    dragX,
    dragY,
    draggedInstanceId,
    draggedJustNow,
    draggingTab,
    dropInstance,
    dropNbt,
    dropping,
    duplicateInstance,
    editorCursor,
    editorDirtyHere,
    editorNow,
    emptyTrash,
    enableDesktopAlerts,
    enrichAddons,
    error,
    errorLeaving,
    explorerPane,
    exportMrpack,
    exportSettings,
    fileContent,
    fileDropRef,
    fileGlyphs,
    fileImage,
    fileQuery,
    fileSaved,
    fileView,
    filesOwner,
    filter,
    findings,
    flashCopied,
    forceStop,
    forgetPlayit,
    forgetTab,
    form,
    getPack,
    geyserBusy,
    geyserInstalled,
    glyphLooks,
    goAgent,
    goBack,
    goClient,
    goFolder,
    goHome,
    grabInstance,
    grabRef,
    grabTab,
    groupDraft,
    groupKey,
    groupOf,
    groupPicked,
    groupShown,
    heldHints,
    hereId,
    hintAt,
    historyAt,
    historyFile,
    historyIndex,
    historyRef,
    historyView,
    homeView,
    hostChip,
    importCfPack,
    importMrpack,
    importSettings,
    importWhere,
    importing,
    includeClientOnlyMods,
    innerPlace,
    installAddon,
    installAppVersion,
    installGeyser,
    installProgressLabel,
    installSpark,
    installUpdate,
    installVersion,
    installWithDependencies,
    installedProjectIds,
    installing,
    instances,
    instancesRef,
    invitePops,
    invitesTold,
    javaList,
    javaPeriod,
    javaProcs,
    jobs,
    killJavaProc,
    lagCardView,
    lagPeriod,
    lagReport,
    languageLabels,
    lastNoticeRef,
    lastPlace,
    lastSaved,
    lastSearchedRef,
    launchGen,
    leaveEditor,
    leaveEditorRef,
    leaveMonolink,
    list,
    live,
    liveId,
    livePeriod,
    loadConsoleLogs,
    loadCoreBuilds,
    loadError,
    loadMarketFiles,
    loadPlayit,
    loadTool,
    loadTreeFolder,
    loadUpgradeBuilds,
    loadWaiting,
    loading,
    logView,
    manage,
    markInstalling,
    marketCheckFor,
    marketFileOf,
    marketFiles,
    marketUpdates,
    marketUpdating,
    mayLeaveFile,
    modal,
    modelShown,
    monolinkInvite,
    monolinkRoute,
    monolinkView,
    moreTreeRows,
    morphNotice,
    moveToChosenHost,
    mrpackEntries,
    mrpackPath,
    myHandle,
    nativePane,
    navMark,
    navRef,
    navState,
    nbtDirty,
    nbtTabs,
    newFileHere,
    newFolderHere,
    notice,
    noticeKey,
    noticeLeaving,
    noticeMorph,
    noticePending,
    onNode,
    openAccount,
    openBodyLink,
    openBrowse,
    openCrash,
    openCreate,
    openDirect,
    openExternal,
    openFile,
    openFiles,
    openInstalledProject,
    openManage,
    openProject,
    openRunMenu,
    openServerFolder,
    openTabs,
    openTrash,
    openUpdatePlan,
    openVersionDialog,
    openVersionPick,
    openViewInMain,
    openedHashes,
    openedLinked,
    ownedJavas,
    packBusy,
    packCreating,
    packGetting,
    packHits,
    packQuery,
    packSearched,
    packSource,
    page,
    paletteItems,
    paletteOpen,
    paneTitle,
    panelHostViews,
    panelHosts,
    parentOf,
    percent,
    pickAddonFiles,
    pickArchiveToImport,
    pickFolderToImport,
    pickGroup,
    pickMrpackFile,
    pickServersRoot,
    pickedAddons,
    pickedFiles,
    pickedRelease,
    pings,
    place,
    placeBar,
    placeMark,
    playerAlertsEnabled,
    playerTab,
    playit,
    playitBusy,
    playitCard,
    playitPeriod,
    presenceKey,
    previewPack,
    projectFromRef,
    projectShown,
    projectView,
    propsReload,
    propsTab,
    purgeTrash,
    putCommand,
    railCompact,
    railOn,
    railPinned,
    railSlots,
    recentServers,
    refresh,
    refreshAddons,
    refreshInstances,
    refreshJavaList,
    refreshJavaProcs,
    refreshResources,
    refreshWebAccounts,
    refreshWebPanel,
    refusedAsked,
    refusedQueue,
    reloadPanelHosts,
    reloadSshHosts,
    reloadTrash,
    rememberOpened,
    remotePick,
    remotePlaces,
    removeAddon,
    removeJava,
    renameEntry,
    renameGroup,
    renameInstance,
    resetForm,
    resetServersRoot,
    resourcePeriod,
    resources,
    restartInstance,
    restoreInside,
    restoreTrashInstance,
    retrySsh,
    roleList,
    rollbackUpgrade,
    runControls,
    runInstall,
    runLagAction,
    runUpdatePlan,
    saveAllTabs,
    saveCfKey,
    saveChecked,
    saveFile,
    saveInstanceOrder,
    saveWebAccount,
    searchCatalog,
    searchPacks,
    seenMonolinkInvite,
    selected,
    selectedId,
    selectedRunning,
    selectedStatus,
    selectedUnreachable,
    sendConsoleCommand,
    serverAdmin,
    serverCommands,
    serverGroups,
    serverIcons,
    serverOwner,
    serverTabs,
    serversRoot,
    services,
    sessionOpen,
    setAccountDraft,
    setAccountOpen,
    setActiveFile,
    setAddon,
    setAddonCards,
    setAddonFilter,
    setAddonGroups,
    setAddonProgress,
    setAddonQuery,
    setAddonReport,
    setAddonSettingsOpen,
    setAddonSort,
    setAddonTab,
    setAddonUpdates,
    setAddonView,
    setAddons,
    setAgentBeside,
    setAllCores,
    setAppReleases,
    setAppVersion,
    setArchive,
    setArrivingServerId,
    setAsk,
    setAutostart,
    setBackupOpen,
    setBrowseEntries,
    setBrowseKind,
    setBrowseOpen,
    setBrowsePath,
    setBrowseVersionList,
    setBrowseVersionsOpen,
    setBuildNews,
    setBuildsBusy,
    setCatalogBusy,
    setCatalogCategories,
    setCatalogHits,
    setCatalogMore,
    setCatalogPage,
    setCatalogQuery,
    setCatalogVersions,
    setCfKeyDraft,
    setCfKeySet,
    setCfPack,
    setCheckingUpdates,
    setCloseBlockedBy,
    setCommand,
    setCompact,
    setCompactState,
    setCompareOpen,
    setConfigTab,
    setConsoleFilter,
    setConsoleHistory,
    setConsoleLevel,
    setConsoleWatch,
    setContextMenu,
    setCopiedKey,
    setCoreBuilds,
    setCreateFree,
    setCreateOperationId,
    setCreatePage,
    setCreateSnapshots,
    setCreateStep,
    setCreateVersionMore,
    setCreateVersionQuery,
    setCreateWhere,
    setCreating,
    setDbHostsOpen,
    setDbHostsSeen,
    setDepAsk,
    setDesktopAlertsEnabled,
    setDialogBusy,
    setDiscordAvailable,
    setDiskOpen,
    setDownload,
    setDragX,
    setDragY,
    setDraggedInstanceId,
    setDraggingTab,
    setDropping,
    setEditorCursor,
    setError,
    setErrorLeaving,
    setFileContent,
    setFileImage,
    setFileQuery,
    setFileSaved,
    setFileView,
    setFilter,
    setFindings,
    setForm,
    setGeyserBusy,
    setGroupDraft,
    setHeldHints,
    setHintAt,
    setHistoryFile,
    setHistoryIndex,
    setHistoryView,
    setHistoryViewState,
    setHomeView,
    setImportWhere,
    setImporting,
    setIncludeClientOnlyMods,
    setInstalling,
    setInstances,
    setInvitePops,
    setJavaList,
    setJavaProcs,
    setLagReport,
    setLanguageLabels,
    setLaunchGen,
    setLive,
    setLoadError,
    setLoading,
    setLogView,
    setMarketFiles,
    setMarketUpdates,
    setMarketUpdating,
    setModal,
    setModelShown,
    setMonolinkInvite,
    setMonolinkRoute,
    setMonolinkView,
    setMrpackEntries,
    setMrpackPath,
    setNavMark,
    setNavState,
    setNbtTick,
    setNotice,
    setNoticeKey,
    setNoticeLeaving,
    setNoticeMorph,
    setNoticePending,
    setOnNode,
    setOpenCrash,
    setOpenDirect,
    setOpenTabs,
    setPackBusy,
    setPackCreating,
    setPackGetting,
    setPackHits,
    setPackQuery,
    setPackSearched,
    setPackSource,
    setPage,
    setPaletteOpen,
    setPanelHostViews,
    setPanelHosts,
    setPickedAddons,
    setPickedFiles,
    setPickedRelease,
    setPings,
    setPlace,
    setPlaceBar,
    setPlaceMark,
    setPlayerAlerts,
    setPlayerAlertsEnabled,
    setPlayerTab,
    setPlayit,
    setPlayitBusy,
    setPlayitExposed,
    setProjectShown,
    setProjectView,
    setPropsReload,
    setPropsTab,
    setRailPinned,
    setRemotePick,
    setResources,
    setSelectedId,
    setServerCommands,
    setServerIcons,
    setServerTabs,
    setServersRoot,
    setSessionOpen,
    setSettings,
    setSettingsTab,
    setShotView,
    setShownGroup,
    setSideClosed,
    setSparkOpen,
    setSparkStartedAt,
    setSshHostViews,
    setSshHosts,
    setSshUpload,
    setStartingServer,
    setSuggestedName,
    setTaskDraft,
    setTaskList,
    setTeamHere,
    setTeamRole,
    setTheme,
    setThemeState,
    setTool,
    setToolLoading,
    setTrashBusy,
    setTrashEntries,
    setTrashList,
    setTrashLook,
    setTreeKids,
    setTreeOpen,
    setTreeTotal,
    setUpdateBusy,
    setUpdatePlan,
    setUpdateSnoozed,
    setUpdateState,
    setUpgradeBuild,
    setUpgradeBuilds,
    setUpgradeBuildsBusy,
    setUpgradeBusy,
    setUpgradeCore,
    setUpgradeHistory,
    setUpgradeSnapshots,
    setUpgradeVersion,
    setUpgradeVersions,
    setVersionOpen,
    setVersionPick,
    setVersions,
    setVersionsBusy,
    setWaiting,
    setWebAccounts,
    setWebAdmin,
    setWebBinds,
    setWebBusy,
    setWebPanel,
    setWebReady,
    setWide,
    settings,
    settingsAreas,
    settingsRef,
    settingsTab,
    shotView,
    showBuffer,
    showGroup,
    showPending,
    shownAddons,
    shownGroup,
    shownHints,
    sideClosed,
    sidePanel,
    sparkBusy,
    sparkOpen,
    sparkReport,
    sparkStartedAt,
    split,
    sshHostViews,
    sshHosts,
    sshUpload,
    startGroup,
    startSpark,
    startingServer,
    stashActive,
    statusPane,
    stopGroup,
    stopSpark,
    stoppingRef,
    suggestedName,
    summaryPills,
    swapVersion,
    switchLanguage,
    switchTab,
    switchUpgradeCore,
    syncCommandGhost,
    syncNavState,
    tabAddons,
    tabBuffers,
    tabDragged,
    tabGrab,
    takeCommandGhost,
    taskDraft,
    taskList,
    teamHere,
    teamRole,
    theme,
    themeRef,
    toggle,
    toggleAgentBeside,
    toggleDirect,
    toggleRail,
    toggleTreeFolder,
    toggleWebPanel,
    tool,
    toolLoading,
    toolPane,
    trashBusy,
    trashEntries,
    trashEntry,
    trashInstance,
    trashList,
    trashLook,
    trashPicked,
    travelEnd,
    travelTo,
    travelling,
    treeKids,
    treeOpen,
    treeServer,
    treeTotal,
    unreachableState,
    unzipEntry,
    updateBusy,
    updateMarketPlugins,
    updatePlan,
    updateSettings,
    updateSnoozed,
    updateStageRef,
    updateState,
    upgradeBuild,
    upgradeBuilds,
    upgradeBuildsBusy,
    upgradeBusy,
    upgradeCore,
    upgradeHistory,
    upgradeInstance,
    upgradeSnapshots,
    upgradeUnchanged,
    upgradeVersion,
    upgradeVersions,
    useRcon,
    versionOpen,
    versionPick,
    versions,
    versionsBusy,
    visibleRunning,
    waiting,
    wasUnreachable,
    webAccounts,
    webAdmin,
    webBinds,
    webBusy,
    webOptions,
    webPanel,
    webReady,
    wide,
    zipEntries,
  };
}

export type AppController = ReturnType<typeof useAppController>;
