import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { endView } from "../../lib/map/endView";
import type { BlockBox, BlockEdit, BlockProp, BlockSkins, DriveServer, PastPoint, PlayerSpot, WatchChunk, WatchState, WatchView } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { readLookSpeed } from "../../lib/map/lookSpeed";
import { useJoinGlass } from "../../lib/team/joinGlass";
import { copyText } from "../../lib/ui/copy";
import { Icon } from "../ui/Icon";
import { ContextMenu } from "../ui/ContextMenu";
import { playerItems, spotItems, type Sendable } from "./playerItems";
import type { ContextItem } from "../ui/ContextMenu";
import { PlayerHead } from "./MapPins";
import { RecentBlocks } from "./recentBlocks";
import { jumpToPlayer } from "../../lib/players/playerJump";
import { FALL_MS, redden, tiltAt } from "./deathFall";
import { dispose, makePerson, reducedMotion, shaded } from "./BlockView3D";
import { BED_EYE, FLAT_EYE, ease, isFlat, lieDown } from "./lying";
import { Playback, Track, bodyTurn, turn, type Mark } from "./motion";
import { FASTEST, STRIDE, posePlayer, type Dress, type Limbs } from "./playerModel";
import { putCell, taller } from "./deepSlices";
import { DeepView } from "./deepView";
import { FarView } from "./farView";
import { PieceBook, askAgain, askPieces, drawsNative, type Piece } from "./tileNative";
import { Sight, gapOf, sameMark, shadowGap, waitFor } from "./sight";
import { CHUNK, DROP, LOAD, SLAB, Slabs, batches, disc } from "./slabs";
import { chunksOf, closestGaps, gapsInside, missedBlocks, spreadGaps, tilesOf } from "./gaps";
import { looksWanted } from "./tileBuild";
import { Bank, EDGE, MESH_WORKERS, Mesher, disposeTile, ghostOf, groupOf, inputOf } from "./tileMesh";
import { HeightPanel } from "./HeightPanel";
import { arrangeLabels, onScreen } from "./nameLabel";
import { rayHit, surfaceAt, zoomStep } from "./standing";
import { LiveThings } from "./liveThings";
import { ArmorBook } from "./armorBook";
import { MobBook } from "./mobBook";
import { PinBody, deathName, pinClass } from "./MapPins";
import { layoutPins, type PlacedPin } from "./pinLayout";
import type { MapPin } from "./pins";
import { ChangeLines } from "./changeLines";
import { SavedThings } from "./savedThings";
import { SkyDome, skyLookAt, sunAngleOf } from "./skyLook";
import { NETHER_FLOOR, PORTALS, nearestPortal, portalWay, type Way } from "./portals";
import { USUAL, anglesOf, facing, flies, glideTo, layerFor, pace, roofFor, tilt, wish } from "./flight";
import { SEND_MS, SETTLE_MS, TWICE_MS, deedOf, drives, newDriver, keepDrive, nextInput, nextSlot, poses, takeDrive, type Driver } from "./drive";
import { DriveKeys, keysShown, showKeys } from "./DriveKeys";
import { EyesHud, type SlotPress } from "./EyesHud";
import { ChunkGrid } from "./chunkGrid";
import { LayerLines } from "./layerLines";
import { awayFrom, drawLabels, geoOf, hitAt, num, type LabelItem, type LayerView, type ShapeHit } from "./extLayers";
import { chunksTip } from "./chunkStats";
import { BarPart, DockPart, useMapHub } from "./mapHub";
import { MapPanel, ViewRow } from "./MapPanel";
import { MapPacksPanel } from "./MapPacksPanel";
import { PastPanel, pastDate } from "./PastPanel";
import { onWeb } from "../../lib/bridge";
import { XRAY, XRAY_KINDS, XrayView, savePicks, savedPicks, wantedOf, xrayArea, type XrayKind } from "./xray";
import { EyesSound } from "./eyesSound";
import { lookAtProposal, useBlockProposals } from "../../lib/map/blockProposals";
import { AIR, FIRST_BUILD, MOST_BLOCKS, PICKED, areaOf, blocksIn, castCells, editsIn, fullName, gives, passes, undressed, type Build, type BuildMode, type Cell, type Hit } from "./blockBuild";
import { askProps, propsNow, savePalette, savedPalette, type Palette } from "./BlockPalette";
import { nextTurn, onWall, piecesAt, plainBlock, turned as turnedTo } from "./placing";
import { AgentBuildPanel, BuildDock, BuildPanel, CopyPanel, ProposalPanel, raised, type Craft } from "./BuildPanel";
import { editsOf, placedArea, sizeOf, useBlockClip } from "./blockClip";
import { Ghost } from "./ghost";
import { useBlockEdits } from "./useBlockEdits";
import { mapReach } from "../../lib/settings/prefs";
import { Button, Checkbox, Switch } from "../primitives";
import "./BlockView3D.css";

const TILE = 128;
const SPAN = 5;
const AT_ONCE = MESH_WORKERS + 1;
const PIECES_AT_ONCE = 8;
const QUICK_AT_ONCE = 20;
const QUICK_MS = 45;
const WATCH_MS = 100;
const PLAY_LAG_MS = 120;
const FAR_WAIT_MS = 500;
const FAR_RETRY_MS = 5000;
const FAR_PLAY_LAG_MS = 250;
const SAVED_MS = 60_000;
const GAPS_MS = 1000;
const MOST_GAPS = 600;
const SWING_MS = 300;
const SNEAK_MS = 72;
const SNEAK_DROP = 0.125;
const EYE = 1.62;
const SNEAK_EYE = 0.35;
const MODS_MS = 3000;
const LOOKS_AT_ONCE = 1000;
const FOV = 45;
const EYES_FOV = 70;
const DRIVE_WAIT_MS = 4000;
const DRIVE_NOTE_MS = 7000;

function driveEnded(why: string) {
  if (why === "escaped") return tr("The player sneaked twice and broke free.");
  if (why === "resting") return tr("The player just broke free. Try again in a minute.");
  if (why === "time") return tr("Control ended after 5 minutes.");
  if (why === "busy") return tr("Control ended: the player is dead, asleep, or a spectator.");
  if (why === "lost") return tr("Control ended because the connection was cut.");
  return tr("Control ended.");
}

const NO_VIEW_MS = 4000;
const MUTE_KEY = "monolab-eyes-mute";
const WHEEL_ZOOM = 0.0022;
const PAN_REACH = 24;
const FLY_AHEAD = 24;
const FLY_FOV = 70;
const LOOK_TURN = 0.13;
const lookTurn = () => (LOOK_TURN * readLookSpeed()) / 100;
const JOLT = 300;
const DRAG_PX = 4;
const OPENING_TILT = 0.9;
const TAP_PX = 5;
const MOST_STROKE = 1000;
const MOST_HIGH = 2032;
const GROWN = 8;
const TAP_REACH = 18;
const BRIGHT_KEY = "monolab-map-bright";
const DEEP_SPAN = 512;
const LEAVE_SPAN = DEEP_SPAN * 1.7;
const MOST_SPAN = 120_000;
const DETAIL_HIGH = 1600;
const INSIDE_NEAR = 60;
const INSIDE_FAR = 90;
const REFILL = 512;
const HANDS_MS = 400;
const AWAY_WATCH_MS = 240;
const DIG_REACH = 7;
const DIG_UNDER = 10;
const DIG_FLOOR = 8;
const CHANGES = 64;
const LOWEST: Record<string, number> = { "minecraft:the_nether": 0, "minecraft:the_end": 0 };

type Tile = { group: THREE.Group | null; gone: boolean; box: BlockBox | null; cells: Uint16Array | Uint8Array | null; light: Uint8Array | null; made: number; told: (() => void)[]; drawing?: boolean; stale?: boolean; deep?: boolean };
const xrayLabel = (kind: XrayKind) => {
  const labels: Record<XrayKind, string> = {
    diamond: tr("Diamond ore"),
    debris: tr("Ancient debris"),
    emerald: tr("Emerald ore"),
    gold: tr("Gold ore"),
    iron: tr("Iron ore"),
    copper: tr("Copper ore"),
    lapis: tr("Lapis ore"),
    redstone: tr("Redstone ore"),
    coal: tr("Coal ore"),
    quartz: tr("Quartz ore"),
    chest: tr("Chests and barrels"),
    spawner: tr("Spawners and vaults"),
  };
  return labels[kind];
};

type Walker = { body: THREE.Object3D; track: Track; facing: number; dressed: boolean; stride: number; amount: number; last: THREE.Vector3; tick: number; swings: number; swingAt: number; sneak: boolean; crouch: number; eye: number; head: number; pitch: number; holding: boolean; fell: number | null; place: THREE.Vector3; lie: string | null; bed: number | null; flat: number; sit: number };
export type Watching = { name: string; eyes: boolean; drive?: boolean };

function distanceFor(span: number, aspect: number) {
  return span / (2 * Math.tan((FOV * Math.PI) / 360) * Math.max(aspect, 0.3));
}

const SIGHT = 64;
const GRID_MS = 500;
const DOOR_SEEN = 400;
const CAVE_TILT = 0.55;
const ROOFED = 8;
const LAND_ROOM = 6;
const NETHER = "minecraft:the_nether";

export function WorldView3D({ serverId, serverName, world, center, span, running, far: remote, tilted = false, first = null, people, placesFor, onFollow, spots, pins, showPins, onShowPins, onExit, build: mayBuild = null, landing = 0, realms, onCross, onMark, onPinMenu, onSend = null, onRollback = null, onPregen = null, onDelete = null, onAsk, onExport, showGrid, onShowGrid, chunks = null, layers, onShape, onExtensions, panels }: {
  layers: LayerView[];
  onShape: (hit: ShapeHit | null, x: number, y: number) => void;
  onExtensions: () => void;
  panels: ReactNode;
  serverId: string;
  serverName: string;
  world: string;
  center: { x: number; z: number };
  span: number;
  running: boolean;
  far: boolean;
  tilted?: boolean;
  first?: Watching | null;
  people: Sendable[];
  placesFor: (name: string) => ContextItem[];
  onFollow: (next: Watching, world: string, x: number, z: number) => Promise<boolean>;
  spots: PlayerSpot[];
  pins: MapPin[];
  showPins: boolean;
  onShowPins: (on: boolean) => void;
  onExit: (x: number, z: number, span: number) => void;
  build?: { why: string } | null;
  landing?: number;
  realms: string[];
  onCross: (way: Way) => void;
  onMark: (x: number, z: number, y?: number) => void;
  onPinMenu: (pin: MapPin, x: number, y: number) => void;
  onSend?: ((name: string, x: number, z: number, y?: number) => void) | null;
  onRollback?: ((spot: { x: number; y: number; z: number }) => void) | null;
  onPregen?: ((x: number, z: number) => void) | null;
  onDelete?: ((x: number, z: number) => void) | null;
  onAsk: ((text: string) => void) | null;
  onExport: (png: string) => void;
  showGrid: boolean;
  onShowGrid: (on: boolean) => void;
  chunks?: { on: boolean; toggle: () => void; loaded: number[]; forced: number[]; known: boolean } | null;
}) {
  const shot = useRef<() => string>(() => "");
  const lit = chunks?.on ? chunks.loaded : null;
  const pinned = chunks?.on ? chunks.forced : null;
  const gridShow = useMemo(() => ({ grid: showGrid, loaded: lit ?? [], forced: pinned ?? [] }), [showGrid, lit, pinned]);
  const gridRef = useRef(gridShow);
  const showLines = useRef<() => void>(() => {});
  useEffect(() => {
    gridRef.current = gridShow;
    showLines.current();
  }, [gridShow]);
  const layersRef = useRef(layers);
  const names2d = useRef<HTMLCanvasElement>(null);
  const pickShape = useRef(onShape);
  useEffect(() => {
    pickShape.current = onShape;
  }, [onShape]);
  const crossing = useRef<(block: string, x: number, z: number) => Way | null>(() => null);
  const cross = useRef(onCross);
  useEffect(() => {
    cross.current = onCross;
    crossing.current = (block, x, z) => {
      const way = portalWay(block, world, x, z);
      return way && realms.includes(way.realm) ? way : null;
    };
  }, [onCross, realms, world]);
  const landingRef = useRef(landing);
  const runningRef = useRef(running);
  useEffect(() => {
    runningRef.current = running;
  }, [running]);
  const spotsRef = useRef(spots);
  const putSpots = useRef<(next: PlayerSpot[]) => void>(() => {});
  useEffect(() => {
    spotsRef.current = spots;
    putSpots.current(spots);
  }, [spots]);
  const [live, setLive] = useState(false);
  const [saved, setSaved] = useState(false);
  const [entities, setEntities] = useState(true);
  const entitiesRef = useRef(true);
  const showEntities = useRef<() => void>(() => {});
  const toggleEntities = () => {
    entitiesRef.current = !entitiesRef.current;
    setEntities(entitiesRef.current);
    showEntities.current();
  };
  const hub = useMapHub();
  const building3d = !!hub?.tabs.includes("build");
  const openTab = hub?.open;
  const tell = hub?.tell;
  const [painting, setPainting] = useState(false);
  const repaint = useRef<() => void>(() => {});
  const packsChanged = useCallback(() => repaint.current(), []);
  const joinGlass = useJoinGlass();
  const joined = useRef(joinGlass);
  useEffect(() => {
    if (joined.current === joinGlass) return;
    joined.current = joinGlass;
    repaint.current();
  }, [joinGlass]);
  const [past, setPast] = useState<PastPoint | null>(null);
  const [travelling, setTravelling] = useState(false);
  const travel = useRef<(file: string) => void>(() => {});
  const pickPast = useCallback((point: PastPoint | null) => {
    setPast(point);
    travel.current(point?.file ?? "");
  }, []);
  const [full, setFull] = useState(() => {
    try {
      return localStorage.getItem(BRIGHT_KEY) === "1";
    } catch {
      return false;
    }
  });
  const fullRef = useRef(full);
  const lightUp = useRef<() => void>(() => {});
  const toggleFull = () => {
    fullRef.current = !full;
    setFull(!full);
    lightUp.current();
    try {
      localStorage.setItem(BRIGHT_KEY, full ? "0" : "1");
    } catch {
    }
  };
  const [menu, setMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  const [spotMenu, setSpotMenu] = useState<{ x: number; y: number; spot: { x: number; y: number | null; z: number } } | null>(null);
  const firstRef = useRef(first);
  const followOn = useRef(onFollow);
  useEffect(() => {
    followOn.current = onFollow;
  }, [onFollow]);
  const whereIs = useRef<(name: string) => string>(() => "");
  const edits = useBlockEdits(serverId, world);
  const clip = useBlockClip();
  const clipRef = useRef(clip);
  useEffect(() => {
    clipRef.current = clip;
  }, [clip]);
  const [craft, setCraft] = useState<Craft>("blocks");
  const [build, setBuild] = useState<Build | null>(null);
  const [palette, setPalette] = useState(savedPalette);
  const paletteRef = useRef(palette);
  const putPalette = (next: Palette) => {
    paletteRef.current = next;
    setPalette(next);
    savePalette(next.blocks);
  };
  const blocksMode = useRef<BuildMode>("area");
  const lastBuild = useRef<Build>({ ...FIRST_BUILD, block: palette.blocks[0] });
  const buildRef = useRef<Build | null>(null);
  const putBuild = (next: Build | null) => {
    if (next) {
      lastBuild.current = next;
      if (next.mode === "place" || next.mode === "break" || next.mode === "area") blocksMode.current = next.mode;
      const { blocks, at } = paletteRef.current;
      if (next.block && next.block !== blocks[at]) putPalette({ blocks: blocks.map((one, slot) => (slot === at ? next.block : one)), at });
    }
    buildRef.current = next;
    setBuild(next);
  };
  const pickSlot = (at: number) => {
    const { blocks } = paletteRef.current;
    if (!buildRef.current || !blocks[at]) return;
    putPalette({ blocks, at });
    putBuild({ ...buildRef.current, block: blocks[at], mode: buildRef.current.mode === "break" ? "place" : buildRef.current.mode });
  };
  const pickBlock = (state: string) => {
    const now = buildRef.current;
    const block = plainBlock(state);
    if (!now || !block) return;
    const at = paletteRef.current.blocks.findIndex((one) => plainBlock(one) === block);
    if (at >= 0) pickSlot(at);
    else putBuild({ ...now, block, mode: now.mode === "break" ? "place" : now.mode });
  };
  const applyArea = () => {
    const now = buildRef.current;
    if (!now || edits.work) return;
    const all = editsIn(now);
    if (!all.length || blocksIn(all) > MOST_BLOCKS) return;
    putBuild({ ...now, from: null, to: null });
    sendEdits.current(all);
  };
  const buildKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const takeBlock = useRef(pickBlock);
  const changeBuild = useRef(putBuild);
  const sendEdits = useRef<(next: BlockEdit[]) => void>(() => {});
  useEffect(() => {
    changeBuild.current = putBuild;
    takeBlock.current = pickBlock;
    buildKey.current = (event) => {
      const now = buildRef.current;
      if (!now || (now.mode !== "place" && now.mode !== "break" && now.mode !== "area")) return false;
      if (event.ctrlKey || event.metaKey) {
        if (event.code !== "KeyZ" && event.code !== "KeyY") return false;
        if (!event.repeat) void (event.code === "KeyY" || event.shiftKey ? edits.redo() : edits.undo());
        return true;
      }
      if (event.altKey) return false;
      const slot = /^Digit([1-9])$/.exec(event.code);
      if (slot) {
        pickSlot(Number(slot[1]) - 1);
        return true;
      }
      if (event.code === "KeyR") {
        void askProps(serverId, now.block).then((props) => {
          const then = buildRef.current;
          if (then?.block === now.block) putBuild({ ...then, block: nextTurn(then.block, props) });
        });
        return true;
      }
      if (now.mode !== "area" || !now.from) return false;
      if (event.code === "Escape") putBuild({ ...now, from: null, to: null });
      else if (event.code === "PageUp" || event.code === "PageDown") putBuild(raised(now, event.code === "PageUp" ? 1 : -1));
      else if (event.code === "Enter" || event.code === "NumpadEnter") applyArea();
      else return false;
      return true;
    };
    sendEdits.current = (next) => {
      if (mayBuild && !mayBuild.why) void edits.place(next);
    };
  });
  const proposals = useBlockProposals();
  const proposal = proposals.find((one) => one.server === serverId && one.world === world);
  const [hiddenProposal, setHiddenProposal] = useState("");
  const shownProposal = proposal && proposal.id !== hiddenProposal ? proposal : undefined;
  const shownProposalId = shownProposal?.id ?? "";
  useEffect(() => {
    if (!shownProposalId) return;
    lookAtProposal(shownProposalId);
    openTab?.("build");
    return () => lookAtProposal("");
  }, [shownProposalId, openTab]);
  const pasting = build?.mode === "paste";
  const pasteAt = pasting ? build.from : null;
  const pasteTurn = build?.turn ?? 0;
  const pasteClear = !!build?.clear;
  const pasted = useMemo(() => (clip && pasteAt ? editsOf(clip, pasteAt, pasteTurn, pasteClear) : []), [clip, pasteAt, pasteTurn, pasteClear]);
  const planned = useMemo((): { edits: BlockEdit[]; frames?: BlockEdit[] } => {
    if (clip && pasteAt) return { edits: pasted.filter((one) => one.block !== AIR), frames: [{ area: placedArea(clip, pasteAt, pasteTurn), block: PICKED, only: PICKED }] };
    const picked = build?.mode === "pick" && build.from && build.to ? { area: areaOf(build.from, build.to), block: PICKED, only: PICKED } : null;
    const area = picked ? [picked] : build ? editsIn(build) : [];
    const others = [...(shownProposal?.edits ?? []), ...edits.waiting];
    const round = build && area.length > 1 && build.from && build.to && build.shape !== "line" ? [{ ...area[0], area: areaOf(build.from, build.to) }] : area;
    return { edits: [...others, ...area], frames: [...others, ...round] };
  }, [build, clip, pasteAt, pasteTurn, pasted, shownProposal, edits.waiting]);
  const plannedRef = useRef(planned);
  const showPlan = useRef<() => void>(() => {});
  useEffect(() => {
    plannedRef.current = planned;
    showPlan.current();
  }, [planned, build?.mode, build?.from]);
  const [xray, setXray] = useState(false);
  const [picks, setPicks] = useState(savedPicks);
  const xrayRef = useRef<XrayKind[]>([]);
  const showXray = useRef<() => void>(() => {});
  const seeThrough = (on: boolean, next: XrayKind[]) => {
    setXray(on);
    setPicks(next);
    savePicks(next);
    xrayRef.current = on ? next : [];
    showXray.current();
  };
  const host = useRef<HTMLDivElement>(null);
  const exit = useRef(onExit);
  useEffect(() => {
    exit.current = onExit;
  }, [onExit]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revived, setRevived] = useState(0);
  const [modsWait, setModsWait] = useState(false);
  const [where, setWhere] = useState<{ x: number; y: number | null; z: number }>({ x: Math.round(center.x), y: null, z: Math.round(center.z) });
  const [flying, setFlying] = useState(false);
  const [quick, setQuick] = useState(USUAL);
  const quickRef = useRef(USUAL);
  const flight = useRef<(on: boolean) => void>(() => {});
  const [range, setRange] = useState({ low: LOWEST[world] ?? -64, high: LOWEST[world] ?? -64 });
  const [cut, setCut] = useState<number | null>(null);
  const [digging, setDigging] = useState(false);
  const slice = useRef<(next: number | null) => void>(() => {});
  const back = useRef<() => void>(() => {});
  const zoom = useRef<(by: number) => void>(() => {});
  const cutTo = (next: number | null) => {
    setCut(next);
    slice.current(next);
  };
  const [names, setNames] = useState<string[]>([]);
  const shownPins = useMemo(() => {
    if (!showPins) return [];
    const known = new Set(pins.filter((one) => one.kind === "player").map((one) => one.label));
    if (past) return pins.filter((one) => one.kind !== "player");
    const here = names.filter((name) => !known.has(name)).map((name): MapPin => ({ key: `p-${name}`, x: 0, z: 0, label: name, kind: "player", online: true }));
    return [...pins.map((one) => (one.kind === "player" && !one.online && names.includes(one.label) ? { ...one, online: true } : one)), ...here];
  }, [pins, names, showPins, past]);
  const pinsRef = useRef(shownPins);
  const showNames = useRef(showPins);
  useEffect(() => {
    showNames.current = showPins;
  }, [showPins]);
  const pinEls = useRef(new Map<string, HTMLElement>());
  const putPins = useRef<() => void>(() => {});
  useEffect(() => {
    pinsRef.current = shownPins;
    putPins.current();
  }, [shownPins]);
  useEffect(() => {
    layersRef.current = layers;
    showLines.current();
    putPins.current();
  }, [layers]);
  const pinRef = (key: string) => (element: HTMLElement | null) => {
    if (element) pinEls.current.set(key, element);
    else pinEls.current.delete(key);
  };
  const [watching, setWatching] = useState<Watching | null>(null);
  const watchingRef = useRef<Watching | null>(null);
  const look = useRef<(next: Watching | null) => void>(() => {});
  const [view, setView] = useState<WatchView | null>(null);
  const [artVersion, setArtVersion] = useState("");
  const [silent, setSilent] = useState(false);
  const [muted, setMuted] = useState(() => {
    try {
      return localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const mutedRef = useRef(muted);
  const mute = useRef<(on: boolean) => void>(() => {});
  const toggleMute = () => {
    mutedRef.current = !muted;
    setMuted(!muted);
    mute.current(!muted);
    try {
      localStorage.setItem(MUTE_KEY, muted ? "0" : "1");
    } catch {
    }
  };
  const eyesOn = watching?.eyes ? watching.name : "";
  const layered = !flying && !eyesOn && range.high > range.low + 1;
  const [mayDrive, setMayDrive] = useState<DriveServer | null>(null);
  const [askDrive, setAskDrive] = useState(false);
  const [driving, setDriving] = useState(false);
  const [driveNote, setDriveNote] = useState("");
  const drive = useRef<(on: boolean) => void>(() => {});
  const shutScreen = useRef<() => void>(() => {});
  const pressSlot = useRef<SlotPress>(() => {});
  const [caught, setCaught] = useState(false);
  const [keys, setKeys] = useState(keysShown);
  const driveNext = useRef("");
  const viewRef = useRef<WatchView | null>(null);
  viewRef.current = view;
  useEffect(() => {
    if (!eyesOn || onWeb) return;
    let gone = false;
    commands.driveServers().then(
      (all) => !gone && setMayDrive(all.find((one) => one.id === serverId) ?? null),
      () => !gone && setMayDrive(null),
    );
    return () => {
      gone = true;
    };
  }, [eyesOn, serverId]);
  useEffect(() => {
    if (!driveNote) return;
    const timer = window.setTimeout(() => setDriveNote(""), DRIVE_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [driveNote]);
  const building = building3d && !!mayBuild && (!mayBuild.why || craft === "copy") && !eyesOn && !past && !loading;
  useEffect(() => {
    if (!building) changeBuild.current(null);
    else {
      const mode = craft === "blocks" ? blocksMode.current : craft === "copy" && clipRef.current ? "paste" : "pick";
      changeBuild.current({ ...lastBuild.current, mode, from: null, to: null, turn: 0 });
    }
  }, [building, craft]);
  const viewed = view !== null;
  useEffect(() => {
    setSilent(false);
    if (!eyesOn || viewed) return;
    const timer = window.setTimeout(() => setSilent(true), NO_VIEW_MS);
    return () => window.clearTimeout(timer);
  }, [eyesOn, viewed]);
  const wantDrive = () => {
    if (driving || mayDrive?.on) drive.current(!driving);
    else if (mayDrive?.needs) setDriveNote(tr("Player control needs a newer Monolab add-on. Update it and restart the server."));
    else setAskDrive((was) => !was);
  };
  const driveNow = useRef(wantDrive);
  driveNow.current = wantDrive;
  useEffect(() => {
    if (!viewed || !mayDrive || !eyesOn || driveNext.current !== eyesOn) return;
    driveNext.current = "";
    driveNow.current();
  }, [viewed, mayDrive, eyesOn]);
  const allowDrive = () => {
    setAskDrive(false);
    commands.setDriveAllowed(serverId, true).then(
      () => {
        setMayDrive((was) => was && { ...was, on: true });
        drive.current(true);
      },
      (cause) => setDriveNote(trBack(String(cause))),
    );
  };
  const choose = (next: Watching | null) => {
    drive.current(false);
    setAskDrive(false);
    if (next?.drive) driveNext.current = next.name;
    else if (next?.name !== driveNext.current) driveNext.current = "";
    if (next?.eyes) changeBuild.current(null);
    if (next) flight.current(false);
    if (next?.name !== watchingRef.current?.name || !next?.eyes) setView(null);
    watchingRef.current = next;
    setWatching(next);
    look.current(next);
  };

  useEffect(() => {
    tell?.({
      sight: () => ({ minX: where.x - SIGHT, minZ: where.z - SIGHT, maxX: where.x + SIGHT - 1, maxZ: where.z + SIGHT - 1 }),
      leave: () => back.current(),
      watch: choose,
      shot: loading ? null : () => onExport(shot.current()),
    });
  });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const origin = { x: Math.round(center.x), z: Math.round(center.z) };
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    const revive = () => setRevived((was) => was + 1);
    renderer.domElement.addEventListener("webglcontextrestored", revive);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.debug.checkShaderErrors = import.meta.env.DEV;
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const sky = new THREE.HemisphereLight(0xdfe8ff, 0xa89f90, 1.5);
    scene.add(sky);
    const reach = (TILE * SPAN * Math.SQRT2) / 2 + 16;
    const sunWay = new THREE.Vector3(-0.7, 1, 0.25).normalize();
    const sun = new THREE.DirectionalLight(0xfff6e8, 2.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
    sun.shadow.radius = 2;
    scene.add(sun, sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(0.6, 0.4, -0.7);
    scene.add(fill);

    const width = element.clientWidth || 1;
    const height = element.clientHeight || 1;
    const camera = new THREE.PerspectiveCamera(FOV, width / height, 0.5, 8000);
    let leaveSpan = LEAVE_SPAN;
    let leaveAt = distanceFor(LEAVE_SPAN, width / height);
    const ground = { y: 64, known: false };
    const high = distanceFor(span, width / height);
    camera.position.set(0, ground.y + high * (tilted ? Math.cos(OPENING_TILT) : 1), tilted ? high * Math.sin(OPENING_TILT) : 0.01);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, ground.y, 0);
    controls.enableDamping = !reducedMotion();
    controls.screenSpacePanning = false;
    controls.enableZoom = false;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.maxDistance = leaveAt * 1.05;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.ROTATE };
    controls.update();

    const skins: BlockSkins = { version: "", waiting: false, looks: {}, files: {} };
    let modsTimer = 0;
    const waitMods = () => {
      if (modsTimer || closed) return;
      setModsWait(true);
      modsTimer = window.setInterval(() => {
        void commands
          .blockSkins(serverId, [])
          .then((found) => (found.waiting || closed || !modsTimer ? undefined : dressAgain()))
          .catch(() => {});
      }, MODS_MS);
    };
    const dressAgain = async () => {
      window.clearInterval(modsTimer);
      modsTimer = 0;
      setModsWait(false);
      if (native) {
        askedLooks.clear();
        const names = [...new Set([...tiles.values()].flatMap((tile) => (tile.box ? looksWanted(tile.box.names) : [])))];
        for (let at = 0; at < names.length; at += LOOKS_AT_ONCE) {
          const found = await commands.blockSkins(serverId, names.slice(at, at + LOOKS_AT_ONCE)).catch(() => null);
          if (closed) return;
          if (found) merge(found);
        }
        pieces.forget();
        refillAll([...tiles.keys()]);
      }
      for (const tile of native ? [] : [...tiles.values()]) {
        if (closed) return;
        if (tile.gone || !tile.box) continue;
        const found = await commands.blockSkins(serverId, looksWanted(tile.box.names)).catch(() => null);
        if (!found || closed) continue;
        merge(found);
        redraw(tile);
      }
      await deep.dress();
    };
    let paints = 0;
    repaint.current = () => {
      const turn = ++paints;
      setPainting(true);
      void (async () => {
        const names = new Set<string>();
        for (const tile of tiles.values()) for (const name of tile.box ? looksWanted(tile.box.names) : []) names.add(name);
        const all = [...names];
        const looks: BlockSkins["looks"] = {};
        const files: BlockSkins["files"] = {};
        for (let at = 0; at < all.length; at += LOOKS_AT_ONCE) {
          const found = await commands.blockSkins(serverId, all.slice(at, at + LOOKS_AT_ONCE)).catch(() => null);
          if (closed || turn !== paints) return;
          if (!found) continue;
          Object.assign(looks, found.looks);
          Object.assign(files, found.files);
          if (found.waiting) waitMods();
        }
        askedLooks.clear();
        skins.looks = looks;
        skins.files = files;
        bank.reload();
        pieces.forget();
        if (native) refillAll([...tiles.keys()]);
        else for (const tile of tiles.values()) if (!tile.gone) redraw(tile);
        book.forget();
        armor.forget();
        extras.undress();
        extras.dressArmor();
        kept.forget();
        showSaved();
        far.again();
        await deep.dress();
        if (closed || turn !== paints) return;
        setPainting(false);
        draw();
      })();
    };
    const merge = (found: BlockSkins) => {
      if (found.waiting) waitMods();
      skins.version = found.version;
      setArtVersion(found.version);
      Object.assign(skins.looks, found.looks);
      Object.assign(skins.files, found.files);
      extras.askEarly();
    };
    const bank = new Bank(() => skins.files, () => draw());
    const mesher = new Mesher();
    let pastFile = "";
    const fading = new Map<string, THREE.Group>();
    const fade = (key: string) => {
      const old = fading.get(key);
      if (!old) return;
      fading.delete(key);
      scene.remove(old);
      disposeTile(old);
    };
    const native = drawsNative();
    const unit = native ? CHUNK : TILE;
    const pieces = new PieceBook(bank);
    let slabs = new Slabs(bank, origin);
    let oldSlabs: Slabs | null = null;
    scene.add(slabs.group);
    const areaOf = (tx: number, tz: number, whole: boolean, size: number) => ({ world, x0: tx * size - EDGE, y0: -64, z0: tz * size - EDGE, x1: tx * size + size - 1 + EDGE, y1: 319, z1: tz * size + size - 1 + EDGE, deep: whole, packed: true, past: pastFile });
    const readBox = (tx: number, tz: number, whole: boolean, size = unit) => commands.blockBox(serverId, areaOf(tx, tz, whole, size), []);
    const askedLooks = new Set<string>();
    const learn = async (names: string[]) => {
      const wanted = looksWanted(names).filter((name) => !skins.looks[name] && !askedLooks.has(name));
      if (!wanted.length) return;
      const found = await commands.blockSkins(serverId, wanted).catch(() => null);
      if (!found || closed) return;
      if (!found.waiting) for (const name of wanted) askedLooks.add(name);
      merge(found);
    };
    const readTile = async (tx: number, tz: number, gone: () => boolean, first: boolean) => {
      const box = await readBox(tx, tz, false);
      if (gone()) return null;
      await learn(box.names);
      if (gone()) return null;
      const done = await mesher.run(inputOf(box, skins, bank, joined.current), { text: box.cells, lightText: box.light }, first);
      if (gone()) return null;
      box.cells = "";
      box.light = "";
      return { box, cells: done.cells, light: done.light, ground: done.ground, group: groupOf(done.built, bank) };
    };
    const readPieces = async (chunks: [number, number][], gone: () => boolean, whole = false) => {
      const buffer = await askPieces(serverId, { world, past: pastFile, joined: joined.current, whole, chunks }, pieces);
      if (!buffer || gone()) return null;
      const { pieces: found, leaf, waiting } = pieces.open(buffer);
      if (waiting) waitMods();
      await learn([...new Set(found.flatMap((one) => one?.box?.names ?? []))]);
      if (gone()) return null;
      for (const one of found) if (one) pieces.settle(one, leaf);
      return found;
    };
    const redrawn = async (tile: Tile): Promise<THREE.Group | Piece | null> => {
      if (!tile.box || !tile.cells) return null;
      if (native) {
        const buffer = await askAgain(serverId, [(tile.box.x + EDGE) / CHUNK, (tile.box.z + EDGE) / CHUNK], tile.box, tile.cells, tile.light, joined.current, pieces).catch(() => null);
        if (!buffer || closed) return null;
        const { pieces: found, leaf } = pieces.open(buffer);
        if (found[0]) pieces.settle(found[0], leaf);
        return found[0] ?? null;
      }
      const done = await mesher.run(inputOf(tile.box, skins, bank, joined.current), { cells: Uint16Array.from(tile.cells), light: tile.light?.slice() ?? null }, true);
      return groupOf(done.built, bank);
    };
    let sunk = 0;
    let picked: number | null = null;
    let flyer: { yaw: number; pitch: number; speed: { x: number; y: number; z: number }; tick: number; layer: number | null } | null = null;
    const pressed = new Set<string>();
    const sink = () => {
      const drop = deep.shown === null ? 0 : Math.min(0, deep.shown - ground.y);
      if (drop === sunk || watchingRef.current || flyer) return;
      controls.target.y += drop - sunk;
      camera.position.y += drop - sunk;
      sunk = drop;
    };
    const inSlab = (key: string) => {
      const [tx, tz] = key.split(",").map(Number);
      return chunksOf(tx, tz, SLAB).flatMap(([x, z]) => tiles.get(`${x},${z}`)?.box ?? []);
    };
    const highOf = (key: string) => Math.max(-Infinity, ...inSlab(key).map((box) => box.y + box.height));
    const lowOf = (key: string) => {
      const boxes = native ? inSlab(key) : [tiles.get(key)?.box].filter((one) => !!one);
      return boxes.length ? Math.min(...boxes.map((box) => box.y)) : null;
    };
    const covered = () => {
      sink();
      if (kept.update(latest, deep.shown)) draw();
      const keys: string[] = [];
      if (native) {
        slabs.hide((key) => deep.group.visible && (deep.has(key) || highOf(key) > (deep.shown ?? Infinity)));
        for (const key of slabs.shown) {
          const [x, z] = key.split(",").map(Number);
          const slab = Slabs.slabOf(x, z);
          if (slabs.visible(slab) || deep.has(slab)) keys.push(key);
        }
        if (oldSlabs) {
          oldSlabs.group.visible = !deep.group.visible;
          if (oldSlabs.group.visible) keys.push(...oldSlabs.shown);
        }
      }
      for (const [key, tile] of native ? [] : tiles) {
        const under = deep.has(key);
        const open = !deep.group.visible || (!under && !!tile.box && tile.box.y + tile.box.height <= (deep.shown ?? Infinity));
        if (tile.group) tile.group.visible = open;
        if (under || (open && tile.group)) keys.push(key);
      }
      for (const [key, group] of fading) {
        group.visible = !deep.group.visible;
        if (group.visible) keys.push(key);
      }
      far.covers(keys, controls.target.x + origin.x, controls.target.z + origin.z);
      setDigging(deep.waiting);
      renderer.shadowMap.needsUpdate = true;
      draw();
    };
    const deep = new DeepView({
      tile: TILE,
      origin,
      bank,
      read: (tx, tz) => readBox(tx, tz, true, TILE),
      dress: async (box) => {
        const found = await commands.blockSkins(serverId, looksWanted(box.names)).catch(() => null);
        if (found && !closed) merge(found);
        return inputOf(box, skins, bank, joined.current);
      },
      changed: () => covered(),
      ground: (key) => lowOf(key),
    });
    scene.add(deep.group);
    const far = new FarView((rx, rz, step) => commands.surfaceTile(serverId, world, rx, rz, step, pastFile), origin, unit, bank.air, () => draw());
    scene.add(far.group);
    const survey = () => {
      const file = pastFile;
      void commands
      .surfaceRegions(serverId, world, file)
      .then((spots) => {
        if (closed || file !== pastFile || !spots.length) return;
        far.know(spots);
        leaveSpan = Math.min(MOST_SPAN, Math.max(LEAVE_SPAN, far.span * 1.25));
        leaveAt = distanceFor(leaveSpan, camera.aspect);
        controls.maxDistance = leaveAt * 1.05;
        far.again();
        spread();
        draw();
      })
      .catch(() => {});
    };
    survey();
    const spread = () => {
      const away = camera.position.distanceTo(controls.target);
      far.move(controls.target.x + origin.x, controls.target.z + origin.z, Math.max(mapReach.read(), away * 3), away);
    };
    const seeFar = () => {
      if (watchingRef.current?.eyes || flyer) return;
      const away = camera.position.distanceTo(controls.target);
      const near = THREE.MathUtils.clamp(away / 400, 0.5, 40);
      const reach = Math.max(8000, away * 5);
      if (Math.abs(camera.near - near) > near * 0.1 || Math.abs(camera.far - reach) > reach * 0.1) {
        camera.near = near;
        camera.far = reach;
        camera.updateProjectionMatrix();
      }
      if (far.span) bank.haze(Math.max(900, away * 2), Math.max(2000, away * 4.5));
    };
    const people = new THREE.Group();
    scene.add(people);
    const walkers = new Map<string, Walker>();
    const dresses = new Map<string, Dress | null>();
    const flashes = new ChangeLines(origin);
    scene.add(flashes.group);
    const playback = new Playback(remote ? FAR_PLAY_LAG_MS : PLAY_LAG_MS);
    const book = new MobBook(serverId, (kinds) => {
      extras.dressAll(kinds);
      kept.forget();
      showSaved();
      draw();
    });
    const armor = new ArmorBook(serverId, () => {
      extras.dressArmor();
      draw();
    });
    const extras = new LiveThings(origin, serverId, () => skins.version, () => draw(), reducedMotion, book, playback, armor);
    scene.add(extras.group);
    const kept = new SavedThings(world, origin, book, (name) => {
      dress(name);
      return dresses.get(name) ?? null;
    });
    scene.add(kept.group);
    const ores = new XrayView(origin);
    scene.add(ores.group);
    let oreArea = "";
    let oreAt = 0;
    let oreTurn = 0;
    let oreBusy = false;
    let latest: WatchState | null = null;
    const sight = new Sight();
    const newSpot = new THREE.Vector3();
    const sees = (at: THREE.Vector3) => sight.sees(at);
    let watchEyes: (state: WatchState | null) => void = () => {};
    let driver: Driver | null = null;
    let savedAt = 0;
    let savedArea = "";
    let savedTurn = 0;
    const dome = new SkyDome();
    scene.add(dome.mesh);
    const showSky = (ticks: number, rain: boolean) => {
      const look = skyLookAt(ticks, rain, world);
      dome.show(look);
      bank.show(look);
    };
    showSky(6000, false);
    const tiles = new Map<string, Tile>();
    let busy = 0;
    let closed = false;
    let left = false;
    let frame = 0;
    let shadowAt = 0;
    let lastPlace = "";
    let lastWide = "";

    const keep = () => {
      const x = controls.target.x + origin.x;
      const z = controls.target.z + origin.z;
      const tx = Math.floor(x / TILE) - (SPAN >> 1);
      const tz = Math.floor(z / TILE) - (SPAN >> 1);
      return { x, z, tx, tz };
    };
    const snapped = new THREE.Vector3(Infinity, 0, 0);
    let sunAngle = Infinity;
    let storm = false;
    let lastTicks = 6000;
    const DAY = { sky: new THREE.Color(0xdfe8ff), ground: new THREE.Color(0xa89f90), sun: new THREE.Color(0xfff6e8) };
    const NIGHT = { sky: new THREE.Color(0x6c7cb0), ground: new THREE.Color(0x4a4a58), sun: new THREE.Color(0xb4c4ff) };
    const setTime = (ticks: number) => {
      lastTicks = ticks;
      const angle = sunAngleOf(ticks);
      if (Math.abs(angle - sunAngle) < 0.01) return false;
      bank.air.full.value = fullRef.current ? 1 : 0;
      sunAngle = angle;
      showSky(ticks, storm);
      const up = Math.cos(angle);
      const day = fullRef.current ? 1 : THREE.MathUtils.clamp(up * 4 + 0.5, 0, 1);
      const side = up >= 0 ? -Math.sin(angle) : Math.sin(angle);
      sunWay.set(side, Math.max(Math.abs(up), 0.2), 0.25).normalize();
      sky.color.copy(NIGHT.sky).lerp(DAY.sky, day);
      sky.groundColor.copy(NIGHT.ground).lerp(DAY.ground, day);
      const dim = storm && !fullRef.current ? 0.6 : 1;
      sky.intensity = (1 + day * 0.5) * dim;
      sun.color.copy(NIGHT.sun).lerp(DAY.sun, day);
      sun.intensity = (0.8 + day * 1.6) * dim * dim;
      fill.intensity = (0.1 + day * 0.25) * dim;
      snapped.x = Infinity;
      return true;
    };
    whereIs.current = (name) => {
      const spot = walkers.get(name)?.track.last;
      return spot ? [spot.x, spot.y, spot.z].map(Math.floor).join(" ") : "";
    };
    lightUp.current = () => {
      sunAngle = Infinity;
      setTime(lastTicks);
      draw();
    };
    if (fullRef.current) setTime(lastTicks);
    const follow = () => {
      seeFar();
      kept.near(camera.position.distanceTo(controls.target));
      dome.mesh.position.copy(camera.position);
      const below = buried();
      dome.mesh.visible = !below;
      bank.cave(below);
      bank.focus(controls.target.x, controls.target.z);
      const x = Math.round(controls.target.x / 32) * 32;
      const z = Math.round(controls.target.z / 32) * 32;
      if (snapped.x === x && snapped.z === z && snapped.y === controls.target.y) return;
      snapped.set(x, controls.target.y, z);
      sun.target.position.copy(snapped);
      sun.position.copy(snapped).addScaledVector(sunWay, reach * 2);
      renderer.shadowMap.needsUpdate = true;
    };
    let buried = () => false;
    let held = false;
    let stand = () => {};
    let zoomLeft = 0;
    const pointed = new THREE.Vector2();
    const way = new THREE.Vector3();
    const groundAt = (x: number, z: number) => Math.min(topAt(x, z) ?? ground.y, deep.shown ?? Infinity);
    const aim = () => {
      if (watchingRef.current || flyer || !ground.known) return;
      const away = camera.position.distanceTo(controls.target);
      way.subVectors(controls.target, camera.position).normalize();
      const high = Math.max(8, camera.position.y - groundAt(camera.position.x, camera.position.z));
      const hit = rayHit(camera.position, way, groundAt, high * 4) ?? Math.min(away, high * 4);
      controls.target.copy(camera.position).addScaledVector(way, Math.max(4, hit));
      controls.panSpeed = Math.max(1, PAN_REACH / Math.max(4, hit));
    };
    const zoomBy = (amount: number) => {
      if (watchingRef.current) {
        const away = camera.position.clone().sub(controls.target);
        away.setLength(THREE.MathUtils.clamp(away.length() * Math.exp(-amount), 3, 400));
        camera.position.copy(controls.target).add(away);
        return;
      }
      camera.updateMatrixWorld();
      way.set(pointed.x, pointed.y, 0.5).unproject(camera).sub(camera.position).normalize();
      if (amount < 0 && way.y > -0.3) way.setY(-0.3).normalize();
      const away = camera.position.distanceTo(controls.target);
      const hit = rayHit(camera.position, way, groundAt, away * 4 + 64) ?? away;
      const step = zoomStep(amount, hit);
      camera.position.addScaledVector(way, step);
      controls.target.addScaledVector(way, step);
      aim();
    };
    let roof: number | null = null;
    const openRoof = (next: number | null) => {
      if (next === roof) return;
      if (roof === null && next !== null && !watchingRef.current?.eyes) {
        const arm = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
        arm.phi = Math.min(arm.phi, CAVE_TILT);
        camera.position.setFromSpherical(arm).add(controls.target);
        controls.update();
      }
      roof = next;
      deep.set(next ?? picked);
      covered();
    };
    let landed = !landingRef.current;
    const reachable = { x: controls.target.x + origin.x, z: controls.target.z + origin.z, by: landingRef.current };
    const portals = landed
      ? null
      : commands
          .findBlocks(serverId, { world, x0: reachable.x - reachable.by, z0: reachable.z - reachable.by, x1: reachable.x + reachable.by, z1: reachable.z + reachable.by, past: "" }, NETHER_FLOOR, PORTALS)
          .then((found) => nearestPortal(found.spots, reachable.x, reachable.z))
          .catch(() => null);
    const land = () => {
      if (landed) return;
      landed = true;
      void portals?.then((spot) => {
        if (closed || flyer || watchingRef.current) return;
        if (spot) {
          const shift = new THREE.Vector3(spot[0] + 0.5 - origin.x - controls.target.x, 0, spot[2] + 0.5 - origin.z - controls.target.z);
          controls.target.add(shift);
          camera.position.add(shift);
        }
        const top = spot ? topAt(controls.target.x, controls.target.z) : null;
        const floor = spot ? spot[1] : NETHER_FLOOR;
        if (world === NETHER || (spot && top !== null && top - floor > ROOFED)) {
          setCut(floor + LAND_ROOM);
          slice.current(floor + LAND_ROOM);
        }
        controls.update();
        moved();
      });
    };
    const climb = () => {
      const part = reducedMotion() ? 1 : 0.22;
      let moving = false;
      if (zoomLeft) {
        const now = Math.abs(zoomLeft) < 0.01 ? zoomLeft : zoomLeft * part;
        zoomLeft -= now;
        zoomBy(now);
        moving = true;
      }
      if (!ground.known || watchingRef.current || flyer || deep.shown !== null) return moving;
      const over = topAt(camera.position.x, camera.position.z);
      const short = over === null ? 0 : over + 2 - camera.position.y;
      if (short <= 0.01) return moving;
      const up = short < 0.1 ? short : short * part;
      camera.position.y += up;
      controls.target.y += up;
      return true;
    };
    const heights = new Map<string, number>();
    const pinSpot = new THREE.Vector3();
    const findPin = (pin: MapPin) => {
      const under = deep.shown;
      if (pin.kind === "death") return under !== null && (pin.y ?? 0) >= under ? null : pinSpot.set(pin.x - origin.x, (pin.y ?? 0) + 1, pin.z - origin.z);
      if (pin.kind === "player") {
        if (watchingRef.current?.eyes && watchingRef.current.name === pin.label) return null;
        const body = walkers.get(pin.label)?.body.position ?? kept.standing(pin.label);
        if (body) return pinSpot.set(body.x, body.y + 2.1, body.z);
        if (under !== null) return null;
      }
      const key = `${pin.x},${pin.z}`;
      const top = heights.get(key) ?? topAt(pin.x - origin.x, pin.z - origin.z);
      if (top !== null) heights.set(key, top);
      return pinSpot.set(pin.x - origin.x, Math.min(top ?? ground.y, under ?? Infinity), pin.z - origin.z);
    };
    const placePins = () => {
      const wide = renderer.domElement.clientWidth;
      const high = renderer.domElement.clientHeight;
      camera.updateMatrixWorld();
      const placed: PlacedPin[] = [];
      for (const pin of pinsRef.current) {
        const at = findPin(pin);
        const spot = at && onScreen(at, camera, wide, high);
        const element = pinEls.current.get(pin.key);
        if (spot && spot.x > -60 && spot.y > -60 && spot.x < wide + 60 && spot.y < high + 60) placed.push({ pin, x: spot.x, y: pin.kind === "player" ? spot.y - 13 : spot.y });
        else if (element) element.style.display = "none";
      }
      const { lifts, tags } = layoutPins(placed);
      for (const { pin, x, y } of placed) {
        const element = pinEls.current.get(pin.key);
        if (!element) continue;
        const lift = lifts.get(pin.key);
        element.style.display = "";
        element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
        element.style.setProperty("--lift", `${lift ?? 0}px`);
        element.classList.toggle("bare", lift === null);
      }
      arrangeLabels(scene, camera, wide, high, tags);
      nameLayers(wide, high);
    };
    const drawnLayers = new LayerLines();
    const landTop = (x: number, z: number) => {
      const top = topAt(Math.floor(x) - origin.x, Math.floor(z) - origin.z) ?? far.top(Math.floor(x), Math.floor(z));
      return top === null ? null : Math.min(top, deep.shown ?? Infinity);
    };
    const layerSpot = new THREE.Vector3();
    const seenAt = (x: number, y: number | null, z: number, wide: number, high: number) => {
      const top = y ?? landTop(x, z) ?? ground.y;
      return onScreen(layerSpot.set(x - origin.x, top + 0.35, z - origin.z), camera, wide, high);
    };
    let named = false;
    const nameLayers = (wide: number, high: number) => {
      const eyes = !!watchingRef.current?.eyes;
      drawnLayers.group.visible = !eyes;
      const canvas = names2d.current;
      const on = !eyes && layersRef.current.length > 0;
      if (!canvas || (!on && !named)) return;
      named = on;
      const ratio = window.devicePixelRatio || 1;
      const [w, h] = [Math.round(wide * ratio), Math.round(high * ratio)];
      if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
      const pen = canvas.getContext("2d");
      if (!pen) return;
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      pen.clearRect(0, 0, wide, high);
      if (!on) return;
      const items: LabelItem[] = [];
      for (const { layer } of layersRef.current) {
        for (const shape of layer.shapes) {
          if (shape.kind === "line") continue;
          const { middle } = geoOf(shape);
          const dot = shape.kind === "point";
          if (!dot && Math.hypot(middle.x - origin.x - controls.target.x, middle.z - origin.z - controls.target.z) > 1_200) continue;
          const spot = seenAt(middle.x, shape.high[0] ?? null, middle.z, wide, high);
          if (spot) items[dot ? "unshift" : "push"]({ ...spot, text: showNames.current ? shape.label : "", color: shape.color, dot });
        }
      }
      drawLabels(pen, items, wide, high);
    };
    const shapeUnder = (event: { clientX: number; clientY: number }, at: { x: number; y: number }, wide: number, high: number): ShapeHit | null => {
      let best: ShapeHit | null = null;
      let least = TAP_REACH;
      for (const view of layersRef.current) {
        for (const shape of view.layer.shapes) {
          if (shape.kind === "point") {
            const spot = seenAt(num(shape.at, 0), shape.high[0] ?? null, num(shape.at, 1), wide, high);
            const away = spot ? Math.hypot(spot.x - at.x, spot.y - at.y) - TAP_REACH : Infinity;
            if (away < 0 && away < least) [best, least] = [{ view, shape }, away];
          } else if (shape.kind === "line" && shape.high.length) {
            let last: { x: number; y: number } | null = null;
            for (let step = 0; step * 2 + 1 < shape.at.length; step += 1) {
              const spot = seenAt(num(shape.at, step * 2), shape.high[step] ?? null, num(shape.at, step * 2 + 1), wide, high);
              const away = spot && last ? awayFrom(at.x, at.y, last.x, last.y, spot.x, spot.y) : Infinity;
              if (away < 12 && away < least) [best, least] = [{ view, shape }, away];
              last = spot;
            }
          }
        }
      }
      if (best || !layersRef.current.length) return best;
      const land = landUnder(event);
      return land && hitAt(layersRef.current, land.x + 0.5, land.z + 0.5, 1.5);
    };
    const topAt = (x: number, z: number) => {
      const tile = tiles.get(`${Math.floor((x + origin.x) / unit)},${Math.floor((z + origin.z) / unit)}`);
      return tile?.box && tile.cells ? surfaceAt(tile.box, tile.cells, x + origin.x, z + origin.z) : null;
    };
    let handsAt = 0;
    let drewAt = 0;
    let own = false;
    let paving = false;
    let later = 0;
    const hands = () => (handsAt = performance.now());
    const gapNow = (now: number) =>
      gapOf({
        focused: document.hasFocus(),
        seated: !!watchingRef.current,
        handled: own || !!flyer || now - handsAt < HANDS_MS,
        near: paving ? 0 : sight.near,
        weather: extras.storm,
      });
    const draw = () => {
      const asked = performance.now();
      const wait = waitFor(gapNow(asked), asked - drewAt);
      if (wait > 0) {
        if (!later)
          later = window.setTimeout(() => {
            later = 0;
            draw();
          }, wait);
        return;
      }
      window.clearTimeout(later);
      later = 0;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        drewAt = performance.now();
        const busyNow = glide();
        const settling = layPieces();
        paving = settling;
        const drawnAt = performance.now();
        if (busyNow && drawnAt - shadowAt >= shadowGap(sight.near)) {
          shadowAt = drawnAt;
          renderer.shadowMap.needsUpdate = true;
        }
        const climbing = climb();
        const turning = watchingRef.current?.eyes || flyer ? false : controls.update();
        const flown = fly();
        own = (turning && !watchingRef.current) || climbing || flown;
        if (own || turning || busyNow || settling) draw();
        follow();
        placePins();
        renderer.render(scene, camera);
      });
    };
    let placed = 0;
    const borders = new ChunkGrid();
    scene.add(borders.group);
    scene.add(drawnLayers.group);
    showLines.current = () => {
      const at = flyer ? camera.position : controls.target;
      if (drawnLayers.update(layersRef.current, at.x + origin.x, at.z + origin.z, `${placed},${far.landed},${deep.shown}`, origin, landTop)) draw();
      if (borders.update(gridRef.current, at.x + origin.x, at.z + origin.z, `${placed},${far.landed},${deep.shown}`, origin, (x, z) => {
        const top = topAt(x - origin.x, z - origin.z) ?? far.top(x, z);
        return top === null ? null : Math.min(top, deep.shown ?? Infinity);
      })) draw();
    };
    const lining = window.setInterval(() => showLines.current(), GRID_MS);
    shot.current = () => {
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL("image/png");
      return url.slice(url.indexOf(",") + 1);
    };
    const place = (tile: Tile, group: THREE.Group | Piece) => {
      if (!tile.box) return;
      if (!(group instanceof THREE.Group)) {
        slabs.put((tile.box.x + EDGE) / CHUNK, (tile.box.z + EDGE) / CHUNK, group, true);
        placed += 1;
        return;
      }
      if (tile.group) {
        scene.remove(tile.group);
        disposeTile(tile.group);
      }
      placed += 1;
      group.position.set(tile.box.x - origin.x, tile.box.y, tile.box.z - origin.z);
      tile.group = group;
      scene.add(group);
      covered();
    };
    const layPieces = () => {
      if (!native) return false;
      const away = camera.position.distanceTo(controls.target);
      const close = !!flyer || !!watchingRef.current?.eyes || fullRef.current || away < INSIDE_NEAR;
      if (close || away > INSIDE_FAR) slabs.inside(close);
      const { x, z } = keep();
      const laid = slabs.work(x, z, (key) => (coming.get(key) ?? 0) > 0);
      if (oldSlabs) {
        for (const key of laid) {
          const [cx, cz] = key.split(",").map(Number);
          oldSlabs.drop(cx, cz);
        }
        oldSlabs.work(x, z, () => false);
        if (!busy && !slabs.waiting) {
          oldSlabs.dispose();
          oldSlabs = null;
        }
      }
      if (laid.length) covered();
      return slabs.waiting || !!oldSlabs?.waiting;
    };
    const coming = new Map<string, number>();
    const redraw = (tile: Tile) => {
      if (!tile.box || !tile.cells) return;
      if (tile.drawing) {
        tile.stale = true;
        return;
      }
      tile.drawing = true;
      const made = ++tile.made;
      const told = tile.told;
      tile.told = [];
      void redrawn(tile).then((group) => {
        tile.drawing = false;
        if (!closed) for (const one of told) one();
        if (tile.stale && !closed && !tile.gone) {
          tile.stale = false;
          redraw(tile);
        }
        if (!group) return;
        if (closed || tile.gone || (made !== tile.made && !tile.drawing)) {
          if (group instanceof THREE.Group) disposeTile(group);
          return;
        }
        place(tile, group);
        draw();
      });
    };
    const glide = () => {
      const now = performance.now();
      let moving = false;
      sight.look(camera);
      const eyesOf = watchingRef.current?.eyes ? watchingRef.current.name : null;
      const playAt = playback.time(now);
      for (const [name, walker] of walkers) {
        let went = false;
        const spot = walker.track.at(playAt);
        const down = walker.fell === null ? 0 : now - walker.fell;
        walker.body.visible = name !== eyesOf && down < FALL_MS && (deep.shown === null || spot.y < deep.shown);
        redden(walker.body, walker.fell !== null);
        if (walker.fell !== null && down < FALL_MS) went = true;
        const step = Math.max(1, now - walker.tick);
        walker.tick = now;
        const lying = isFlat(spot.lie);
        const sneaks = !!spot.sneak && !lying && spot.lie !== "ride";
        if (lying) {
          walker.lie = spot.lie ?? null;
          walker.bed = spot.bed ?? null;
        }
        const flatWas = walker.flat + walker.sit;
        walker.flat = walker.lie === "sleep" ? (lying ? 1 : 0) : ease(walker.flat, lying, step, reducedMotion());
        walker.sit = ease(walker.sit, spot.lie === "ride", step, reducedMotion());
        if (walker.flat + walker.sit !== flatWas) went = true;
        walker.crouch += ((sneaks ? 1 : 0) - walker.crouch) * (reducedMotion() ? 1 : 1 - Math.exp(-Math.min(step, 50) / SNEAK_MS));
        walker.eye = spot.y + THREE.MathUtils.lerp(EYE - SNEAK_EYE * walker.crouch, walker.lie === "sleep" ? BED_EYE : FLAT_EYE, walker.flat);
        walker.place.set(spot.x - origin.x, spot.y - SNEAK_DROP * walker.crouch, spot.z - origin.z);
        const dx = walker.place.x - walker.last.x;
        const dz = walker.place.z - walker.last.z;
        const travelled = Math.hypot(dx, dz);
        walker.last.copy(walker.place);
        walker.sneak = sneaks;
        if ((spot.swing ?? 0) > walker.swings) walker.swingAt = now;
        walker.swings = spot.swing ?? 0;
        const bodyWas = walker.facing;
        walker.facing = bodyTurn(walker.facing, spot.yaw, dx, dz, step, now - walker.swingAt < SWING_MS && now >= walker.swingAt);
        const bodyYaw = walker.facing;
        const headYaw = spot.yaw;
        const { turn: way, shift } = lieDown(walker.lie, { yaw: bodyYaw, pitch: spot.pitch, bed: walker.bed, flat: walker.flat, now: reducedMotion() ? 0 : now });
        walker.body.quaternion.copy(way);
        if (walker.fell !== null && !reducedMotion()) walker.body.rotateZ(tiltAt(down));
        walker.body.position.copy(walker.place).add(shift);
        if (walker.flat > 0 && walker.lie === "spin") went = true;
        const speed = travelled / (step / 1000);
        const still = reducedMotion();
        const upright = 1 - Math.max(walker.sit, walker.lie === "swim" || walker.lie === "crawl" ? 0 : walker.flat);
        const want = still ? 0 : Math.min(1, speed / FASTEST) * upright;
        walker.amount += (want - walker.amount) * Math.min(1, step / 90);
        walker.stride += Math.min(travelled, (FASTEST * step) / 1000) * STRIDE;
        walker.head = headYaw;
        walker.pitch = spot.pitch;
        const limbs = walker.body.userData.limbs as Limbs | undefined;
        const hit = still ? 0 : (now - walker.swingAt) / SWING_MS;
        if (limbs) {
          posePlayer(limbs, {
            stride: walker.stride,
            amount: walker.amount,
            crouch: walker.crouch,
            look: THREE.MathUtils.degToRad((((headYaw - bodyYaw) % 360) + 540) % 360 - 180),
            pitch: THREE.MathUtils.degToRad(walker.pitch),
            hit: hit > 0 && hit < 1 ? hit : 0,
            holding: walker.holding,
            swim: walker.lie === "swim" || walker.lie === "crawl" ? walker.flat : 0,
            glide: walker.lie === "glide" ? walker.flat : 0,
            sit: walker.sit,
          });
          if (hit < 1) went = true;
        }
        if (playAt < walker.track.last.at || Math.abs(turn(bodyWas, bodyYaw)) > 0.05 || walker.amount > 0.01 || Math.abs(walker.crouch - (walker.sneak ? 1 : 0)) > 0.01) went = true;
        if (went && (sight.sees(walker.place) || name === watchingRef.current?.name)) moving = true;
      }
      const chosen = watchingRef.current;
      const target = chosen && walkers.get(chosen.name);
      if (target) {
        const spot = target.place;
        if (chosen.eyes) {
          const yaw = ((driver?.yaw ?? target.head) * Math.PI) / 180;
          const pitch = ((driver?.pitch ?? target.pitch) * Math.PI) / 180;
          camera.position.set(spot.x, target.eye, spot.z);
          const ahead = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
          controls.target.copy(camera.position).add(ahead);
          camera.lookAt(controls.target);
        } else {
          const shift = new THREE.Vector3(spot.x, spot.y + 1, spot.z).sub(controls.target);
          controls.target.add(shift);
          camera.position.add(shift);
        }
        settle();
        const top = topAt(spot.x, spot.z);
        openRoof(chosen.eyes ? (native ? null : layerFor(target.eye, top, roof)) : picked === null ? roofFor(spot.y, top, roof) : null);
      }
      if (driver) moving = true;
      if (extras.step(controls.target, deep.shown, camera.position, sees)) moving = true;
      if (flashes.step(now)) moving = true;
      return moving;
    };
    const dress = (name: string) => {
      if (dresses.has(name)) return;
      dresses.set(name, null);
      void commands
        .playerSkins(serverId, [name])
        .then(
          (found) =>
            new Promise<void>((done) => {
              const one = found[0];
              if (!one) return done();
              const image = new Image();
              image.onload = () => {
                dresses.set(name, { image, slim: one.slim });
                if (!closed) {
                  kept.forget();
                  showSaved();
                  draw();
                }
                const walker = walkers.get(name);
                if (walker && !closed) {
                  people.remove(walker.body);
                  redden(walker.body, false);
                  dispose(walker.body);
                  const was = walker.body;
                  walker.body = shaded(makePerson(name, 1, dresses.get(name) ?? undefined, false));
                  walker.body.position.copy(was.position);
                  walker.body.rotation.copy(was.rotation);
                  walker.body.visible = was.visible;
                  walker.dressed = true;
                  people.add(walker.body);
                  draw();
                }
                done();
              };
              image.onerror = () => done();
              image.src = one.skin;
            }),
        )
        .catch(() => {});
    };
    const changed = new Set<Tile>();
    const recent = new RecentBlocks();
    const setBlock = async (x: number, y: number, z: number, state: string, place: boolean) => {
      const keys = new Set<string>();
      for (const dx of [-EDGE, 0, EDGE]) for (const dz of [-EDGE, 0, EDGE]) keys.add(`${Math.floor((x + dx) / unit)},${Math.floor((z + dz) / unit)}`);
      for (const key of keys) {
        const tile = tiles.get(key);
        if (tile) await setIn(tile, x, y, z, state, place);
      }
      await deep.put(x, y, z, state, place);
    };
    const catchUp = async (tile: Tile) => {
      if (!tile.box || pastFile) return;
      for (const one of recent.within(tile.box, performance.now())) await setIn(tile, one.x, one.y, one.z, one.to, one.place);
      if (changed.delete(tile)) redraw(tile);
    };
    const setIn = async (tile: Tile, x: number, y: number, z: number, state: string, place: boolean) => {
      const box = tile.box;
      if (!box || !tile.cells) return;
      const lx = x - box.x, ly = y - box.y, lz = z - box.z;
      if (lx < 0 || lz < 0 || ly < 0 || lx >= box.width || lz >= box.depth) return;
      if (ly >= box.height) {
        if (!place || y >= MOST_HIGH) return;
        const height = Math.ceil((ly + 2) / GROWN) * GROWN;
        Object.assign(tile, taller(box, tile.cells, tile.light, height));
        box.height = height;
        setRange((was) => (was.high >= box.y + height ? was : { ...was, high: box.y + height }));
      }
      let id = 0;
      if (place) {
        id = box.names.indexOf(state);
        if (id < 0) {
          const found = await commands.blockSkins(serverId, looksWanted([state])).catch(() => null);
          if (closed || tile.gone) return;
          if (found) merge(found);
          id = box.names.length;
          box.names.push(state);
          box.colors.push(0x8a8a8a);
        }
      }
      const spot = (ly * box.depth + lz) * box.width + lx;
      if (tile.cells[spot] === id) return;
      if (id > 255 && tile.cells instanceof Uint8Array) tile.cells = Uint16Array.from(tile.cells);
      putCell(box, tile.cells, tile.light, spot, id);
      changed.add(tile);
    };
    let lastSeq = -1;
    let missed = false;
    let asking = false;
    let building = Promise.resolve();
    const build = async (blocks: WatchState["blocks"], file: string, flash: boolean) => {
      for (const one of blocks) {
        if (closed || file !== pastFile) return;
        await setBlock(one.x, one.y, one.z, one.to, one.place);
      }
      let shown = false;
      const mark = () => {
        if (shown || !flash || file !== pastFile) return;
        shown = true;
        for (const one of blocks) if (one.player) flashes.add(one.x, one.y, one.z, one.place, performance.now());
        draw();
      };
      if (!changed.size) mark();
      for (const tile of changed) {
        tile.told.push(mark);
        redraw(tile);
      }
      changed.clear();
      draw();
    };
    let changing = false;
    const apply = (state: WatchState | null) => {
      setLive(!!state);
      latest = state;
      watchEyes(state);
      const now = performance.now();
      const heardAt = state?.at ?? now;
      if (state) playback.heard(heardAt, now);
      const here = state?.players.filter((one) => one.world === world) ?? [];
      const seen = new Set(here.map((one) => one.name));
      let dirty = false;
      sight.look(camera);
      const time = state?.times?.[world];
      if (typeof time === "number" && setTime(time)) dirty = true;
      const list = here.map((one) => one.name).sort();
      setNames((was) => (was.length === list.length && was.every((one, at) => one === list[at]) ? was : list));
      const chosen = watchingRef.current;
      if (chosen && !seen.has(chosen.name) && !changing) {
        const away = state?.players.find((one) => one.name === chosen.name);
        if (!away || away.world === world || away.x === null || away.z === null) choose(null);
        else {
          changing = true;
          void followOn.current({ name: chosen.name, eyes: chosen.eyes, drive: !!driver }, away.world, away.x, away.z).then((found) => {
            if (found || closed) return;
            changing = false;
            choose(null);
          });
        }
      }
      for (const [name, walker] of walkers) {
        if (seen.has(name)) continue;
        dirty = true;
        people.remove(walker.body);
        redden(walker.body, false);
        dispose(walker.body);
        walkers.delete(name);
      }
      for (const one of here) {
        const mark: Mark = { at: heardAt, x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0, pitch: one.pitch ?? 0, sneak: one.sneak, lie: one.pose, bed: one.bed, swing: one.swing ?? 0 };
        const walker = walkers.get(one.name);
        if (!walker) {
          dirty = true;
          dress(one.name);
          const body = shaded(makePerson(one.name, 1, dresses.get(one.name) ?? undefined, false));
          body.visible = !(watchingRef.current?.eyes && watchingRef.current.name === one.name);
          people.add(body);
          walkers.set(one.name, { body, track: new Track(mark), facing: one.body ?? mark.yaw, dressed: !!dresses.get(one.name), stride: 0, amount: 0, last: new THREE.Vector3(mark.x - origin.x, mark.y, mark.z - origin.z), tick: now, swings: one.swing ?? 0, swingAt: -SWING_MS, sneak: one.sneak, crouch: one.sneak ? 1 : 0, eye: mark.y + EYE, head: mark.yaw, pitch: mark.pitch, holding: !!one.hand, fell: one.dead ? -Infinity : null, place: new THREE.Vector3(mark.x - origin.x, mark.y, mark.z - origin.z), lie: isFlat(one.pose) ? one.pose : null, bed: one.bed, flat: isFlat(one.pose) ? 1 : 0, sit: one.pose === "ride" ? 1 : 0 });
        } else {
          if (walker.holding !== !!one.hand || (walker.fell !== null) !== one.dead) dirty = true;
          if (!sameMark(mark, walker.track.last)) {
            walker.track.push(mark, playback.period);
            if (one.name === watchingRef.current?.name || sight.sees(walker.place) || sight.sees(newSpot.set(mark.x - origin.x, mark.y, mark.z - origin.z))) dirty = true;
          }
          walker.holding = !!one.hand;
          walker.fell = one.dead ? (walker.fell ?? now) : null;
        }
      }
      if (firstRef.current && walkers.has(firstRef.current.name)) {
        const next = firstRef.current;
        firstRef.current = null;
        choose(next);
      }
      if (extras.update(state, world, walkers, entitiesRef.current, sees)) dirty = true;
      if (extras.storm !== storm) {
        storm = extras.storm;
        sunAngle = Infinity;
        setTime(lastTicks);
        dirty = true;
      }
      if (state?.fresh.length) appeared(state.fresh);
      if (state) {
        const newest = Math.max(-1, ...state.blocks.map((one) => one.seq ?? 0));
        if (newest >= 0 && newest < lastSeq) lastSeq = 0;
        if (missedBlocks(state.blocks, lastSeq)) missed = true;
        const fresh = state.blocks.filter((one) => (one.seq ?? 0) > lastSeq && one.world === world);
        for (const one of fresh) {
          const walker = walkers.get(one.player);
          if (walker && lastSeq >= 0) walker.swingAt = now + playback.delay;
        }
        for (const one of fresh) recent.note(one, now);
        if (fresh.length) {
          const file = pastFile;
          const flash = lastSeq >= 0;
          building = building.then(() => build(fresh, file, flash)).catch(() => {});
        }
        lastSeq = Math.max(lastSeq, newest, 0);
      }
      if (showSaved()) dirty = true;
      if (dirty) draw();
    };
    const showSaved = () => {
      const dirty = kept.update(latest, deep.shown);
      setSaved(kept.shown > 0 && !pastFile);
      return dirty;
    };
    const readSaved = (again: boolean) => {
      if (pastFile) return;
      const now = performance.now();
      const { tx, tz } = keep();
      const area = `${tx},${tz}`;
      if (closed || camera.position.distanceTo(controls.target) > DETAIL_HIGH) return;
      if (area === savedArea && !(again && now - savedAt > SAVED_MS)) return;
      savedAt = now;
      savedArea = area;
      const turn = ++savedTurn;
      if (again && !remote)
        void commands
          .listPlayerSpots(serverId)
          .then((found) => !closed && kept.setPeople(found))
          .catch(() => {});
      if (!entitiesRef.current) return;
      void commands
        .savedThings(serverId, { world, x0: tx * TILE, z0: tz * TILE, x1: (tx + SPAN) * TILE - 1, z1: (tz + SPAN) * TILE - 1 })
        .then((found) => {
          if (closed || turn !== savedTurn || !entitiesRef.current) return;
          kept.setThings(found);
          if (showSaved()) draw();
        })
        .catch(() => {});
    };
    putSpots.current = (next) => {
      kept.setPeople(next);
      if (showSaved()) draw();
    };
    putSpots.current(spotsRef.current);
    putPins.current = () => draw();
    const readOres = () => {
      const kinds = xrayRef.current;
      if (closed || oreBusy || !kinds.length) return;
      if (!flyer && camera.position.distanceTo(controls.target) > DETAIL_HIGH) return;
      const eye = flyer ? camera.position : controls.target;
      const { key, ...area } = xrayArea(eye.x + origin.x, eye.z + origin.z);
      const now = performance.now();
      if (key === oreArea && now - oreAt < SAVED_MS) return;
      oreArea = key;
      oreAt = now;
      oreBusy = true;
      const turn = ++oreTurn;
      const { names, colors } = wantedOf(kinds);
      void commands
        .findBlocks(serverId, { world, ...area, past: pastFile }, Math.round(eye.y), names)
        .then((found) => {
          if (closed || turn !== oreTurn) return;
          ores.show(found.spots, colors);
          draw();
        })
        .catch(() => {})
        .finally(() => {
          if (turn === oreTurn) oreBusy = false;
        });
    };
    showXray.current = () => {
      oreTurn++;
      oreArea = "";
      oreBusy = false;
      if (!xrayRef.current.length) ores.clear();
      readOres();
      draw();
    };
    showEntities.current = () => {
      savedArea = "";
      if (entitiesRef.current) readSaved(false);
      else {
        savedTurn++;
        kept.setThings([]);
      }
      extras.update(latest, world, walkers, entitiesRef.current);
      showSaved();
      draw();
    };
    const ghost = new Ghost(
      origin,
      async (drawing) => {
        const found = await commands.blockSkins(serverId, looksWanted(drawing.names)).catch(() => null);
        if (closed) return null;
        if (found) merge(found);
        const { cells, ...box } = drawing;
        const input = inputOf({ ...box, colors: box.names.map(() => 0x8a8a8a), cells: "", light: "", missing: false, gaps: [], tints: [], biomes: "", floor: box.y }, skins, bank, joined.current);
        const done = await mesher.run(input, { cells, light: null });
        return closed ? null : ghostOf(done.built, bank);
      },
      () => draw(),
    );
    scene.add(ghost.group);
    const nameAt = (x: number, y: number, z: number) => {
      if (deep.shown !== null && y >= deep.shown) return AIR;
      const under = deep.shown === null ? null : deep.name(`${Math.floor(x / TILE)},${Math.floor(z / TILE)}`, x, y, z);
      if (under !== null) return undressed(under);
      const { box, cells } = tiles.get(`${Math.floor(x / unit)},${Math.floor(z / unit)}`) ?? {};
      if (!box || !cells) return AIR;
      const [lx, ly, lz] = [x - box.x, y - box.y, z - box.z];
      if (lx < 0 || ly < 0 || lz < 0 || lx >= box.width || ly >= box.height || lz >= box.depth) return AIR;
      return undressed(box.names[cells[(ly * box.depth + lz) * box.width + lx]] ?? AIR);
    };
    const aimed = (spot: { x: number; y: number }) => {
      const box = canvas.getBoundingClientRect();
      camera.updateMatrixWorld();
      way.set(((spot.x - box.left) / box.width) * 2 - 1, 1 - ((spot.y - box.top) / box.height) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
      const from: Cell = [camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z];
      const reach = flyer ? 400 : camera.position.distanceTo(controls.target) * 3 + 200;
      return castCells(from, [way.x, way.y, way.z], Math.min(reach, 3000), (x, y, z) => !passes(nameAt(x, y, z)));
    };
    const placedAt = (now: Build, face: Cell, high: number, props: (block: string) => BlockProp[]) => {
      const text = onWall(now.block, face);
      return turnedTo(text, props(text), face, [way.x, way.y, way.z], high);
    };
    const heightOn = (hit: Hit) => {
      const axis = hit.face.findIndex((one) => one !== 0);
      if (axis === 1) return 0;
      const from = axis === 0 ? camera.position.x + origin.x : camera.position.z + origin.z;
      const along = (hit.cell[axis] + (hit.face[axis] > 0 ? 1 : 0) - from) / (axis === 0 ? way.x : way.z);
      return camera.position.y + way.y * along - hit.cell[1];
    };
    const targetOf = (now: Build, spot: { x: number; y: number }, hit = aimed(spot)): Cell | null => {
      if (!hit) return null;
      if ((now.mode !== "place" && now.mode !== "paste") || gives(nameAt(...hit.cell))) return hit.cell;
      return hit.cell.map((one, axis) => one + hit.face[axis]) as Cell;
    };
    const blockOf = (now: Build) => now.mode === "pick" || now.mode === "paste" ? PICKED : (now.mode === "break" || (now.mode === "area" && now.act === "clear") ? AIR : fullName(now.block));
    const pasteSpot = (now: Build, cell: Cell): Cell | null => {
      const held = clipRef.current;
      if (!held) return null;
      const [width, , depth] = sizeOf(held, now.turn);
      return [cell[0] - Math.floor(width / 2), cell[1], cell[2] - Math.floor(depth / 2)];
    };
    const portalUnder = (event: { clientX: number; clientY: number }) => {
      const hit = aimed({ x: event.clientX, y: event.clientY });
      return hit ? crossing.current(nameAt(...hit.cell), hit.cell[0], hit.cell[2]) : null;
    };
    let pointing = 0;
    const showDoor = (event: PointerEvent) => {
      cancelAnimationFrame(pointing);
      const free = !event.buttons && !buildRef.current && !flyer && !watchingRef.current?.eyes;
      pointing = requestAnimationFrame(() => {
        renderer.domElement.style.cursor = free && camera.position.distanceTo(controls.target) < DOOR_SEEN && portalUnder(event) ? "pointer" : "";
      });
    };
    renderer.domElement.addEventListener("pointermove", showDoor);
    let hoverAt: { x: number; y: number } | null = null;
    let hovering = 0;
    const hover = () => {
      hovering = 0;
      const now = buildRef.current;
      if (stroke) return;
      const hit = now && hoverAt && !pastFile && !watchingRef.current?.eyes ? aimed(hoverAt) : null;
      const cell = now && hoverAt && hit ? targetOf(now, hoverAt, hit) : null;
      if (now?.mode === "place" && hit && cell && now.block) {
        const face: Cell = cell.every((one, axis) => one === hit.cell[axis]) ? [0, 1, 0] : hit.face;
        const state = placedAt(now, face, heightOn(hit), (block) => propsNow(serverId, block));
        ghost.hover(cell, state, piecesAt(state, propsNow(serverId, state), [0, 0, 0]));
        return;
      }
      if (now?.mode === "paste") {
        ghost.hover(null, "");
        const spot = !now.from && cell && pasteSpot(now, cell);
        if (!spot || !clipRef.current) return;
        const [x0, y0, z0, x1, y1, z1] = placedArea(clipRef.current, spot, now.turn);
        ghost.stretch([x0, y0, z0], [x1, y1, z1], PICKED);
        return;
      }
      const boxed = now?.mode === "area" || now?.mode === "pick";
      if (now && boxed && now.from && !now.to && cell) {
        ghost.hover(null, "");
        ghost.stretch(now.from, cell, blockOf(now));
      } else ghost.hover(boxed && now?.to ? null : cell, now ? blockOf(now) || AIR : "");
    };
    const pointedAt = (event: PointerEvent) => {
      if (press) press.moved += Math.abs(event.movementX) + Math.abs(event.movementY);
      if (!buildRef.current) return;
      hoverAt = event.type === "pointerleave" || event.buttons ? null : { x: event.clientX, y: event.clientY };
      if (!hovering) hovering = requestAnimationFrame(hover);
    };
    type Stroke = { face: Cell; first: Cell; high: number; x: number; y: number; cells: Map<string, Cell>; solid: boolean; edits: BlockEdit[] };
    let stroke: Stroke | null = null;
    const alongPlane = (now: Stroke, spot: { x: number; y: number }): Cell | null => {
      aimed(spot);
      const axis = now.face.findIndex((one) => one !== 0);
      const from: Cell = [camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z];
      const ahead: Cell = [way.x, way.y, way.z];
      const far = (now.first[axis] + (now.face[axis] > 0 === now.solid ? 1 : 0) - from[axis]) / ahead[axis];
      if (!(far > 0 && far < 600)) return null;
      return from.map((one, at) => (at === axis ? now.first[axis] : Math.floor(one + ahead[at] * far))) as Cell;
    };
    const strokeTo = (now: Build, held: Stroke, x: number, y: number) => {
      const steps = Math.max(1, Math.min(200, Math.ceil(Math.hypot(x - held.x, y - held.y) / 4)));
      let added = false;
      for (let step = 1; step <= steps && held.cells.size < MOST_STROKE; step++) {
        const spot = { x: held.x + ((x - held.x) * step) / steps, y: held.y + ((y - held.y) * step) / steps };
        const cell = now.mode === "place" ? alongPlane(held, spot) : targetOf(now, spot);
        if (!cell || held.cells.has(cell.join())) continue;
        if (now.mode === "place" && !gives(nameAt(...cell))) continue;
        held.cells.set(cell.join(), cell);
        added = true;
      }
      held.x = x;
      held.y = y;
      if (!added) return;
      if (now.mode === "break") held.edits = [...held.cells.values()].map((cell) => ({ area: [...cell, ...cell], block: AIR, only: "" }));
      else {
        const state = placedAt(now, held.face, held.high, (block) => propsNow(serverId, block));
        const props = propsNow(serverId, state);
        held.edits = [...held.cells.values()].flatMap((cell) => piecesAt(state, props, cell));
      }
      ghost.plan([...plannedRef.current.edits, ...held.edits]);
      draw();
    };
    const strokeDown = (event: PointerEvent) => {
      const now = buildRef.current;
      if (!now || !event.shiftKey || event.button !== 0 || stroke || pastFile || (now.mode !== "place" && now.mode !== "break" && now.mode !== "area")) return;
      const spot = { x: event.clientX, y: event.clientY };
      const hit = aimed(spot);
      const first = hit && targetOf(now, spot, hit);
      if (!hit || !first || (now.mode === "place" && !now.block)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      canvas.setPointerCapture(event.pointerId);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      stroke = { face: first.every((one, axis) => one === hit.cell[axis]) ? [0, 1, 0] : hit.face, first, high: heightOn(hit), ...spot, cells: new Map(), solid: now.mode === "area", edits: [] };
      ghost.hover(null, "");
      if (now.mode === "area") {
        stroke.face = [0, 1, 0];
        changeBuild.current({ ...now, from: first, to: first });
      }
      else strokeTo(now, stroke, spot.x, spot.y);
    };
    const strokeMove = (event: PointerEvent) => {
      const now = buildRef.current;
      if (!stroke) return;
      event.stopImmediatePropagation();
      if (!now) return;
      if (now.mode !== "area") {
        strokeTo(now, stroke, event.clientX, event.clientY);
        return;
      }
      const cell = alongPlane(stroke, { x: event.clientX, y: event.clientY });
      if (cell && cell.join() !== now.to?.join()) changeBuild.current({ ...now, from: stroke.first, to: cell });
    };
    const strokeUp = (event: PointerEvent) => {
      if (!stroke) return;
      event.stopImmediatePropagation();
      const done = stroke;
      stroke = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      if (event.type === "pointerup" && done.edits.length) sendEdits.current(done.edits);
      showPlan.current();
    };
    const buildKeyed = (event: KeyboardEvent) => {
      if (!buildRef.current || (flyer && event.code === "Escape") || document.querySelector("[role=dialog]")) return;
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable=true], [role=listbox], [role=menu]")) return;
      if (/Enter$/.test(event.code) && event.target instanceof HTMLElement && event.target.closest("button:not([role=radio]), a")) return;
      if (!buildKey.current(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", buildKeyed, true);
    let press: { x: number; y: number; moved: number } | null = null;
    const pressedDown = (event: PointerEvent) => {
      press = buildRef.current && (event.button === 0 || event.button === 1) ? { x: event.clientX, y: event.clientY, moved: 0 } : null;
    };
    const pressedUp = (event: PointerEvent) => {
      const from = press;
      const now = buildRef.current;
      press = null;
      if (!from || !now || event.button > 1 || pastFile || from.moved > TAP_PX * 2 || Math.hypot(event.clientX - from.x, event.clientY - from.y) > TAP_PX) return;
      const spot = { x: event.clientX, y: event.clientY };
      const hit = aimed(spot);
      const cell = targetOf(now, spot, hit);
      if (!hit || !cell) return;
      if (event.altKey || event.button === 1) {
        if (now.mode !== "paste" && now.mode !== "pick") takeBlock.current(nameAt(...hit.cell));
        return;
      }
      if (now.mode === "place") {
        if (!now.block) return;
        const face: Cell = cell.every((one, axis) => one === hit.cell[axis]) ? [0, 1, 0] : hit.face;
        const high = heightOn(hit);
        const [x, y, z] = [way.x, way.y, way.z];
        const text = onWall(now.block, face);
        void askProps(serverId, text).then((props) => {
          if (!closed) sendEdits.current(piecesAt(turnedTo(text, props, face, [x, y, z], high), props, cell));
        });
        return;
      }
      if (now.mode === "paste") {
        changeBuild.current({ ...now, from: pasteSpot(now, cell) });
        return;
      }
      if (now.mode === "area" || now.mode === "pick") {
        changeBuild.current(now.from && !now.to ? { ...now, to: cell } : { ...now, from: cell, to: null });
        return;
      }
      const block = blockOf(now);
      if (block) sendEdits.current([{ area: [...cell, ...cell], block, only: "" }]);
    };
    showPlan.current = () => {
      const now = buildRef.current;
      deep.hold(!!now);
      ghost.plan(plannedRef.current.edits, plannedRef.current.frames);
      if (!now) ghost.hover(null, "");
      else if ((now.mode === "area" || now.mode === "pick") && now.from && !now.to) ghost.stretch(now.from, now.from, blockOf(now));
      draw();
    };
    let nextAsk = 0;
    let askedAt = 0;
    const tick = () => {
      if (asking || closed) return;
      readSaved(true);
      readOres();
      if (!runningRef.current || pastFile) {
        if (walkers.size || latest) apply(null);
        return;
      }
      const calm = !document.hasFocus() && !watchingRef.current && !driver;
      if (performance.now() < nextAsk || (calm && performance.now() - askedAt < AWAY_WATCH_MS)) return;
      askedAt = performance.now();
      asking = true;
      const mine = watchingRef.current?.eyes ? latest?.players.find((one) => one.name === watchingRef.current?.name)?.uuid : undefined;
      void commands
        .watchWorld(serverId, mine ?? "", lastSeq)
        .then((state) => {
          if (!state) nextAsk = performance.now() + FAR_WAIT_MS;
          if (!closed && !pastFile && !(state && state.at === latest?.at)) apply(state);
        })
        .catch(() => {
          nextAsk = performance.now() + (remote ? FAR_RETRY_MS : FAR_WAIT_MS);
        })
        .finally(() => {
          asking = false;
          tick();
        });
    };
    const poll = window.setInterval(tick, WATCH_MS);
    const filling = new Set<string>();
    const refill = (key: string) => {
      const tile = tiles.get(key);
      if (!tile?.box || filling.has(key)) return;
      filling.add(key);
      const file = pastFile;
      const [tx, tz] = key.split(",").map(Number);
      void readTile(tx, tz, () => closed || tile.gone || file !== pastFile, true)
        .then((done) => {
          if (!done) return;
          const { box } = done;
          tile.made++;
          tile.box = box;
          tile.cells = done.cells;
          tile.light = done.light;
          setRange((was) => {
            const next = { low: Math.min(was.low, box.floor), high: Math.max(was.high, box.y + box.height) };
            return next.low === was.low && next.high === was.high ? was : next;
          });
          place(tile, done.group);
          building = building.then(() => catchUp(tile)).catch(() => {});
          stand();
          draw();
        })
        .catch(() => {})
        .finally(() => filling.delete(key));
    };
    const took = (tile: Tile, piece: Piece) => {
      if (!piece.box) return;
      tile.made++;
      tile.box = piece.box;
      tile.cells = piece.cells;
      tile.light = piece.light;
    };
    const ranged = (boxes: BlockBox[]) => {
      if (!boxes.length) return;
      const low = Math.min(...boxes.map((box) => box.floor));
      const high = Math.max(...boxes.map((box) => box.y + box.height));
      setRange((was) => (low >= was.low && high <= was.high ? was : { low: Math.min(was.low, low), high: Math.max(was.high, high) }));
    };
    const caughtUp = (some: Tile[]) => {
      building = building
        .then(async () => {
          for (const tile of some) await catchUp(tile);
        })
        .catch(() => {});
    };
    let lastFresh = 0;
    const appeared = (chunks: WatchChunk[]) => {
      const news = chunks.filter((one) => (one.seq ?? 0) > lastFresh);
      if (!news.length || pastFile) return;
      lastFresh = news[news.length - 1].seq ?? 0;
      const spots = news.filter((one) => one.world === world).map((one): [number, number] => [one.x, one.z]);
      if (!native) {
        refillAll(tilesOf(spots, TILE));
        return;
      }
      refillAll([...new Set([...spots.map(([x, z]) => `${x},${z}`), ...spreadGaps(spots, (key) => tiles.get(key)?.box?.gaps)])]);
    };
    const refillAll = (keys: string[]) => {
      if (!native) {
        keys.forEach(refill);
        return;
      }
      const { x, z } = keep();
      const near = keys
        .filter((key) => tiles.get(key)?.box && !filling.has(key))
        .map((key) => key.split(",").map(Number) as [number, number])
        .sort((a, b) => Math.hypot(a[0] * CHUNK - x, a[1] * CHUNK - z) - Math.hypot(b[0] * CHUNK - x, b[1] * CHUNK - z));
      for (const chunks of batches(near, REFILL)) queue.push(chunks);
      for (const [cx, cz] of near) filling.add(`${cx},${cz}`);
      feedQueue();
    };
    const queue: [number, number][][] = [];
    let refilling = 0;
    const feedQueue = () => {
      while (refilling < AT_ONCE && queue.length) {
        const chunks = queue.shift()!;
        const file = pastFile;
        const held = chunks.map(([x, z]) => tiles.get(`${x},${z}`));
        refilling++;
        void readPieces(chunks, () => closed || file !== pastFile, held.some((tile) => tile?.deep))
          .then((found) => {
            const done: Tile[] = [];
            found?.forEach((piece, at) => {
              const tile = held[at];
              if (!piece?.box || !tile || tile.gone) return;
              took(tile, piece);
              slabs.put(...chunks[at], piece);
              done.push(tile);
            });
            if (!done.length) return;
            placed += 1;
            ranged(done.flatMap((tile) => tile.box ?? []));
            caughtUp(done);
            stand();
            draw();
            digDown();
          })
          .catch(() => {
            for (const tile of held) if (tile) tile.deep = false;
          })
          .finally(() => {
            refilling--;
            for (const [x, z] of chunks) filling.delete(`${x},${z}`);
            if (closed) return;
            digDown();
            feedQueue();
          });
      }
    };
    const under = native ? disc(DIG_REACH) : [];
    buried = () => {
      if (!native || closed || !(flyer || watchingRef.current?.eyes)) return false;
      const { x, y, z } = camera.position;
      const box = tiles.get(`${Math.floor((x + origin.x) / CHUNK)},${Math.floor((z + origin.z) / CHUNK)}`)?.box;
      if (!box) return false;
      return y < box.y + DIG_FLOOR || (topAt(x, z) ?? y) - y > DIG_UNDER;
    };
    const digDown = () => {
      if (!buried()) return;
      const [cx, cz] = [Math.floor((camera.position.x + origin.x) / CHUNK), Math.floor((camera.position.z + origin.z) / CHUNK)];
      const keys = under.map(([dx, dz]) => `${cx + dx},${cz + dz}`).filter((key) => {
        const tile = tiles.get(key);
        return tile?.box && !tile.deep && !filling.has(key);
      });
      for (const key of keys) tiles.get(key)!.deep = true;
      if (keys.length) refillAll(keys);
    };
    let dugAt = "";
    let gapsAsked = false;
    const askGaps = () => {
      if (gapsAsked || closed || pastFile || !runningRef.current || document.hidden) return;
      const waiting = [...tiles].flatMap(([key, tile]) => {
        const [tx, tz] = key.split(",").map(Number);
        return tile.box && !filling.has(key) ? gapsInside(tile.box.gaps, tx, tz, unit) : [];
      });
      if (!waiting.length) return;
      gapsAsked = true;
      const { x, z } = keep();
      void commands
        .filledGaps(serverId, world, closestGaps(waiting, x, z, MOST_GAPS))
        .then((spots) => {
          if (closed || pastFile) return;
          refillAll(native ? spreadGaps(spots, (key) => tiles.get(key)?.box?.gaps) : tilesOf(spots, TILE));
        })
        .catch(() => {})
        .finally(() => {
          gapsAsked = false;
        });
    };
    let upToDate = new WeakSet<Tile>();
    let changesAsked = false;
    const askChanges = () => {
      if (changesAsked || closed || pastFile || !latest || !runningRef.current || document.hidden) return;
      const { x, z } = keep();
      const far = (key: string) => {
        const [tx, tz] = key.split(",").map(Number);
        return Math.hypot((tx + 0.5) * unit - x, (tz + 0.5) * unit - z);
      };
      const next = [...tiles]
        .filter(([key, tile]) => tile.box && !upToDate.has(tile) && !filling.has(key))
        .sort((a, b) => far(a[0]) - far(b[0]))
        .slice(0, native ? CHANGES : 1);
      if (!next.length) return;
      changesAsked = true;
      let told = false;
      void commands
        .changedChunks(serverId, world, next.flatMap(([key]) => {
          const [tx, tz] = key.split(",").map(Number);
          return chunksOf(tx, tz, unit);
        }))
        .then((spots) => {
          if (!spots || closed || pastFile) return;
          told = true;
          for (const [, tile] of next) upToDate.add(tile);
          refillAll(tilesOf(spots, unit).filter((key) => next.some((one) => one[0] === key && tiles.get(key) === one[1])));
        })
        .catch(() => {})
        .finally(() => {
          changesAsked = false;
          if (told) askChanges();
        });
    };
    const showSight = () => {
      if (closed || pastFile || !latest || !runningRef.current || document.hidden) return;
      const { x, z, tx, tz } = keep();
      const chunks = TILE / CHUNK;
      if (native) {
        const [cx, cz] = [Math.floor(x / CHUNK), Math.floor(z / CHUNK)];
        void commands.watchSight(serverId, world, [cx - LOAD, cz - LOAD], [cx + LOAD, cz + LOAD]).catch(() => {});
        return;
      }
      void commands
        .watchSight(serverId, world, [tx * chunks, tz * chunks], [(tx + SPAN) * chunks - 1, (tz + SPAN) * chunks - 1])
        .catch(() => {});
    };
    const gapPoll = window.setInterval(() => {
      showSight();
      askGaps();
      if (missed && !changesAsked) {
        missed = false;
        upToDate = new WeakSet();
      }
      askChanges();
    }, GAPS_MS);
    const load = (key: string, tx: number, tz: number) => {
      const tile: Tile = { group: null, gone: false, box: null, cells: null, light: null, made: 0, told: [] };
      tiles.set(key, tile);
      busy++;
      void readTile(tx, tz, () => tile.gone || closed, false)
        .then((done) => {
          if (!done) return;
          const { box } = done;
          tile.made++;
          if (!ground.known) {
            const found = done.ground === null || flyer ? null : box.y + done.ground;
            if (found !== null && Math.abs(controls.target.x + origin.x - (tx + 0.5) * TILE) <= TILE && Math.abs(controls.target.z + origin.z - (tz + 0.5) * TILE) <= TILE) {
              ground.known = true;
              ground.y = found;
              const shift = found - controls.target.y;
              controls.target.y += shift;
              camera.position.y += shift;
            }
          }
          tile.box = box;
          setRange((was) => {
            const next = { low: Math.min(was.low, box.floor), high: Math.max(was.high, box.y + box.height) };
            return next.low === was.low && next.high === was.high ? was : next;
          });
          tile.cells = done.cells;
          tile.light = done.light;
          fade(key);
          place(tile, done.group);
          building = building.then(() => catchUp(tile)).catch(() => {});
          stand();
          setLoading(false);
          land();
          draw();
        })
        .catch((failure) => {
          if (closed || tile.gone) return;
          fade(key);
          setError(String(failure));
        })
        .finally(() => {
          busy--;
          if (closed) return;
          pump();
          if (!busy) setTravelling(false);
        });
    };
    let lanes = PIECES_AT_ONCE;
    const loadPieces = (chunks: [number, number][]) => {
      const asked = performance.now();
      const some = chunks.map(([x, z]) => {
        const tile: Tile = { group: null, gone: false, box: null, cells: null, light: null, made: 0, told: [], deep: world === NETHER };
        tiles.set(`${x},${z}`, tile);
        return tile;
      });
      const slab = Slabs.slabOf(...chunks[0]);
      coming.set(slab, (coming.get(slab) ?? 0) + 1);
      busy++;
      void readPieces(chunks, () => closed || some.every((tile) => tile.gone), world === NETHER)
        .then((found) => {
          lanes = performance.now() - asked < QUICK_MS * Math.max(1, busy / PIECES_AT_ONCE) ? QUICK_AT_ONCE : PIECES_AT_ONCE;
          if (!found) return;
          const ready: Tile[] = [];
          found.forEach((piece, at) => {
            const tile = some[at];
            if (!piece?.box || tile.gone) return;
            took(tile, piece);
            slabs.put(...chunks[at], piece);
            ready.push(tile);
          });
          if (!ready.length) return;
          placed += 1;
          const tops = found.flatMap((piece) => (piece?.box && piece.ground !== null ? piece.box.y + piece.ground : []));
          const [cx, cz] = chunks[0];
          if (!ground.known && !flyer && tops.length && Math.hypot(cx * CHUNK - controls.target.x - origin.x, cz * CHUNK - controls.target.z - origin.z) <= SLAB) {
            ground.known = true;
            ground.y = tops.reduce((sum, one) => sum + one, 0) / tops.length;
            const shift = ground.y - controls.target.y;
            controls.target.y += shift;
            camera.position.y += shift;
          }
          ranged(ready.flatMap((tile) => tile.box ?? []));
          caughtUp(ready);
          digDown();
          stand();
          setLoading(false);
          land();
          draw();
        })
        .catch((failure) => {
          if (!closed && some.some((tile) => !tile.gone)) setError(String(failure));
        })
        .finally(() => {
          busy--;
          coming.set(slab, (coming.get(slab) ?? 1) - 1);
          if (closed) return;
          pump();
          if (!busy) setTravelling(false);
          draw();
        });
    };
    const around = native ? disc(LOAD) : [];
    const pumpPieces = () => {
      const { x, z } = keep();
      const [cx, cz] = [Math.floor(x / CHUNK), Math.floor(z / CHUNK)];
      const away = camera.position.distanceTo(controls.target);
      let left = false;
      for (const [key, tile] of tiles) {
        const [ax, az] = key.split(",").map(Number);
        if (away <= DETAIL_HIGH * 1.25 && Math.hypot(ax - cx, az - cz) <= DROP) continue;
        tile.gone = true;
        tiles.delete(key);
        slabs.drop(ax, az);
        left = true;
      }
      if (left) covered();
      if (away > DETAIL_HIGH || busy >= lanes) return;
      const wanted: [number, number][] = [];
      for (const [dx, dz] of around) if (!tiles.has(`${cx + dx},${cz + dz}`)) wanted.push([cx + dx, cz + dz]);
      for (const chunks of batches(wanted, lanes - busy)) loadPieces(chunks);
    };
    const pump = () => {
      if (native) {
        pumpPieces();
        return;
      }
      const { x, z, tx, tz } = keep();
      const wanted: { key: string; tx: number; tz: number; far: number }[] = [];
      for (let ax = tx; ax < tx + SPAN; ax++)
        for (let az = tz; az < tz + SPAN; az++) {
          const key = `${ax},${az}`;
          if (!tiles.has(key)) wanted.push({ key, tx: ax, tz: az, far: Math.hypot((ax + 0.5) * TILE - x, (az + 0.5) * TILE - z) });
        }
      for (const [key, tile] of tiles) {
        const [ax, az] = key.split(",").map(Number);
        if (ax >= tx - 1 && ax <= tx + SPAN && az >= tz - 1 && az <= tz + SPAN) continue;
        tile.gone = true;
        if (tile.group) {
          scene.remove(tile.group);
          disposeTile(tile.group);
        }
        tiles.delete(key);
      }
      for (const key of [...fading.keys()]) {
        const [ax, az] = key.split(",").map(Number);
        if (ax < tx || ax >= tx + SPAN || az < tz || az >= tz + SPAN) fade(key);
      }
      covered();
      if (camera.position.distanceTo(controls.target) > DETAIL_HIGH) return;
      wanted.sort((a, b) => a.far - b.far);
      for (const one of wanted) {
        if (busy >= AT_ONCE) break;
        load(one.key, one.tx, one.tz);
      }
    };
    travel.current = (file) => {
      if (file === pastFile) return;
      pastFile = file;
      if (file) choose(null);
      bank.know(null, origin);
      if (file.startsWith("record:"))
        void commands.pastKnown(serverId, world, file).then((found) => {
          if (closed || file !== pastFile) return;
          bank.know(found, origin);
          draw();
        }, () => {});
      if (native) {
        oldSlabs?.dispose();
        oldSlabs = slabs;
        slabs = new Slabs(bank, origin);
        scene.add(slabs.group);
        coming.clear();
        queue.length = 0;
        filling.clear();
      }
      for (const [key, tile] of tiles) {
        tile.gone = true;
        if (!tile.group) continue;
        fade(key);
        fading.set(key, tile.group);
      }
      tiles.clear();
      heights.clear();
      changed.clear();
      lastSeq = -1;
      savedArea = "";
      flashes.clear();
      for (const one of [people, flashes.group, extras.group, kept.group]) one.visible = !file;
      showSaved();
      setError("");
      setTravelling(true);
      survey();
      deep.again();
      showXray.current();
      pump();
      if (!busy) setTravelling(false);
      draw();
    };
    const settle = () => {
      const { x, z, tx, tz } = keep();
      const away = camera.position.distanceTo(controls.target);
      const place = `${native ? `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}` : `${tx},${tz}`},${away > DETAIL_HIGH},${away > DETAIL_HIGH * 1.25}`;
      if (place !== lastPlace) {
        lastPlace = place;
        deep.move(x, z);
        pump();
      }
      const wide = `${Math.floor(x / 128)},${Math.floor(z / 128)},${Math.round(Math.log2(Math.max(1, away)) * 4)}`;
      if (wide !== lastWide) {
        lastWide = wide;
        spread();
      }
      const spot = flyer
        ? { x: Math.floor(camera.position.x + origin.x), y: Math.floor(camera.position.y), z: Math.floor(camera.position.z + origin.z) }
        : { x: Math.round(x), y: null, z: Math.round(z) };
      const dug = `${Math.floor((camera.position.x + origin.x) / CHUNK)},${Math.floor(camera.position.y / 4)},${Math.floor((camera.position.z + origin.z) / CHUNK)}`;
      if (dug !== dugAt) {
        dugAt = dug;
        digDown();
      }
      setWhere((was) => (was.x === spot.x && was.y === spot.y && was.z === spot.z ? was : spot));
      return { x, z };
    };
    const moved = () => {
      draw();
      const { x, z } = settle();
      if (!left && !watchingRef.current?.eyes && !flyer && camera.position.distanceTo(controls.target) >= leaveAt) {
        left = true;
        exit.current(x, z, leaveSpan);
      }
    };
    controls.addEventListener("change", moved);
    const canvas = renderer.domElement;
    const face = () => {
      if (!flyer) return;
      const ahead = facing(flyer.yaw, flyer.pitch);
      controls.target.set(camera.position.x + ahead.x * FLY_AHEAD, camera.position.y + ahead.y * FLY_AHEAD, camera.position.z + ahead.z * FLY_AHEAD);
      camera.lookAt(controls.target);
    };
    const fly = () => {
      if (!flyer) return false;
      const now = performance.now();
      const ms = Math.min(100, Math.max(1, now - flyer.tick));
      flyer.tick = now;
      flyer.speed = glideTo(flyer.speed, wish(pressed, flyer.yaw, quickRef.current), ms, reducedMotion());
      const { x, y, z } = flyer.speed;
      camera.position.x += (x * ms) / 1000;
      camera.position.y = THREE.MathUtils.clamp(camera.position.y + (y * ms) / 1000, -128, 1024);
      camera.position.z += (z * ms) / 1000;
      face();
      const layer = native ? null : layerFor(camera.position.y, topAt(camera.position.x, camera.position.z), flyer.layer);
      if (layer !== flyer.layer) {
        flyer.layer = layer;
        deep.set(layer);
        covered();
      }
      settle();
      return pressed.size > 0 || x !== 0 || y !== 0 || z !== 0;
    };
    const turned = (event: MouseEvent) => {
      if (!flyer) return;
      flyer.yaw = turn(0, flyer.yaw + event.movementX * lookTurn());
      flyer.pitch = tilt(flyer.pitch + event.movementY * lookTurn());
      face();
      draw();
    };
    const keyed = (event: KeyboardEvent) => {
      if (!flyer || (event.target instanceof HTMLElement && event.target.closest("input, [role=dialog]"))) return;
      if (event.type === "keydown" && event.code === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        flight.current(false);
        return;
      }
      if (!flies(event.code) || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "keyup") pressed.delete(event.code);
      else if (!event.repeat) {
        if (!pressed.size) flyer.tick = performance.now();
        pressed.add(event.code);
        draw();
      }
    };
    const loosed = (event: KeyboardEvent) => pressed.delete(event.code);
    const dropped = () => {
      pressed.clear();
      letGo();
    };
    let grab: { button: number; moved: number; turning: boolean } | null = null;
    const letGo = () => {
      grab = null;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    };
    const grabbed = (event: PointerEvent) => {
      if ((!flyer && !driver) || grab || (event.button !== 0 && event.button !== 2)) return;
      event.preventDefault();
      if (driver?.can) {
        if (document.pointerLockElement !== canvas) catchMouse();
        else setHand(event.button, true);
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      grab = { button: event.button, moved: 0, turning: false };
    };
    const catchMouse = () => {
      void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
    };
    const setHand = (button: number, on: boolean) => {
      if (!driver) return;
      if (button === 0) driver.left = on;
      else driver.right = on;
      sendDrive();
    };
    const dragged = (event: PointerEvent) => {
      if (driver?.can) {
        if (document.pointerLockElement === canvas && Math.abs(event.movementX) <= JOLT && Math.abs(event.movementY) <= JOLT) driveTurned(event);
        return;
      }
      if (!grab || Math.abs(event.movementX) > JOLT || Math.abs(event.movementY) > JOLT) return;
      grab.moved += Math.abs(event.movementX) + Math.abs(event.movementY);
      if (!grab.turning && grab.moved < DRAG_PX) return;
      if (!grab.turning) {
        grab.turning = true;
        void Promise.resolve(canvas.requestPointerLock()).then(() => !grab && letGo(), () => {});
      }
      turned(event);
      driveTurned(event);
    };
    const released = (event: PointerEvent) => {
      if (driver?.can && (event.button === 0 || event.button === 2)) {
        if (event.button === 0 ? driver.left : driver.right) setHand(event.button, false);
        return;
      }
      if (!grab || event.button !== grab.button) return;
      const { button, turning } = grab;
      letGo();
      if (turning || !driver) return;
      if (button === 0) driver.hit = true;
      else driver.use = true;
      sendDrive();
    };
    const lockLost = () => {
      setCaught(document.pointerLockElement === canvas);
      if (driver?.can && document.pointerLockElement !== canvas) {
        driver.left = false;
        driver.right = false;
        pressed.clear();
        sendDrive();
        return;
      }
      if (!grab?.turning || document.pointerLockElement === canvas) return;
      grab = null;
      if (!document.hasFocus()) return;
      flight.current(false);
      endDrive("");
    };
    const landUnder = (event: { clientX: number; clientY: number }) => {
      const hit = aimed({ x: event.clientX, y: event.clientY });
      if (hit) return { x: hit.cell[0] + hit.face[0], y: hit.cell[1] + hit.face[1], z: hit.cell[2] + hit.face[2] };
      const level = (flyer && topAt(camera.position.x, camera.position.z)) || controls.target.y;
      const far = way.y < 0 ? (level - camera.position.y) / way.y : -1;
      if (!(far > 0 && far < 2_000)) return null;
      return { x: Math.floor(camera.position.x + origin.x + way.x * far), y: null, z: Math.floor(camera.position.z + origin.z + way.z * far) };
    };
    let tap: { x: number; y: number; button: number } | null = null;
    const tapped = (event: PointerEvent) => {
      if (buildRef.current) {
        tap = null;
        return;
      }
      if (event.type === "pointerdown") {
        tap = (event.button === 0 || event.button === 2) && !watchingRef.current?.eyes ? { x: event.clientX, y: event.clientY, button: event.button } : null;
        return;
      }
      const from = tap;
      tap = null;
      if (!from || from.button !== event.button || grab?.turning || Math.hypot(event.clientX - from.x, event.clientY - from.y) > TAP_PX) return;
      const box = canvas.getBoundingClientRect();
      const at = { x: event.clientX - box.left, y: event.clientY - box.top };
      let nearest = "";
      let least = Infinity;
      for (const [name, walker] of walkers) {
        if (!walker.body.visible) continue;
        const middle = onScreen(pinSpot.copy(walker.body.position).setY(walker.body.position.y + 0.9), camera, box.width, box.height);
        const top = onScreen(pinSpot.setY(walker.body.position.y + 1.9), camera, box.width, box.height);
        if (!middle || !top) continue;
        const away = Math.hypot(middle.x - at.x, middle.y - at.y);
        if (away < least && away < Math.max(TAP_REACH, Math.abs(middle.y - top.y) * 1.1)) [nearest, least] = [name, away];
      }
      if (nearest) {
        setMenu({ x: event.clientX, y: event.clientY, name: nearest });
        return;
      }
      if (from.button === 2) {
        const spot = landUnder(event);
        if (spot) setSpotMenu({ x: event.clientX, y: event.clientY, spot });
        return;
      }
      const door = flyer ? null : portalUnder(event);
      if (door) cross.current(door);
      else pickShape.current(shapeUnder(event, at, box.width, box.height), event.clientX, event.clientY);
    };
    const noMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    canvas.addEventListener("pointerdown", hands, true);
    canvas.addEventListener("pointermove", hands, true);
    canvas.addEventListener("wheel", hands, { capture: true, passive: true });
    canvas.addEventListener("pointerdown", strokeDown, true);
    canvas.addEventListener("pointermove", strokeMove, true);
    canvas.addEventListener("pointerup", strokeUp, true);
    canvas.addEventListener("pointercancel", strokeUp, true);
    canvas.addEventListener("pointerdown", tapped);
    canvas.addEventListener("pointerup", tapped);
    canvas.addEventListener("pointerdown", pressedDown);
    canvas.addEventListener("pointerup", pressedUp);
    canvas.addEventListener("pointermove", pointedAt);
    canvas.addEventListener("pointerleave", pointedAt);
    canvas.addEventListener("pointerdown", grabbed);
    canvas.addEventListener("pointermove", dragged);
    canvas.addEventListener("pointerup", released);
    canvas.addEventListener("pointercancel", letGo);
    canvas.addEventListener("contextmenu", noMenu);
    document.addEventListener("pointerlockchange", lockLost);
    window.addEventListener("keydown", keyed, true);
    window.addEventListener("keyup", keyed, true);
    window.addEventListener("keyup", loosed);
    window.addEventListener("blur", dropped);
    flight.current = (on) => {
      if (on === !!flyer) return;
      pressed.clear();
      zoomLeft = 0;
      if (on) {
        choose(null);
        const way = controls.target.clone().sub(camera.position);
        flyer = { ...anglesOf(way), speed: { x: 0, y: 0, z: 0 }, tick: performance.now(), layer: null };
        flyer.pitch = tilt(flyer.pitch);
        if (!native) deep.prepare(true);
        if (deep.shown !== null || picked !== null) deep.set(null);
        controls.enabled = false;
        camera.near = 0.1;
        camera.far = 8000;
        camera.fov = FLY_FOV;
        camera.updateProjectionMatrix();
        bank.haze(900, 2000);
        face();
        covered();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      } else if (flyer) {
        const ahead = facing(flyer.yaw, Math.max(20, flyer.pitch));
        flyer = null;
        deep.prepare(false);
        letGo();
        controls.target.set(camera.position.x + ahead.x * FLY_AHEAD, camera.position.y + ahead.y * FLY_AHEAD, camera.position.z + ahead.z * FLY_AHEAD);
        controls.enabled = true;
        camera.fov = FOV;
        camera.near = 0.5;
        camera.updateProjectionMatrix();
        sunk = picked === null ? 0 : Math.min(0, picked - ground.y);
        deep.set(picked);
        covered();
        aim();
        controls.update();
      }
      bank.bright(on);
      setFlying(on);
      settle();
      draw();
    };
    let sending = 0;
    let calling = false;
    const endDrive = (note: string) => {
      if (!driver) return;
      if (driver.seen) setKeys(showKeys(false));
      driver = null;
      window.clearInterval(sending);
      screenOpen = false;
      pressed.clear();
      letGo();
      void commands.driveStop(serverId).catch(() => {});
      setDriving(false);
      if (note) setDriveNote(note);
      draw();
    };
    const sendDrive = () => {
      if (!driver) return;
      const input = nextInput(pressed, driver);
      if (!driver.seen && performance.now() - driver.since > DRIVE_WAIT_MS) {
        endDrive(tr("The add-on didn't answer. Update Monolab add-on on this server and restart it."));
        return;
      }
      const mine = driver;
      commands.driveSend(serverId, driver.uuid, input).then(
        (taken) => {
          if (!taken && driver === mine) endDrive(tr("Control ended."));
        },
        (cause) => {
          if (driver === mine) endDrive(trBack(String(cause)));
        },
      );
    };
    drive.current = (on) => {
      if (!on) {
        endDrive("");
        return;
      }
      const name = watchingRef.current?.eyes ? watchingRef.current.name : "";
      const who = latest?.players.find((one) => one.name === name);
      if (driver || calling || !who) return;
      const held = takeDrive(serverId, who.uuid);
      if (held) {
        pressed.clear();
        driver = newDriver(who.uuid, held.yaw, held.pitch, performance.now());
        sending = window.setInterval(sendDrive, SEND_MS);
        setDriving(true);
        draw();
        return;
      }
      calling = true;
      setDriveNote("");
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      commands
        .driveStart(serverId, who.uuid)
        .then(
          () => {
            calling = false;
            const walker = walkers.get(name);
            pressed.clear();
            driver = newDriver(who.uuid, walker?.head ?? 0, walker?.pitch ?? 0, performance.now());
            if (closed || watchingRef.current?.name !== name) {
              endDrive("");
              return;
            }
            sending = window.setInterval(sendDrive, SEND_MS);
            setDriving(true);
            draw();
          },
          (cause) => {
            calling = false;
            if (!closed) setDriveNote(trBack(String(cause)));
          },
        );
    };
    shutScreen.current = () => {
      if (!driver) return;
      driver.close = true;
      sendDrive();
    };
    const doDeed = (...deeds: Driver["deeds"]) => {
      if (!driver?.can) return;
      driver.deeds.push(...deeds);
      sendDrive();
    };
    pressSlot.current = (own, at, right, shift) => doDeed({ kind: "click", own, at, right, shift });
    const driveTurned = (event: MouseEvent) => {
      if (!driver) return;
      driver.yaw = turn(0, driver.yaw + event.movementX * lookTurn());
      driver.pitch = tilt(driver.pitch + event.movementY * lookTurn());
      draw();
    };
    let tapped2 = { code: "", at: 0 };
    const driveKeyed = (event: KeyboardEvent) => {
      if (!driver) return;
      if (event.type === "keydown" && event.code === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        else if (driver.can && viewRef.current?.screen) shutScreen.current();
        else endDrive("");
        return;
      }
      if (event.code === "KeyE" && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === "keydown" && !event.repeat) {
          if (driver.can && !viewRef.current?.screen) doDeed({ kind: "pack", on: true });
          else shutScreen.current();
        }
        return;
      }
      if (driver.can) {
        const deed = deedOf(event.code, event.ctrlKey);
        if (deed) {
          event.preventDefault();
          event.stopPropagation();
          if (event.type === "keydown" && !event.repeat) doDeed(deed);
          return;
        }
      }
      const moves = drives(event.code) || (driver.can && poses(event.code));
      if (!moves || (!driver.can && (event.ctrlKey || event.altKey)) || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const had = pressed.has(event.code);
      if (event.type === "keyup") {
        pressed.delete(event.code);
        if (event.code === "KeyW") driver.dash = false;
      } else pressed.add(event.code);
      if (!had && event.type === "keydown") {
        const now = performance.now();
        const twice = tapped2.code === event.code && now - tapped2.at < TWICE_MS;
        tapped2 = { code: twice ? "" : event.code, at: now };
        if (twice && event.code === "KeyW") driver.dash = true;
        if (twice && event.code === "Space") doDeed({ kind: "fly" });
      }
      if (had !== pressed.has(event.code) && sending) sendDrive();
    };
    window.addEventListener("keydown", driveKeyed, true);
    window.addEventListener("keyup", driveKeyed, true);
    stand = () => {
      if (held) return;
      aim();
      draw();
    };
    controls.addEventListener("start", () => {
      zoomLeft = 0;
      aim();
      held = true;
    });
    controls.addEventListener("end", () => {
      held = false;
      stand();
    });
    const pushZoom = (amount: number) => {
      zoomLeft = THREE.MathUtils.clamp((Math.sign(zoomLeft) === -Math.sign(amount) ? 0 : zoomLeft) + amount, -1.6, 1.6);
      draw();
    };
    const wheeled = (event: WheelEvent) => {
      event.preventDefault();
      if (driver?.can && viewRef.current && !viewRef.current.screen && event.deltaY) doDeed({ kind: "slot", at: nextSlot(viewRef.current.selected ?? 0, event.deltaY) });
      if (watchingRef.current?.eyes) return;
      if (flyer) {
        quickRef.current = pace(quickRef.current, event.deltaY);
        setQuick(quickRef.current);
        return;
      }
      const box = renderer.domElement.getBoundingClientRect();
      pointed.set(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2);
      const lines = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
      pushZoom(THREE.MathUtils.clamp(-event.deltaY * lines, -240, 240) * WHEEL_ZOOM);
    };
    renderer.domElement.addEventListener("wheel", wheeled, { passive: false });
    const sound = new EyesSound(() => skins.version);
    sound.muted = mutedRef.current;
    mute.current = (on) => {
      sound.muted = on;
    };
    let viewText = "";
    let screenOpen = false;
    watchEyes = (state) => {
      const chosen = watchingRef.current;
      const uuid = chosen?.eyes ? state?.players.find((one) => one.name === chosen.name)?.uuid : undefined;
      const next = (uuid && state?.views.find((one) => one.uuid === uuid)) || null;
      const text = next ? JSON.stringify(next) : "";
      if (text !== viewText) {
        viewText = text;
        setView(next);
      }
      if (driver) {
        if (next && next.driven !== null) {
          driver.seen = true;
          if (next.hands && !driver.can) {
            driver.can = true;
            if (!next.screen) catchMouse();
          }
          const open = !!next.screen;
          if (driver.can && open !== screenOpen) {
            if (open && document.pointerLockElement === canvas) document.exitPointerLock();
            else if (!open) catchMouse();
          }
          screenOpen = open;
        }
        else if (next?.driveEnd && (driver.seen || performance.now() - driver.since > SETTLE_MS)) endDrive(driveEnded(next.driveEnd));
        else if (driver.seen) endDrive(driveEnded(""));
      }
      if (!state || !uuid) return;
      sound.hear(
        state.sounds,
        uuid,
        () => {
          const walker = watchingRef.current?.eyes ? walkers.get(watchingRef.current.name) : undefined;
          const spot = walker?.track.last;
          return spot ? { x: spot.x, y: spot.y + 1.62, z: spot.z, yaw: spot.yaw } : null;
        },
        (id) => {
          const thing = latest?.things.find((one) => one.id === id);
          return thing ? [thing.x ?? 0, thing.y ?? 0, thing.z ?? 0] : null;
        },
      );
    };
    let eyesBefore = false;
    look.current = (next) => {
      if (!native) deep.prepare(!!next || !!flyer);
      const inside = native && !!next?.eyes;
      bank.bright(!!next?.eyes);
      roof = next && !inside ? roof : null;
      const cut = inside ? null : picked;
      if ((!next || inside || (native && eyesBefore)) && !flyer && deep.shown !== cut) {
        deep.set(cut);
        covered();
      }
      if (next?.eyes) sound.start();
      else sound.stop();
      viewText = "";
      if (eyesBefore && !next?.eyes) {
        const { x, y, z } = camera.position;
        const top = topAt(x, z);
        const under = !next && picked === null && top !== null && top - y > ROOFED;
        controls.target.set(x, under && world !== NETHER ? top : y, z);
        camera.position.copy(controls.target).add(new THREE.Vector3(0, 16, 16));
        if (under && world === NETHER) {
          const layer = Math.floor(y) + LAND_ROOM;
          setCut(layer);
          slice.current(layer);
        }
        controls.update();
      }
      eyesBefore = !!next?.eyes;
      zoomLeft = 0;
      for (const [name, walker] of walkers) walker.body.visible = !(next?.eyes && next.name === name);
      controls.enabled = !next?.eyes;
      camera.near = next?.eyes ? 0.05 : 0.5;
      camera.fov = next?.eyes ? EYES_FOV : FOV;
      camera.far = 8000;
      camera.updateProjectionMatrix();
      const target = next && walkers.get(next.name);
      if (target && !next.eyes) {
        const spot = target.body.position;
        const away = camera.position.clone().sub(controls.target);
        if (away.length() > 40) away.setLength(24);
        controls.target.set(spot.x, spot.y + 1, spot.z);
        camera.position.copy(controls.target).add(away);
      }
      if (!next) controls.update();
      draw();
    };
    slice.current = (next) => {
      picked = next;
      roof = null;
      deep.set(next);
      covered();
    };
    back.current = () => {
      const { x, z } = keep();
      const away = camera.position.distanceTo(controls.target);
      exit.current(x, z, Math.min(leaveSpan, Math.max(LEAVE_SPAN, (away / leaveAt) * leaveSpan)));
    };
    zoom.current = (by: number) => {
      pointed.set(0, 0);
      pushZoom(-Math.log(by));
    };
    const fit = () => {
      const w = element.clientWidth || 1;
      const h = element.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      leaveAt = distanceFor(leaveSpan, w / h);
      controls.maxDistance = leaveAt * 1.05;
      camera.updateProjectionMatrix();
      draw();
    };
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    fit();
    moved();
    showPlan.current();
    return () => {
      closed = true;
      if (driver && changing) {
        window.clearInterval(sending);
        keepDrive(serverId, driver);
        driver = null;
      }
      endDrive("");
      drive.current = () => {};
      pressSlot.current = () => {};
      window.removeEventListener("keydown", buildKeyed, true);
      window.removeEventListener("keydown", driveKeyed, true);
      window.removeEventListener("keyup", driveKeyed, true);
      letGo();
      canvas.removeEventListener("pointerdown", hands, true);
      canvas.removeEventListener("pointermove", hands, true);
      canvas.removeEventListener("wheel", hands, true);
      canvas.removeEventListener("pointerdown", tapped);
      canvas.removeEventListener("pointerup", tapped);
      lightUp.current = () => {};
      cancelAnimationFrame(hovering);
      cancelAnimationFrame(pointing);
      renderer.domElement.removeEventListener("pointermove", showDoor);
      canvas.removeEventListener("pointerdown", pressedDown);
      canvas.removeEventListener("pointerup", pressedUp);
      canvas.removeEventListener("pointermove", pointedAt);
      canvas.removeEventListener("pointerleave", pointedAt);
      showPlan.current = () => {};
      ghost.dispose();
      canvas.removeEventListener("pointerdown", grabbed);
      canvas.removeEventListener("pointermove", dragged);
      canvas.removeEventListener("pointerup", released);
      canvas.removeEventListener("pointercancel", letGo);
      canvas.removeEventListener("contextmenu", noMenu);
      document.removeEventListener("pointerlockchange", lockLost);
      window.removeEventListener("keydown", keyed, true);
      window.removeEventListener("keyup", keyed, true);
      window.removeEventListener("keyup", loosed);
      window.removeEventListener("blur", dropped);
      flight.current = () => {};
      setFlying(false);
      look.current = () => {};
      slice.current = () => {};
      back.current = () => {};
      mute.current = () => {};
      sound.close();
      setCut(null);
      deep.dispose();
      far.dispose();
      window.clearInterval(poll);
      window.clearInterval(gapPoll);
      window.clearInterval(lining);
      showLines.current = () => {};
      shot.current = () => "";
      borders.dispose();
      drawnLayers.dispose();
      window.clearInterval(modsTimer);
      setModsWait(false);
      dome.dispose();
      watch.disconnect();
      window.clearTimeout(later);
      cancelAnimationFrame(frame);
      renderer.domElement.removeEventListener("wheel", wheeled);
      for (const tile of tiles.values()) if (tile.group) disposeTile(tile.group);
      tiles.clear();
      slabs.dispose();
      oldSlabs?.dispose();
      for (const key of [...fading.keys()]) fade(key);
      travel.current = () => {};
      setPast(null);
      setTravelling(false);
      dispose(people);
      dispose(flashes.group);
      extras.dispose();
      kept.dispose();
      ores.dispose();
      showXray.current = () => {};
      repaint.current = () => {};
      setPainting(false);
      book.dispose();
      armor.dispose();
      putSpots.current = () => {};
      putPins.current = () => {};
      showEntities.current = () => {};
      bank.dispose();
      mesher.dispose();
      renderer.domElement.removeEventListener("webglcontextrestored", revive);
      endView(controls, renderer);
    };
  }, [serverId, world, center, span, tilted, remote, revived]);

  useEffect(() => {
    if (!watching) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape") choose(null);
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  });

  return (
    <div className="map-deep">
      <div ref={host} className="block-view-canvas" />
      <canvas ref={names2d} className="map-chunks" />
      <div className="map-pins">
        {shownPins.map((pin) =>
          pin.kind === "death" ? (
            <button
              type="button"
              className="map-pin death"
              key={pin.key}
              ref={pinRef(pin.key)}
              aria-label={deathName(pin)}
              onClick={(event) => onPinMenu(pin, event.clientX, event.clientY)}
              onContextMenu={(event) => {
                event.preventDefault();
                onPinMenu(pin, event.clientX, event.clientY);
              }}
              onWheel={(event) => host.current?.querySelector("canvas")?.dispatchEvent(new WheelEvent("wheel", event.nativeEvent))}
            >
              <PinBody pin={pin} />
            </button>
          ) : pin.kind === "player" && !watching?.eyes && names.includes(pin.label) ? (
            <button
              type="button"
              className={`${pinClass(pin)} can`}
              key={pin.key}
              ref={pinRef(pin.key)}
              onWheel={(event) => host.current?.querySelector("canvas")?.dispatchEvent(new WheelEvent("wheel", event.nativeEvent))}
              onClick={(event) => setMenu({ x: event.clientX, y: event.clientY, name: pin.label })}
            >
              <PinBody pin={pin} />
            </button>
          ) : (
            <span className={pinClass(pin)} key={pin.key} ref={pinRef(pin.key)}>
              <PinBody pin={pin} />
            </span>
          ),
        )}
      </div>
      {error ? <p className="block-view-note">{error}</p> : loading ? <p className="block-view-note">{tr("Reading world files…")}</p> : null}
      {eyesOn && view && <EyesHud view={view} version={artVersion} server={serverId} onSlot={driving && view.hands ? (...press) => pressSlot.current(...press) : undefined} />}
      {driving && keys && <DriveKeys full={!!view?.hands} />}
      {driving && view?.hands && !caught && !view.screen && <p className="eyes-note" role="status">{tr("Click the view to look around with the mouse. Press Esc to stop controlling.")}</p>}
      {driveNote && <p className="eyes-note" role="status">{driveNote}</p>}
      {askDrive && eyesOn && !driving && (
        <div className="eyes-note drive-ask">
          <span>{tr("Control {0}? They will see a bar that says so.", [eyesOn])}</span>
          <Button icon="gamepad" onClick={allowDrive}>{tr("Allow on this server")}</Button>
          <Button onClick={() => setAskDrive(false)}>{tr("Cancel")}</Button>
        </div>
      )}
      {eyesOn && !view && silent && <p className="eyes-note">{tr("Health, hotbar and sounds need a newer Monolab add-on. Update it and restart the server.")}</p>}
      <BarPart>
        <Button icon="ghost" className={flying ? "on" : ""} aria-pressed={flying} disabled={loading} onClick={() => flight.current(!flying)}>
          {tr("Fly around")}
        </Button>
      </BarPart>
      <DockPart tab="view">
        <MapPanel title={tr("Show on the map")}>
          <ViewRow label={tr("Name tags")} hint={tr("Players and bookmarks")} checked={showPins} onChange={() => onShowPins(!showPins)} />
          <ViewRow label={tr("Entities")} checked={entities} onChange={toggleEntities} />
          <ViewRow label={tr("Full bright")} hint={tr("Lights up caves and nights")} checked={full} onChange={toggleFull} />
          <ViewRow label={tr("Chunk borders")} hint={tr("Thick lines are region files (512 blocks)")} checked={showGrid} onChange={() => onShowGrid(!showGrid)} />
          {chunks && <ViewRow label={tr("Loaded chunks")} hint={chunksTip(chunks)} checked={chunks.on} onChange={chunks.toggle} />}
        </MapPanel>
        {layered && <HeightPanel low={range.low + 1} high={range.high} cut={cut} busy={digging} onCut={cutTo} />}
        <MapPanel title={tr("X-ray")} tools={<Switch checked={xray} disabled={loading} aria-label={tr("X-ray")} onChange={(event) => seeThrough(event.target.checked, picks)} />}>
          {xray && (
            <div className="xray-kinds">
              {XRAY_KINDS.map((kind) => (
                <Checkbox
                  key={kind}
                  checked={picks.includes(kind)}
                  onChange={(event) => seeThrough(true, XRAY_KINDS.filter((one) => (one === kind ? event.target.checked : picks.includes(one))))}
                  label={<><i className="xray-dot" style={{ background: `#${XRAY[kind].color.toString(16).padStart(6, "0")}` }} />{xrayLabel(kind)}</>}
                />
              ))}
            </div>
          )}
        </MapPanel>
        {!onWeb && <MapPacksPanel serverId={serverId} onChange={packsChanged} onCode={onExtensions} />}
        {panels}
      </DockPart>
      <DockPart tab="time">{!onWeb && <PastPanel serverId={serverId} world={world} far={remote} shown={past} onPick={pickPast} />}</DockPart>
      <DockPart tab="build">
        {shownProposal && <ProposalPanel key={shownProposal.id} proposal={shownProposal} onClose={() => setHiddenProposal(shownProposal.id)} />}
        {mayBuild && (
          <BuildDock agent={!!onAsk} craft={craft} onCraft={setCraft} why={(craft === "copy" ? "" : mayBuild.why) || (past ? tr("Go back to now to build.") : "")}>
            {build && craft === "blocks" && <BuildPanel build={build} serverId={serverId} version={artVersion} edits={edits} palette={palette} onBuild={putBuild} onPick={pickSlot} />}
            {build && craft === "copy" && <CopyPanel why={mayBuild.why} serverId={serverId} serverName={serverName} world={world} build={build} edits={edits} planned={pasted} onBuild={putBuild} />}
            {build && craft === "agent" && onAsk && <AgentBuildPanel world={world} build={build} onBuild={putBuild} onAsk={onAsk} />}
          </BuildDock>
        )}
      </DockPart>
      {menu && names.includes(menu.name) && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          head={<PlayerHead name={menu.name} icon={pins.find((one) => one.kind === "player" && one.label === menu.name)?.icon} />}
          items={playerItems(menu.name, watching, choose, () => {
            const spot = whereIs.current(menu.name);
            if (spot) copyText(spot);
          }, () => jumpToPlayer(serverId, menu.name), placesFor(menu.name))}
        />
      )}
      {spotMenu && (
        <ContextMenu
          x={spotMenu.x}
          y={spotMenu.y}
          onClose={() => setSpotMenu(null)}
          items={spotItems(spotMenu.spot, {
            players: running ? people : [],
            onMark,
            onSend,
            onRollback,
            onPregen,
            onDelete,
          })}
        />
      )}
      {watching && (
        <div className="map-float map-float-watch map-float-box">
          <strong>{watching.name}</strong>
          <button className={`map-tool ${eyesOn ? "" : "on"}`} aria-pressed={!eyesOn} data-tip={tr("Follow")} aria-label={tr("Follow")} onClick={() => choose({ name: watching.name, eyes: false })}>
            <Icon name="compass" />
          </button>
          {!onWeb && (
            <button className={`map-tool ${eyesOn ? "on" : ""}`} aria-pressed={!!eyesOn} data-tip={tr("First person")} aria-label={tr("First person")} onClick={() => choose({ name: watching.name, eyes: true })}>
              <Icon name="eye" />
            </button>
          )}
          {eyesOn && mayDrive && viewed && (
            <button className={`map-tool ${driving ? "on" : ""}`} aria-pressed={driving} data-tip={tr("Control this player")} aria-label={tr("Control this player")} onClick={wantDrive}>
              <Icon name="gamepad" />
            </button>
          )}
          {driving && (
            <button className={`map-tool ${keys ? "on" : ""}`} aria-pressed={keys} data-tip={tr("Controls")} aria-label={tr("Controls")} onClick={() => setKeys(showKeys(!keys))}>
              <Icon name="keyboard" />
            </button>
          )}
          {driving && caught && (
            <span className="map-watch-free">
              <kbd>Esc</kbd>
              {tr("Show the cursor")}
            </span>
          )}
          {driving && view?.screen && (
            <button className="map-tool" data-tip={tr("Close the open chest or menu")} aria-label={tr("Close the open chest or menu")} onClick={() => shutScreen.current()}>
              <Icon name="package-close" />
            </button>
          )}
          {eyesOn && (
            <button className="map-tool" aria-pressed={!muted} data-tip={tr("Sound")} aria-label={tr("Sound")} onClick={toggleMute}>
              <Icon name={muted ? "volume-off" : "volume"} />
            </button>
          )}
          <button className="map-tool" data-tip={tr("Stop following")} aria-label={tr("Stop following")} onClick={() => choose(null)}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {shownProposal && !building3d && (
        <div className="map-float map-float-ask">
          <Button icon="agent" onClick={() => openTab?.("build")}>
            {tr("See what the agent wants to build")}
          </Button>
        </div>
      )}
      <div className="map-float map-float-where map-float-box">
        <span className="map-where">{where.y === null ? `X ${where.x}   Z ${where.z}` : `X ${where.x}   Y ${where.y}   Z ${where.z}`}</span>
        {past && (
          <>
            <span className="map-note">{tr("Past: {0}", [pastDate(past.at)])}</span>
            <button type="button" className="link-button" onClick={() => pickPast(null)}>
              {tr("Back to now")}
            </button>
          </>
        )}
        {live && !past && <span className="block-view-live">{tr("Live")}</span>}
        {saved && !eyesOn && <span className="map-note" data-tip={tr("Faded players and entities stand where the world was last saved.")}>{tr("Faded: last save")}</span>}
        <span className="map-note">{digging ? tr("Reading world files…") : modsWait ? tr("Reading mod files…") : travelling && past ? tr("Reading past terrain…") : painting ? tr("Applying resource packs…") : flying ? tr("WASD to fly, Space and Shift to go up and down, hold and drag to look, Esc to stop") : eyesOn ? "" : tr("Right-drag to turn")}</span>
        {flying && <span className="map-note" data-tip={tr("Scroll to change the speed")}>{tr("{0} blocks/s", [Math.round(quick)])}</span>}
      </div>
      {!flying && <div className="map-float map-float-zoom map-float-box">
        <button className="map-tool" data-tip={tr("Zoom in")} aria-label={tr("Zoom in")} onClick={() => zoom.current(0.6)}>
          <Icon name="plus" />
        </button>
        <button className="map-tool" data-tip={tr("Zoom out")} aria-label={tr("Zoom out")} onClick={() => zoom.current(1.6)}>
          <Icon name="minus" />
        </button>
      </div>}
    </div>
  );
}
