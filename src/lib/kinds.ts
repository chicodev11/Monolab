import table from "../../src-tauri/src/server/kinds.json";
import { tr } from "./i18n";

type AddonKind = "mod" | "plugin" | "wasm";
type Feature = "java" | "versions" | "settings" | "worlds" | "players" | "ping" | "remote" | "modpacks" | "pregen";

type Kind = {
  id: string;
  create: boolean;
  addons: AddonKind | null;
  proxy: boolean;
  sizeBytes: number;
  features: Set<Feature>;
};

const minecraftFeatures: Feature[] = ["settings", "worlds", "players", "ping", "remote", "modpacks"];

function minecraftKind(entry: {
  id: string;
  create: boolean;
  java: boolean;
  versions: boolean;
  addons: string | null;
  proxy: boolean;
  pregen: boolean;
  sizeBytes?: number;
}): Kind {
  const features = new Set<Feature>(minecraftFeatures);
  if (entry.java) features.add("java");
  if (entry.versions) features.add("versions");
  if (entry.pregen) features.add("pregen");
  return { id: entry.id, create: entry.create, addons: entry.addons as AddonKind | null, proxy: entry.proxy, sizeBytes: entry.sizeBytes ?? 0, features };
}

const kinds = new Map<string, Kind>(table.minecraft.map((entry) => [entry.id, minecraftKind(entry)] as const));

const unknownCore = minecraftKind({ id: "", create: false, java: true, versions: true, addons: null, proxy: false, pregen: true });

export const kindOf = (core: string): Kind => kinds.get(core) ?? unknownCore;

export const has = (core: string, feature: Feature) => kindOf(core).features.has(feature);

export const minecraftCores = table.minecraft.filter((entry) => entry.create).map((entry) => entry.id);

export const isProxy = (core: string) => kindOf(core).proxy;

export const addonKind = (core: string): "mod" | "plugin" | null => {
  const kind = kindOf(core).addons;
  return kind === "mod" || kind === "plugin" ? kind : null;
};

const loggedCores = new Set(["Paper", "Purpur", "Leaf", "Folia", "Fabric", "NeoForge"]);

export const logsBlocks = (core: string) => loggedCores.has(core);

export const PUMPKIN_FORK = "monolab-fork";

export const versionLabel = (version: string) => (version === PUMPKIN_FORK ? tr("PumpkinMC fork") : version);

export const coreLabel = (core: string, version: string) => (version === PUMPKIN_FORK ? versionLabel(version) : `${core} ${versionLabel(version)}`);
