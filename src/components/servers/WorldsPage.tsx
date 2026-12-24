import { lazy, Suspense, useCallback, useEffect, useMemo, useState, useRef } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { BlockArea, BlockChange, BlockLogPage, Clip, Death, AddonStatus as GenAddonStatus, Bookmark as GenBookmark, LiveState_Serialize, LoadedChunks, PlayerSpot as GenPlayerSpot, WorldEntry as GenWorld, WorldSettings as GenWorldSettings } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { date, isOff } from "../../lib/format";
import { has } from "../../lib/kinds";
import { keepSame, keepSameLive } from "../../lib/same";
import { period, useAttention } from "../../lib/polling";
import { offerDownload } from "../../lib/pickFile";
import { inRealm, realmFolder } from "../../lib/realms";
import { gameRuleLabels, gameRuleName, ruleKey, ruleMatches } from "../../lib/gameRules";
import { useServices } from "../../lib/services";
import { Banner, EmptyState, SearchField } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { ContextMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { type MapPin } from "../map/pins";
import { playerItems } from "../map/playerItems";
import { PlayerHead } from "../map/MapPins";
import { PregenChip } from "../map/PregenChip";
import { pregenIn, usePregen } from "../map/pregen";
import { jumpToPlayer } from "../../lib/playerJump";
import { copyText } from "../../lib/copy";
import { ClipsPanel } from "../map/ClipsPanel";
import { DeathsPanel } from "../map/DeathsPanel";
import { deathsIn, deathsShown, keepDeathsShown, mergeDeaths, whenDied, type DeathMark } from "../map/deaths";
import { BlockLogPanel } from "../map/BlockLogPanel";
import { RollbackDialog } from "../map/RollbackDialog";
import { filled, type RollbackStart } from "../map/rollback";
import { useAlpha, useFlag } from "../../lib/alpha";
import { dropMapJump, isFresh, useMapJump } from "../../lib/mapJump";
import { areaAround, areaOfRect, worldOfRealm } from "../map/blockArea";
import type { MapArea } from "../map/WorldMap";
import { WorldSide } from "../map/WorldSide";
import { lastViews } from "../map/views";
import type { DeepTool } from "../map/MapRail";
import type { Metric } from "../map/chunkStats";
import { acrossFrom } from "../map/portals";
import { MapShareDialog } from "../dialogs/MapShareDialog";
import { TrimDialog } from "../dialogs/TrimDialog";
import { PregenDialog } from "../dialogs/PregenDialog";
import { MarksPanel } from "../panels/MarksPanel";

const WorldMap = lazy(() => import("../map/WorldMap").then((module) => ({ default: module.WorldMap })));
const WorldView3D = lazy(() => import("../map/WorldView3D").then((module) => ({ default: module.WorldView3D })));
const BlockView3D = lazy(() => import("../map/BlockView3D").then((module) => ({ default: module.BlockView3D })));

type AddonStatus = Sent<GenAddonStatus>;
type Bookmark = Sent<GenBookmark>;
type PlayerSpot = Sent<GenPlayerSpot>;
type World = Sent<GenWorld>;
type WorldSettings = Sent<GenWorldSettings>;
type WorldsServer = { id: string; name: string; core: string; status: string; panelHost?: string; remoteHost?: string };

const isNative = (core: string) => !has(core, "java");
let mapTileSerial = 0;
let focusSerial = 0;
const TOOL_SPAN = 160;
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
  const { onError, onNotice, confirm, askText, call, onWeb } = useServices();
  const attention = useAttention();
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
  const [deep, setDeep] = useState<{ center: { x: number; z: number }; span: number; tilted?: boolean; landing?: number; first?: { name: string; eyes: boolean }; tool?: DeepTool } | null>(null);
  const [mapMetric, setMapMetric] = useState<Metric | null>(null);
  const [mapGrid, setMapGrid] = useState(false);
  const realmList = useMemo(() => [...new Set(worlds.map((one) => one.realm || "overworld"))], [worlds]);
  const pregen = usePregen(server.id, server.status === "running" && has(server.core, "pregen"));
  const pregenHere = pregen && pregenIn(pregen.world, mapRealm) ? pregen : null;
  const [playerMenu, setPlayerMenu] = useState<{ pin: MapPin; x: number; y: number } | null>(null);
  const alpha = useAlpha();
  const deepFlag = useFlag("deep3d");
  const deepGo = useMemo(
    () => (alpha && deepFlag ? { span: 512, go: (x: number, z: number, span: number) => setDeep({ center: { x, z }, span }) } : null),
    [alpha, deepFlag],
  );
  useEffect(() => {
    if (deepGo && !server.remoteHost && !server.panelHost) void commands.blockSkins(server.id, []).catch(() => undefined);
  }, [deepGo, server.id, server.remoteHost, server.panelHost]);
  const leaveDeep = useCallback((x: number, z: number, span: number) => {
    setDeep(null);
    setMapFocus({ x, z, span, n: ++focusSerial });
  }, []);
  const blockLogOn = alpha && ["Paper", "Purpur", "Leaf", "Folia"].includes(server.core);
  const [blockPage, setBlockPage] = useState<BlockLogPage | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockError, setBlockError] = useState("");
  const [blockPlayer, setBlockPlayer] = useState("");
  const [blockShown, setBlockShown] = useState(false);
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
  const [view3d, setView3d] = useState<{ area: BlockArea; changes: BlockChange[]; inline?: boolean; clip?: Clip } | null>(null);
  function changesIn(list: BlockChange[], area: BlockArea) {
    return list.filter((one) => one.world === area.world && one.x >= area.x0 && one.x <= area.x1 && one.z >= area.z0 && one.z <= area.z1 && one.y >= area.y0 && one.y <= area.y1);
  }
  async function openView3d(map: MapArea, inline = false) {
    const area = areaOfRect(worldOfRealm(mapRealm), map.minX, map.minZ, map.maxX, map.maxZ, inline ? 256 : 128);
    let page = blockPage;
    if (!page && blockLogOn) page = await commands.blockLog(server.id, "", blockPlayer, "").catch(() => null);
    setView3d({ area, changes: changesIn(page?.changes ?? [], area), inline });
  }
  const blockDots = useMemo(() => {
    if (!blockShown || !blockPage) return null;
    return blockPage.changes.filter((one) => blockRealm(one.world) === mapRealm).map((one) => ({ x: one.x, z: one.z, place: filled(one) }));
  }, [blockShown, blockPage, mapRealm]);
  const [mapChunksOn, setMapChunksOn] = useState(false);
  const [loadedChunks, setLoadedChunks] = useState<LoadedChunks | null>(null);
  const [playerSpots, setPlayerSpots] = useState<PlayerSpot[]>([]);
  const [deathsOn, setDeathsOn] = useState(deathsShown);
  const [recorded, setRecorded] = useState<Death[]>([]);
  const [hiddenDeaths, setHiddenDeaths] = useState<string[]>([]);
  const [deathMenu, setDeathMenu] = useState<{ pin: MapPin; x: number; y: number } | null>(null);
  const [deathPlayer, setDeathPlayer] = useState("");
  const [heads, setHeads] = useState<Record<string, string>>({});
  const [liveHeads, setLiveHeads] = useState<Record<string, string>>({});
  const [live, setLive] = useState<LiveState_Serialize | null>(null);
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
      setMapFocus({ x: jump.x, z: jump.z, span: 96, n: ++focusSerial });
      if (!alpha || deepFlag) return;
      const area = areaOfRect(jump.world, jump.x - 24, jump.z - 24, jump.x + 24, jump.z + 24, 128);
      const page = blockLogOn ? await commands.blockLog(server.id, "", "", "").catch(() => null) : null;
      setView3d({ area, changes: changesIn(page?.changes ?? [], area) });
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
  async function sendPlayerTo(name: string, x: number, z: number, at?: number) {
    const instance = server;
    const y = at ?? (await commands.mapSurfaceHeight(instance.id, mapLayer, x, z).catch(() => null));
    const move = y == null ? `spreadplayers ${x + 0.5} ${z + 0.5} 0 1 false ${name}` : `tp ${name} ${x + 0.5} ${y} ${z + 0.5}`;
    const dimension = ({ overworld: "minecraft:overworld", nether: "minecraft:the_nether", end: "minecraft:the_end" } as Record<string, string>)[mapRealm];
    const line = dimension && !isNative(instance.core) ? `execute in ${dimension} run ${move}` : move;
    await call(() => commands.sendConsoleCommand(instance.id, line), tr("Sent {0} to X {1} Z {2}.", [name, x, z]));
  }
  const mapPins: MapPin[] = [
    ...(mapSpawn && mapRealm === "overworld"
      ? [{ key: "spawn", x: mapSpawn[0], z: mapSpawn[1], label: tr("Spawn"), kind: "spawn" }]
      : []),
    ...(live?.players ?? [])
      .filter((one) => inRealm(one.world, mapRealm))
      .map((one) => ({
        key: `p-${one.name}`,
        x: one.x,
        z: one.z,
        label: one.name,
        kind: "player",
        icon: liveHeads[one.name] || null,
        online: true,
      })),
    ...playerSpots
      .filter((one) => inRealm(realmFolder(one.dimension), mapRealm) && !(live?.players ?? []).some((who) => who.name === one.name))
      .map((one) => ({
        key: `away-${one.uuid}`,
        x: one.x,
        z: one.z,
        label: one.name,
        kind: "player",
        icon: heads[one.uuid] || null,
        online: false,
        savedAt: one.savedAt,
      })),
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
  const buildSpot = onWeb ? null : { why: !blockLogOn ? tr("Placing blocks needs a Paper, Purpur, Leaf or Folia server.") : !addon?.installed ? tr("Install the Monolab add-on first.") : server.status !== "running" ? tr("Start the server first.") : "" };

  if (!loaded)
    return (
      <div className="tool-loading">
        <div className="skeleton-row" />
      </div>
    );
  return (
    <>
        <div className="tool-content world-page">
          <div className={`world-stage map-page ${addon && !addon.installed ? "no-map" : ""}`}>
            <WorldSide
              worlds={worldTree.map(({ world, sizeMib }) => ({
                key: world.name,
                realm: world.realm || "overworld",
                folder: world.name,
                sizeMib,
                modifiedAt: world.modifiedAt,
                hasLevelData: world.hasLevelData,
              }))}
              realm={mapRealm}
              showSize={!server.panelHost}
              onRealm={(realm) => {
                const was = deep;
                if (was && realm === mapRealm) return;
                setDeep(null);
                if (!addon?.installed) {
                  setMapRealm(realm);
                  return;
                }
                void openMap(realm).then((drawn) => {
                  if (!was || !drawn || realm === mapRealm) return;
                  const way = acrossFrom(worldOfRealm(mapRealm), was.center.x, was.center.z);
                  setDeep({ center: way?.realm === realm ? { x: way.x, z: way.z } : { x: 0, z: 0 }, span: 96, tilted: true });
                });
              }}
              onSettings={(key) => {
                const found = worlds.find((one) => one.name === key);
                if (found) void loadWorldSettings(found);
              }}
              onRefresh={() => void reload()}
              spots={mapPins.map((pin) => ({
                key: pin.key,
                label: pin.label,
                x: Math.round(pin.x),
                z: Math.round(pin.z),
                kind: pin.kind === "spawn" ? "spawn" : pin.kind === "mark" ? "mark" : "player",
                online: pin.online,
                icon: pin.icon,
                id: pin.kind === "mark" ? pin.key.slice("mark-".length) : undefined,
              }))}
              onFocus={(x, z) => goToDeath({ x, z })}
              onRemoveMark={(id) => {
                const mark = bookmarks.find((one) => one.id === id);
                if (mark) void removeBookmark(mark);
              }}
              onManageMarks={() => {
                setMarkForm((was) => ({ ...was, dimension: mapRealm }));
                setMarksOpen(true);
              }}
              onPregen={has(server.core, "pregen") ? () => { setPregenArea(null); setPregenOpen(true); } : null}
              onTrim={!server.panelHost && worlds.length > 0 ? () => setTrimOpen(true) : null}
              onShare={!onWeb && addon?.installed && worlds.length > 0 ? () => setShareOpen(true) : null}
              extra={
                addon?.installed
                  ? [
                      {
                        id: "deaths",
                        icon: "skull",
                        label: tr("Death locations"),
                        body: (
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
                        ),
                      },
                      ...(blockLogOn ? [{
                        id: "blocks",
                        icon: "pickaxe",
                        label: tr("Block log"),
                        body: (
                          <BlockLogPanel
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
                              if (realm !== mapRealm) void openMap(realm);
                              setMapFocus({ x: change.x, z: change.z, n: ++focusSerial });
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
                        ),
                      }] : []),
                      ...(blockLogOn && !server.remoteHost && !server.panelHost ? [{
                        id: "clips",
                        icon: "play",
                        label: tr("Recordings"),
                        body: <ClipsPanel key={server.id} serverId={server.id} onOpen={(clip) => setView3d({ area: clip.area, changes: clip.changes, clip })} />,
                      }] : []),
                    ]
                  : undefined
              }
            />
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
                      disabled={installing || addon.running}
                      data-tip={addon.running ? tr("Stop the server first.") : undefined}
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
                <strong>{tr("This needs the Monolab add-on.")}</strong> {addon.running ? tr("Stop the server first.") : tr("Install it to see the map. Restart the server afterwards.")}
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
                  feed={deepGo && !deep && !view3d && running && livePeriod !== null && live?.players.length ? server.id : null}
                  onPin={goToDeath}
                  onPinMenu={(pin, x, y) => setDeathMenu({ pin, x, y })}
                  onPlayer={deepGo && server.status === "running" ? (pin, x, y) => setPlayerMenu({ pin, x, y }) : null}
                  showPins={showPins}
                  onShowPins={setShowPins}
                  dots={blockDots}
                  focus={mapFocus}
                  onPick={(x, z) => void bookmarkSpot(x, z)}
                  onExport={(png) => void saveMapPng(png)}
                  chunks={mapChunks && { ...mapChunks, on: mapChunksOn, toggle: () => setMapChunksOn((was) => !was) }}
                  stats={server.panelHost ? null : fetchChunkStats}
                  players={server.status === "running" ? (live?.players ?? []).map((one) => one.name) : []}
                  onSendPlayer={server.status === "running" ? (name, x, z) => void sendPlayerTo(name, x, z) : null}
                  onView3d={
                    alpha
                      ? (area, whole) => {
                          if (whole && deepGo) setDeep({ center: { x: Math.round((area.minX + area.maxX) / 2), z: Math.round((area.minZ + area.maxZ) / 2) }, span: Math.min(deepGo.span, area.maxX - area.minX + 1), tilted: true });
                          else void openView3d(area, whole);
                        }
                      : null
                  }
                  onDeep={deepGo}
                  pregen={pregenHere}
                  onRollbackArea={blockLogOn && addon?.installed ? (box) => setRollback({ world: worldOfRealm(mapRealm), box }) : null}
                  onDeleteArea={askDelete}
                  onPregenArea={askPregen}
                  metric={mapMetric}
                  onMetric={setMapMetric}
                  showGrid={mapGrid}
                  onShowGrid={setMapGrid}
                  realms={realmList}
                  onCross={(way) => void drawMap(way.realm).then(() => setMapFocus({ x: way.x, z: way.z, n: ++focusSerial }))}
                  deepTool={deepGo && {
                    build: buildSpot && buildSpot.why,
                    open: (tool, area) => setDeep({ center: { x: Math.round((area.minX + area.maxX) / 2), z: Math.round((area.minZ + area.maxZ) / 2) }, span: Math.min(TOOL_SPAN, area.maxX - area.minX + 1), tilted: true, tool }),
                  }}
                />
              </Suspense>
            ) : (
              <EmptyState icon="map" title={tr("This dimension hasn't been generated yet.")} hint={tr("Players need to visit it first, or pre-generate it.")} />
            )}
            {playerMenu && (
              <ContextMenu
                x={playerMenu.x}
                y={playerMenu.y}
                onClose={() => setPlayerMenu(null)}
                head={<PlayerHead name={playerMenu.pin.label} icon={playerMenu.pin.icon} />}
                items={playerItems(
                  playerMenu.pin.label,
                  null,
                  (first) => first && setDeep({ center: { x: Math.round(playerMenu.pin.x), z: Math.round(playerMenu.pin.z) }, span: 48, tilted: true, first }),
                  () => {
                    const spot = (live?.players ?? []).find((one) => one.name === playerMenu.pin.label) ?? playerMenu.pin;
                    copyText([spot.x, spot.y, spot.z].filter((one) => typeof one === "number").map(Math.floor).join(" "));
                  },
                  () => jumpToPlayer(server.id, playerMenu.pin.label),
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
            {deepGo && deep && !view3d && (
              <Suspense fallback={null}>
                <WorldView3D
                  serverId={server.id}
                  world={worldOfRealm(mapRealm)}
                  center={deep.center}
                  span={deep.span}
                  tilted={deep.tilted}
                  first={deep.first}
                  landing={deep.landing}
                  realms={realmList}
                  onCross={(way) => void drawMap(way.realm).then(() => setDeep({ center: { x: way.x, z: way.z }, span: 64, tilted: true, landing: way.reach }))}
                  running={server.status === "running"}
                  far={far}
                  spots={playerSpots}
                  pins={[...deathPins, ...mapPins]}
                  showPins={showPins}
                  onShowPins={setShowPins}
                  onExit={leaveDeep}
                  onPinMenu={(pin, x, y) => setDeathMenu({ pin, x, y })}
                  onMark={(x, z, y) => void bookmarkSpot(x, z, y)}
                  onSend={server.status === "running" ? (name, x, z, y) => void sendPlayerTo(name, x, z, y) : null}
                  onRollback={blockLogOn && addon?.installed ? (spot) => setRollback({ world: worldOfRealm(mapRealm), spot }) : null}
                  build={buildSpot}
                  tool={deep.tool}
                  onPregen={askPregen && ((x, z) => askPregen(chunkArea(x, z)))}
                  onDelete={askDelete && ((x, z) => askDelete(chunkArea(x, z)))}
                  onMetric={server.panelHost ? null : setMapMetric}
                  onExport={(png) => void saveMapPng(png)}
                  showGrid={mapGrid}
                  onShowGrid={setMapGrid}
                  chunks={mapChunks && { ...mapChunks, on: mapChunksOn, toggle: () => setMapChunksOn((was) => !was) }}
                />
              </Suspense>
            )}
            {pregenHere && !view3d && <PregenChip serverId={server.id} pregen={pregenHere} onError={(cause) => onError(trBack(String(cause)))} />}
            {alpha && view3d?.inline && (
              <Suspense fallback={null}>
                <BlockView3D inline serverId={server.id} area={view3d.area} changes={view3d.changes} onClose={() => setView3d(null)} />
              </Suspense>
            )}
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
      {alpha && view3d && !view3d.inline && (
        <Suspense fallback={null}>
          <BlockView3D serverId={server.id} area={view3d.area} changes={view3d.changes} clip={view3d.clip} onClose={() => setView3d(null)} />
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
    </>
  );
}
