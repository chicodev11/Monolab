import { useServerGroups } from "./controller/useServerGroups";
import { useAppUpdate } from "./controller/useAppUpdate";
import { usePanes } from "./controller/usePanes";
import { useCreateActions } from "./controller/useCreateActions";
import { useServerActions } from "./controller/useServerActions";
import { useLagTools } from "./controller/useLagTools";
import { useAddonInstall } from "./controller/useAddonInstall";
import { useUpgradeActions } from "./controller/useUpgradeActions";
import { useFileActions } from "./controller/useFileActions";
import { useSettingsTransfer } from "./controller/useSettingsTransfer";
import { useAddonActions } from "./controller/useAddonActions";
import { useCatalogActions } from "./controller/useCatalogActions";
import { useConsoleInput } from "./controller/useConsoleInput";
import { useNavigation } from "./controller/useNavigation";
import { useServerCards } from "./controller/useServerCards";
import { onProblem, tellProblem } from "../lib/problem";
import { wantAgent } from "../lib/agent/agentAsk";
import { showInRow } from "../lib/ui/wheelRows";
import { copyText } from "../lib/ui/copy";
import { isLive, atPlace, summarize } from "../lib/listSummary";
import { keepSame, keepSameLive } from "../lib/same";
import { useInnerPlace, wantPlace } from "../lib/ui/navPlace";
import { withShownNames } from "../lib/serverName";
import { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from "react";
import { commands } from "../lib/ipc";
import { discordPresence } from "../lib/presence";
import { panelKindName } from "../lib/panelKind";
import { onRetried, useJobs, startJobEvents, setServerNames, isCancelled } from "../lib/jobs";
import type { LagDiagnosis, SshHostView, PanelHostView, MarketUpdate, FileView, LagFinding } from "../lib/bindings";
import { lagLine } from "../lib/lag";
import { useServerGlyphs } from "../components/studio/studioGlyphs";
import { onWeb, onMonolink, monolinkHost, emitHere, listenTo, monolinkWhoAmI, webSession, monolinkTeam, monolinkPresence, monolinkPeer } from "../lib/bridge";
import { type ContextItem } from "../components/ui/ContextMenu";
import { offerDownload } from "../lib/files/pickFile";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { fixSlashes, isFullPath, joinPath } from "../lib/agent/agentPath";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { Icon } from "../components/ui/Icon";
import { SPLIT_ON, type PaneView } from "../lib/ui/split";
import { useSplit } from "../components/ui/SplitRow";
import { PlayerPeek } from "../components/servers/PlayerPeek";
import { flashRow, rowOf } from "../lib/ui/flashRow";
import { type AskRequest } from "../components/dialogs/AskDialog";
import { has, addonKind } from "../lib/kinds";
import { useOpenFiles } from "../components/servers/EditingChip";
import { type AddonVersion } from "../components/dialogs/VersionDialog";
import { type UpdateRow } from "../components/dialogs/UpdateDialog";
import { tr, languageNames, t, trBack, language, wordsFor, format, setLanguage } from "../lib/i18n";
import { logStore } from "../lib/console/logStore";
import { useAttention, period } from "../lib/polling";
import type { Category } from "../lib/files/properties";
import { EmptyState, Button } from "../components/primitives";
import { type ConsoleLevel } from "../components/console/ConsoleOutput";
import { type TeamNotice, wantsNotice, readSwitches } from "../lib/team/teamNotice";
import { type PaletteItem } from "../components/CommandPalette";
import { usePaneWidth } from "../components/ui/Splitter";
import { type Services } from "../lib/services";
import { useRoles } from "../lib/team/roles";
import { useWebPanel } from "./useWebPanel";
import { useModpack } from "./useModpack";
import type { Cursor } from "../components/files/CodeEditor";
import { readCompact, applyCompact } from "../lib/settings/density";
import { used, bytes, statusInfo, shownStatus, isImage, isViewable, isOff } from "../lib/format";
import { CLIENT_ON, Addon, AddonReport, AddonStatus, AddonUpdate, AppSettings, ArchiveProgress, BrowseEntry, CatalogHit, CommandBook, CoreBuild, CoreBuildNews, DownloadProgress, Finding, InstallPlan, Instance, JavaProcess, JavaRuntime, LiveState, Log, MARKET, Modal, ModalStack, NavPoint, Ping, ProjectDetail, ProjectShot, ProjectVersion, Resource, SshJob, Task, Tool, TrashEntry, TrashFile, UpgradeHistory, WaitingAddon, fallbackVersions, isHomeTool, isClientOnly, modalShell, nextModal, toolAllowed, usesMarket, canTest } from "./shared";
import { useFlag } from "../lib/settings/alpha";
import { tellDesktop } from "../lib/settings/desktopNotice";
import { pressed } from "../lib/settings/shortcuts";
import { settingRows, type SettingsTab } from "../lib/settings/settingRows";
import { dropMapJump, useMapJump } from "../lib/map/mapJump";
import { dropPlayerJump, usePlayerJump } from "../lib/players/playerJump";
import { mayLeave } from "../lib/ui/leaveGuard";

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
        summary?: string;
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
    lagTps: 15,
    lagMinutes: 1,
    lagQuiet: [],
    trashDays: 0,
    mapStoreMib: 512,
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
  const [settingsQuery, setSettingsQuery] = useState("");
  const [settingsTab, setSettingsTab] = useState<"account" | "trash" | "staff" | SettingsTab>("general");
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
      if (pressed(event, "palette")) {
        event.preventDefault();
        setPaletteOpen((was) => !was);
      } else if (!onWeb && pressed(event, "settings")) {
        event.preventDefault();
        setModal("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setModal]);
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
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (isCancelled(error)) setError(null);
  }, [error]);
  useEffect(() => onProblem((message) => setError(message)), []);
  const lastSaved = useRef(0);
  const myHandle = useRef("");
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
        if (allowed) tellDesktop({ title: "Monolab · Monolink", body: text });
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
  const { dropServerPicks, groupItem, groupShown, list, pickedGroupItems, pickedServerIds, pickedServers, pickingServers, pickServer, pickServers, renameGroup, serverGroups, setShownGroup, showGroup, shownGroup, startGroup, stopGroup } = useServerGroups({ askText, call, confirmAction, filter, homeView, instances, page, place, setError });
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
      for (const { label, tab } of settingRows()) {
        out.push({
          id: `set-${label}`,
          label,
          group: tr("App settings"),
          icon: "settings",
          run: () => {
            setSettingsTab(tab);
            setSettingsQuery(label);
            setModal("settings");
          },
        });
      }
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
    const gone = window.setTimeout(() => setNotice(null), noticePending ? 60_000 : NOTICE_LIFE);
    return () => window.clearTimeout(gone);
  }, [notice, noticeMorph, noticePending]);
  useEffect(() => {
    if (!error) return;
    const gone = window.setTimeout(() => setError(null), ERROR_LIFE);
    return () => window.clearTimeout(gone);
  }, [error]);
  function dismissError() {
    setError(null);
  }
  function dismissNotice() {
    setNotice(null);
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
          tellDesktop({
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
      tellDesktop({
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
      if (desktopAlertsEnabled) tellDesktop({ title: server ? `Monolab · ${server}` : "Monolab", body: text });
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
          tellDesktop({ title: `Monolab · ${tr("Lag")}`, body: message });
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
  }, [desktopAlertsEnabled, playerAlertsEnabled, webReady, lastSaved, myHandle]);
  useEffect(() => {
    if (!startingServer || startingServer.done) return;
    const current = instances.find((instance) => instance.id === startingServer.id);
    const settled = Date.now() - startingServer.at > 3_000;
    if (!current || ((current.status === "stopped" || current.status === "crashed") && settled)) {
      setStartingServer(null);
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
  const { cancelCreate, celebrateCreatedServer, chooseCore, create, createFromJar, createFromLauncher, createFromModpack, createFromModpackFile, loadCoreBuilds, moveToChosenHost, openCreate, pickArchiveToImport, pickFolderToImport, resetForm, retryCreate } = useCreateActions({ arrivingServerId, call, createOperationId, createSnapshots, createWhere, form, importWhere, instancesRef, page, place, refresh, reloadSshHosts, selected, setArchive, setArrivingServerId, setBuildsBusy, setCoreBuilds, setCreateFree, setCreateOperationId, setCreateSnapshots, setCreateStep, setCreateWhere, setCreating, setDownload, setError, setForm, setImporting, setInstances, setModal, setNotice, setPackCreating, setPage, setPlace, setSuggestedName, settings, setVersions, setVersionsBusy, sshHosts, suggestedName, versions });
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
  const { appReleases, checkForUpdate, installAppVersion, installUpdate, pickedRelease, setAppReleases, setPickedRelease, setUpdateSnoozed, updateSnoozed } = useAppUpdate({ appVersion, confirmAction, instancesRef, modal, setError, setNotice, settingsRef, setUpdateState, updateState });
  const [consoleWatch, setConsoleWatch] = useState<{ id: string; until: number } | null>(null);
  const { dragInstance, dropInstance, duplicateInstance, forceStop, grabInstance, makeTestServer, renameInstance, restartingId, restartInstance, restoreTrashInstance, saveInstanceOrder, toggle, trashInstance } = useServerActions({ askText, call, confirmAction, draggedJustNow, filter, grabRef, instancesRef, loadTool, page, refresh, selected, setArrivingServerId, setConsoleWatch, setDraggedInstanceId, setDragX, setDragY, setError, setFindings, setInstances, setModal, setNotice, setPage, setPrecheckFor, setSelectedId, setStartingServer, tool });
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
                summary: card.summary,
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
    await commands.retrySshHost(host).catch(tellProblem);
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
  const { homeOf, nativePane, openBeside, paneHead, paneTitle, railSlots, shownTabs, toolPane } = usePanes({ adminOnly, askText, confirmAction, consoleWatch, dbHostsSeen, installAddon: (target) => installAddon(target), instances, onNode, openManage, page, panelHostViews, reloadSshHosts, restartingId, retrySsh, selected, serverIcons, setDbHostsOpen, setError, setNotice, setServerIcons, split, sshHostViews, startingServer, teamRole, tool, webAdmin });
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
  const { installSpark, lagPeriod, runLagAction, selectedRunning, sparkBusy, sparkReport, startSpark, stopSpark } = useLagTools({ attention, call, confirmAction, flashCopied, lagReport, loadTool, selected, sendConsoleCommand, setLagReport, setNotice, setSparkOpen, setSparkStartedAt, sparkOpen, sparkStartedAt, tool });
  const { addAddonFiles, askPumpkinPermission, installAddon, pickAddonFiles, removeAddon } = useAddonInstall({ addon, call, confirmAction, loadTool, loadWaiting: (instance) => loadWaiting(instance), refreshAddons, selected, setAddon, setAsk, setError, setNotice });
  const { loadUpgradeBuilds, openVersionDialog, rollbackUpgrade, switchUpgradeCore, upgradeInstance, upgradeUnchanged } = useUpgradeActions({ call, confirmAction, refresh, selected, setBuildNews, setUpgradeBuild, setUpgradeBuilds, setUpgradeBuildsBusy, setUpgradeBusy, setUpgradeCore, setUpgradeHistory, setUpgradeSnapshots, setUpgradeVersion, setUpgradeVersions, setVersionOpen, upgradeBuild, upgradeCore, upgradeHistory, upgradeSnapshots, upgradeVersion });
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
  const { addDroppedFiles, addDroppedWebFiles, addFilesHere, addFolderHere, askFolderMerge, askMove, browseTo, clearActive, closeFile, closeOtherTabs, closeTab, dirtyTabs, downloadEntry, editorDirtyHere, fileSteps, forgetTab, goFolder, leaveEditor, loadTreeFolder, mayLeaveFile, moreTreeRows, moveEntries, newFileHere, newFolderHere, openedHashes, openFile, openTrash, parentOf, reloadTrash, rememberOpened, renameEntry, saveAllTabs, saveChecked, saveFile, setTreeKids, setTreeOpen, setTreeTotal, showBuffer, stashActive, stepFiles, switchTab, toggleTreeFolder, trashEntry, trashPicked, treeKids, treeOpen, treeServer, treeTotal, unzipEntry, zipEntries } = useFileActions({ lastSaved, myHandle, activeFile, askFor, askText, browsePath, call, confirmAction, dropNbt, editorNow, fileContent, fileDropRef, fileImage, fileSaved, fileView, leaveEditorRef, modal, nbtDirty, nbtTabs, openTabs, page, pickedFiles, sayWith, selected, setActiveFile, setAsk, setBrowseEntries, setBrowsePath, setError, setFileContent, setFileImage, setFileQuery, setFileSaved, setFileView, setNotice, setOpenTabs, setPickedFiles, setTrashBusy, setTrashList, tabBuffers, tool });
  const [playerTab, setPlayerTab] = useState<"online" | "all" | "whitelist" | "operator" | "ban" | "reports" | "ranks" | "permissions">("all");
  const { applyAddonUpdates, bulkDeleteAddons, bulkToggleAddons, cancelWaiting, checkAddonUpdates, deleteAddon, holdAddonDrag, loadWaiting, markAddonDragged, openUpdatePlan, openVersionPick, runUpdatePlan, swapVersion, toggleAddon } = useAddonActions({ addonCards, addonDrag, addonDragged, addons, addonUpdateBy, addonUpdates, call, confirmAction, pickedAddons, refreshAddons, selected, setAddonCards, setAddons, setAddonUpdates, setCheckingUpdates, setDialogBusy, setError, setNotice, setPickedAddons, setUpdateBusy, setUpdatePlan, setVersionPick, setWaiting, updatePlan, versionPick });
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
  const { exportSettings, importSettings } = useSettingsTransfer({ call, compact, refresh, setAsk, setCompact, setError, setNotice, setSettings });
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
  const { installWithDependencies, openBrowse, pickCatalogCategories, runInstall, searchCatalog } = useCatalogActions({ call, catalogCategories, catalogEnvironment, catalogExcluded, catalogLoader, catalogQuery, catalogVersions, installedProjectIds, lastSearchedRef, markInstalling, refreshAddons, selected, setBrowseKind, setBrowseOpen, setBrowseVersionList, setCatalogBusy, setCatalogCategories, setCatalogExcluded, setCatalogHits, setCatalogMore, setCatalogPage, setCatalogQuery, setCatalogVersions, setDepAsk, setDialogBusy, setError, setProjectView });
  const { commandColored, commandGhost, commandGhostRef, commandGhostTakes, commandInputRef, commandTyped, consoleHints, putCommand, shownHints, syncCommandGhost, takeCommandGhost } = useConsoleInput({ command, heldHints, hintAt, live, selected, serverCommands, setCommand, setHintAt });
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
  const { applyInner, goBack, goForward, innerPlace, restoreInside, syncNavState, travelTo } = useNavigation({ activeFile, addonView, backupOpen, browseOpen, browsePath, browseTo, creating, editorDirtyHere, goHome, historyAt, historyRef, homeOf, homeView, innerSub, instances, lastPlace, leaveEditor, loadTool, logView, modal, monolinkView, navState, openCrash, openFile, openProject, page, pageModal, playerTab, projectView, propsTab, selected, setActiveFile, setAddonView, setBackupOpen, setBrowseOpen, setError, setFileContent, setFileImage, setFileSaved, setHomeView, setLogView, setModal, setMonolinkView, setNavState, setOpenCrash, setPage, setPlayerTab, setProjectView, setPropsTab, setSelectedId, shownTabs, stashActive, tool, travelling, travelSeen, travelSeq, wantedSub });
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
  const updateStageRef = useRef(updateState.stage);
  updateStageRef.current = updateState.stage;
  const lookForUpdate = useRef(checkForUpdate);
  lookForUpdate.current = checkForUpdate;
  useEffect(() => {
    if (onWeb) return;
    const timer = setTimeout(() => void lookForUpdate.current(true), 4000);
    const again = setInterval(() => {
      if (updateStageRef.current === "idle" || updateStageRef.current === "none") void lookForUpdate.current(true);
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
  const { addonStrip, lagCardView, openRunMenu, railOn, runControls } = useServerCards({ addon, copiedKey, forceStop, groupItem, installAddon, installSpark, lagReport, loadTool, makeTestServer, onNode, openExternal, openServerFolder, removeAddon, renameInstance, restartInstance, retrySsh, runLagAction, selected, setContextMenu, sparkBusy, sparkOpen, sparkReport, startSpark, stopSpark, teamHere, toggle, tool, webAdmin });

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
    shownTabs,
    settingsQuery,
    setSettingsQuery,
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
