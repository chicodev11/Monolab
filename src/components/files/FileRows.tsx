
import type { BrowseEntry } from "../../lib/bindings";
import { isImage } from "../../lib/format";
import type { Sent } from "../../lib/sent";

type Entry = Sent<BrowseEntry>;

export function fileIcon(entry: Entry): string {
  const name = entry.name.toLowerCase();
  if (entry.isDir) {
    if (name === "logs" || name === "crash-reports") return "logs";
    if (name === "plugins" || name === "mods") return "puzzle";
    if (name === "config" || name === "configs") return "file-cog";
    if (name === "backups") return "backup";
    if (name === "libraries" || name === "versions" || name === "cache") return "library";
    if (name === "world" || name.startsWith("world_") || name === "saves") return "globe";
    return "folder";
  }
  if (name.endsWith(".jar")) return "package";
  if (name.endsWith(".zip") || name.endsWith(".mrpack")) return "archive";
  if (name.endsWith(".log") || name.endsWith(".log.gz")) return "logs";
  if (/\.(json|ya?ml|toml|properties|conf|cfg|ini)$/.test(name)) return "file-cog";
  if (isImage(entry.name)) return "image";
  if (entry.editable) return "file";
  return "list";
}
