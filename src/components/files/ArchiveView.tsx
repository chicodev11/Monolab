import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo, useRef, useState } from "react";
import { tr } from "../../lib/i18n";
import { fileSize } from "../../lib/format";
import { List, ListRow, SearchField } from "../primitives";
import { Icon } from "../ui/Icon";

type Entry = { path: string; size: number | null };
type Row = { path: string; name: string; folder: boolean; size: number; count: number };

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

function iconOf(row: Row) {
  if (row.folder) return "folder";
  if (IMAGE.test(row.path)) return "image";
  if (/\.(jar|zip)$/i.test(row.path)) return "archive";
  return "file";
}

function rowsIn(entries: Entry[], dir: string): Row[] {
  const folders = new Map<string, Row>();
  const files: Row[] = [];
  for (const entry of entries) {
    if (!entry.path.startsWith(dir)) continue;
    const rest = entry.path.slice(dir.length);
    const cut = rest.indexOf("/");
    if (cut < 0) {
      files.push({ path: entry.path, name: rest, folder: false, size: entry.size ?? 0, count: 0 });
      continue;
    }
    const name = rest.slice(0, cut);
    const found = folders.get(name);
    if (found) {
      found.count += 1;
      found.size += entry.size ?? 0;
    } else {
      folders.set(name, { path: dir + name + "/", name, folder: true, size: entry.size ?? 0, count: 1 });
    }
  }
  const byName = (left: Row, right: Row) => left.name.localeCompare(right.name);
  return [...[...folders.values()].sort(byName), ...files.sort(byName)];
}

export function ArchiveView({ entries, onOpen }: { entries: Entry[]; onOpen: (path: string) => void }) {
  const [dir, setDir] = useState("");
  const [query, setQuery] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const rows = useMemo<Row[]>(() => {
    const words = query.trim().toLowerCase();
    if (!words) return rowsIn(entries, dir);
    return entries
      .filter((entry) => entry.path.toLowerCase().includes(words))
      .map((entry) => ({ path: entry.path, name: entry.path, folder: false, size: entry.size ?? 0, count: 0 }));
  }, [entries, dir, query]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 34,
    getItemKey: (at) => rows[at].path,
    overscan: 12,
  });
  const parts = dir.split("/").filter(Boolean);
  const items = virtualizer.getVirtualItems();
  const top = items[0]?.start ?? 0;
  const bottom = virtualizer.getTotalSize() - (items[items.length - 1]?.end ?? 0);
  const go = (next: string) => {
    setDir(next);
    scroll.current?.scrollTo({ top: 0 });
  };
  return (
    <div className="file-view-archive archive-view">
      <div className="archive-head">
        <nav className="archive-crumbs" aria-label={tr("Folder")}>
          <button type="button" className={parts.length ? "" : "on"} onClick={() => go("")}>
            <Icon name="archive" />
          </button>
          {parts.map((part, at) => (
            <span key={at}>
              <Icon name="chevron-right" />
              <button type="button" className={at === parts.length - 1 ? "on" : ""} onClick={() => go(parts.slice(0, at + 1).join("/") + "/")}>
                {part}
              </button>
            </span>
          ))}
        </nav>
        <SearchField value={query} onChange={setQuery} placeholder={tr("Find a file")} />
      </div>
      <div className="archive-scroll" ref={scroll}>
        <List variant="plain" density="compact" style={{ paddingTop: top, paddingBottom: bottom }}>
          {items.map((item) => {
            const row = rows[item.index];
            return (
              <ListRow
                key={item.key}
                data-index={item.index}
                ref={virtualizer.measureElement}
                onClick={() => (row.folder ? go(row.path) : onOpen(row.path))}
                leading={<Icon name={iconOf(row)} />}
                title={row.name}
                meta={row.folder ? tr("{0, plural, one {# file} other {# files}}", [row.count]) : fileSize(row.size)}
              />
            );
          })}
        </List>
        {!rows.length && <p className="muted archive-none">{tr("No matching files.")}</p>}
      </div>
    </div>
  );
}
