import type { Dispatch, SetStateAction, RefObject } from "react";
import { wantPlace } from "../../lib/ui/navPlace";
import { useEffect } from "react";
import { onWeb } from "../../lib/bridge";
import { restoreSpots, spotOf } from "../../lib/ui/scrollSpots";
import type { Category } from "../../lib/files/properties";
import { CLIENT_ON, CatalogHit, Instance, Modal, NavPoint, ProjectDetail, ProjectVersion, Tool, instanceNav, isHomeTool, modalShell, samePlace } from "../shared";
import { pressed } from "../../lib/settings/shortcuts";
import { mayLeave } from "../../lib/ui/leaveGuard";

type NavigationNeeds = {
  activeFile: string | null;
  addonView: "settings" | "list";
  backupOpen: string | null;
  browseOpen: boolean;
  browsePath: string;
  browseTo: (path: string) => Promise<void>;
  creating: boolean;
  editorDirtyHere: () => boolean;
  goHome: () => void;
  historyAt: RefObject<number>;
  historyRef: RefObject<NavPoint[]>;
  homeOf: (one: Instance) => Tool;
  homeView: "client" | "servers" | "agent";
  innerSub: string;
  instances: Instance[];
  lastPlace: RefObject<Map<string, NavPoint>>;
  leaveEditor: () => Promise<boolean>;
  loadTool: (next: Tool, instance?: Instance | null, keepBrowse?: boolean) => Promise<false | undefined>;
  logView: string;
  modal: Modal;
  monolinkView: "teams" | "log" | "roles";
  navState: { back: boolean; forward: boolean; };
  openCrash: string | null;
  openFile: (path: string) => Promise<void>;
  openProject: (hit: CatalogHit) => Promise<void>;
  page: "home" | "instance";
  pageModal: Modal;
  playerTab: "online" | "all" | "whitelist" | "operator" | "ban" | "reports" | "ranks" | "permissions";
  projectView: { hit: CatalogHit; tab: "overview" | "gallery" | "versions" | "changelog"; detail: ProjectDetail | null; versions: ProjectVersion[] | null; } | null;
  propsTab: "General" | "Gameplay" | "Worlds" | "Players & security" | "Network" | "Performance" | "Advanced";
  selected: Instance | null;
  setActiveFile: Dispatch<SetStateAction<string | null>>;
  setAddonView: Dispatch<SetStateAction<"settings" | "list">>;
  setBackupOpen: Dispatch<SetStateAction<string | null>>;
  setBrowseOpen: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setFileContent: Dispatch<SetStateAction<string>>;
  setFileImage: Dispatch<SetStateAction<string | null>>;
  setFileSaved: Dispatch<SetStateAction<string>>;
  setHomeView: Dispatch<SetStateAction<"client" | "servers" | "agent">>;
  setLogView: Dispatch<SetStateAction<string>>;
  setModal: (next: Modal) => void;
  setMonolinkView: Dispatch<SetStateAction<"teams" | "log" | "roles">>;
  setNavState: Dispatch<SetStateAction<{ back: boolean; forward: boolean; }>>;
  setOpenCrash: Dispatch<SetStateAction<string | null>>;
  setPage: Dispatch<SetStateAction<"home" | "instance">>;
  setPlayerTab: Dispatch<SetStateAction<"online" | "all" | "whitelist" | "operator" | "ban" | "reports" | "ranks" | "permissions">>;
  setProjectView: Dispatch<SetStateAction<{ hit: CatalogHit; tab: "overview" | "gallery" | "versions" | "changelog"; detail: ProjectDetail | null; versions: ProjectVersion[] | null; } | null>>;
  setPropsTab: Dispatch<SetStateAction<"General" | "Gameplay" | "Worlds" | "Players & security" | "Network" | "Performance" | "Advanced">>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  shownTabs: (server: Instance) => { slot: ReturnType<typeof instanceNav>[number]; label: string; group?: string; line?: string; locked: boolean; }[];
  stashActive: () => void;
  tool: Tool;
  travelling: RefObject<boolean>;
  travelSeen: RefObject<NavPoint | null>;
  travelSeq: RefObject<number>;
  wantedSub: RefObject<string | null>;
};

export function useNavigation({ activeFile, addonView, backupOpen, browseOpen, browsePath, browseTo, creating, editorDirtyHere, goHome, historyAt, historyRef, homeOf, homeView, innerSub, instances, lastPlace, leaveEditor, loadTool, logView, modal, monolinkView, navState, openCrash, openFile, openProject, page, pageModal, playerTab, projectView, propsTab, selected, setActiveFile, setAddonView, setBackupOpen, setBrowseOpen, setError, setFileContent, setFileImage, setFileSaved, setHomeView, setLogView, setModal, setMonolinkView, setNavState, setOpenCrash, setPage, setPlayerTab, setProjectView, setPropsTab, setSelectedId, shownTabs, stashActive, tool, travelling, travelSeen, travelSeq, wantedSub }: NavigationNeeds) {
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
      if (onWeb || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(".cm-editor, .xterm")) return;
      const turn = pressed(event, "nextTab") ? 1 : pressed(event, "lastTab") ? -1 : 0;
      if (turn && selected && page === "instance" && modal === "none") {
        event.preventDefault();
        const open = shownTabs(selected).filter((one) => !one.locked);
        const at = open.findIndex((one) => one.slot.id === tool);
        if (open.length) void loadTool(open[(at + turn + open.length) % open.length].slot.id);
        return;
      }
      const back = pressed(event, "back");
      if (!back && !pressed(event, "forward")) return;
      event.preventDefault();
      if (back) goBack();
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
  return { applyInner, goBack, goForward, innerPlace, restoreInside, syncNavState, travelTo };
}
