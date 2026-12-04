import { lazy, type ReactNode, useEffect } from "react";
import type { InstanceView as GenInstance, WebPanelView as GenWebPanelView, WebAccountView as GenWebAccount, CoreBuild as GenCoreBuild, AddonStatus as GenAddonStatus, LiveState_Serialize as GenLiveState, ServerLogEvent as GenLog, ResourceSnapshot as GenResource, PingSnapshot as GenPing, AddonReport as GenAddonReport, AddonUpdate as GenAddonUpdate, InstallPlan as GenInstallPlan, AppSettings as GenAppSettings, CoreBuildNews as GenCoreBuildNews, JavaRuntime as GenJavaRuntime, Task as GenTask, Status as GenPlayitStatus, Waiting as GenWaitingAddon, AddonAddResult as GenAddonAddResult, JavaProcess as GenJavaProcess, Pack as GenCfPack, CatalogHit as GenCatalogHit, ProjectDetail as GenProjectDetail, GalleryItem as GenGalleryItem, TrashFile as GenTrashFile, AddonVersion as GenAddonVersion, AddonEntry as GenAddon, UpgradeHistoryEntry as GenUpgradeHistory, BrowseEntry as GenBrowseEntry, MrpackFileEntry as GenMrpackEntry, Finding as GenFinding, TrashEntry as GenTrashEntry, CommandBook as GenCommandBook } from "../lib/bindings";
import type { Sent } from "../lib/sent";
import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import type { PanelView } from "../components/panels/PanelServerTools";
import { minecraftCores, has, PUMPKIN_FORK, kindOf } from "../lib/kinds";
import { tr } from "../lib/i18n";

export const SPARK_MODRINTH_ID = "l6YH9Als";
/** Cores Geyser runs on (src-tauri/src/geyser.rs). */
export const GEYSER_CORES = ["Paper", "Purpur", "Folia", "Leaf", "Velocity", "BungeeCord", "Fabric", "NeoForge"];

export const CHANGELOG_URL = "https://github.com/chicodev11/Monolab/releases";
export const CodeEditor = lazy(() => import("../components/files/CodeEditor").then((module) => ({ default: module.CodeEditor })));
export const ModelView = lazy(() => import("../components/files/ModelView").then((module) => ({ default: module.ModelView })));
export const PanelAdmin = lazy(() => import("../components/panels/PanelAdmin").then((module) => ({ default: module.PanelAdmin })));
export const PanelServerTools = lazy(() => import("../components/panels/PanelServerTools").then((module) => ({ default: module.PanelServerTools })));
export const SftpPage = lazy(() => import("../components/panels/SftpPage").then((module) => ({ default: module.SftpPage })));
export const AgentHome = lazy(() => import("../components/panels/AgentHome").then((module) => ({ default: module.AgentHome })));


export type Instance = Sent<GenInstance>;
export type WebPanelView = Sent<GenWebPanelView>;
export type WebAccount = Sent<GenWebAccount>;
export type CoreBuild = Sent<GenCoreBuild>;
export type AddonStatus = Sent<GenAddonStatus>;
export type LiveState = GenLiveState;
export type Log = Sent<GenLog>;
export type Resource = Sent<GenResource>;
export type Ping = Sent<GenPing>;
export type AddonReport = Sent<GenAddonReport>;
export type AddonUpdate = Sent<GenAddonUpdate>;
export type InstallPlan = Sent<GenInstallPlan>;
export type AppSettings = Sent<GenAppSettings>;
export type CoreBuildNews = Sent<GenCoreBuildNews>;
export type JavaRuntime = Sent<GenJavaRuntime>;
export type Task = Sent<GenTask>;
export type PlayitStatus = Sent<GenPlayitStatus>;
export type WaitingAddon = Sent<GenWaitingAddon>;
export type AddonAddResult = Sent<GenAddonAddResult>;
export type JavaProcess = Sent<GenJavaProcess>;
export type CfPack = Sent<GenCfPack>;
export type CatalogHit = Sent<GenCatalogHit>;
export type ProjectDetail = Sent<GenProjectDetail>;
export type ProjectShot = Sent<GenGalleryItem>;
export type TrashFile = Sent<GenTrashFile>;
export type ProjectVersion = Sent<GenAddonVersion>;
export type Addon = Sent<GenAddon>;
export type UpgradeHistory = Sent<GenUpgradeHistory>;
export type BrowseEntry = Sent<GenBrowseEntry>;
export type MrpackEntry = Sent<GenMrpackEntry>;
export type Finding = Sent<GenFinding>;
export type TrashEntry = Sent<GenTrashEntry>;
export type CommandBook = Sent<GenCommandBook>;

export type Modal =
  | "none"
  | "import"
  | "create"
  | "settings"
  | "tasks"
  | "web"
  | "monolink"
  | "java"
  | "precheck"
  | "mrpack"
  | "hydro"
  | "sftp"
  | "trash";
export const modalShell: Record<Modal, string> = {
  none: "",
  import: "narrow",
  mrpack: "mid",
  precheck: "narrow",
  create: "as-panel",
  java: "mid",
  tasks: "as-panel",
  web: "as-panel",
  monolink: "as-panel",
  settings: "settings-dialog",
  hydro: "as-panel",
  sftp: "as-panel",
  trash: "as-panel",
};
export type Tool =
  | "overview"
  | "console"
  | "properties"
  | "files"
  | "worlds"
  | "logs"
  | "shell"
  | "storage"
  | "crashes"
  | "backups"
  | "monitor"
  | "players"
  | "addons"
  | "claude"
  | "reach"
  | "studio"
  | "rewind"
  | "memo"
  | "git"
  | "config"
  | PanelView;
export function sayWhatHappened(result: AddonAddResult) {
  const said: string[] = [];
  if (result.replaced.length) said.push(tr("Updated {0} to newer versions", [result.replaced.length]));
  const fresh = result.added.length - result.replaced.length;
  if (fresh > 0) said.push(tr("Added {0} new items", [fresh]));
  if (result.queued.length)
    said.push(tr("{0} downloaded. Will apply when the server restarts", [result.queued.length]));
  return said.length ? `${said.join(", ")}.` : tr("There was nothing to add.");
}

export function packFitsServer(
  pack: { gameVersion: string; loader: string },
  server: { version: string; core: string },
) {
  const sameVersion =
    !pack.gameVersion || pack.gameVersion === server.version;
  const core = server.core.toLowerCase();
  const loader = pack.loader.toLowerCase();
  const sameLoader = !loader || core.includes(loader);
  return sameVersion && sameLoader;
}

/** A team role as the app shows it: owner → Owner. */

export function orDash(value: number | null | undefined, format: (value: number) => string) {
  return value == null ? "—" : format(value);
}

export function lanHost(address: string) {
  return address.replace(/^https?:\/\//, "").replace(/:\d+\/?$/, "") || "?";
}

export const CATALOG_CATEGORIES: { id: string; label: string; icon: string }[] = [
  { id: "game-mechanics", label: "Game mechanics", icon: "cog" },
  { id: "economy", label: "Economy", icon: "coins" },
  { id: "management", label: "Manage", icon: "shield-check" },
  { id: "technology", label: "Technology", icon: "cpu" },
  { id: "utility", label: "Utility", icon: "wrench" },
  { id: "library", label: "Library", icon: "library" },
  { id: "magic", label: "Magic", icon: "wand" },
  { id: "adventure", label: "Adventure", icon: "compass" },
  { id: "mobs", label: "Mobs", icon: "skull" },
  { id: "minigame", label: "Minigame", icon: "gamepad" },
  { id: "storage", label: "Storage", icon: "package" },
  { id: "worldgen", label: "World generation", icon: "mountain" },
  { id: "social", label: "Social", icon: "message" },
  { id: "transportation", label: "Transportation", icon: "truck" },
  { id: "food", label: "Food", icon: "utensils" },
  { id: "equipment", label: "Equipment", icon: "sword" },
  { id: "decoration", label: "Decoration", icon: "sparkles" },
  { id: "optimization", label: "Optimization", icon: "gauge" },
  { id: "cursed", label: "Cursed", icon: "ghost" },
];
export const LOADER_CORE: Record<string, string> = {
  paper: "Paper", folia: "Folia", purpur: "Purpur", leaf: "Leaf", fabric: "Fabric", forge: "Forge", neoforge: "NeoForge",
  velocity: "Velocity", bungeecord: "BungeeCord", vanilla: "Vanilla",
};
export function loaderChip(loader: string) {
  const core = LOADER_CORE[loader];
  return (
    <b key={loader} data-loader={loader}>
      {core && <CoreIcon core={core} />}
      {loader}
    </b>
  );
}
export function isLoaderName(name: string) {
  return ["paper", "folia", "purpur", "spigot", "bukkit", "fabric", "forge", "neoforge", "quilt", "velocity", "bungeecord", "waterfall", "sponge", "datapack", "rift", "liteloader", "modloader", "canvas", "iris", "optifine", "vanilla", "minecraft"].includes(name);
}
export function sortLoaders(loaders: string[], core: string) {
  const mine = core.toLowerCase();
  return [...loaders].sort((a, b) => Number(b === mine) - Number(a === mine));
}
export function hasWorlds(core: string) {
  return !["Pumpkin", "Velocity", "BungeeCord", "Waterfall"].includes(core);
}
export function compactCount(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}
export function versionRank(version: string) {
  return version.split(/[.\-+ ]/).map((part) => Number.parseInt(part, 10) || 0);
}
export function compareVersions(a: string, b: string) {
  const x = versionRank(a), y = versionRank(b);
  for (let at = 0; at < Math.max(x.length, y.length); at += 1) {
    const d = (x[at] ?? 0) - (y[at] ?? 0);
    if (d) return d;
  }
  return 0;
}
export function releaseVersions(list: string[]) {
  const only = list.filter((one) => /^[\d.]+$/.test(one));
  return only.length ? only : list;
}
export function versionSpan(list: string[]) {
  if (!list.length) return "";
  const sorted = [...releaseVersions(list)].sort(compareVersions);
  const low = sorted[0], high = sorted[sorted.length - 1];
  return low === high ? low : `${low} – ${high}`;
}

/** "12h 5m" from seconds played. */


/** Names for the statistics the info window shows (ids from the world's stats file). */



/** How long a remote server's console may stay empty after Start before it is closed again. */
export const CONSOLE_WAIT_MS = 30_000;

export const REMOTE_TOOLS: string[] = [
  "overview",
  "config",
  "shell",
  "storage",
  "rewind",
  "studio",
  "memo",
  "console",
  "properties",
  "files",
  "worlds",
  "addons",
  "players",
  "backups",
  "logs",
  "monitor",
  "databases",
  "network",
  "subusers",
  "startup",
  "schedules",
  "psettings",
  "activity",
  "software",
];
export const PANEL_VIEWS: string[] = ["databases", "network", "subusers", "startup", "schedules", "psettings", "activity", "software"];
export function sideLabel(detail: ProjectDetail): { text: string; icon: string } | null {
  const client = detail.clientSide;
  const server = detail.serverSide;
  const known = (one: string) => one === "required" || one === "optional" || one === "unsupported";
  if (!known(client) && !known(server)) return null;
  if (server === "unsupported") return { text: tr("Client only"), icon: "alert" };
  if (client === "unsupported") return { text: tr("Server only"), icon: "check" };
  return { text: tr("Server and client"), icon: "plug" };
}

export type NavPoint = {
  page: "home" | "instance";
  instanceId: string | null;
  tool: Tool;
  browsePath?: string;
  activeFile?: string | null;
  browse?: boolean;
  project?: CatalogHit | null;
  panel?: Modal;
  /** The tool's inner tab: log view, settings category, plugin list or settings, map, player list. */
  view?: string;
  /** What is open inside it: a crash report or a backup. */
  item?: string;
  /** On the home page: Library, server list or agent. */
  home?: string;
};
export function samePlace(a: NavPoint, b: NavPoint) {
  return (
    a.page === b.page &&
    a.instanceId === b.instanceId &&
    a.tool === b.tool &&
    (a.browsePath ?? "") === (b.browsePath ?? "") &&
    (a.activeFile ?? null) === (b.activeFile ?? null) &&
    !!a.browse === !!b.browse &&
    (a.project?.projectId ?? null) === (b.project?.projectId ?? null) &&
    (a.view ?? "") === (b.view ?? "") &&
    (a.item ?? "") === (b.item ?? "") &&
    (a.home ?? "") === (b.home ?? "")
  );
}
export type DownloadProgress = {
  stage: string;
  core: string;
  version: string;
  received?: number;
  total?: number;
};
export type ArchiveProgress = { stage: string; done?: number; total?: number };
export type SshJob = { kind: string; name: string; stage: string; sent: number; total: number };

export const cores = minecraftCores;

export const isNative = (core: string) => !has(core, "java");
// The catalog source name for Pumpkin's wasm plugins (market.rs SOURCE).
export const MARKET = "Pumpkin Market";
/** Pumpkin Market's plugins are built for upstream Pumpkin, so servers on our fork don't use it. */
export const usesMarket = (server: { core: string; version: string }) => server.core === "Pumpkin" && server.version !== PUMPKIN_FORK;
export const NO_GROUP = "\u0000none";
export const NEW_GROUP = "\u0000new";

// Cores a server can switch between in place: same worlds and same Bukkit plugins.
export const SWITCH_CORES = ["Paper", "Purpur", "Leaf", "Folia"];

export const toolAllowed = (core: string, tool: Tool) => {
  if (tool === "properties") return has(core, "settings");
  if (tool === "worlds") return has(core, "worlds");
  if (tool === "players") return has(core, "players");
  if (tool === "addons") return kindOf(core).addons !== null;
  // The studio runs in the Paper add-on, and its looks (scoreboard, tab list, MOTD, chat, messages) on Pumpkin.
  if (tool === "studio") return ["Paper", "Purpur", "Folia", "Leaf", "Pumpkin"].includes(core);
  return true;
};

export function isClientOnly(
  one: { compatibility: string },
  card?: { compatibility: string } | null,
): boolean {
  return (card?.compatibility ?? one.compatibility) === "Client only";
}



export const SLASH_TAIL = /[\\/][^\\/]*$/;



export const instanceNav: {
  id: Tool;
  label: string;
  icon: string;
}[] = [
  // Most-used first (C8): the console, players, the world and files, plugins, backups and settings; the rest after.
  { id: "overview", label: tr("Overview"), icon: "dashboard" },
  { id: "players", label: tr("Players"), icon: "users" },
  { id: "worlds", label: tr("Worlds"), icon: "map" },
  { id: "files", label: tr("Files"), icon: "folder" },
  { id: "addons", label: tr("Mods & plugins"), icon: "puzzle" },
  { id: "backups", label: tr("Backups"), icon: "backup" },
  { id: "properties", label: tr("Server settings"), icon: "file-cog" },
  { id: "logs", label: tr("Logs"), icon: "logs" },
  { id: "monitor", label: tr("Monitor"), icon: "gauge" },
  { id: "reach", label: tr("Network"), icon: "network" },
  { id: "rewind", label: tr("Change history"), icon: "history" },
  { id: "databases", label: tr("Databases"), icon: "database" },
  { id: "studio", label: tr("Studio"), icon: "wand" },
  { id: "storage", label: tr("Storage"), icon: "archive" },
  { id: "memo", label: tr("Memo"), icon: "memo" },
];
/** Server pages that draw a head with their own title; the rest get one from the app. */
export const OWN_TITLE = new Set<Tool>(["console", "rewind", "databases", "addons", "logs", "monitor", "players", "properties", "worlds", "studio", "config", "shell"]);
/** Tabs basic mode shows (R2); advanced mode shows them all. */
export const BASIC_TOOLS = new Set<Tool>(["overview", "console", "players", "worlds", "files", "addons", "backups", "properties", "config", "shell"]);
export const NO_CONFIG_SERVER = { id: "", status: "stopped" };
export const RAIL_GROUP: Partial<Record<Tool, "server" | "manage" | "status" | "more" | "app">> = {
  overview: "server",
  console: "server",
  players: "server",
  worlds: "manage",
  files: "manage",
  addons: "manage",
  backups: "manage",
  properties: "manage",
  logs: "status",
  shell: "status",
  monitor: "status",
  reach: "status",
  rewind: "more",
  databases: "more",
  studio: "more",
  storage: "more",
  memo: "more",
  config: "app",
};
export const panelNav: { id: Tool; label: string; icon: string; section?: string }[] = [
  { id: "overview", label: tr("Console"), icon: "terminal" },
  { id: "memo", label: tr("Memo"), icon: "memo" },
  { id: "files", label: tr("Files"), icon: "folder" },
  { id: "addons", label: tr("Mods & plugins"), icon: "puzzle" },
  { id: "databases", label: tr("Databases"), icon: "database" },
  { id: "backups", label: tr("Backups"), icon: "backup" },
  { id: "network", label: tr("Network"), icon: "network" },
  { id: "subusers", label: tr("User"), icon: "users" },
  { id: "startup", label: tr("Startup"), icon: "sliders" },
  { id: "schedules", label: tr("Schedules"), icon: "schedule" },
  { id: "psettings", label: tr("Settings"), icon: "settings" },
  { id: "activity", label: tr("Activity"), icon: "activity" },
  { id: "software", label: tr("Software"), icon: "gamepad" },
  { id: "properties", label: tr("Server settings"), icon: "file-cog", section: tr("Minecraft") },
  { id: "worlds", label: tr("Worlds"), icon: "map" },
  { id: "players", label: tr("Players"), icon: "users" },
  { id: "logs", label: tr("Logs"), icon: "logs" },
  { id: "monitor", label: tr("Monitor"), icon: "gauge" },
];
export const fallbackVersions = [
  "1.21.4",
  "1.21.3",
  "1.21.1",
  "1.20.6",
  "1.20.4",
  "1.20.2",
  "1.19.4",
  "1.18.2",
];

export const consoleCommands: { name: string; args?: "player"; hint: string }[] = [
  { name: "help", hint: tr("Command list") },
  { name: "list", hint: tr("Show players") },
  { name: "say", hint: tr("Announce to everyone") },
  { name: "tell", args: "player", hint: tr("Whisper") },
  { name: "tp", args: "player", hint: tr("Teleport") },
  { name: "gamemode survival", args: "player", hint: tr("to survival") },
  { name: "gamemode creative", args: "player", hint: tr("to creative") },
  { name: "gamemode spectator", args: "player", hint: tr("to spectator") },
  { name: "give", args: "player", hint: tr("Give item") },
  { name: "kick", args: "player", hint: tr("Export") },
  { name: "ban", args: "player", hint: tr("Ban") },
  { name: "pardon", hint: tr("Unban") },
  { name: "op", args: "player", hint: tr("as operator") },
  { name: "deop", args: "player", hint: tr("Remove operator") },
  { name: "whitelist add", hint: tr("Add to whitelist") },
  { name: "whitelist reload", hint: tr("Reload whitelist") },
  { name: "time set day", hint: tr("Set day") },
  { name: "time set night", hint: tr("Set night") },
  { name: "weather clear", hint: tr("Clear weather") },
  { name: "difficulty", hint: tr("Difficulty") },
  { name: "gamerule", hint: tr("Game rules") },
  { name: "seed", hint: tr("Show seed") },
  { name: "save-all", hint: tr("Save now") },
  { name: "stop", hint: tr("Stop server") },
];
export const pumpkinCommands: { name: string; args?: "player"; hint: string }[] = [
  { name: "tps", hint: tr("Show TPS") },
  { name: "plugins", hint: tr("List plugins") },
  { name: "plugin reload", hint: tr("Reload plugins") },
  { name: "pumpkin", hint: tr("Server info") },
];

/** Account in a dialog in the middle of the screen, over any page: closes on Escape, the X or a click outside it. */
export function AccountPopup({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);
  return (
    <div className="modal-backdrop account-backdrop" onClick={onClose}>
      <section className="add-modal account-dialog" role="dialog" aria-modal="true" aria-label={tr("Account")} onClick={(event) => event.stopPropagation()}>
        <button className="close" data-tip={tr("Close")} aria-label={tr("Close")} onClick={onClose}>
          <Icon name="close" />
        </button>
        <h2>{tr("Account")}</h2>
        {children}
      </section>
    </div>
  );
}
