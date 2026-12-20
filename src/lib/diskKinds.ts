import type { DiskReport } from "./bindings";
import { tr } from "./i18n";

export type DiskKind = "worlds" | "addons" | "backups" | "core" | "logs" | "trash" | "other";

const CORE = new Set(["libraries", "versions", "cache", "bundler", ".fabric", ".mixin.out", "bin"]);
const ADDONS = new Set(["plugins", "mods", "config", "datapacks", "resourcepacks"]);
const LOGS = new Set(["logs", "crash-reports", "debug", "dumps"]);
const WORLD = ["region", "level.dat", "dimensions", "playerdata", "DIM-1", "DIM1"];

export const DISK_KINDS: DiskKind[] = ["worlds", "addons", "backups", "core", "logs", "trash", "other"];

export function diskKindLabel(kind: DiskKind): string {
  switch (kind) {
    case "worlds": return tr("Worlds");
    case "addons": return tr("Plugins and mods");
    case "backups": return tr("Backups");
    case "core": return tr("Server files");
    case "logs": return tr("Logs");
    case "trash": return tr("Trash");
    default: return tr("Everything else");
  }
}

export function diskKinds(report: Pick<DiskReport, "entries" | "totalBytes" | "backupsBytes" | "trashBytes">): { kind: DiskKind; bytes: number }[] {
  const sum: Record<DiskKind, number> = { worlds: 0, addons: 0, backups: report.backupsBytes, core: 0, logs: 0, trash: report.trashBytes, other: 0 };
  const paths = new Set(report.entries.map((one) => one.path));
  for (const one of report.entries) {
    if (one.path.includes("/")) continue;
    const name = one.path.toLowerCase();
    if (one.directory) {
      if (WORLD.some((inner) => paths.has(`${one.path}/${inner}`))) sum.worlds += one.bytes;
      else if (ADDONS.has(name)) sum.addons += one.bytes;
      else if (CORE.has(name)) sum.core += one.bytes;
      else if (LOGS.has(name)) sum.logs += one.bytes;
      else if (name === ".monolab-trash") continue;
      else sum.other += one.bytes;
    } else if (name.endsWith(".jar")) sum.core += one.bytes;
    else if (name.endsWith(".hprof") || name.endsWith(".log")) sum.logs += one.bytes;
    else sum.other += one.bytes;
  }
  return DISK_KINDS.map((kind) => ({ kind, bytes: sum[kind] })).filter((one) => one.bytes > 0);
}
