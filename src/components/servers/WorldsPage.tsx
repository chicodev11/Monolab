import { lazy, Suspense, useCallback, useEffect, useMemo, useState, useRef } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { BlockArea, BlockChange, BlockLogPage, Clip, Death, Miner, OreFind, AddonStatus as GenAddonStatus, Bookmark as GenBookmark, LiveState_Serialize, LoadedChunks, PlayerSpot as GenPlayerSpot, WorldEntry as GenWorld, WorldSettings as GenWorldSettings } from "../../lib/bindings";
import { onMonolink } from "../../lib/bridge";
import { tr, trBack } from "../../lib/i18n";
import { date, isOff, relativeTime } from "../../lib/format";
import { addonKind, has, logsBlocks } from "../../lib/kinds";
import { keepSame, keepSameLive } from "../../lib/same";
import { period, useAttention } from "../../lib/polling";
import { offerDownload } from "../../lib/files/pickFile";
import { inRealm, realmFolder } from "../../lib/realms";
import { PlaceDialog } from "../dialogs/PlaceDialog";
import { nearPlace, sendCommand } from "../../lib/map/sendPlayer";
import { gameRuleLabels, gameRuleName, ruleKey, ruleMatches } from "../../lib/gameRules";
import { useServices } from "../../lib/services";
import { Banner, Button, DropdownMenu, EmptyState, IconButton, SearchField, SegmentedControl } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { ContextMenu, type ContextItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { type MapPin } from "../map/pins";
import { playerItems } from "../map/playerItems";
import { PlayerHead } from "../map/MapPins";
import { PregenChip } from "../map/PregenChip";
import { pregenIn, usePregen } from "../map/pregen";
import { jumpToPlayer } from "../../lib/players/playerJump";
import { copyText } from "../../lib/ui/copy";
import { ClipsPanel } from "../map/ClipsPanel";
import { DeathsPanel } from "../map/DeathsPanel";
import { deathsIn, deathsShown, keepDeathsShown, mergeDeaths, whenDied, type DeathMark } from "../map/deaths";
import { BlockLogPanel } from "../map/BlockLogPanel";
import { RollbackDialog } from "../map/RollbackDialog";
import type { BlockGroup } from "../map/blockGroups";
import { filled, type RollbackStart } from "../map/rollback";
import { useAuto3d } from "../../lib/map/auto3d";
import { dropMapJump, isFresh, useMapJump } from "../../lib/map/mapJump";
import { areaAround, areaOfRect, worldOfRealm } from "../map/blockArea";
import type { MapArea } from "../map/WorldMap";
import { MapHubProvider, type DockTab, type MapHub, type MapStage, type Watch } from "../map/mapHub";
import { MapPanel } from "../map/MapPanel";
import { MiningPanel } from "../map/MiningPanel";
import { PlacesPanel, realmLabel } from "../map/PlacesPanel";
import { lastViews } from "../map/views";
import type { Metric } from "../map/chunkStats";
import { acrossFrom } from "../map/portals";
import { MapShareDialog } from "../dialogs/MapShareDialog";
import { TrimDialog } from "../dialogs/TrimDialog";
import { PregenDialog } from "../dialogs/PregenDialog";
import { MarksPanel } from "../panels/MarksPanel";
import { MapPacksPanel } from "../map/MapPacksPanel";
import { LayerCard, LayersPanel } from "../map/MapLayers";
import { boxOf, layersIn, type LayerView, type ShapeHit } from "../map/extLayers";
import { useMapExtensions } from "../map/useMapExtensions";

const WorldMap = lazy(() => import("../map/WorldMap").then((module) => ({ default: module.WorldMap })));
const WorldView3D = lazy(() => import("../map/WorldView3D").then((module) => ({ default: module.WorldView3D })));
const FilmDialog = lazy(() => import("../map/FilmDialog").then((module) => ({ default: module.FilmDialog })));
const BlockView3D = lazy(() => import("../map/BlockView3D").then((module) => ({ default: module.BlockView3D })));

type AddonStatus = Sent<GenAddonStatus>;
type Bookmark = Sent<GenBookmark>;
type PlayerSpot = Sent<GenPlayerSpot>;
type World = Sent<GenWorld>;
type WorldSettings = Sent<GenWorldSettings>;
type WorldsServer = { id: string; name: string; core: string; status: string; panelHost?: string; remoteHost?: string };

let mapTileSerial = 0;
let focusSerial = 0;
const DEEP_SPAN = 512;
const BUILD_ADDON = 50;
const MOD_BUILD_ADDON = 52;
const DOCK_SIDE: Record<DockTab, "left" | "right"> = { places: "left", records: "left", time: "right", build: "right", view: "right" };
const besides = (tabs: readonly DockTab[], tab: DockTab) => tabs.filter((one) => DOCK_SIDE[one] !== DOCK_SIDE[tab]);
const ARRIVE_TRIES = 8;
const ARRIVE_MS = 600;
const SIDE_KEY = "monolab-map-side";
const PATH_BEFORE_MS = 30 * 60_000;
const PATH_AFTER_MS = 2 * 60_000;
const DAY_MS = 86_400_000;
const FILM_SIDE = 192;

type RecordKind = "blocks" | "items" | "mining" | "clips";

function savedSide(): DockTab[] {
  try {
    const found = localStorage.getItem(SIDE_KEY);
    if (found === null) return window.innerWidth > 720 ? ["places"] : [];
    return found === "places" || found === "records" ? [found] : [];
  } catch {
    return ["places"];
  }
}

function dayOf(at: number) {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

const chunkArea = (x: number, z: number): MapArea => {
  const [left, top] = [Math.floor(x / 16) * 16, Math.floor(z / 16) * 16];
  return { minX: left, minZ: top, maxX: left + 15, maxZ: top + 15 };
};

function blockRealm(world: string) {
  if (world === "minecraft:overworld") return "overworld";
  if (world === "minecraft:the_nether") return "nether";
  if (world === "minecraft:the_end") return "end";
  return world.toLowerCase().replace(/[:/]/g, ".");
}

export function WorldsPage({ server, onInstallAddon }: { server: WorldsServer; onInstallAddon?: () => Promise<boolean> }) {
  const { onError, onNotice, confirm, askText, call, onWeb, askAgent } = useServices();
  const attention = useAttention();
  const [askingPlace, setAskingPlace] = useState<{ name: string; realm: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [worlds, setWorlds] = useState<World[]>([]);
  const [addon, setAddon] = useState<AddonStatus | null>(null);
  const [worldSettings, setWorldSettings] = useState<WorldSettings | null>(null);
  const [worldDraft, setWorldDraft] = useState<WorldSettings | null>(null);
  const [ruleQuery, setRuleQuery] = useState("");
  const [mapOpen, setMapOpen] = useState(false);
  const [mapStart, setMapStart] = useState<{ x: number; z: number; level: number } | null>(null);
  const [mapRealm, setMapRealm] = useState("overworld");
  const [mapBusy, setMapBusy] = useState(false);
  const [mapSpawn, setMapSpawn] = useState<[number, number] | null>(null);
  const [mapFocus, setMapFocus] = useState<{ x: number; z: number; n: number; span?: number } | null>(null);
  const [showPins, setShowPins] = useState(true);
  const [deep, setDeep] = useState<{ center: { x: number; z: number }; span: number; tilted?: boolean; landing?: number; first?: { name: string; eyes: boolean; drive?: boolean } } | null>(null);
  const [mapMetric, setMapMetric] = useState<Metric | null>(null);
  const [mapGrid, setMapGrid] = useState(false);
  const realmList = useMemo(() => [...new Set(worlds.map((one) => one.realm || "overworld"))], [worlds]);
  const pregen = usePregen(server.id, server.status === "running" && has(server.core, "pregen"));
  const pregenHere = pregen && pregenIn(pregen.world, mapRealm) ? pregen : null;
  const [playerMenu, setPlayerMenu] = useState<{ pin: MapPin; x: number; y: number } | null>(null);
  const auto3d = useAuto3d();
  const deepGo = useMemo(() => (auto3d && !onMonolink ? { span: DEEP_SPAN, go: (x: number, z: number, span: number) => setDeep({ center: { x, z }, span }) } : null), [auto3d]);
  useEffect(() => {
    if (!onWeb && !server.remoteHost && !server.panelHost) void commands.blockSkins(server.id, []).catch(() => undefined);
  }, [onWeb, server.id, server.remoteHost, server.panelHost]);
  const [dockTabs, setDockTabs] = useState(savedSide);
  const sideTab = dockTabs.find((one) => DOCK_SIDE[one] === "left") ?? "";
  useEffect(() => {
    try {
      localStorage.setItem(SIDE_KEY, sideTab);
    } catch {
      return;
    }
  }, [sideTab]);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const [docks, setDocks] = useState<MapHub["docks"]>({});
  const dockRefs = useMemo(() => {
    const slot = (tab: DockTab) => (element: HTMLElement | null) => setDocks((was) => (was[tab] === element ? was : { ...was, [tab]: element }));
    return { places: slot("places"), records: slot("records"), time: slot("time"), build: slot("build"), view: slot("view") };
  }, []);
  const [recordKind, setRecordKind] = useState<RecordKind>("blocks");
  const [film, setFilm] = useState<BlockArea | null>(null);
  const stage = useRef<MapStage>({ sight: () => null, leave: null, watch: null, shot: null });
  const openDock = useCallback((tab: DockTab) => setDockTabs((was) => (was.includes(tab) ? was : [...besides(was, tab), tab])), []);
  const shutDock = (tab: DockTab) => setDockTabs((was) => was.filter((one) => one !== tab));
  const flipDock = (tab: DockTab) => (dockTabs.includes(tab) ? shutDock(tab) : openDock(tab));
  const tellStage = useCallback((next: MapStage) => {
    stage.current = next;
  }, []);
  const hub = useMemo((): MapHub => ({ bar: barSlot, docks, tabs: dockTabs, open: openDock, tell: tellStage }), [barSlot, docks, dockTabs, openDock, tellStage]);
  const leaveDeep = useCallback((x: number, z: number, span: number) => {
    setDeep(null);
    setMapFocus({ x, z, span, n: ++focusSerial });
  }, []);
  const blockLogOn = !onWeb && logsBlocks(server.core);
  const [blockPage, setBlockPage] = useState<BlockLogPage | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockError, setBlockError] = useState("");
  const [blockPlayer, setBlockPlayer] = useState("");
  const [blockShown, setBlockShown] = useState(false);
  const [blockGroup, setBlockGroup] = useState<BlockGroup | null>(null);
  const [rollback, setRollback] = useState<RollbackStart | null>(null);
  async function loadBlocks(day = blockPage?.day ?? "", player = blockPlayer) {
    setBlockBusy(true);
    try {
      setBlockPage(await commands.blockLog(server.id, day, player, ""));
      setBlockError("");
    } catch (failure) {
      setBlockError(String(failure));
    } finally {
      setBlockBusy(false);
    }
  }
  const [view3d, setView3d] = useState<{ area: BlockArea; changes: BlockChange[]; clip?: Clip; dig?: boolean } | null>(null);
  function changesIn(list: BlockChange[], area: BlockArea) {
    return list.filter((one) => one.world === area.world && one.x >= area.x0 && one.x <= area.x1 && one.z >= area.z0 && one.z <= area.z1 && one.y >= area.y0 && one.y <= area.y1);
  }
  function openDeep(area: MapArea) {
    setDeep({ center: { x: Math.round((area.minX + area.maxX) / 2), z: Math.round((area.minZ + area.maxZ) / 2) }, span: Math.max(48, Math.min(DEEP_SPAN, area.maxX - area.minX + 1)), tilted: true });
  }
  function openFilm(area: MapArea | null) {
    if (area) setFilm(areaOfRect(worldOfRealm(mapRealm), area.minX, area.minZ, area.maxX, area.maxZ, FILM_SIDE));
  }
  async function openDug(miner: Miner, find: OreFind) {
    const area = { world: find.world, x0: find.x - 64, y0: Math.max(-2048, find.y - 40), z0: find.z - 64, x1: find.x + 63, y1: Math.min(2047, find.y + 40), z1: find.z + 63 };
    const days = [...new Set([-DAY_MS, 0, DAY_MS].map((shift) => dayOf(find.at + shift)))];
    const page = await commands.blockFilm(server.id, find.world, [area.x0, area.y0, area.z0, area.x1, area.y1, area.z1], days);
    const changes = page.changes.filter((one) => one.player === miner.player && one.action === "break" && one.at >= find.at - PATH_BEFORE_MS && one.at <= find.at + PATH_AFTER_MS);
    setView3d({ area, changes, dig: true });
  }
  const blockDots = useMemo(() => {
    if (!blockShown || !blockPage) return null;
    return (blockGroup?.changes ?? blockPage.changes).filter((one) => blockRealm(one.world) === mapRealm).map((one) => ({ x: one.x, z: one.z, place: filled(one) }));
  }, [blockShown, blockPage, blockGroup, mapRealm]);
  const [mapChunksOn, setMapChunksOn] = useState(false);
  const [loadedChunks, setLoadedChunks] = useState<LoadedChunks | null>(null);
  const [playerSpots, setPlayerSpots] = useState<PlayerSpot[]>([]);
  const [picked, setPicked] = useState<{ hit: ShapeHit; x: number; y: number } | null>(null);
  const pickShape = useCallback((hit: ShapeHit | null, x: number, y: number) => setPicked(hit && { hit, x, y }), []);
  const closeShape = useCallback(() => setPicked(null), []);
  const [deathsOn, setDeathsOn] = useState(deathsShown);
  const [recorded, setRecorded] = useState<Death[]>([]);
  const [hiddenDeaths, setHiddenDeaths] = useState<string[]>([]);
  const [deathMenu, setDeathMenu] = useState<{ pin: MapPin; x: number; y: number } | null>(null);
  const [deathPlayer, setDeathPlayer] = useState("");
  const [heads, setHeads] = useState<Record<string, string>>({});
  const [liveHeads, setLiveHeads] = useState<Record<string, string>>({});
  const [live, setLive] = useState<LiveState_Serialize | null>(null);
  const extensions = useMapExtensions(server.id, !onWeb && !onMonolink, () =>
    (live?.players ?? []).flatMap((one) => (one.x === null || one.z === null ? [] : [{ name: one.name, world: one.world ?? "minecraft:overworld", x: one.x, y: one.y, z: one.z }])),
  );
  const shownLayers = useMemo(
    () => layersIn(extensions.layers.filter((one) => !extensions.hidden.includes(one.key)), worldOfRealm(mapRealm)),
    [extensions.layers, extensions.hidden, mapRealm],
  );
  useEffect(() => setPicked(null), [mapRealm]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [markForm, setMarkForm] = useState({ name: "", dimension: "overworld", x: "0", y: "64", z: "0", note: "" });
  const [marksOpen, setMarksOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [trimOpen, setTrimOpen] = useState(false);
  const [pregenOpen, setPregenOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [pregenArea, setPregenArea] = useState<{ x: number; z: number; rx: number; rz: number } | null>(null);
  const mapLayer = mapRealm;

  async function reload() {
    void commands.listBookmarks(server.id).then(setBookmarks).catch(() => setBookmarks([]));
    setMapStart(null);
    setMapSpawn(null);
    const checking = commands.addonStatus(server.id).catch(() => null);
    let list: World[];
    try {
      list = await commands.listWorlds(server.id);
    } catch (cause) {
      onError(String(cause));
      setLoaded(true);
      return;
    }
    setWorlds(list);
    setWorldSettings(null);
    setWorldDraft(null);
    setLoaded(true);
    const home = list.find((one) => one.hasLevelData && (one.realm || "overworld") === "overworld") ?? list.find((one) => one.hasLevelData);
    if (home) {
      void commands.readWorldSettings(server.id, home.name)
        .then((found) => setMapSpawn([found.spawn[0], found.spawn[2]]))
        .catch(() => setMapSpawn(null));
    }
    const realms = list.map((one) => one.realm || "overworld");
    const first = realms.includes(mapRealm) ? mapRealm : realms.includes("overworld") ? "overworld" : realms[0] ?? "overworld";
    setMapRealm(first);
    const status = await checking;
    setAddon(status ?? { supported: false, reason: "", kind: "", installed: false, installedVersion: null, latestVersion: 0, needsUpdate: false, running: false, folder: "" });
    if (status?.installed && list.length) void openMap(first);
  }
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  const livePeriod = period(1_000, attention);
  const running = server.status === "running";
  const off = isOff(server.status);
  const settled = running || off;
  const seenRunning = useRef(running);
  useEffect(() => {
    if (!settled || seenRunning.current === running) return;
    seenRunning.current = running;
    if (!mapStart && !worldDraft) void reload();
    else void commands.addonStatus(server.id).then(setAddon, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, running, settled]);
  useEffect(() => {
    if (!running) {
      setLive(null);
      return;
    }
    const id = server.id;
    const read = () =>
      void commands
        .readLive(id)
        .then((next) => setLive((old) => keepSameLive(old, next)))
        .catch(() => setLive(null));
    read();
    if (livePeriod === null) return;
    const timer = window.setInterval(read, livePeriod);
    return () => window.clearInterval(timer);
  }, [server.id, running, livePeriod]);
  useEffect(() => {
    const names = (live?.players ?? []).map((one) => one.name).filter((name) => !(name in liveHeads));
    if (!names.length) return;
    void commands
      .getHeadsByName(names)
      .then((found) =>
        setLiveHeads((current) => {
          const next = { ...current };
          for (const name of names) next[name] = found[name] ?? "";
          return next;
        }),
      )
      .catch(() => undefined);
  }, [live, liveHeads]);

  const chunkPeriod = period(5_000, attention);
  useEffect(() => {
    if (!mapOpen) {
      setLoadedChunks(null);
      return;
    }
    const id = server.id;
    const pull = () => void commands.readLoadedChunks(id).then(setLoadedChunks, () => setLoadedChunks(null));
    pull();
    if (!mapChunksOn || chunkPeriod === null) return;
    const timer = window.setInterval(pull, chunkPeriod);
    return () => window.clearInterval(timer);
  }, [server.id, mapOpen, mapChunksOn, chunkPeriod]);

  const far = !!server.remoteHost || !!server.panelHost;
  const deathPeriod = period(far ? 30_000 : 10_000, attention);
  useEffect(() => {
    if (!mapOpen || !deathsOn) {
      setRecorded([]);
      return;
    }
    const id = server.id;
    let gone = false;
    void commands.hiddenDeaths(id).then(
      (found) => !gone && setHiddenDeaths(found),
      () => undefined,
    );
    const pull = () =>
      void commands.listDeaths(id).then(
        (found) => !gone && setRecorded((old) => keepSame(old, found)),
        () => undefined,
      );
    pull();
    const timer = running && deathPeriod !== null ? window.setInterval(pull, deathPeriod) : 0;
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [server.id, mapOpen, deathsOn, running, deathPeriod]);
  const askedHeads = useRef(new Set<string>());
  useEffect(() => {
    const wanted = [...new Set(recorded.map((one) => one.uuid))].filter((uuid) => uuid.length === 36 && !askedHeads.current.has(uuid));
    if (!wanted.length) return;
    for (const uuid of wanted) askedHeads.current.add(uuid);
    void commands
      .getPlayerHeads(wanted)
      .then((found) => setHeads((current) => ({ ...found, ...current })))
      .catch(() => undefined);
  }, [recorded]);
  const deathsHere = useMemo(() => (deathsOn ? deathsIn(mergeDeaths(recorded, playerSpots), mapRealm).filter((one) => !hiddenDeaths.includes(one.key)) : []), [deathsOn, recorded, playerSpots, mapRealm, hiddenDeaths]);
  const deathPeople = useMemo(
    () => [...new Map(deathsHere.map((one) => [one.uuid, { uuid: one.uuid, name: one.name }])).values()].sort((a, b) => a.name.localeCompare(b.name)),
    [deathsHere],
  );
  const deathPick = deathPeople.some((one) => one.uuid === deathPlayer) ? deathPlayer : "";
  const deaths = useMemo(
    () => deathsHere.filter((one) => !deathPick || one.uuid === deathPick).map((one) => ({ ...one, icon: heads[one.uuid] || "" })),
    [deathsHere, deathPick, heads],
  );
  async function deleteDeaths(marks: DeathMark[]) {
    if (
      marks.length > 1 &&
      !(await confirm(tr("Delete all death locations shown here?"), tr("They disappear from the map only. The server's own records are untouched."), tr("Delete all"), true))
    )
      return;
    await call(async () => setHiddenDeaths(await commands.hideDeaths(server.id, marks.map((one) => one.key))), marks.length > 1 ? tr("Death locations deleted.") : tr("Death location deleted."));
  }
  function goToDeath(mark: Pick<DeathMark, "x" | "z">) {
    const [x, z] = [Math.floor(mark.x), Math.floor(mark.z)];
    setMapFocus({ x, z, n: ++focusSerial });
    setDeep((was) => was && { ...was, center: { x, z } });
  }

  async function openExternal(url: string) {
    try {
      if (onWeb) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      await openUrl(url);
    } catch (cause) {
      onError(String(cause));
    }
  }

  const worldTree = useMemo(() => {
    const order = ["overworld", "nether", "end"];
    const groups = new Map<string, World[]>();
    for (const one of worlds) {
      const list = groups.get(one.world) ?? [];
      list.push(one);
      groups.set(one.world, list);
    }
    return [...groups.entries()]
      .map(([name, list]) => {
        const parent = list.find((one) => one.hasLevelData) ?? list[0];
        const children = list
          .filter((one) => one !== parent)
          .sort((a, b) => {
            const rank = (one: World) => (order.includes(one.realm) ? order.indexOf(one.realm) : order.length);
            return rank(a) - rank(b) || a.realm.localeCompare(b.realm);
          });
        const ownMib = children.reduce(
          (left, one) => left - (one.insideParent ? one.sizeMib ?? 0 : 0),
          parent.sizeMib ?? 0,
        );
        return { name, parent, children, ownMib };
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap(({ parent, children, ownMib }) => [
        { world: parent, sizeMib: Math.max(0, ownMib) },
        ...children.map((one) => ({ world: one, sizeMib: one.sizeMib ?? 0 })),
      ]);
  }, [worlds]);
  const mapChunks = useMemo(() => {
    if (!loadedChunks) return null;
    const loaded: number[] = [];
    const forced: number[] = [];
    for (const one of loadedChunks.worlds) {
      if (!inRealm(one.world, mapRealm)) continue;
      loaded.push(...one.chunks);
      forced.push(...one.forced);
    }
    return { loaded, forced, known: server.core !== "Fabric" };
  }, [loadedChunks, mapRealm, server]);
  async function loadWorldSettings(world: World) {
    try {
      const settings = await commands.readWorldSettings(server.id, world.name);
      setWorldSettings(settings);
      setWorldDraft(settings);
    } catch (cause) {
      setWorldSettings(null);
      setWorldDraft(null);
      onError(String(cause));
    }
  }
  async function saveWorldSettings() {
    if (!worldSettings || !worldDraft) return;
    const changedRules = worldDraft.gameRules.filter((rule) => {
      const before = worldSettings.gameRules.find(
        (item) => item.name === rule.name,
      );
      return before && before.value !== rule.value;
    });
    if (
      !(await confirm(
        tr("Save the world settings for {0}?", [worldSettings.levelName]),
        tr("Edits level.dat directly and records the original hash in the audit log. {0} game rules will change.", [changedRules.length]),
        tr("Save"),
        true,
      ))
    )
      return;
    const ok = await call(
      () =>
        commands.saveWorldSettings({
            id: server.id,
            world: worldSettings.levelName || "world",
            difficulty: worldDraft.difficulty,
            hardcore: worldDraft.hardcore,
            spawn: [worldDraft.spawn[0] ?? 0, worldDraft.spawn[1] ?? 0, worldDraft.spawn[2] ?? 0],
            gameRules: changedRules,
          }),
      tr("World settings saved!"),
    );
    if (ok) void reload();
  }
  async function loadBookmarks() {
    setBookmarks(
      await commands.listBookmarks(server.id).catch(
        () => [] as Bookmark[],
      ),
    );
  }
  async function saveBookmark() {
    if (!server || !markForm.name.trim()) return;
    const ok = await call(
      () =>
        commands.saveBookmark({
            id: null,
            serverId: server.id,
            name: markForm.name.trim(),
            dimension: markForm.dimension,
            x: Math.round(Number(markForm.x) || 0),
            y: Math.round(Number(markForm.y) || 0),
            z: Math.round(Number(markForm.z) || 0),
            note: markForm.note,
          }),
      tr("Saved {0}.", [markForm.name.trim()]),
    );
    if (ok) {
      setMarkForm({ name: "", dimension: "overworld", x: "0", y: "64", z: "0", note: "" });
      void loadBookmarks();
    }
  }
  async function saveMapPng(png: string) {
    const name = `${server.name}-${mapRealm}.png`;
    if (onWeb) {
      offerDownload(name, png, "image/png");
      return;
    }
    const target = await save({
      title: tr("Save PNG"),
      defaultPath: name,
      filters: [{ name: "PNG", extensions: ["png"] }],
    });
    if (typeof target !== "string") return;
    await call(() => commands.saveMapPng(target, png), tr("Saved the map as a picture."));
  }
  async function bookmarkSpot(x: number, z: number, at?: number) {
    const name = (
      await askText(tr("Bookmark X {0}, Z {1}", [x, z]), tr("Name"), "", tr("Save"))
    )?.trim();
    if (!name) return;
    const y = at ?? (await commands.mapSurfaceHeight(server.id, mapRealm, x, z).catch(() => null)) ?? 64;
    const ok = await call(
      () =>
        commands.saveBookmark({
          id: null,
          serverId: server.id,
          name,
          dimension: mapRealm,
          x,
          y,
          z,
          note: "",
        }),
      tr("Saved {0}.", [name]),
    );
    if (ok) void loadBookmarks();
  }
  async function removeBookmark(mark: Bookmark) {
    if (
      !(await confirm(
        tr("Delete ‘{0}’?", [mark.name]),
        tr("Only the bookmark is deleted. Server files are untouched."),
        tr("Delete"),
        true,
      ))
    )
      return;
    await call(() => commands.deleteBookmark(mark.id), tr("Bookmark deleted."));
    void loadBookmarks();
  }
  async function openMap(realm = mapRealm, inst = server) {
    if (!inst) return false;
    setMapOpen(true);
    void commands.listPlayerSpots(inst.id)
      .then((spots) => {
        setPlayerSpots(spots);
        const uuids = spots
          .map((one) => one.uuid)
          .filter((uuid) => uuid.length === 36);
        if (uuids.length)
          void commands.getPlayerHeads(uuids)
            .then((found) => setHeads((current) => ({ ...current, ...found })))
            .catch(() => undefined);
      })
      .catch(() => setPlayerSpots([]));
    return await drawMap(realm, inst);
  }
  async function drawMap(realm = mapRealm, inst = server) {
    if (!inst) return false;
    setMapRealm(realm);
    setDeep(null);
    setMapFocus(null);
    setMapBusy(true);
    void commands.listBookmarks(inst.id)
      .then(setBookmarks)
      .catch(() => {});
    try {
      const [minX, minZ, maxX, maxZ] = await commands.worldMapBounds(inst.id, realm);
      const box = 900;
      const level = Math.max(
        0,
        Math.ceil(Math.log2(Math.max(maxX - minX, maxZ - minZ) / box)),
      );
      setMapStart({
        x: Math.round((minX + maxX) / 2),
        z: Math.round((minZ + maxZ) / 2),
        level,
      });
      return true;
    } catch (cause) {
      if (!String(cause).includes("No map drawn yet")) onError(String(cause));
      return false;
    } finally {
      setMapBusy(false);
    }
  }
  const jump = useMapJump();
  const jumpReady = !!jump && jump.server === server.id && loaded && !!addon?.installed && mapOpen && !mapBusy;
  useEffect(() => {
    if (!jumpReady || !jump) return;
    dropMapJump();
    if (!isFresh(jump)) return;
    const wanted = blockRealm(jump.world);
    const realm = worlds.map((one) => one.realm || "overworld").find((one) => one === wanted);
    if (!realm) {
      onError(tr("This world isn't on the server anymore."));
      return;
    }
    void (async () => {
      setView3d(null);
      if (realm !== mapRealm) await drawMap(realm);
      if (onMonolink) setMapFocus({ x: jump.x, z: jump.z, n: ++focusSerial });
      else setDeep({ center: { x: jump.x, z: jump.z }, span: 96, tilted: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpReady, jump]);
  async function fetchMapTile(z: number, tx: number, ty: number, night: boolean) {
    if (onWeb) return await commands.renderMapTile(server.id, mapLayer, z, tx, ty, night);
    const path = [server.id, mapLayer, z, tx, ty, night ? "n" : "d"].map((one) => encodeURIComponent(String(one))).join("/");
    mapTileSerial += 1;
    const url = `http://maptile.localhost/${path}?v=${mapTileSerial}`;
    const probe = await fetch(`${url}&probe`);
    if (!probe.ok) throw new Error(await probe.text());
    return probe.headers.get("X-Partial") === "1" ? `partial:${url}` : url;
  }
  async function fetchMapChanges(): Promise<[number, number][]> {
    return (await commands.mapChanges(server.id, mapLayer)) as [number, number][];
  }
  async function deleteAreaChunks(area: MapArea) {
    if (server.status !== "stopped" && server.status !== "crashed") {
      onError(tr("Stop the server first. Chunks can only be deleted while it's off."));
      return;
    }
    const box = [area.minX, area.minZ, area.maxX, area.maxZ];
    let preview: Awaited<ReturnType<typeof commands.trimChunks>>;
    try {
      preview = await commands.trimChunks(server.id, mapRealm, 0, 0, false, box);
    } catch (cause) {
      onError(trBack(String(cause)));
      return;
    }
    if (!preview.removed) {
      onNotice(tr("There are no saved chunks in this area."));
      return;
    }
    const first = await confirm(
      tr("Delete {0} chunks in this area?", [preview.removed.toLocaleString()]),
      tr("X {0} ~ {1}, Z {2} ~ {3}. Everything built there is lost, and Minecraft makes fresh terrain the next time someone goes there. A backup of the server is made first.", [area.minX, area.maxX, area.minZ, area.maxZ]),
      tr("Continue"),
      true,
    );
    if (!first) return;
    const typed = (
      await askText(
        tr("Type the server name to delete"),
        tr("This can only be undone by restoring the backup. Type {0} to delete {1} chunks.", [server.name, preview.removed.toLocaleString()]),
        "",
        tr("Delete chunks"),
        true,
      )
    )?.trim();
    if (typed === undefined) return;
    if (typed !== server.name) {
      onError(tr("The server name didn't match, so nothing was deleted."));
      return;
    }
    const done = await call(
      () => commands.trimChunks(server.id, mapRealm, 0, 0, true, box),
      tr("Deleted the chunks. A backup was made first."),
    );
    if (done) void openMap(mapRealm);
  }
  async function fetchChunkStats(metric: string, rx: number, rz: number) {
    return await commands.chunkStats(server.id, mapRealm, metric, rx, rz);
  }
  async function sendPlayerTo(name: string, x: number, z: number, at?: number | null, realm = mapRealm) {
    const instance = server;
    const y = at ?? (await commands.mapSurfaceHeight(instance.id, realm, x, z).catch(() => null));
    await call(
      async () => {
        await commands.sendConsoleCommand(instance.id, sendCommand(name, worldOfRealm(realm), { x, y, z }));
        if (y === null && !(await arrived(name, x, z, realm))) throw tr("{0} didn't move. There may be no safe ground there, so type the height (Y) too.", [name]);
      },
      realm === mapRealm ? tr("Sent {0} to X {1} Z {2}.", [name, x, z]) : tr("Sent {0} to {1}, X {2} Z {3}.", [name, realmLabel(realm), x, z]),
    );
  }
  async function arrived(name: string, x: number, z: number, realm: string) {
    for (let turn = 0; turn < ARRIVE_TRIES; turn++) {
      await new Promise((done) => window.setTimeout(done, ARRIVE_MS));
      const now = await commands.readLive(server.id).catch(() => null);
      if (!now) return true;
      const one = now.players.find((who) => who.name === name);
      if (one && realmOf(one.world) === realm && nearPlace(one, x, z)) return true;
    }
    return false;
  }
  function placesFor(name: string): ContextItem[] {
    if (server.status !== "running" || !(live?.players ?? []).some((one) => one.name === name)) return [];
    const others = (live?.players ?? []).filter((one) => one.name !== name);
    return [
      ...realmList.map((realm) => ({ label: tr("Coordinates"), icon: "compass", hint: realmLabel(realm), onSelect: () => setAskingPlace({ name, realm }) })),
      "-",
      ...(mapSpawn ? [{ label: tr("Spawn"), icon: "map", hint: realmLabel("overworld"), onSelect: () => void sendPlayerTo(name, mapSpawn[0], mapSpawn[1], null, "overworld") }] : []),
      ...bookmarks.map((one) => ({ label: one.name, icon: "bookmark", hint: realmLabel(one.dimension), onSelect: () => void sendPlayerTo(name, one.x, one.z, one.y, one.dimension) })),
      "-",
      ...others.map((one) => ({
        label: one.name,
        icon: "user",
        hint: realmLabel(realmOf(one.world)),
        onSelect: () => void call(() => commands.sendConsoleCommand(server.id, `tp ${name} ${one.name}`), tr("Sent {0} to {1}.", [name, one.name])),
      })),
    ];
  }
  async function goAcross(spot: { x: number; z: number; realm?: string }, first?: Watch) {
    const wasDeep = !!deep;
    const [x, z] = [Math.round(spot.x), Math.round(spot.z)];
    if (spot.realm) await drawMap(spot.realm);
    if (first || wasDeep) setDeep({ center: { x, z }, span: first ? 48 : 96, tilted: true, first });
    else setMapFocus({ x, z, n: ++focusSerial });
  }
  const realmOf = (world: string | null | undefined) => realmList.find((one) => inRealm(world, one)) ?? blockRealm(world ?? "minecraft:overworld");
  const people: MapPin[] = [
    ...(live?.players ?? []).map((one) => ({ key: `p-${one.name}`, x: one.x ?? 0, z: one.z ?? 0, label: one.name, kind: "player" as const, icon: liveHeads[one.name] || null, online: true, realm: realmOf(one.world) })),
    ...playerSpots
      .filter((one) => !(live?.players ?? []).some((who) => who.name === one.name))
      .map((one) => ({ key: `away-${one.uuid}`, x: one.x ?? 0, z: one.z ?? 0, label: one.name, kind: "player" as const, icon: heads[one.uuid] || null, online: false, savedAt: one.savedAt, realm: realmOf(realmFolder(one.dimension)) })),
  ];
  const sendable = people.filter((one) => one.online).map((one) => ({ name: one.label, where: one.realm && one.realm !== mapRealm ? realmLabel(one.realm) : undefined }));
  const mapPins: MapPin[] = [
    ...(mapSpawn && mapRealm === "overworld"
      ? [{ key: "spawn", x: mapSpawn[0], z: mapSpawn[1], label: tr("Spawn"), kind: "spawn" }]
      : []),
    ...people.filter((one) => one.realm === mapRealm),
    ...bookmarks
      .filter((one) => one.dimension === mapRealm)
      .map((one) => ({ key: `mark-${one.id}`, x: one.x, z: one.z, label: one.name, kind: "mark" })),
  ] as MapPin[];

  const deathPins: MapPin[] = deaths.map((one) => ({
    key: `death-${one.key}`,
    x: one.x,
    y: one.y,
    z: one.z,
    label: `${one.name} · ${whenDied(one)}`,
    kind: "death",
    icon: one.icon || null,
    note: one.text,
  }));

  const vanillaRealm = ["overworld", "nether", "end"].includes(mapRealm);
  const goLayer = (view: LayerView) => {
    const box = boxOf(layersIn([view], worldOfRealm(mapRealm))[0]?.layer.shapes ?? []);
    if (!box) return;
    const [x, z] = [Math.round((box[0] + box[2]) / 2), Math.round((box[1] + box[3]) / 2)];
    if (deep) goToDeath({ x, z });
    else setMapFocus({ x, z, span: Math.max(DEEP_SPAN + 128, Math.max(box[2] - box[0], box[3] - box[1]) * 1.3), n: ++focusSerial });
  };
  const layerPanels = <LayersPanel extensions={extensions} world={worldOfRealm(mapRealm)} onGo={goLayer} />;

  const askPregen = has(server.core, "pregen") && vanillaRealm
    ? (area: MapArea) => {
        setPregenArea({
          x: Math.round((area.minX + area.maxX + 1) / 2),
          z: Math.round((area.minZ + area.maxZ + 1) / 2),
          rx: Math.ceil((area.maxX - area.minX + 1) / 2),
          rz: Math.ceil((area.maxZ - area.minZ + 1) / 2),
        });
        setPregenOpen(true);
      }
    : null;
  const askDelete = !server.panelHost && vanillaRealm ? (area: MapArea) => void deleteAreaChunks(area) : null;
  const buildSpot = onWeb ? null : { why: !blockLogOn ? tr("Placing blocks needs a Paper, Purpur, Leaf, Folia, Fabric or NeoForge server.") : !addon?.installed ? tr("Install the Monolab add-on first.") : addon.installedVersion !== null && addon.installedVersion < (addonKind(server.core) === "mod" ? MOD_BUILD_ADDON : BUILD_ADDON) ? tr("Placing blocks needs a newer Monolab add-on. Update it and restart the server.") : server.status !== "running" ? tr("Start the server first.") : "" };

  if (!loaded)
    return (
      <div className="tool-loading">
        <div className="skeleton-row" />
      </div>
    );
  const ready = !!addon?.installed && worlds.length > 0;
  const mapped = ready && !!mapStart && !mapBusy;
  const recordsLocal = !server.remoteHost && !server.panelHost;
  const levelWorld = worlds.find((one) => one.hasLevelData && (one.realm || "overworld") === mapRealm) ?? worlds.find((one) => one.hasLevelData);
  const dockKinds = ([
    { value: "places", label: tr("Places"), icon: "user" },
    blockLogOn && { value: "records", label: tr("Records"), icon: "history" },
    !onWeb && { value: "time", label: tr("Past"), icon: "clock" },
    !onWeb && !!buildSpot && { value: "build", label: tr("Building"), icon: "box" },
    { value: "view", label: tr("View"), icon: "eye" },
  ] satisfies ({ value: DockTab; label: string; icon: string } | false)[]).filter((one) => !!one);
  const shownTabs = dockTabs.filter((tab) => dockKinds.some((one) => one.value === tab));
  const recordKinds = ([
    { value: "blocks", label: tr("Blocks") },
    { value: "items", label: tr("Chests") },
    { value: "mining", label: tr("Mining") },
    recordsLocal && { value: "clips", label: tr("Clips") },
  ] satisfies ({ value: RecordKind; label: string } | false)[]).filter((one) => !!one);
  const sizeText = (mib: number) => (mib >= 1024 ? `${(mib / 1024).toFixed(1)} GB` : `${mib.toFixed(1)} MB`);
  const changeRealm = (realm: string) => {
    const was = deep && stage.current.sight();
    if (realm === mapRealm) return;
    setDeep(null);
    if (!addon?.installed) {
      setMapRealm(realm);
      return;
    }
    void openMap(realm).then((drawn) => {
      if (!was || !drawn) return;
      const way = acrossFrom(worldOfRealm(mapRealm), (was.minX + was.maxX) / 2, (was.minZ + was.maxZ) / 2);
      const matching = way?.realm === realm ? way : null;
      setDeep({ center: matching ? { x: matching.x, z: matching.z } : { x: 0, z: 0 }, span: 96, tilted: true, landing: matching?.reach });
    });
  };
  const show3d = () => {
    const sight = stage.current.sight();
    if (!sight) return;
    const [x, z] = [(sight.minX + sight.maxX) / 2, (sight.minZ + sight.maxZ) / 2];
    const seen = mapPins.filter((one) => one.x >= sight.minX && one.x <= sight.maxX && one.z >= sight.minZ && one.z <= sight.maxZ);
    const near = sight.maxX - sight.minX > DEEP_SPAN ? seen.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0] : undefined;
    if (near) setDeep({ center: { x: Math.round(near.x), z: Math.round(near.z) }, span: 160, tilted: true });
    else openDeep(sight);
  };
  const moreItems = [
    ...(levelWorld ? [{ label: tr("World settings"), icon: "settings", onSelect: () => void loadWorldSettings(levelWorld) }] : []),
    ...(mapped ? [{ label: tr("Save as image"), icon: "image", hint: tr("What's on screen, as PNG"), onSelect: () => stage.current.shot?.() }] : []),
    { label: tr("Refresh"), icon: "refresh", onSelect: () => void reload() },
    ...(has(server.core, "pregen") ? [{ label: tr("Pre-generate"), icon: "layers", hint: tr("Make chunks ahead of time"), onSelect: () => { setPregenArea(null); setPregenOpen(true); } }] : []),
    ...(!server.panelHost && worlds.length ? [{ label: tr("Clean up chunks"), icon: "trash", hint: tr("Remove chunks nobody stayed in"), onSelect: () => setTrimOpen(true) }] : []),
    ...(!onWeb && ready ? [{ label: tr("Share the map"), icon: "cloud", hint: tr("A web link friends can open"), onSelect: () => setShareOpen(true) }] : []),
  ];
  const dockButtons = (side: "left" | "right") => (
    <div className="map-bar-parts" role="group">
      {dockKinds.filter((one) => DOCK_SIDE[one.value] === side).map((one) => {
        const shown = shownTabs.includes(one.value);
        return (
          <Button key={one.value} icon={one.icon} className={shown ? "on" : ""} aria-expanded={shown} aria-controls={`map-dock-${one.value}`} onClick={() => flipDock(one.value)}>
            {one.label}
            {side === "right" && <Icon name="chevron" className="map-bar-arrow" />}
          </Button>
        );
      })}
    </div>
  );
  const needs3d = (hint: string) => (
    <div className="dock-part">
      <p className="world-side-empty">{hint}</p>
      <Button icon="box" onClick={show3d}>
        {tr("Open in 3D")}
      </Button>
    </div>
  );
  return (
    <MapHubProvider value={hub}>
        <div className="tool-content world-page">
          <div className="map-bar">
            {mapped && dockButtons("left")}
            {worldTree.length > 0 && (
              <Dropdown
                className="map-bar-realm"
                label={tr("Dimension")}
                value={mapRealm}
                options={worldTree
                  .filter(({ world }, at) => worldTree.findIndex((one) => (one.world.realm || "overworld") === (world.realm || "overworld")) === at)
                  .map(({ world, sizeMib }) => ({
                    value: world.realm || "overworld",
                    label: realmLabel(world.realm || "overworld"),
                    hint: [world.name, !server.panelHost && sizeText(sizeMib), relativeTime(world.modifiedAt)].filter(Boolean).join(" · "),
                  }))}
                onChange={changeRealm}
              />
            )}
            {mapped && !onMonolink && (
              <SegmentedControl
                value={deep ? "3d" : "2d"}
                options={[
                  { value: "2d", label: "2D" },
                  { value: "3d", label: "3D" },
                ]}
                onChange={(next) => {
                  if (next === "3d" && !deep) show3d();
                  else if (next === "2d" && deep) (stage.current.leave ?? (() => setDeep(null)))();
                }}
              />
            )}
            <div ref={setBarSlot} className="map-bar-tools" />
            {mapped && dockButtons("right")}
            <DropdownMenu trigger={<IconButton icon="dots" label={tr("More")} />} items={moreItems} />
          </div>
          <div className="map-body">
          {mapped && shownTabs.map((shownTab) => (
            <aside
              key={shownTab}
              id={`map-dock-${shownTab}`}
              className={`map-dock ${DOCK_SIDE[shownTab]}`}
              aria-label={dockKinds.find((one) => one.value === shownTab)?.label}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.defaultPrevented || DOCK_SIDE[shownTab] === "left") return;
                event.stopPropagation();
                shutDock(shownTab);
              }}
            >
                {shownTab === "places" && (
                  <PlacesPanel
                    people={people}
                    realm={mapRealm}
                    onPerson={(pin) => (pin.realm && pin.realm !== mapRealm ? void goAcross(pin) : goToDeath(pin))}
                    pins={mapPins}
                    onFocus={(x, z) => goToDeath({ x, z })}
                    onWatch={
                      running
                        ? (pin, eyes) => {
                            if (pin.realm && pin.realm !== mapRealm) void goAcross(pin, { name: pin.label, eyes });
                            else if (deep && stage.current.watch) stage.current.watch({ name: pin.label, eyes });
                            else setDeep({ center: { x: Math.round(pin.x), z: Math.round(pin.z) }, span: 48, tilted: true, first: { name: pin.label, eyes } });
                          }
                        : null
                    }
                    onMenu={running ? (pin, x, y) => setPlayerMenu({ pin, x, y }) : null}
                    onRemoveMark={(id) => {
                      const mark = bookmarks.find((one) => one.id === id);
                      if (mark) void removeBookmark(mark);
                    }}
                    onManageMarks={() => {
                      setMarkForm((was) => ({ ...was, dimension: mapRealm }));
                      setMarksOpen(true);
                    }}
                  >
                    <DeathsPanel
                      on={deathsOn}
                      marks={deaths}
                      players={deathPeople}
                      player={deathPick}
                      heads={heads}
                      onToggle={(on) => {
                        keepDeathsShown(on);
                        setDeathsOn(on);
                      }}
                      onPlayer={setDeathPlayer}
                      onFocus={goToDeath}
                      onDelete={(marks) => void deleteDeaths(marks)}
                    />
                  </PlacesPanel>
                )}
                {shownTab === "records" && (
                  <>
                    <SegmentedControl value={recordKind} options={recordKinds} onChange={setRecordKind} />
                    {recordKind === "mining" ? (
                      <MiningPanel key={server.id} serverId={server.id} onOpen={openDug} />
                    ) : recordKind === "clips" ? (
                      <ClipsPanel key={server.id} serverId={server.id} onOpen={(clip) => setView3d({ area: clip.area, changes: clip.changes, clip })} />
                    ) : (
                      <BlockLogPanel
                        kind={recordKind}
                        serverId={server.id}
                        onRollback={(start) => setRollback(start ?? { world: worldOfRealm(mapRealm), player: blockPlayer })}
                        page={blockPage}
                        busy={blockBusy}
                        error={blockError}
                        player={blockPlayer}
                        onDay={(day) => void loadBlocks(day)}
                        onPlayer={(player) => {
                          setBlockPlayer(player);
                          void loadBlocks(undefined, player);
                        }}
                        onRefresh={() => void loadBlocks()}
                        onFocus={(change) => {
                          const realm = blockRealm(change.world);
                          if (realm === mapRealm) goToDeath(change);
                          else void openMap(realm).then(() => setMapFocus({ x: change.x, z: change.z, n: ++focusSerial }));
                        }}
                        onPick={(group, look) => {
                          setBlockGroup(group);
                          if (!group || !look) return;
                          const [x0, , z0, x1, , z1] = group.box;
                          const [x, z] = [Math.round((x0 + x1) / 2), Math.round((z0 + z1) / 2)];
                          const realm = blockRealm(group.changes[0].world);
                          const show = () => setMapFocus({ x, z, span: Math.max(DEEP_SPAN + 128, (Math.max(x1 - x0, z1 - z0) + 1) * 4), n: ++focusSerial });
                          if (realm !== mapRealm) void openMap(realm).then(show);
                          else if (deep) goToDeath({ x, z });
                          else show();
                        }}
                        onView3d={(change) => {
                          const area = areaAround(blockPage?.changes ?? [change], change);
                          setView3d({ area, changes: changesIn(blockPage?.changes ?? [change], area) });
                        }}
                        onShown={(shown) => {
                          setBlockShown(shown);
                          if (shown && !blockPage && !blockBusy) void loadBlocks();
                        }}
                      />
                    )}
                  </>
                )}
                {shownTab === "time" && !deep && needs3d(tr("See how the land looked before, in 3D."))}
                {shownTab === "build" && !deep && needs3d(tr("Place blocks, copy buildings or have the agent build, in 3D."))}
                <div ref={dockRefs[shownTab]} className="map-dock-slot" />
                {shownTab === "time" && blockLogOn && (
                  <MapPanel title={tr("Timelapse")}>
                    <p>{tr("Watch the place on screen being built and save it as a video. To pick an exact area, right-drag on the 2D map.")}</p>
                    <Button icon="play" onClick={() => openFilm(stage.current.sight())}>
                      {tr("Make a timelapse")}
                    </Button>
                  </MapPanel>
                )}
            </aside>
          ))}
          <div className={`world-stage map-page ${addon && !addon.installed ? "no-map" : ""}`}>
            {addon === null ? (
              <div className="tool-loading">
                <div className="skeleton-row" />
              </div>
            ) : !addon.installed ? (
              <Banner
                icon="package"
                action={
                  onInstallAddon && (
                    <button
                      className="button primary small"
                      disabled={installing || !off}
                      data-tip={!off ? tr("Stop the server first.") : undefined}
                      onClick={() => {
                        setInstalling(true);
                        void onInstallAddon()
                          .then(async (done) => {
                            if (done) await reload();
                          })
                          .finally(() => setInstalling(false));
                      }}
                    >
                      <Icon name="plus" />
                      {installing ? tr("Installing…") : tr("Install")}
                    </button>
                  )
                }
              >
                <strong>{tr("This needs the Monolab add-on.")}</strong> {!off ? tr("Stop the server first.") : tr("Install it to see the map. Restart the server afterwards.")}
              </Banner>
            ) : !worlds.length ? (
              <EmptyState
                icon="map"
                title={tr("No world folders found.")}
                hint={tr("Start the server once to create a world. For imported servers, the folder containing level.dat must be directly inside the server folder.")}
              />
            ) : mapBusy ? (
              <div className="map-loading">
                <p>{tr("Rendering the map…")}</p>
                <div className="booting-bar">
                  <span />
                </div>
              </div>
            ) : mapStart ? (
              <Suspense fallback={<div className="tool-loading"><div className="skeleton-row" /></div>}>
                <WorldMap
                  key={`${server.id}/${mapRealm}`}
                  cacheKey={`${server.id}/${mapRealm}`}
                  start={mapStart}
                  fetchTile={fetchMapTile}
                  changes={fetchMapChanges}
                  pins={[...deathPins, ...mapPins]}
                  realm={mapRealm}
                  feed={!deep && !view3d && running && livePeriod !== null && live?.players.length ? server.id : null}
                  onPin={goToDeath}
                  onPinMenu={(pin, x, y) => setDeathMenu({ pin, x, y })}
                  onPlayer={server.status === "running" ? (pin, x, y) => setPlayerMenu({ pin, x, y }) : null}
                  showPins={showPins}
                  onShowPins={setShowPins}
                  dots={blockDots}
                  overlays={shownLayers}
                  onShape={pickShape}
                  panels={<>
                    {!onWeb && !onMonolink && <MapPacksPanel serverId={server.id} onCode={extensions.reload} />}
                    {layerPanels}
                  </>}
                  focus={mapFocus}
                  onPick={(x, z) => void bookmarkSpot(x, z)}
                  onExport={(png) => void saveMapPng(png)}
                  chunks={mapChunks && { ...mapChunks, on: mapChunksOn, toggle: () => setMapChunksOn((was) => !was) }}
                  stats={server.panelHost ? null : fetchChunkStats}
                  players={server.status === "running" ? sendable : []}
                  onSendPlayer={server.status === "running" ? (name, x, z) => void sendPlayerTo(name, x, z) : null}
                  onView3d={onMonolink ? null : openDeep}
                  onFilm={blockLogOn ? openFilm : null}
                  covered={!!deep}
                  onDeep={deepGo}
                  pregen={pregenHere}
                  onRollbackArea={blockLogOn && addon?.installed ? (box) => setRollback({ world: worldOfRealm(mapRealm), box }) : null}
                  onDeleteArea={askDelete}
                  onPregenArea={askPregen}
                  metric={mapMetric}
                  onMetric={setMapMetric}
                  showGrid={mapGrid}
                  onShowGrid={setMapGrid}
                  onAskBuild={
                    askAgent && !onWeb && buildSpot
                      ? {
                          why: buildSpot.why,
                          go: (area) =>
                            askAgent(server.id, {
                              text: tr("In the world {0}, inside X {1} to {2} and Z {3} to {4}, build this (look at the ground first, and propose the blocks): ", [worldOfRealm(mapRealm), area.minX, area.maxX, area.minZ, area.maxZ]),
                            }),
                        }
                      : null
                  }
                />
              </Suspense>
            ) : (
              <EmptyState icon="map" title={tr("This dimension hasn't been generated yet.")} hint={tr("Players need to visit it first, or pre-generate it.")} />
            )}
            {picked && <LayerCard hit={picked.hit} x={picked.x} y={picked.y} onClose={closeShape} />}
            {playerMenu && (
              <ContextMenu
                x={playerMenu.x}
                y={playerMenu.y}
                onClose={() => setPlayerMenu(null)}
                head={<PlayerHead name={playerMenu.pin.label} icon={playerMenu.pin.icon} />}
                items={playerItems(
                  playerMenu.pin.label,
                  null,
                  (first) => {
                    const { pin } = playerMenu;
                    if (first && pin.realm && pin.realm !== mapRealm) void goAcross(pin, first);
                    else if (first && deep && stage.current.watch) stage.current.watch(first);
                    else if (first) setDeep({ center: { x: Math.round(playerMenu.pin.x), z: Math.round(playerMenu.pin.z) }, span: 48, tilted: true, first });
                  },
                  () => {
                    const spot = (live?.players ?? []).find((one) => one.name === playerMenu.pin.label) ?? playerMenu.pin;
                    copyText([spot.x, spot.y, spot.z].filter((one) => typeof one === "number").map(Math.floor).join(" "));
                  },
                  () => jumpToPlayer(server.id, playerMenu.pin.label),
                  placesFor(playerMenu.pin.label),
                )}
              />
            )}
            {deathMenu && (
              <ContextMenu
                x={deathMenu.x}
                y={deathMenu.y}
                onClose={() => setDeathMenu(null)}
                head={<PlayerHead name={deathMenu.pin.label} icon={deathMenu.pin.icon} />}
                items={[
                  { label: tr("Copy coordinates"), icon: "copy", onSelect: () => copyText([deathMenu.pin.x, deathMenu.pin.y ?? 64, deathMenu.pin.z].map(Math.floor).join(" ")) },
                  "-",
                  { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => void deleteDeaths(deaths.filter((one) => `death-${one.key}` === deathMenu.pin.key)) },
                ]}
              />
            )}
            {deep && (
              <Suspense fallback={null}>
                <WorldView3D
                  serverId={server.id}
                  serverName={server.name}
                  world={worldOfRealm(mapRealm)}
                  center={deep.center}
                  span={deep.span}
                  tilted={deep.tilted}
                  first={deep.first}
                  people={sendable}
                  placesFor={placesFor}
                  onFollow={async (next, world, x, z) => {
                    const realm = blockRealm(world);
                    if (!realmList.includes(realm)) {
                      const list = await commands.listWorlds(server.id).catch(() => worlds);
                      if (!list.some((one) => (one.realm || "overworld") === realm)) return false;
                      setWorlds(list);
                    }
                    await goAcross({ x, z, realm }, next);
                    return true;
                  }}
                  landing={deep.landing ?? (mapRealm === "nether" ? 1 : undefined)}
                  realms={realmList}
                  onCross={(way) => void drawMap(way.realm).then(() => setDeep({ center: { x: way.x, z: way.z }, span: 64, tilted: true, landing: way.reach }))}
                  running={server.status === "running"}
                  far={far}
                  spots={playerSpots}
                  layers={shownLayers}
                  onShape={pickShape}
                  onExtensions={extensions.reload}
                  panels={layerPanels}
                  pins={[...deathPins, ...mapPins]}
                  showPins={showPins}
                  onShowPins={setShowPins}
                  onExit={leaveDeep}
                  onPinMenu={(pin, x, y) => setDeathMenu({ pin, x, y })}
                  onMark={(x, z, y) => void bookmarkSpot(x, z, y)}
                  onSend={server.status === "running" ? (name, x, z, y) => void sendPlayerTo(name, x, z, y) : null}
                  onRollback={blockLogOn && addon?.installed ? (spot) => setRollback({ world: worldOfRealm(mapRealm), spot }) : null}
                  build={buildSpot}
                  onAsk={askAgent ? (text) => askAgent(server.id, { text }) : null}
                  onPregen={askPregen && ((x, z) => askPregen(chunkArea(x, z)))}
                  onDelete={askDelete && ((x, z) => askDelete(chunkArea(x, z)))}
                  onExport={(png) => void saveMapPng(png)}
                  showGrid={mapGrid}
                  onShowGrid={setMapGrid}
                  chunks={mapChunks && { ...mapChunks, on: mapChunksOn, toggle: () => setMapChunksOn((was) => !was) }}
                />
              </Suspense>
            )}
            {pregenHere && !view3d && <PregenChip serverId={server.id} pregen={pregenHere} onError={(cause) => onError(trBack(String(cause)))} />}
          </div>
          </div>
        </div>
      {rollback && (
        <RollbackDialog
          server={server}
          start={rollback}
          players={blockPage?.players ?? []}
          days={blockPage?.days ?? []}
          onClose={() => setRollback(null)}
          onDone={() => void loadBlocks()}
          onNotice={onNotice}
        />
      )}
      {shareOpen && (
        <MapShareDialog
          server={server}
          spot={(() => {
            const seen = lastViews.get(`${server.id}/${mapRealm}`);
            return seen ? [mapRealm, Math.round(seen.x), Math.round(seen.z), seen.scale.toFixed(3), 0].join(",") : undefined;
          })()}
          onClose={() => setShareOpen(false)}
          onNotice={onNotice}
          onOpen={(url) => void openExternal(url)}
        />
      )}
      {marksOpen && (
        <div className="modal-backdrop roomy" onClick={() => setMarksOpen(false)}>
          <div className="add-modal marks-dialog" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="tool-top">
              <p>
                <strong>{tr("Bookmarks")}</strong> · {server.name}
              </p>
              <div className="modal-top-actions">
                <button className="close in-flow" aria-label={tr("Close")} onClick={() => setMarksOpen(false)}>
                  <Icon name="close" />
                </button>
              </div>
            </div>
            <MarksPanel
              bookmarks={bookmarks}
              markForm={markForm}
              setMarkForm={setMarkForm}
              onSave={() => void saveBookmark()}
              onRemove={(mark) => void removeBookmark(mark)}
            />
          </div>
        </div>
      )}
      {trimOpen && (
        <TrimDialog
          server={server}
          realms={(() => {
            const found = ["overworld", "nether", "end"].filter((one) => worlds.some((world) => (world.realm || "overworld") === one));
            const list = found.length ? found : ["overworld"];
            return list.includes(mapRealm) ? [mapRealm, ...list.filter((one) => one !== mapRealm)] : list;
          })()}
          confirm={confirm}
          onClose={() => setTrimOpen(false)}
          onDone={(message) => {
            onNotice(message);
            if (mapOpen) void openMap(mapRealm);
            else void reload();
          }}
        />
      )}
      {film && <Suspense fallback={null}><FilmDialog serverId={server.id} name={server.name} area={film} onClose={() => setFilm(null)} onNotice={onNotice} /></Suspense>}
      {view3d && (
        <Suspense fallback={null}>
          <BlockView3D serverId={server.id} area={view3d.area} changes={view3d.changes} clip={view3d.clip} dig={view3d.dig} onClose={() => setView3d(null)} />
        </Suspense>
      )}
      {pregenOpen && (
        <PregenDialog
          server={server}
          realm={Math.max(0, ["overworld", "nether", "end"].indexOf(mapRealm))}
          area={pregenArea}
          onClose={() => setPregenOpen(false)}
          onNotice={onNotice}
        />
      )}
      {worldDraft && worldSettings && (
        <div
          className="modal-backdrop roomy"
          onClick={() => {
            setWorldSettings(null);
            setWorldDraft(null);
          }}
        >
          <div
            className="add-modal world-editor"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
          <div className="tool-top">
            <p>
              <strong>{worldSettings.levelName}</strong> {tr("· seed")}{" "}
              <code>{worldSettings.seed}</code>
              {worldSettings.lastPlayed > 0 &&
                tr(" · last played {0}", [date(Math.round(worldSettings.lastPlayed / 1000))])}
            </p>
            <div className="modal-top-actions">
              <button
                className="button primary"
                disabled={!isOff(server.status)} data-tip={(!isOff(server.status)) ? tr("Stop the server first.") : undefined}
                onClick={() => void saveWorldSettings()}
              >
                {tr("Save")}</button>
              <button aria-label={tr("Close")}
                className="close in-flow"
                data-tip={tr("Close")}
                onClick={() => {
                  setWorldSettings(null);
                  setWorldDraft(null);
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </div>
          {!isOff(server.status) && (
            <p className="empty-stop-help">
              {tr("World settings can only be changed while the server is fully stopped.")}</p>
          )}
          <div className="world-fields">
            <label className="field">
              <span>{tr("Difficulty")}</span>
              <Dropdown
                value={String(worldDraft.difficulty)}
                onChange={(value) =>
                  setWorldDraft({ ...worldDraft, difficulty: Number(value) })
                }
                options={[
                  { value: "0", label: tr("Peaceful") },
                  { value: "1", label: tr("Easy") },
                  { value: "2", label: tr("Normal") },
                  { value: "3", label: tr("Hard") },
                ]}
              />
            </label>
            <label className="field">
              <span>{tr("Spawn point")}</span>
              <div className="spawn-fields">
                {[0, 1, 2].map((axis) => (
                  <input
                    key={axis}
                    type="number"
                    value={worldDraft.spawn[axis]}
                    onChange={(event) => {
                      const spawn = [...worldDraft.spawn] as [
                        number,
                        number,
                        number,
                      ];
                      spawn[axis] = Number(event.target.value);
                      setWorldDraft({ ...worldDraft, spawn });
                    }}
                  />
                ))}
              </div>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={worldDraft.hardcore}
                onChange={(event) =>
                  setWorldDraft({
                    ...worldDraft,
                    hardcore: event.target.checked,
                  })
                }
              />
              {tr("Hardcore")}</label>
          </div>
          <div className="rule-search">
            <SearchField value={ruleQuery} onChange={setRuleQuery} placeholder={tr("Search game rules (e.g. mob, keepInventory)")} />
            <span className="muted">
              {worldDraft.gameRules.length}{tr("suffix.of")}{" "}
              {
                worldDraft.gameRules.filter((rule) =>
                  ruleMatches(rule.name, ruleQuery),
                ).length
              }
              {tr("suffix.count")}</span>
          </div>
          <div className="rule-grid">
            {worldDraft.gameRules.map((rule, index) => {
              if (!ruleMatches(rule.name, ruleQuery)) return null;
              const known = gameRuleLabels[ruleKey(rule.name)];
              const yesNo = rule.value === "true" || rule.value === "false";
              return (
                <div className="rule-item" key={rule.name}>
                  <div className="rule-what">
                    <strong>{gameRuleName(rule.name)}</strong>
                    {gameRuleName(rule.name) !== rule.name && <code>{rule.name}</code>}
                    {known?.hint && <small>{known.hint}</small>}
                  </div>
                  {yesNo ? (
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={rule.value === "true"}
                        onChange={(event) => {
                          const rules = [...worldDraft.gameRules];
                          rules[index] = {
                            ...rule,
                            value: event.target.checked ? "true" : "false",
                          };
                          setWorldDraft({ ...worldDraft, gameRules: rules });
                        }}
                      />
                      <span />
                    </label>
                  ) : (
                    <input
                      className="rule-number"
                      type="number"
                      value={rule.value}
                      onChange={(event) => {
                        const rules = [...worldDraft.gameRules];
                        rules[index] = { ...rule, value: event.target.value };
                        setWorldDraft({ ...worldDraft, gameRules: rules });
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
          </div>
        </div>
      )}
      {askingPlace && (
        <PlaceDialog
          title={tr("Move {0} to {1}", [askingPlace.name, realmLabel(askingPlace.realm)])}
          onClose={() => setAskingPlace(null)}
          onPick={({ x, y, z }) => {
            setAskingPlace(null);
            void sendPlayerTo(askingPlace.name, x, z, y, askingPlace.realm);
          }}
        />
      )}
    </MapHubProvider>
  );
}
