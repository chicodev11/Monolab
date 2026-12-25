import { wantAgent } from "../lib/agentAsk";
import { showInRow } from "../lib/wheelRows";
import { downloadPercent } from "../lib/updateProgress";
import { copyText } from "../lib/copy";
import { CopyIcon } from "../components/ui/CopyIcon";
import { isLive, atPlace, summarize } from "../lib/listSummary";
import { keepSame, keepSameLive } from "../lib/same";
import { useInnerPlace, wantPlace } from "../lib/navPlace";
import { withShownNames } from "../lib/serverName";
import { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo, Suspense } from "react";
import { wantsPlayerName, usageSlot, ghostSuffix } from "../lib/console";
import { commands } from "../lib/ipc";
import { linkInstance } from "../lib/instanceLink";
import { discordPresence } from "../lib/presence";
import { settingLabel, settingValue } from "../lib/settingsImport";
import { panelKindName } from "../lib/panelKind";
import { onRetried, useJobs, startJobEvents, setServerNames, isCancelled } from "../lib/jobs";
import type { LagDiagnosis, LauncherInstance, SshHostView, PanelHostView, MarketUpdate, FileView, LagFinding, AppRelease } from "../lib/bindings";
import { lagLine, type LagAction } from "../lib/lag";
import { liveSaved } from "../lib/liveSessions";
import { useServerGlyphs } from "../components/studio/studioGlyphs";
import { onWeb, onMonolink, monolinkHost, emitHere, listenTo, monolinkWhoAmI, webSession, monolinkTeam, monolinkPresence, monolinkPeer } from "../lib/bridge";
import { type ContextItem } from "../components/ui/ContextMenu";
import { pickFiles, offerDownload, uploadRaw, pickRawFiles } from "../lib/pickFile";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { fixSlashes, isFullPath, joinPath } from "../lib/agentPath";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { Icon } from "../components/ui/Icon";
import { MAIN_ONLY_TOOLS, SPLIT_ON, type PaneView } from "../lib/split";
import { useSplit } from "../components/ui/SplitRow";
import { PaneConsole } from "../components/console/PaneConsole";
import { Dropdown } from "../components/ui/Dropdown";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { flashRow, rowOf } from "../lib/flashRow";
import { restoreSpots, spotOf } from "../lib/scrollSpots";
import { neededBy } from "../lib/addonNeeds";
import { type AskRequest } from "../components/dialogs/AskDialog";
import { has, PUMPKIN_FORK, addonKind, coreLabel } from "../lib/kinds";
import { useOpenFiles } from "../components/servers/EditingChip";
import { sha256Hex, isSavedOver } from "../lib/hash";
import { TeamStorage } from "../components/team/TeamStorage";
import { type AddonVersion } from "../components/dialogs/VersionDialog";
import { type UpdateRow, type UpdateChoice } from "../components/dialogs/UpdateDialog";
import { tr, languageNames, t, trBack, language, wordsFor, format, setLanguage } from "../lib/i18n";
import { logStore } from "../lib/logStore";
import { useAttention, period } from "../lib/polling";
import type { Category } from "../lib/properties";
import { EmptyState, Banner, Button, List, ListRow, Card, Badge } from "../components/primitives";
import { type ConsoleLevel } from "../components/console/ConsoleOutput";
import { type TeamNotice, wantsNotice, readSwitches } from "../lib/teamNotice";
import { type PaletteItem } from "../components/CommandPalette";
import { usePaneWidth } from "../components/ui/Splitter";
import { MemoPage } from "../components/servers/MemoPage";
import { GitPage } from "../components/servers/GitPage";
import { RewindPage } from "../components/servers/RewindPage";
import { DatabasesPage } from "../components/databases/DatabasesPage";
import { StudioPage } from "../components/studio/StudioPage";
import { LogsPane } from "../components/servers/LogsPage";
import { BackupsPane } from "../components/servers/BackupsPage";
import { OverviewPage } from "../components/servers/OverviewPage";
import { PlayersPane } from "../components/servers/PlayersPage";
import { WorldsPage } from "../components/servers/WorldsPage";
import { NetworkPage } from "../components/servers/NetworkPage";
import { MonitorPage } from "../components/servers/MonitorPage";
import { PropertiesPane } from "../components/servers/PropertiesPage";
import { type Services } from "../lib/services";
import { useRoles } from "../lib/roles";
import { useWebPanel } from "./useWebPanel";
import { useModpack } from "./useModpack";
import { isNbtEditable } from "../components/files/NbtEditor";
import type { Cursor } from "../components/files/CodeEditor";
import { readCompact, applyCompact } from "../lib/density";
import { used, bytes, statusInfo, shownStatus, isProxy, isImage, isViewable, realVersion, relativeTime, isOff } from "../lib/format";
import { CLIENT_ON, Addon, AddonReport, AddonStatus, AddonUpdate, AgentHome, AppSettings, ArchiveProgress, BrowseEntry, CONSOLE_WAIT_MS, CatalogHit, CommandBook, CoreBuild, CoreBuildNews, DownloadProgress, Finding, InstallPlan, Instance, JavaProcess, JavaRuntime, LiveState, Log, MARKET, Modal, ModalStack, NO_GROUP, NavPoint, Ping, ProjectDetail, ProjectShot, ProjectVersion, RAIL_GROUP, REMOTE_TOOLS, Resource, SLASH_TAIL, SPARK_MODRINTH_ID, SshJob, Task, Tool, TrashEntry, TrashFile, UpgradeHistory, WaitingAddon, compareVersions, consoleCommands, fallbackVersions, homeTool, instanceNav, isHomeTool, isClientOnly, isNative, modalShell, nextModal, panelNav, pumpkinCommands, samePlace, sayWhatHappened, toolAllowed, usesMarket, canTest } from "./shared";
import { useFlag } from "../lib/alpha";
import { dropMapJump, useMapJump } from "../lib/mapJump";
import { dropPlayerJump, usePlayerJump } from "../lib/playerJump";
import { turnPage } from "../lib/motion";
import { mayLeave } from "../lib/leaveGuard";

export function useAppController() {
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
    }
  };
  const explorerPane = usePaneWidth("file-explorer", 248, 180, 480);
  const [instances, setInstances] = useState<Instance[]>([]);
  const jobs = useJobs();
  useEffect(() => {
    startJobEvents();
  }, []);
  useEffect(() => {
    if (!onWeb) void commands.checkupLanguage(new Intl.DisplayNames(["en"], { type: "language" }).of(language()) ?? "English").catch(() => undefined);
  }, []);
  useEffect(() => {
    setServerNames((id) => instances.find((one) => one.id === id)?.name ?? "");
  }, [instances]);
  const instancesRef = useRef<Instance[]>([]);
  instancesRef.current = instances;
  useEffect(() => {
    if (onWeb) return;
    let unlisten: (() => void) | undefined;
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
  const [sparkOpen, setSparkOpen] = useState(false);

  const [updatePlan, setUpdatePlan] = useState<UpdateRow[] | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [versionPick, setVersionPick] = useState<{
    addon: Addon;
    projectId: string;
    title: string;
    iconUrl: string | null;
    list: AddonVersion[] | null;
    error: string;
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
  const [catalogExcluded, setCatalogExcluded] = useState<string[]>([]);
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
  const [addonGroups, setAddonGroups] = useState<Record<string, string>>({});
  const [groupDraft, setGroupDraft] = useState<string | null>(null);
  const [addonTab, setAddonTab] = useState<"plugin" | "mod">("plugin");
  const [addonSort, setAddonSort] = useState("name");
  const [addonDesc, setAddonDesc] = useState(false);
  const [pickedAddons, setPickedAddons] = useState<string[]>([]);
  const addonDrag = useRef<{ index: number; base: string[]; on: boolean } | null>(null);
  const addonDragged = useRef(false);
  const [toolLoading, setToolLoading] = useState(false);
  const historyRef = useRef<NavPoint[]>([]);
  const historyAt = useRef(-1);
  const travelling = useRef(false);
  const travelSeq = useRef(0);
  const travelSeen = useRef<NavPoint | null>(null);
  const lastPlace = useRef(new Map<string, NavPoint>());
  const [navState, setNavState] = useState({ back: false, forward: false });
  const wantedSub = useRef<string | null>(null);
  const innerSub = useInnerPlace();
  useEffect(() => {
    function stop(event: Event) {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".titlebar-nav, .context-menu")) return;
      if (event instanceof MouseEvent && (event.button === 3 || event.button === 4)) return;
      if (event instanceof KeyboardEvent && ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      if (event instanceof KeyboardEvent && event.altKey && event.key.startsWith("Arrow")) return;
      if (travelling.current) {
        travelling.current = false;
        travelSeq.current += 1;
        const seen = travelSeen.current;
        if (seen && historyRef.current[historyAt.current]) historyRef.current[historyAt.current] = seen;
      }
      travelSeen.current = null;
      if (target?.closest(".ask-backdrop, [role='dialog'], [role='alertdialog']")) return;
      wantedSub.current = null;
      wantPlace(null);
    }
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
    return () => {
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("keydown", stop, true);
    };
  }, []);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; from?: { x: number; y: number }; items: ContextItem[] } | null>(null);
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
    defaultJvmArgs: "",
    keepBackupDays: 30,
    keepAutoBackups: 0,
    consoleLineLimit: 2000,
    backupRoot: "",
    backupWorldsOnly: false,
    backupIncludeGit: false,
    backupOnlyChanges: false,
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
    statsNoticeSeen: true,
    keepAwake: "off",
    agentCrash: false,
    agentMorning: "",
  });
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [trashEntries, setTrashEntries] = useState<TrashEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [loadError, setLoadError] = useState("");
  const [draggedInstanceId, setDraggedInstanceId] = useState<string | null>(
    null,
  );
  const [{ modal, under: underModal }, setModalStack] = useState<ModalStack>({ modal: "none", under: "none" });
  const setModal = useCallback((next: Modal) => setModalStack((old) => nextModal(old, next)), []);
  const pageModal = underModal === "none" ? modal : underModal;
  const [settingsTab, setSettingsTab] = useState<"account" | "general" | "server" | "notify" | "trash" | "about" | "staff">("general");
  const openAccount = useCallback(() => {
    setSettingsTab("account");
    setModal("settings");
  }, [setModal]);
  const [createStep, setCreateStep] = useState<"pick" | "core" | "modpack" | "instance" | "import">("pick");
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
  const [homeView, setHomeView] = useState<"client" | "servers" | "agent">("servers");
  useEffect(() => {
    if (!onWeb && page === "home") void commands.countTab(`home-${homeView}`).catch(() => {});
  }, [page, homeView]);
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
  const [monolinkView, setMonolinkView] = useState<"teams" | "log" | "roles">("teams");
  const [historyView, setHistoryViewState] = useState<"auto" | "git">(() => {
    try {
      return localStorage.getItem("monolab.historyView") === "git" ? "git" : "auto";
    } catch {
      return "auto";
    }
  });
  const [historyFile, setHistoryFile] = useState("");
  const setHistoryView = useCallback((next: "auto" | "git") => {
    setHistoryViewState(next);
    try {
      localStorage.setItem("monolab.historyView", next);
    } catch {
    }
  }, []);
  const [webAdmin, setWebAdmin] = useState(!onWeb);
  const [teamRole, setTeamRole] = useState("");
  const [onNode, setOnNode] = useState(false);
  const [teamHere, setTeamHere] = useState<string[]>([]);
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
  const [tool, setTool] = useState<Tool>("console");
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
  const [noticeAct, setNoticeAct] = useState<{ text: string; label: string; run: () => void } | null>(null);
  function sayWith(text: string, label: string, run: () => void) {
    setNoticeAct({ text, label, run });
    setNoticeMorph(null);
    setNoticePending(false);
    setNotice(text);
    setNoticeKey((key) => key + 1);
  }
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
  useLayoutEffect(() => {
    if (isCancelled(error)) setError(null);
  }, [error]);
  const [desktopAlertsEnabled, setDesktopAlertsEnabled] = useState(
    () => localStorage.getItem("monolab-desktop-alerts") === "enabled",
  );
  const invitesTold = useRef(new Set<string>());
  const [invitePops, setInvitePops] = useState<{ team: string; name: string; by: string; busy?: boolean }[]>([]);
  async function answerInvite(team: string, accept: boolean) {
    const one = invitePops.find((pop) => pop.team === team);
    setInvitePops((now) => now.map((pop) => (pop.team === team ? { ...pop, busy: true } : pop)));
    try {
      await commands.accountApi("POST", `/v2/me/invites/${encodeURIComponent(team)}`, JSON.stringify({ accept }));
      setInvitePops((now) => now.filter((pop) => pop.team !== team));
      setNotice(accept ? tr("You joined {0}.", [one?.name ?? team]) : tr("Turned down the invite to {0}.", [one?.name ?? team]));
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
  const refusedAsked = useRef(new Set<string>());
  const refusedQueue = useRef<Promise<void>>(Promise.resolve());
  async function askRefusedPlugin(serverId: string, plugin: string) {
    const server = instancesRef.current.find((one) => one.id === serverId)?.name ?? "";
    let permissions: string[] = [];
    try {
      permissions = await commands.pumpkinRefusedPermissions(serverId, plugin);
    } catch {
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
  const [resources, setResources] = useState<Record<string, Resource>>({});
  const [pings, setPings] = useState<Record<string, Ping>>({});
  const [addons, setAddons] = useState<Addon[]>([]);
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
    const way = addonDesc ? -1 : 1;
    return list.sort((a, b) => {
      const byName = nameOf(a).localeCompare(nameOf(b), "en");
      if (addonSort === "kind") return a.kind.localeCompare(b.kind) * way || byName;
      return byName * way;
    });
  }, [tabAddons, addonCards, addonQuery, addonFilter, addonSort, addonDesc, addonUpdateBy, addonGroups]);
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
  const [marketFiles, setMarketFiles] = useState<{ fileName: string; projectId: string }[]>([]);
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
  const [precheckFor, setPrecheckFor] = useState<Instance | null>(null);
  const [compact, setCompactState] = useState(readCompact);
  const [languageLabels, setLanguageLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    void languageNames().then(setLanguageLabels);
  }, []);
  const [live, setLive] = useState<LiveState | null>(null);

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
  const [dbHostsSeen, setDbHostsSeen] = useState(0);
  const [trashBusy, setTrashBusy] = useState(false);
  const [browsePath, setBrowsePath] = useState("");
  const [browseEntries, setBrowseEntries] = useState<BrowseEntry[]>([]);
  const [serverIcons, setServerIcons] = useState<Record<string, string>>({});
  const iconsAsked = useRef(new Set<string>());
  const [fileContent, setFileContent] = useState("");
  const [fileSaved, setFileSaved] = useState("");
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const tabBuffers = useRef(new Map<string, { content: string; saved: string; image: string | null; view?: FileView | null }>());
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
  const {
    webPanel,
    setWebPanel,
    webAccounts,
    setWebAccounts,
    webBinds,
    setWebBinds,
    accountDraft,
    setAccountDraft,
    webBusy,
    setWebBusy,
    openDirect,
    setOpenDirect,
    refreshWebPanel,
    toggleWebPanel,
    changeWebHttps,
    changeWebBind,
    webOptions,
    toggleDirect,
    refreshWebAccounts,
    saveWebAccount,
    deleteWebAccount,
    confirmInternet,
  } = useWebPanel({ modal: pageModal, confirmAction, setNotice, setError });
  const { roles: roleList } = useRoles();
  useEffect(() => {
    if (pageModal !== "tasks") setTaskDraft(null);
    if (pageModal !== "web") setAccountDraft(null);
    setSessionOpen(null);
    if (modalShell[pageModal] === "as-panel" && page === "instance") {
      setPage("home");
      setSelectedId(null);
    }
  }, [pageModal, setAccountDraft]);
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
  }, [setModal]);
  const seenMonolinkInvite = useCallback(() => setMonolinkInvite(null), []);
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
  const { cfKeyDraft, cfKeySet, cfPack, getPack, importCfPack, importMrpack, includeClientOnlyMods, mrpackEntries, mrpackPath, packBusy, packGetting, packHits, packQuery, packSearched, packSource, pickMrpackFile, previewPack, saveCfKey, searchPacks, setCfKeyDraft, setCfPack, setIncludeClientOnlyMods, setMrpackEntries, setMrpackPath, setPackHits, setPackQuery, setPackSource } = useModpack({ selected, catalogQuery, lastSearchedRef, call, confirmAction, refreshAddons, setError, setNotice });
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
  useEffect(() => showInRow(placeBar), [placeBar, place]);
  const [shownGroup, setShownGroup] = useState(() => {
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
          (onMonolink ||
          atPlace(item, place)),
      ),
    [instances, filter, place, groupShown],
  );
  function showGroup(next: string) {
    setShownGroup(next);
    if (onMonolink) return;
    try {
      localStorage.setItem("monolab-group-filter", next);
    } catch {
    }
  }
  async function moveToGroup(instance: Instance, group: string) {
    await call(
      () => commands.setServerGroup(instance.id, group),
      group ? tr("Moved {0} to {1}.", [instance.name, group]) : tr("Took {0} out of its group.", [instance.name]),
    );
  }
  async function moveToNewGroup(instance: Instance) {
    const named = (await askText(tr("New group"), tr("Group name"), "", tr("Create")))?.trim();
    if (named) await moveToGroup(instance, named);
  }
  const [pickingServers, setPickingServers] = useState(false);
  const [pickedServerIds, setPickedServerIds] = useState<string[]>([]);
  const pickedServers = instances.filter((one) => pickedServerIds.includes(one.id));
  function pickServer(id: string) {
    setPickingServers(true);
    setPickedServerIds((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
  }
  function pickServers(ids: string[]) {
    setPickingServers(true);
    setPickedServerIds(ids);
  }
  function dropServerPicks() {
    setPickingServers(false);
    setPickedServerIds([]);
  }
  useEffect(() => {
    setPickingServers(false);
    setPickedServerIds([]);
  }, [page, place, homeView]);
  async function movePickedToGroup(group: string | null) {
    const named = group ?? (await askText(tr("New group"), tr("Group name"), "", tr("Create")))?.trim();
    if (named === undefined || (group === null && !named)) return;
    const members = pickedServers;
    const ok = await call(
      async () => {
        for (const one of members) await commands.setServerGroup(one.id, named);
      },
      named
        ? tr("Moved {0, plural, one {# server} other {# servers}} to {1}.", [members.length, named])
        : tr("Took {0, plural, one {# server} other {# servers}} out of their groups.", [members.length]),
    );
    if (ok) dropServerPicks();
  }
  function pickedGroupItems() {
    return [
      ...serverGroups.map((one) => ({ label: one, icon: "layers", onSelect: () => void movePickedToGroup(one) })),
      { label: tr("New group…"), icon: "plus", onSelect: () => void movePickedToGroup(null) },
      ...(pickedServers.some((one) => one.group) ? [{ label: tr("Remove from group"), icon: "close", onSelect: () => void movePickedToGroup("") }] : []),
    ];
  }
  function groupItem(instance: Instance): ContextItem {
    return {
      label: tr("Group"),
      icon: "layers",
      sub: [
        ...serverGroups.map((one) => ({ label: one, icon: one === instance.group ? "check" : "layers", disabled: one === instance.group, onSelect: () => void moveToGroup(instance, one) })),
        "-",
        { label: tr("New group…"), icon: "plus", onSelect: () => void moveToNewGroup(instance) },
        ...(instance.group ? [{ label: tr("Remove from group"), icon: "close", onSelect: () => void moveToGroup(instance, "") }] : []),
      ],
    };
  }
  async function startGroup(members: Instance[]) {
    const waiting = members.filter((one) => isOff(one.status) && !one.checking && !one.missing && !one.unreachable);
    const skipped: string[] = [];
    await call(async () => {
      for (const one of waiting) {
        const found = await commands.precheckInstance(one.id).catch(() => [] as Finding[]);
        if (found.length) {
          skipped.push(`${one.name} (${trBack(found[0].title)})`);
          continue;
        }
        await commands.startInstance(one.id);
      }
    });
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
    const here = instances.filter((one) => onMonolink || atPlace(one, place));
    const { all, live, cpu, online, names, memory, memoryTop } = summarize(here, resources, pings, (core) => has(core, "java"));
    const quiet = !live.length;
    return all ? (
      <div className="monitor-grid list-summary">
        <div>
          <span>{tr("Server")}</span>
          <strong>{all}</strong>
        </div>
        <div>
          <span>{tr("Running")}</span>
          <strong className={quiet ? "quiet" : "on"}>{live.length}</strong>
          {all <= 40 && (
            <span className="summary-seats" aria-hidden="true">
              {here.map((one) => (
                <i key={one.id} className={isLive(one) ? "on" : undefined} />
              ))}
            </span>
          )}
        </div>
        <div>
          <span>CPU</span>
          <strong className={quiet ? "quiet" : undefined}>{Math.round(cpu)}%</strong>
          {!quiet && (
            <span className="summary-bar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, Math.max(0, cpu))}%` }} />
            </span>
          )}
        </div>
        <div className="player-peek-host">
          <span>{tr("Players")}</span>
          <strong className={quiet ? "quiet" : undefined}>{online}</strong>
          <PlayerPeek names={names} online={online} onPick={(name) => {
            const at = live.find((one) => pings[one.id]?.names?.includes(name));
            if (at) openPlayer(at, name);
          }} />
        </div>
        <div>
          <span>{tr("Memory use")}</span>
          <strong className={quiet ? "quiet" : undefined}>{quiet ? "0" : used(memory)} {memoryTop > 0 && <small>/ {bytes(memoryTop)}</small>}</strong>
          {!quiet && (
            <span className="summary-bar" aria-hidden="true">
              <i style={{ width: `${memoryTop > 0 ? Math.min(100, (memory / memoryTop) * 100) : 0}%` }} />
            </span>
          )}
        </div>
      </div>
    ) : null;
  })();

  function openPlayer(server: Instance, name: string) {
    setPlayerTab("all");
    openManage(server, "players");
    flashRow(rowOf("player-name", name));
  }
  function backUpFromTodo(id: string) {
    const server = instances.find((one) => one.id === id);
    setNotice(tr("Backing up {0}…", [server?.name ?? id]));
    void commands.createBackup(id, "", false, []).then(
      (made) => sayWith(tr("Backup done."), tr("View"), () => {
        if (!server) return;
        openManage(server, "backups");
        flashRow(rowOf("backup", made.fileName));
      }),
      (cause) => setError(String(cause)),
    );
  }

  function paletteItems(): PaletteItem[] {
    const out: PaletteItem[] = [];
    if (selected && page === "instance") {
      const here = selected;
      for (const { slot, label, locked } of railSlots(here)) {
        if (!locked) out.push({ id: `tool-${slot.id}`, label, group: here.name, icon: slot.icon, run: () => void loadTool(slot.id) });
      }
      const off = isOff(here.status);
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
    return out;
  }

  function confirmAction(
    title: string,
    body: string,
    confirmLabel: string,
    danger = false,
    lines?: string[],
  ): Promise<boolean> {
    return new Promise((resolve) =>
      setAsk({
        title,
        body,
        confirmLabel,
        danger,
        lines,
        resolve: (value) => resolve(value !== null),
      }),
    );
  }
  function askFor(request: Omit<AskRequest, "resolve">): Promise<string | null> {
    return new Promise((resolve) => setAsk({ ...request, resolve }));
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
type FileMove = { from: string; to: string };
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
    if (/[#&]invite=/.test(window.location.hash)) {
      setWebReady(false);
      return;
    }
    if (onMonolink) {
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
    const restored = listenTo<string>("server-log-restored", (id) =>
      void commands.getConsoleLogs(id).then((stored) => logStore.replace(id, stored), () => {}),
    );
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
            body: trBack(payload.message),
          });
      },
    );
    const refused = listenTo<{ serverId: string; plugin: string }>("pumpkin-permission-denied", (payload) => {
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
    const teamNotice = listenTo<TeamNotice>("team-notice", (payload) => {
      if (!wantsNotice(payload, myHandle.current, readSwitches())) return;
      const server = instancesRef.current.find((one) => one.id === payload.serverId)?.name ?? "";
      let text = "";
      if (payload.kind === "assigned") text = tr("{0} is yours now.", [payload.text]);
      else if (payload.kind === "assetAdded") text = tr("{0} was added to the studio of {1}.", [payload.text, server]);
      else if (payload.kind === "proposalNew") text = tr("A change to {0} waits for review on {1}.", [payload.text, server]);
      else if (payload.kind === "proposalDone") text = payload.text;
      else if (payload.kind === "savedOver") {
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
      void restored.then((remove) => remove());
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
    }
  }, [instances, startingServer]);
  useEffect(() => {
    for (const instance of instances) {
      if (instance.id in serverIcons || iconsAsked.current.has(instance.id)) continue;
      iconsAsked.current.add(instance.id);
      void commands.getServerIcon(instance.id)
        .then((icon) =>
          setServerIcons((current) => ({ ...current, [instance.id]: icon ?? "" })),
        )
        .catch(() => undefined)
        .finally(() => iconsAsked.current.delete(instance.id));
    }
  }, [instances, serverIcons]);
  const javaPeriod = period(15_000, attention);
  useEffect(() => {
    if (javaPeriod === null || !webAdmin) return;
    void refreshJavaProcs();
    const timer = window.setInterval(() => void refreshJavaProcs(), javaPeriod);
    return () => window.clearInterval(timer);
  }, [javaPeriod, webAdmin]);
  function setCompact(next: boolean) {
    setCompactState(next);
    applyCompact(next);
  }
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
    page === "home"
      ? instances
          .filter((instance) => instance.status === "running")
          .map((instance) => instance.id)
          .join(",")
      : selected?.status === "running"
        ? selected.id
        : "";
  const resourcesPaused = modal !== "none";
  useFlag("studio");
  useEffect(() => {
    if (!visibleRunning) {
      setResources({});
      setPings({});
      return;
    }
    if (resourcePeriod === null || resourcesPaused) return;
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
  }, [visibleRunning, resourcePeriod, resourcesPaused]);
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
  async function openCreate(step: "pick" | "import" = "pick") {
    resetForm();
    setCreateStep(step);
    setCreateSnapshots(false);
    const shown = page === "instance" && selected ? selected.remoteHost : place;
    setCreateWhere(!onWeb && shown && shown in sshHosts ? shown : "local");
    reloadSshHosts();
    setCreateFree(null);
    setModal("create");
    if (!onWeb) void commands.serversRootFreeBytes().then(setCreateFree).catch(() => setCreateFree(null));
    try {
      setSuggestedName(await commands.suggestServerName());
    } catch {
      setSuggestedName(tr("New server"));
    }
  }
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
      const list = (await commands.listCoreVersions(core, createSnapshots)).filter((one) => one !== PUMPKIN_FORK);
      const shown = list.length ? list : fallbackVersions;
      setVersions(shown);
      setForm((now) => (now.core === core && !now.version ? { ...now, version: shown[0] } : now));
      void loadCoreBuilds(core, shown[0]);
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
      if ("defaultMemoryMib" in patch || "defaultJvmArgs" in patch) await refresh();
    } catch (cause) {
      setError(String(cause));
    }
  }
  useEffect(() => {
    if (onWeb || onMonolink) return;
    void commands.pendingCrash().then(async (report) => {
      if (!report) return;
      if (import.meta.env.DEV) {
        void commands.answerCrash(false).catch(() => {});
        return;
      }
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
  async function stoppedByUpdate(version: string) {
    const ids = await commands.serversStoppedByUpdate(version).catch(() => [] as string[]);
    return ids.map((id) => instancesRef.current.find((one) => one.id === id)?.name ?? id);
  }
  async function installAppVersion(version: string) {
    const running = await stoppedByUpdate(version);
    const older = compareVersions(version, appVersion) < 0;
    const ok = await confirmAction(
      tr("Install version {0}?", [version]),
      [
        older ? tr("Older versions may not read settings or data saved by a newer version. Back up important servers first.") : "",
        running.length ? tr("{0} will be stopped before installing.", [running.join(", ")]) : "",
        tr("The update notice keeps showing. Choose Later to hide it until the app restarts."),
      ].filter(Boolean).join(" "),
      tr("Install"),
    );
    if (!ok) return;
    setError(null);
    setUpdateState({ stage: "downloading", version });
    const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) =>
      showDownloaded(payload.received, payload.total),
    );
    try {
      await commands.installAppVersion(version);
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    } finally {
      stop();
    }
  }
  function showDownloaded(received: number, total: number | null) {
    const percent = downloadPercent(received, total);
    setUpdateState((current) =>
      current.stage === "downloading" && current.percent === percent ? current : { ...current, stage: "downloading", percent },
    );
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
    const wanted = updateState.version ?? "";
    const running = await stoppedByUpdate(wanted);
    if (running.length) {
      const ok = await confirmAction(
        tr("Updating now will stop the server"),
        tr("{0} is running. Before updating, the app sends a stop command and waits up to 25 s for the server to shut down. Players will be disconnected. Continue?", [running.join(", ")]),
        tr("Update anyway"),
      );
      if (!ok) return;
    }
    try {
      setError(null);
      if (settingsRef.current.updateChannel === "beta") {
        setUpdateState((current) => ({ ...current, stage: "downloading", percent: undefined }));
        const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) =>
          showDownloaded(payload.received, payload.total),
        );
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
      setUpdateState((current) => ({ ...current, stage: "downloading", percent: undefined }));
      await found.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength;
          showDownloaded(done, total);
        }
      });
      if (running.length) setUpdateState((current) => ({ ...current, stage: "stopping", percent: undefined }));
      await commands.stopServersForUpdate(found.version);
      setUpdateState((current) => ({ ...current, stage: "ready", percent: 100 }));
      await found.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    }
  }
  const [restartingId, setRestartingId] = useState<string | null>(null);
  async function restartInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Restart {0}?", [instance.name]),
        tr("Saves the world, then restarts the server. Players are briefly disconnected."),
        tr("Restart"),
      ))
    )
      return;
    setRestartingId(instance.id);
    await call(() => commands.restartInstance(instance.id));
    setRestartingId((now) => (now === instance.id ? null : now));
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
        trashEntries.map((one) => one.name),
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
          tr("Updated {0} to {1}.", [one.title, one.latest]) + (!isOff(instance.status) ? " " + tr("Applies on the next start.") : ""),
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
    if (!toolAllowed(instance.core, next) || next === "claude") next = "console";
    if (!onWeb) void commands.countTab(next).catch(() => {});
    if (next === "config") next = "properties";
    if (next === "properties" && onNode) next = "overview";
    if (next === "overview" && instance.panelHost) next = "startup";
    if (next === "overview" && homeOf(instance) === "console") {
      setNotice(tr("Stop the server before changing these settings."));
      return false;
    }
    if (!mayLeave()) return false;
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
    if (next === "rewind") setHistoryViewState("auto");
    setTool(next);
    setToolLoading(true);
    try {
      if (next === "studio") void commands.addonStatus(instance.id).then(setAddon).catch(() => {});
      if (next === "monitor" || next === "addon") void commands.addonStatus(instance.id).then(setAddon).catch(() => {});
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
  const afterRetry = useRef<(server: string) => void>(() => {});
  afterRetry.current = (server) => {
    void refresh();
    if (page !== "instance" || selected?.id !== server) return;
    if (tool === "addons") void loadTool("addons", selected, true);
    if (tool === "files") void browseTo(browsePath);
  };
  useEffect(() => onRetried((server) => afterRetry.current(server)), []);
  const selectedUnreachable = !!selected?.unreachable;
  const wasUnreachable = useRef(selectedUnreachable);
  useEffect(() => {
    if (wasUnreachable.current && !selectedUnreachable && page === "instance" && ["properties", "rewind", "git"].includes(tool)) void loadTool(tool);
    wasUnreachable.current = selectedUnreachable;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUnreachable]);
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
    if (!mayLeave()) return;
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
    if (CLIENT_ON) setHomeView("client");
  }
  const recentServers = useMemo(
    () => [...instances].sort((a, b) => (b.lastRunAt || b.createdAt) - (a.lastRunAt || a.createdAt)),
    [instances],
  );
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
  function leaveMonolink() {
    void import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke("monolink_close", { peer: monolinkPeer, team: monolinkTeam }).catch((cause) => setError(String(cause))),
    );
  }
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
    const at = one && view.tool ? paneTool(one, view) : view.tool;
    const toolLabel = at ? [...instanceNav(), ...panelNav()].find((item) => item.id === at)?.label : undefined;
    return [one?.name ?? tr("Server"), toolLabel].filter(Boolean).join(" · ");
  }
  function homeOf(one: Instance): Tool {
    const starting =
      startingServer?.id === one.id || restartingId === one.id || (consoleWatch?.id === one.id && one.status === "stopped");
    return homeTool(one, starting);
  }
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
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key !== "\\") return;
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
  function goAgent() {
    goHome();
    setHomeView("agent");
  }
  function askAgent(server: string, ask: { session?: string; text?: string }) {
    if (page === "instance" && selected?.id === server) toggleAgentBeside(true);
    else goAgent();
    wantAgent({ server, ...ask });
  }
  function openManage(instance: Instance, tool?: Tool) {
    if (!mayLeave()) return;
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
      void loadTool(isHomeTool(remembered.tool) ? homeOf(instance) : remembered.tool, instance).then((ok) => { if (ok !== false) void restoreInside(remembered); });
      return;
    }
    void loadTool(tool ?? homeOf(instance), instance);
  }
  const mapJump = useMapJump();
  useEffect(() => {
    if (!mapJump) return;
    const target = instances.find((one) => one.id === mapJump.server);
    if (target && toolAllowed(target.core, "worlds")) {
      openManage(target, "worlds");
      return;
    }
    dropMapJump();
    setError(tr("This server can't be found."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapJump]);
  const playerJump = usePlayerJump();
  useEffect(() => {
    if (!playerJump) return;
    const target = instances.find((one) => one.id === playerJump.server);
    if (target) openManage(target, "players");
    else dropPlayerJump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerJump]);
  async function loadConsoleLogs(instance: Instance) {
    try {
      const stored = await commands.getConsoleLogs(instance.id);
      logStore.replace(instance.id, stored);
    } catch (cause) {
      setError(String(cause));
    }
  }
  const lastCreate = useRef<() => Promise<unknown>>(() => Promise.resolve());
  const retryCreate = () => lastCreate.current();
  async function create(wanted = form, host = createWhere, fallback = suggestedName) {
    lastCreate.current = () => create(wanted, host, fallback);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    const name = wanted.name.trim() || fallback;
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setCreateOperationId(operationId);
    setDownload({ stage: "resolving", core: wanted.core, version: wanted.version });
    setModal("none");
    const ok = await call(
      () =>
        commands.createInstance({
            ...wanted,
            minMemoryMib: wanted.maxMemoryMib,
            name: wanted.name.trim(),
            eulaAccepted: true,
            operationId,
          }),
      tr("Created {0}.", [name]),
    );
    setCreating(false);
    setCreateOperationId(null);
    setDownload(null);
    if (!ok) return;
    if (!(await moveToChosenHost(before, name, host))) return;
    celebrateCreatedServer(before);
    resetForm();
  }
  async function chosenHostAnswers(host = createWhere) {
    if (host === "local") return true;
    try {
      await commands.testSshHost(host);
      return true;
    } catch (cause) {
      setCreating(false);
      setError(String(cause));
      return false;
    }
  }
  async function moveToChosenHost(before: Set<string>, name: string, host = createWhere) {
    if (host === "local") return true;
    await refresh();
    const made = instancesRef.current.find((instance) => !before.has(instance.id));
    if (!made) return true;
    const moved = await call(() => commands.moveInstanceToHost(made.id, host), tr("Created {0} on the SSH server.", [name]));
    await refresh();
    if (!moved) setNotice(tr("{0} stays on this computer. Upload it later from Import a server.", [name]));
    return !!moved;
  }
  async function createFromModpack(hit: CatalogHit, host = createWhere, memory = form.maxMemoryMib) {
    lastCreate.current = () => createFromModpack(hit, host, memory);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setPackCreating(hit.title);
    setCreateOperationId(operationId);
    setDownload({ stage: "pack", core: "", version: "" });
    setModal("none");
    const ok = await call(
      () =>
        commands.createFromModpack({ projectId: hit.projectId, path: null, operationId, maxMemoryMib: memory }),
      tr("Created server {0}!", [hit.title]),
    );
    setCreating(false);
    setPackCreating(null);
    setCreateOperationId(null);
    setDownload(null);
    if (ok && (await moveToChosenHost(before, hit.title, host))) {
      celebrateCreatedServer(before);
      resetForm();
    }
  }
  async function createFromLauncher(from: LauncherInstance, mods: string[], world: string, host = createWhere, memory = form.maxMemoryMib) {
    lastCreate.current = () => createFromLauncher(from, mods, world, host, memory);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setPackCreating(from.name);
    setCreateOperationId(operationId);
    setDownload({ stage: "resolving", core: from.core, version: from.version });
    setModal("none");
    const ok = await call(
      () => commands.createFromLauncher({ id: from.id, mods, world, operationId, maxMemoryMib: memory }),
      tr("Created server {0}!", [from.name]),
    );
    setCreating(false);
    setPackCreating(null);
    setCreateOperationId(null);
    setDownload(null);
    if (ok && (await moveToChosenHost(before, from.name, host))) {
      const made = instancesRef.current.find((instance) => !before.has(instance.id));
      if (made) linkInstance(made.id, from.id);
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
    if (created.remoteHost) setPlace(created.remoteHost);
    setArrivingServerId(created.id);
  }
  useEffect(() => {
    if (!arrivingServerId) return;
    const frame = window.requestAnimationFrame(() => {
      flashRow(rowOf("server-id", arrivingServerId));
      setArrivingServerId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [arrivingServerId]);
  async function createFromModpackFile(again: string | null = null, host = createWhere, memory = form.maxMemoryMib) {
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    try {
      let path = again;
      if (path === null && onWeb) {
        const [file] = await pickFiles(".mrpack");
        if (!file) return;
        path = await commands.stashUpload(file.name, file.data);
      } else if (path === null) {
        const picked = await open({
          multiple: false,
          title: tr("Choose a modpack file"),
          filters: [{ name: tr("Modrinth modpack"), extensions: ["mrpack"] }],
        });
        path = typeof picked === "string" ? picked : null;
      }
      if (!path) return;
      const chosen = path;
      lastCreate.current = () => createFromModpackFile(chosen, host, memory);
      const operationId = crypto.randomUUID();
      setCreating(true);
      if (!(await chosenHostAnswers(host))) return;
      setPackCreating(tr("Selected modpack"));
      setCreateOperationId(operationId);
      setDownload({ stage: "pack", core: "", version: "" });
      setModal("none");
      const ok = await call(
        () => commands.createFromModpack({ projectId: "", path: chosen, operationId, maxMemoryMib: memory }),
        tr("Modpack server created!"),
      );
      setCreating(false);
      setPackCreating(null);
      setCreateOperationId(null);
      setDownload(null);
      if (ok && (await moveToChosenHost(before, tr("Selected modpack"), host))) {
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
      setNotice(tr("The console didn't come up in time. Check the server's status."));
    }, Math.max(0, consoleWatch.until - Date.now()));
    return () => window.clearTimeout(timer);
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
    if (starting && !skipCheck) {
      const found = await commands.precheckInstance(instance.id).catch(() => [] as Finding[]);
      if (found.length) {
        setFindings(found);
        setPrecheckFor(instance);
        setModal("precheck");
        return;
      }
    }
    if (starting) {
      setStartingServer({ id: instance.id, name: instance.name, at: Date.now() });
      logStore.clear(instance.id);
      const elsewhere = page === "instance" && selected?.id === instance.id && tool !== "console" && tool !== "overview";
      if (!elsewhere) {
        void loadTool("console", instance);
        if (instance.remoteHost) setConsoleWatch({ id: instance.id, until: Date.now() + CONSOLE_WAIT_MS });
      }
    }
    if (!starting) {
      stoppingRef.current.set(instance.id, instance.name);
      setConsoleWatch(null);
    }
    if (starting) dismissNotice();
    else showPending(tr("Stopping {0}.", [instance.name]));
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
  async function makeTestServer(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Make a test server from {0}?", [instance.name]),
        tr("Copies the whole server to a free port so you can try updates safely. It works while the server is running. Add-ons that use Discord or an outside database are turned off in the copy."),
        tr("Make a test server"),
      ))
    )
      return;
    let left = 0;
    const ok = await call(async () => {
      const made = await commands.makeTestServer(instance.id);
      setArrivingServerId(made.server.id);
      left = made.leftOut;
    }, tr("Test server created. Open it to see what changed and apply it."));
    if (ok && left) setNotice(tr("Test server created, but {0} files were in use and weren't copied.", [left]));
  }
  async function duplicateInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Duplicate {0}?", [instance.name]),
        tr("Copies the entire server folder except backups. The copy keeps the same port, so change it before running both at once."),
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
    if (action.kind === "overview") return;
    if (action.kind === "properties") {
      void loadTool("properties");
      return;
    }
    if (action.kind === "copy") {
      await copyText(action.command).catch(() => {});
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
  async function installAddon(target?: Instance): Promise<boolean> {
    const instance = target ?? selected;
    if (!instance) return false;
    const here = instance.id === selected?.id;
    const asks = instance.core === "Pumpkin" && !(here && addon?.installed);
    const live = instance.status !== "stopped" && instance.status !== "crashed";
    const update = here && !!addon?.installed;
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
        : live && update
          ? tr("The new add-on goes in when the server starts next.")
          : live
            ? tr("Installed Monolab {0}. Restart the server to load it.", [addon?.kind ?? tr("add-on")])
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
    if (onWeb || !selected || (tool !== "addons" && tool !== "files") || pageModal === "sftp") {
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
  }, [selected?.id, tool, pageModal]);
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
  const [treeKids, setTreeKids] = useState<Record<string, BrowseEntry[]>>({});
  const [treeTotal, setTreeTotal] = useState<Record<string, number>>({});
  const [treeOpen, setTreeOpen] = useState<Set<string>>(new Set());
  const treeServer = selected?.id ?? null;
  useEffect(() => {
    setTreeKids({});
    setTreeTotal({});
    setTreeOpen(new Set());
  }, [treeServer]);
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
      const pieces = path.split("/").filter(Boolean);
      const above = pieces.map((_, at) => pieces.slice(0, at + 1).join("/"));
      setTreeOpen((now) => new Set([...now, ...above]));
      for (const one of ["", ...above.slice(0, -1)]) if (!treeKids[one]) void loadTreeFolder(one).catch(() => undefined);
    } catch (cause) {
      setError(String(cause));
    }
  }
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
  const fileSteps = useRef<Record<string, { done: FileMove[][]; undone: FileMove[][] }>>({});
  const stepping = useRef(false);
  const stepFilesRef = useRef<(back: boolean) => Promise<void>>(async () => undefined);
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
    let path = "";
    const ok = await call(async () => {
      path = await commands.renameServerPath(instance.id, entry.path, next);
    });
    if (!ok) return;
    followMoves([{ from: entry.path, to: path }]);
    keepStep(instance.id, [{ from: entry.path, to: path }], tr("Renamed."));
  }
  function followMoves(moves: FileMove[]) {
    const moved = (one: string) =>
      moves.reduce((at, { from, to }) => (at === from ? to : at.startsWith(`${from}/`) ? to + at.slice(from.length) : at), one);
    setOpenTabs((now) => now.map(moved));
    for (const [old, kept] of [...tabBuffers.current]) {
      if (moved(old) !== old) {
        tabBuffers.current.delete(old);
        tabBuffers.current.set(moved(old), kept);
      }
    }
    const now = editorNow.current.path;
    if (now && moved(now) !== now) {
      editorNow.current = { ...editorNow.current, path: moved(now) };
      setActiveFile(moved(now));
    }
    setPickedFiles(new Set());
    setTreeKids((kids) => Object.fromEntries(Object.entries(kids).filter(([path]) => moved(path) === path)));
    const last = moves[moves.length - 1];
    for (const folder of new Set(moves.map((one) => parentOf(one.from)))) if (folder !== parentOf(last.to)) void loadTreeFolder(folder).catch(() => undefined);
    void browseTo(parentOf(last.to)).then(() => flashRow(rowOf("path", last.to)));
  }
  function keepStep(serverId: string, moves: FileMove[], text: string) {
    const kept = fileSteps.current[serverId] ?? { done: [], undone: [] };
    fileSteps.current[serverId] = { done: [...kept.done, moves].slice(-50), undone: [] };
    sayWith(text, tr("Undo"), () => void stepFilesRef.current(true));
  }
  async function runMoves(serverId: string, moves: FileMove[]) {
    const done: FileMove[] = [];
    await call(async () => {
      for (const one of moves) done.push({ from: one.from, to: await commands.moveServerPath(serverId, one.from, one.to) });
    });
    if (done.length) followMoves(done);
    return done;
  }
  async function moveEntries(paths: string[], folder: string) {
    if (!selected) return;
    const id = selected.id;
    const moves = paths
      .filter((one) => parentOf(one) !== folder && !paths.some((other) => one.startsWith(`${other}/`)))
      .map((one) => ({ from: one, to: [folder, one.split("/").pop()].filter(Boolean).join("/") }));
    if (!moves.length) return;
    const done = await runMoves(id, moves);
    const where = folder || selected.name;
    if (done.length) keepStep(id, done, done.length === 1 ? tr("Moved {0} into {1}.", [done[0].to.split("/").pop(), where]) : tr("Moved {0, plural, one {# item} other {# items}} to {1}.", [done.length, where]));
  }
  async function askMove(paths: string[]) {
    const name = paths[0].split("/").pop() ?? "";
    const folder = await askFor({
      title: paths.length === 1 ? tr("Move {0}", [name]) : tr("Move {0, plural, one {# item} other {# items}}", [paths.length]),
      body: tr("Type the folder to move into. Leave it empty for the server folder itself."),
      input: { label: tr("Folder"), value: parentOf(paths[0]), placeholder: "plugins/Example", optional: true },
      confirmLabel: tr("Move"),
    });
    if (folder !== null) await moveEntries(paths, folder.replaceAll("\\", "/").replace(/^[./]+|\/+$/g, ""));
  }
  async function stepFiles(back: boolean) {
    if (!selected || stepping.current) return;
    const id = selected.id;
    const kept = fileSteps.current[id];
    const moves = (back ? kept?.done : kept?.undone)?.at(-1);
    if (!kept || !moves) return;
    stepping.current = true;
    const done = await runMoves(id, back ? [...moves].reverse().map((one) => ({ from: one.to, to: one.from })) : moves);
    stepping.current = false;
    const whole = done.length === moves.length;
    fileSteps.current[id] = back
      ? { done: kept.done.slice(0, -1), undone: whole ? [...kept.undone, moves] : kept.undone }
      : { done: whole ? [...kept.done, moves] : kept.done, undone: kept.undone.slice(0, -1) };
    if (whole) sayWith(back ? tr("Put it back.") : tr("Moved it again."), back ? tr("Redo") : tr("Undo"), () => void stepFilesRef.current(!back));
  }
  stepFilesRef.current = stepFiles;
  useEffect(() => {
    if (page !== "instance" || tool !== "files" || modal !== "none") return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true'], .cm-editor, .ide-main, .modal-backdrop")) return;
      event.preventDefault();
      void stepFilesRef.current(key === "z" && !event.shiftKey);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, tool, modal]);
  async function trashEntry(entry: BrowseEntry, sure = false) {
    if (!selected) return;
    if (
      !sure &&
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
        list,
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
  const openedHashes = useRef(new Map<string, string>());
  const lastSaved = useRef(0);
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
    setOpenTabs((tabs) => [...tabs]);
    if (ok) void browseTo(browsePath);
  }
  const [playerTab, setPlayerTab] = useState<"online" | "all" | "whitelist" | "operator" | "ban" | "reports" | "ranks" | "permissions">("all");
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
  function openUpdatePlan(only?: string[]) {
    const rows: UpdateRow[] = (addonUpdates ?? []).filter((update) => !only || only.includes(update.fileName)).map((update) => {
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
    if (pinned.length && !isOff(selected.status)) {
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
        isOff(selected.status)
          ? tr("Downloads the new file and verifies its SHA‑512 hash before removing the old file. The old file is kept so you can roll back.")
          : tr("The server is running, so this can't be changed yet. The new file will be downloaded now and applied on the next start. The current version keeps running until then."),
        isOff(selected.status) ? tr("Apply update") : tr("Download and queue"),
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
    const left = on ? [] : neededBy(addons, targets.map((one) => one.fileName));
    if (
      left.length &&
      !(await confirmAction(tr("Other add-ons need these"), tr("These may not load without them."), tr("Disable anyway"), true, left.map((one) => one.name)))
    )
      return;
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
    const left = neededBy(addons, pickedAddons);
    if (
      !(await confirmAction(
        tr("Move {0, plural, one {# item} other {# items}} to the trash?", [pickedAddons.length]),
        left.length
          ? tr("Add-ons that stay need some of these and may not load without them: {0}", [left.map((one) => one.name).join(", ")])
          : tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
        addons.filter((one) => pickedAddons.includes(one.fileName)).map((one) => one.name),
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
        () => commands.exportSettings(target, JSON.stringify({ compact })),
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
      let display: { compact?: unknown } = {};
      try {
        display = preview.display ? (JSON.parse(preview.display) as typeof display) : {};
      } catch {
        display = {};
      }
      const nextCompact = typeof display.compact === "boolean" && display.compact !== compact ? display.compact : null;
      const lines = [
        ...preview.changes.map((change) => tr("{0}: {1} → {2}", [settingLabel(change.key), settingValue(change.from), settingValue(change.to)])),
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
      error: "",
    });
    try {
      const list = await commands.listAddonVersions(selected.id, projectId, one.kind === "plugin" ? "plugin" : "mod");
      setVersionPick((open) => (open?.projectId === projectId ? { ...open, list } : open));
    } catch (cause) {
      const error = trBack(String(cause));
      setVersionPick((open) => (open?.projectId === projectId ? { ...open, list: [], error } : open));
    }
  }
  async function swapVersion(version: AddonVersion) {
    if (!selected || !versionPick) return;
    const { addon, projectId, title } = versionPick;
    if (!isOff(selected.status) && !selected.remoteHost) {
      const newest = addonUpdateBy.get(addon.fileName);
      if (newest?.newVersion !== version.name) {
        setVersionPick({ ...versionPick, error: tr("Stop the server before choosing a version other than the latest.") });
        return;
      }
      setDialogBusy(true);
      await applyAddonUpdates([addon.fileName], false);
      setDialogBusy(false);
      setVersionPick(null);
      return;
    }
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
  function holdAddonDrag(next: typeof addonDrag.current) {
    addonDrag.current = next;
  }
  function markAddonDragged(on: boolean) {
    addonDragged.current = on;
  }
  async function toggleAddon(one: Addon, title: string) {
    if (!selected) return;
    const left = one.enabled ? neededBy(addons, [one.fileName]) : [];
    if (
      left.length &&
      !(await confirmAction(tr("Other add-ons need {0}", [title]), tr("These may not load without it."), tr("Disable anyway"), true, left.map((item) => item.name)))
    )
      return;
    await call(
      () =>
        commands.toggleAddon(selected.id, one.fileName, one.kind).then((renamed) => {
          setAddons((list) => list.map((it) => (it.fileName === one.fileName ? { ...it, fileName: renamed, enabled: !it.enabled } : it)));
          setAddonCards((cards) => {
            const { [one.fileName]: moved, ...rest } = cards;
            return moved ? { ...rest, [renamed]: moved } : cards;
          });
        }),
      one.enabled ? tr("Disabled {0}.", [title]) : tr("Enabled {0}.", [title]),
    );
  }
  async function deleteAddon(one: Addon, sure = false) {
    if (!selected) return;
    const left = neededBy(addons, [one.fileName]);
    if (
      (!sure || left.length > 0) &&
      !(await confirmAction(
        tr("Move {0} to the trash?", [one.name]),
        left.length
          ? tr("Other add-ons need it. These may not load without it.")
          : tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
        left.map((item) => item.name),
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
    setCatalogExcluded([]);
    setCatalogVersions(versions);
    setBrowseVersionList(versions);
    setBrowseKind("addon");
    turnPage("next", () => setBrowseOpen(true));
    void searchCatalog("", 0, [], catalogEnvironment, versions, catalogLoader, []);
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
      markInstalling(item.projectId, true);
      const ok = await call(
        () => commands.installMarketPlugin(selected.id, item.projectId),
        tr("Installed {0}.", [item.title]) + (!isOff(selected.status) ? " " + tr("Applies on the next start.") : ""),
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
        : tr("Installed {0}.", [item.title])) + (!isOff(selected.status) ? " " + tr("Applies on the next start.") : ""),
    );
    setDialogBusy(false);
    setDepAsk(null);
    if (ok) await refreshAddons(selected);
    markInstalling(item.projectId, false);
  }
  function pickCatalogCategories(only: string[], without: string[]) {
    setCatalogCategories(only);
    setCatalogExcluded(without);
    void searchCatalog(catalogQuery, 0, only, catalogEnvironment, catalogVersions, catalogLoader, without);
  }
  async function searchCatalog(
    query = catalogQuery,
    page = 0,
    categories = catalogCategories,
    environment = catalogEnvironment,
    versions = catalogVersions,
    loader = catalogLoader,
    excluded = catalogExcluded,
  ) {
    if (!selected) return;
    try {
      setError(null);
      setCatalogBusy(true);
      lastSearchedRef.current = query;
      const result = await commands.searchAddonCatalog(selected.id, query, page, categories, environment, versions, loader, excluded);
      setCatalogHits(result.hits);
      setCatalogMore(result.hasMore);
      setCatalogPage(result.page);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setCatalogBusy(false);
    }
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
      consoleCommands().find((one) => one.name === name)?.hint ?? extra ?? "";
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
            ? [...consoleCommands(), ...pumpkinCommands()]
            : consoleCommands()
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
      consoleCommands().some(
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
  const homeNow = selected ? homeOf(selected) : null;
  useEffect(() => {
    if (page !== "instance" || !selected || !homeNow || !isHomeTool(tool) || tool === homeNow) return;
    void loadTool(homeNow, selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, tool, selected?.id, homeNow]);
  useEffect(() => {
    if (tool !== "console" || !selected) return;
    void commands.serverCommands(selected.id)
      .then(setServerCommands)
      .catch(() => setServerCommands({ nodes: [], flat: [] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, selected?.id, selected?.status]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".ask-backdrop, .dropdown-menu, .context-menu")) return;
      const popups = [...document.querySelectorAll<HTMLElement>(".modal-backdrop:not(.as-panel)")];
      popups.at(-1)?.click();
    };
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
  function syncNavState() {
    setNavState({
      back: historyAt.current > 0,
      forward: historyAt.current < historyRef.current.length - 1,
    });
  }
  useEffect(() => {
    if (modalShell[pageModal] === "as-panel" && page === "instance") return;
    const point: NavPoint = {
      page,
      instanceId: selected?.id ?? null,
      tool,
      ...(page === "instance" && tool === "files" ? { browsePath, activeFile } : {}),
      ...(page === "instance" && tool === "addons"
        ? { browse: browseOpen, project: projectView?.hit ?? null }
        : {}),
      ...(modalShell[pageModal] === "as-panel" ? { panel: pageModal } : {}),
      ...(page === "instance" ? innerPlace() : { home: homeView }),
      ...(subPlace() ? { sub: subPlace() } : {}),
      ...(pageModal === "monolink" ? { pv: monolinkView } : {}),
    };
    if (point.page === "instance" && point.instanceId) lastPlace.current.set(point.instanceId, { ...point, panel: undefined });
    const current = historyRef.current[historyAt.current];
    const same = !!current && samePlace(current, point) && current.panel === point.panel;
    if (current?.scroll && same) point.scroll = current.scroll;
    if (travelling.current) {
      if ((point.sub ?? "") === wantedSub.current) wantedSub.current = null;
      if (same) {
        historyRef.current[historyAt.current] = point;
        travelling.current = false;
        travelSeen.current = null;
      } else {
        travelSeen.current = point;
      }
      syncNavState();
      return;
    }
    if (current && !current.sub && point.sub && current.panel === point.panel && samePlace({ ...current, sub: point.sub }, point)) {
      historyRef.current[historyAt.current] = point;
      syncNavState();
      return;
    }
    if (wantedSub.current !== null && (point.sub ?? "") === wantedSub.current && current && samePlace({ ...current, sub: point.sub }, point)) {
      historyRef.current[historyAt.current] = point;
      wantedSub.current = null;
      syncNavState();
      return;
    }
    if (same) return;
    if (current && current.panel === point.panel && isHomeTool(current.tool) && isHomeTool(point.tool) && samePlace({ ...current, tool: point.tool }, point)) {
      historyRef.current[historyAt.current] = point;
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
  }, [page, selected, tool, browsePath, activeFile, browseOpen, projectView?.hit, pageModal, logView, openCrash, propsTab, addonView, playerTab, backupOpen, homeView, innerSub, monolinkView]);
  function subPlace() {
    if (page === "instance" && tool === "studio" && innerSub.startsWith("studio:")) return innerSub;
    if (page === "home" && homeView === "agent" && innerSub.startsWith("agent:")) return innerSub;
    if (pageModal === "monolink" && innerSub.startsWith("team:")) return innerSub;
    return "";
  }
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
  async function restoreInside(point: NavPoint, seq?: number) {
    const stale = () => seq !== undefined && seq !== travelSeq.current;
    if (stale()) return;
    applyInner(point);
    if (point.tool === "addons") {
      setBrowseOpen(!!point.browse);
      if (point.project) void openProject(point.project);
      return;
    }
    if (point.tool !== "files") return;
    if (point.browsePath) await browseTo(point.browsePath);
    if (point.activeFile && !stale()) await openFile(point.activeFile);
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
    const tabId = (target.closest("[data-tab-id]") as HTMLElement | null)?.dataset.tabId;
    if (tabId && SPLIT_ON) items.push({ label: tr("Open in side pane"), icon: "panel-right", hint: "Ctrl+\\", onSelect: () => openBeside({ kind: "server", id: tabId }) }, "-");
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
      items.push({ label: tr("Copy"), icon: "copy", hint: "Ctrl+C", onSelect: () => void copyText(picked) }, "-");
    }
    const link = target.closest("a[href]") as HTMLAnchorElement | null;
    if (link && /^https?:/.test(link.href)) {
      items.push(
        { label: tr("Open link"), icon: "external", onSelect: () => (onWeb ? void window.open(link.href, "_blank", "noopener") : void openUrl(link.href)) },
        { label: tr("Copy link"), icon: "copy", onSelect: () => void copyText(link.href) },
        "-",
      );
    }
    const agentRow = editable ? null : (target.closest("[data-agent-path]") as HTMLElement | null);
    if (agentRow) {
      const { agentPath: path = "", agentServer = "", agentWork } = agentRow.dataset;
      const owner = instances.find((one) => one.id === agentServer);
      const work = agentWork !== undefined;
      const here = isFullPath(path) || work || (!!owner && !owner.remoteHost && !owner.panelHost);
      const full = async () => (isFullPath(path) ? fixSlashes(path) : joinPath(work ? (await commands.claudeInfo(agentServer)).workspace : owner!.path, path));
      if (here && !onWeb) items.push({ label: tr("Show in Explorer"), icon: "external", onSelect: () => void full().then(revealItemInDir).catch((cause) => setError(String(cause))) });
      if (path) items.push({ label: tr("Copy path"), icon: "copy", onSelect: () => void copyText(path) });
      if (here && !onWeb && !isFullPath(path)) items.push({ label: tr("Copy full path"), icon: "folder", onSelect: () => void full().then(copyText).catch((cause) => setError(String(cause))) });
      return items;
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
        { label: tr("Copy path"), icon: "copy", onSelect: () => void copyText(tabPath) },
      );
      return items;
    }
    if (entry) {
      const fullPath = (path: string) => `${selected!.path}\\${path.replaceAll("/", "\\")}`;
      const many = pickedFiles.has(entry.path) && pickedFiles.size > 1;
      const openable = entry.isDir || entry.editable || isImage(entry.name) || isViewable(entry.name);
      const local = !onWeb && !selected!.remoteHost && !selected!.panelHost;
      if (many) {
        items.push(
          { label: tr("Move {0, plural, one {# item} other {# items}}", [pickedFiles.size]), icon: "sftp", onSelect: () => void askMove([...pickedFiles]) },
          { label: tr("Compress {0} items", [pickedFiles.size]), icon: "archive", onSelect: () => void zipEntries([...pickedFiles]) },
          { label: tr("Delete {0} items", [pickedFiles.size]), icon: "trash", danger: true, onSelect: () => void trashPicked() },
        );
        return items;
      }
      items.push({ label: entry.isDir ? (treeOpen.has(entry.path) ? tr("Collapse") : tr("Expand")) : entry.editable ? tr("Edit") : tr("View"), icon: entry.isDir ? "folder" : "file", disabled: !openable, onSelect: () => void (entry.isDir ? toggleTreeFolder(entry.path) : openFile(entry.path)) });
      if (local) items.push({ label: tr("Show in Explorer"), icon: "external", shift: { label: tr("Copy full path"), icon: "copy", onSelect: () => void copyText(fullPath(entry.path)) }, onSelect: () => void commands.openServerFolder(selected!.id, entry.isDir ? entry.path : entry.path.split("/").slice(0, -1).join("/") || null).catch((cause) => setError(String(cause))) });
      items.push("-", { label: tr("Rename"), icon: "pencil", onSelect: () => void renameEntry(entry) }, { label: tr("Move to…"), icon: "sftp", onSelect: () => void askMove([entry.path]) });
      if (!entry.isDir) items.push({ label: tr("Download"), icon: "import", onSelect: () => void downloadEntry(entry) });
      items.push({ label: tr("Compress"), icon: "archive", onSelect: () => void zipEntries([entry.path]) });
      if (!entry.isDir && entry.name.toLowerCase().endsWith(".zip")) items.push({ label: tr("Extract"), icon: "folder", onSelect: () => void unzipEntry(entry) });
      items.push(
        {
          label: tr("Copy"),
          icon: "copy",
          sub: [
            { label: tr("Copy path"), icon: "link", onSelect: () => void copyText(entry.path) },
            { label: tr("Copy name"), icon: "tag", onSelect: () => void copyText(entry.name) },
            ...(local ? [{ label: tr("Copy full path"), icon: "folder", onSelect: () => void copyText(fullPath(entry.path)) }] : []),
          ],
        },
        "-",
        {
          label: tr("Move to trash"),
          icon: "trash",
          danger: true,
          onSelect: () => void trashEntry(entry),
          shift: { label: tr("Move to trash without asking"), icon: "alert", danger: true, onSelect: () => void trashEntry(entry, true) },
        },
      );
      return items;
    }
    if (inFiles && !editable && target.closest(".file-list, .ide-explorer")) {
      items.push(
        { label: tr("New file"), icon: "file", onSelect: () => void newFileHere() },
        { label: tr("New folder"), icon: "folder", onSelect: () => void newFolderHere() },
        "-",
        { label: tr("Undo move or rename"), icon: "undo", hint: "Ctrl+Z", disabled: !fileSteps.current[selected!.id]?.done.length, onSelect: () => void stepFiles(true) },
        { label: tr("Redo move or rename"), icon: "redo", hint: "Ctrl+Shift+Z", disabled: !fileSteps.current[selected!.id]?.undone.length, onSelect: () => void stepFiles(false) },
        "-",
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
        { label: tr("Copy UUID"), icon: "copy", onSelect: () => void copyText(playerUuid).then(() => setNotice(tr("UUID copied."))) },
      );
      return items;
    }
    const cardId = (target.closest("[data-server-id]") as HTMLElement | null)?.dataset.serverId;
    if (cardId && page === "home" && pickedServerIds.includes(cardId) && pickedServers.length > 1) {
      return [
        { label: tr("Start"), icon: "play", disabled: !pickedServers.some((one) => isOff(one.status)), onSelect: () => void startGroup(pickedServers) },
        { label: tr("Stop"), icon: "stop", disabled: !pickedServers.some((one) => one.status === "running"), onSelect: () => void stopGroup(pickedServers) },
        { label: tr("Group"), icon: "layers", sub: pickedGroupItems() },
        "-",
        { label: tr("Deselect"), icon: "close", onSelect: dropServerPicks },
      ];
    }
    const server = cardId ? instances.find((one) => one.id === cardId) : page === "instance" && !editable ? selected : null;
    if (server) {
      const off = isOff(server.status);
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
      if (local) items.push({ label: t("card.folder"), icon: "folder", shift: { label: tr("Copy folder path"), icon: "copy", onSelect: () => void copyText(server.path) }, onSelect: () => void openServerFolder(server) });
      items.push({ label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(server) });
      items.push(groupItem(server));
      if (cardId && page === "home") items.push({ label: pickedServerIds.includes(server.id) ? tr("Deselect") : tr("Select"), icon: "check", onSelect: () => pickServer(server.id) });
      if (local) items.push({ label: tr("Duplicate"), icon: "copy", disabled: !off, onSelect: () => void duplicateInstance(server) });
      if (canTest(server)) items.push({ label: tr("Make a test server"), icon: "copy", onSelect: () => void makeTestServer(server) });
      items.push({ label: tr("Copy name"), icon: "copy", onSelect: () => void copyText(server.name) });
      if (serverOwner) items.push({ label: tr("Move to trash"), icon: "trash", danger: true, disabled: !off, onSelect: () => void trashInstance(server) });
      items.push("-");
    }
    if (!editable) {
      items.push(
        { label: tr("Go back"), icon: "arrow-left", hint: "Alt+←", disabled: !navState.back, onSelect: () => travelTo(-1) },
        { label: tr("Go forward"), icon: "arrow", hint: "Alt+→", disabled: !navState.forward, onSelect: () => travelTo(1) },
        { label: tr("Refresh"), icon: "refresh", onSelect: () => { void refresh(); if (page === "instance" && selected && modal === "none") void loadTool(tool, selected, true); } },
        "-",
      );
      if (page === "home" && modal === "none" && webAdmin) {
        items.push(
          { label: tr("Create server"), icon: "plus", onSelect: () => void openCreate() },
          { label: tr("Add an existing server folder"), icon: "import", onSelect: () => void openCreate("import") },
        );
        if (homeView === "servers" && list.length && !server)
          items.push(
            pickingServers
              ? { label: tr("Deselect"), icon: "close", onSelect: dropServerPicks }
              : { label: tr("Select servers"), icon: "select-all", onSelect: () => pickServers([]) },
            { label: tr("Select all servers"), icon: "check", onSelect: () => pickServers(list.map((one) => one.id)) },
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
    if ((point.page !== "instance" || point.instanceId !== selected?.id || point.tool !== "properties") && !mayLeave()) return;
    if ((point.page !== "instance" || point.instanceId !== selected?.id || point.tool !== "files") && editorDirtyHere()) {
      void leaveEditor().then((ok) => ok && travelTo(step));
      return;
    }
    const from = historyRef.current[historyAt.current];
    historyAt.current = target;
    travelling.current = true;
    travelSeen.current = null;
    restoreSpots(point.scroll);
    const seq = ++travelSeq.current;
    setModal(point.panel ?? "none");
    if (point.panel === "monolink" && point.pv) setMonolinkView(point.pv as typeof monolinkView);
    if (point.page === "home" && point.home && (CLIENT_ON || point.home !== "client")) setHomeView(point.home as typeof homeView);
    const targetSub = point.sub ?? "";
    const studioHere = point.page === "instance" && point.tool === "studio";
    const agentHere = point.page === "home" && point.home === "agent";
    const teamHere = point.panel === "monolink";
    if ((studioHere || agentHere || teamHere) && targetSub !== subPlace()) {
      wantedSub.current = targetSub;
      wantPlace(targetSub || (studioHere ? `studio:${point.instanceId}:` : null));
    } else {
      wantedSub.current = null;
      wantPlace(null);
    }
    if (from && samePlace(from, point) && from.panel === point.panel) {
      travelling.current = false;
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
          if (seq !== travelSeq.current) return;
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
    if ((point.tool === tool || (isHomeTool(point.tool) && isHomeTool(tool))) && instance.id === selected?.id) {
      travelling.current = false;
      syncNavState();
      return;
    }
    void loadTool(isHomeTool(point.tool) ? homeOf(instance) : point.tool, instance).then((ok) => { if (ok !== false) void restoreInside(point, seq); });
    syncNavState();
  }
  const openPopups = () => [...document.querySelectorAll<HTMLElement>(".modal-backdrop:not(.as-panel)")];
  function goForward() {
    if (!document.querySelector(".dropdown-menu, .context-menu") && !openPopups().length) travelTo(1);
  }
  function goBack() {
    const escape = () => {
      const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    };
    if (document.querySelector(".dropdown-menu, .context-menu, .ask-backdrop, [role='dialog'][data-state='open']")) {
      escape();
      return;
    }
    if (modal === "create" && creating) return;
    const popups = openPopups();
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
      else goForward();
    }
    function onKey(event: KeyboardEvent) {
      if (onWeb || event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.target instanceof Element && event.target.closest(".cm-editor, .xterm")) return;
      event.preventDefault();
      if (event.key === "ArrowLeft") goBack();
      else goForward();
    }
    function onScroll(event: Event) {
      const point = historyRef.current[historyAt.current];
      const name = point && spotOf(event.target);
      if (name) point.scroll = { ...point.scroll, [name]: (event.target as HTMLElement).scrollTop };
    }
    function block(event: MouseEvent) {
      if (onWeb) return;
      if (event.button === 3 || event.button === 4) event.preventDefault();
    }
    window.addEventListener("mouseup", onMouse);
    window.addEventListener("mousedown", block);
    window.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mouseup", onMouse);
      window.removeEventListener("mousedown", block);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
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
            <Badge tone="subtle">{addon?.installed ? tr("Waiting for data") : tr("No add-on")}</Badge>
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
              {addon?.installed ? tr("No data from the add-on yet. An empty server pauses, so this fills in once someone joins.") : tr("Monolab {0} is required to view server details (entities, chunks and heap). Only memory settings and CPU have been checked.", [addon?.kind ?? tr("add-on")])}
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
                    actions={action && action.kind !== "overview" && (
                      <button
                        type="button"
                        className={`button small ${action.kind === "console" ? "danger" : "ghost"} ${action.kind === "copy" ? "copy-mark" : ""} ${copiedKey === key ? "done" : ""}`}
                        onClick={() => void runLagAction(action, key)}
                      >
                        {action.kind === "copy" && <CopyIcon done={copiedKey === key} />}
                        {action.kind === "properties"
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

  const addonStrip = (benefit: string) =>
    addon?.supported && (!addon.installed || addon.needsUpdate) && (
      <Banner
        icon="package"
        action={
          <>
            <button
              className="button primary small"
              data-tip={addon.running ? tr("Goes in when the server starts next.") : undefined}
              onClick={() => void installAddon()}
            >
              <Icon name={addon.installed ? "refresh" : "plus"} />
              {addon.installed ? tr("Update to v{0}", [addon.latestVersion ?? ""]) : tr("Install")}
            </button>
            {addon.installed && (
              <button aria-label={tr("Remove")} className="icon-button" disabled={addon.running} data-tip={tr("Remove")} onClick={() => void removeAddon()}>
                <Icon name="trash" />
              </button>
            )}
          </>
        }
      >
        <strong>{addon.installed ? tr("A new Monolab add-on is out.") : tr("This needs the Monolab add-on.")}</strong>{" "}
        {addon.installed ? tr("Installed: v{0}", [addon.installedVersion ?? ""]) : benefit}
      </Banner>
    );
  const openRunMenu = (event: React.MouseEvent<HTMLElement>, items: ContextItem[]) => {
    const box = event.currentTarget.getBoundingClientRect();
    setContextMenu({ x: box.left, y: box.bottom + 8, from: { x: box.left + box.width / 2, y: box.top + box.height / 2 }, items });
  };
  const railOn = (id: Tool) => tool === id || (isHomeTool(id) && (isHomeTool(tool) || tool === "shell"));
  const runControls = selected ? (
  <div className="wb-run">
    {onMonolink && teamHere.length > 0 && (
      <span className="wb-icon ghost share-button live team-here" role="status" data-tip={tr("On this server now: {0}", [teamHere.map((one) => (one === "host" ? tr("the host") : one)).join(", ")])}>
        <Icon name="users" />
        <b>{teamHere.length}</b>
      </span>
    )}
    {isOff(selected.status) && selected.unreachable && selected.remoteHost ? (
      <button type="button" className="button secondary wb-pill" onClick={() => void retrySsh(selected.remoteHost)}>
        <Icon name="refresh" />
        {tr("Retry connection")}
      </button>
    ) : isOff(selected.status) ? (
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
          className="button secondary wb-pill wb-restart"
          aria-label={tr("Restart")}
          disabled={selected.status === "stopping"}
          data-tip={selected.status === "stopping" ? tr("It's stopping already.") : tr("Stops the server, then starts it again.")}
          onClick={() => void restartInstance(selected)}
        >
          <Icon name="restart" />
          <span>{tr("Restart")}</span>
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
            ...(!onWeb && !selected.remoteHost && !selected.panelHost ? [{ label: t("card.folder"), icon: "folder", shift: { label: tr("Copy folder path"), icon: "copy", onSelect: () => void copyText(selected.path) }, onSelect: () => void openServerFolder(selected) }] : []),
            ...(!onWeb && !selected.panelHost ? [{ label: tr("Open terminal"), icon: "terminal", onSelect: () => void loadTool("shell") }] : []),
            ...(!onNode ? [{ label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(selected) }, groupItem(selected)] : []),
            ...(webAdmin && canTest(selected) ? [{ label: tr("Make a test server"), icon: "copy", onSelect: () => void makeTestServer(selected) }] : []),
          ])
        }
      >
        <Icon name="more" />
      </button>
    )}
  </div>
  ) : null;

  const services: Services = { onError: (message) => setError(message), onNotice: (message) => setNotice(message), confirm: confirmAction, ask: askFor, askText, askChoice, call, refresh, settings, updateSettings, onWeb, openAccount, askAgent: onWeb || !webAdmin ? undefined : askAgent };
  return {
    ERROR_LIFE,
    NOTICE_LIFE,
    accountDraft,
    activeFile,
    addAddonFiles,
    addDroppedFiles,
    addDroppedWebFiles,
    addFilesHere,
    addFolderHere,
    addon,
    addonCards,
    addonCounts,
    addonDesc,
    addonDrag,
    addonDragged,
    addonFilter,
    addonGroupCounts,
    addonGroups,
    addonProgress,
    addonQuery,
    addonReport,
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
    agentBeside,
    agentPane,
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
    browseEntries,
    browseKind,
    browseOpen,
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
    catalogExcluded,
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
    retryCreate,
    createFromModpackFile,
    createFromLauncher,
    createOperationId,
    createSnapshots,
    createStep,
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
    dropInstance,
    dropNbt,
    dropping,
    duplicateInstance,
    makeTestServer,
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
    forgetTab,
    form,
    getPack,
    glyphLooks,
    goAgent,
    goBack,
    goForward,
    goClient,
    goFolder,
    goHome,
    grabInstance,
    grabRef,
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
    loadTool,
    loadTreeFolder,
    loadUpgradeBuilds,
    loadWaiting,
    loading,
    logView,
    markInstalling,
    marketCheckFor,
    marketFileOf,
    marketFiles,
    marketUpdates,
    marketUpdating,
    mayLeaveFile,
    modal,
    pageModal,
    underModal,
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
    paneHead,
    openBeside,
    navState,
    nbtDirty,
    nbtTabs,
    newFileHere,
    newFolderHere,
    notice,
    noticeAct,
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
    openPlayer,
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
    moveEntries,
    renameGroup,
    renameInstance,
    resetForm,
    resetServersRoot,
    resourcePeriod,
    resources,
    restartInstance,
    summaryPills,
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
    serversRoot,
    services,
    sessionOpen,
    setAccountDraft,
    setActiveFile,
    setAddon,
    setAddonCards,
    setAddonFilter,
    setAddonGroups,
    setAddonProgress,
    setAddonQuery,
    setAddonReport,
    setAddonDesc,
    setAddonSort,
    setAddonTab,
    setAddonUpdates,
    setAddonView,
    setAddons,
    setAgentBeside,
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
    pickCatalogCategories,
    setCatalogHits,
    setCatalogMore,
    setCatalogPage,
    setCatalogQuery,
    setCatalogVersions,
    setCfKeyDraft,
    setCfPack,
    setCheckingUpdates,
    setCloseBlockedBy,
    setCommand,
    setCompact,
    setCompactState,
    setCompareOpen,
    setConsoleFilter,
    setConsoleHistory,
    setConsoleLevel,
    setConsoleWatch,
    setContextMenu,
    setCopiedKey,
    setCoreBuilds,
    setCreateFree,
    setCreateOperationId,
    setCreateSnapshots,
    setCreateStep,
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
    precheckFor,
    setForm,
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
    setPackCreating,
    setPackHits,
    setPackQuery,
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
    setProjectShown,
    setProjectView,
    setPropsReload,
    setPropsTab,
    setRemotePick,
    setResources,
    setSelectedId,
    setServerCommands,
    setServerIcons,
    setServersRoot,
    setSessionOpen,
    setSettings,
    setSettingsTab,
    setShotView,
    setShownGroup,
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
    settings,
    settingsRef,
    settingsTab,
    shotView,
    showBuffer,
    showGroup,
    showPending,
    shownAddons,
    shownGroup,
    shownHints,
    sparkBusy,
    sparkOpen,
    sparkReport,
    sparkStartedAt,
    split,
    sshHostViews,
    sshHosts,
    sshUpload,
    startGroup,
    pickServer,
    pickServers,
    pickedGroupItems,
    pickedServerIds,
    pickedServers,
    pickingServers,
    dropServerPicks,
    startSpark,
    startingServer,
    stashActive,
    stopGroup,
    stopSpark,
    stoppingRef,
    suggestedName,
    swapVersion,
    switchLanguage,
    switchTab,
    switchUpgradeCore,
    syncCommandGhost,
    syncNavState,
    tabAddons,
    tabBuffers,
    takeCommandGhost,
    taskDraft,
    taskList,
    teamHere,
    teamRole,
    toggle,
    toggleAddon,
    holdAddonDrag,
    markAddonDragged,
    toggleAgentBeside,
    toggleDirect,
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
    zipEntries,
  };
}

export type AppController = ReturnType<typeof useAppController>;
