import type { MapPack } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

export function packName(pack: MapPack) {
  if (!pack.builtIn) return pack.name;
  return pack.id === "builtin/create-trains" ? tr("Create railways") : tr("Land claims");
}

export function packAbout(pack: MapPack) {
  if (!pack.builtIn) return pack.about;
  return pack.id === "builtin/create-trains" ? tr("Draws tracks, stations and trains on the map.") : tr("Shows who owns land: Open Parties and Claims, and WorldGuard regions.");
}

export function permissionWords(permission: string): { title: string; path: string } {
  if (permission === "players") return { title: tr("See who is online and where"), path: "" };
  if (permission === "blocklog") return { title: tr("Read the block log"), path: "" };
  return { title: tr("Read these files"), path: permission.replace(/^files:/, "").replace("{world}", "world") };
}
