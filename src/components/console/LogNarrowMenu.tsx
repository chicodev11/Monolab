import { useEffect, useMemo, useRef, useState } from "react";
import { tr } from "../../lib/i18n";
import { clearNarrow, hideLines, isNarrowed, playersOf, setNarrow, sourcesOf, useLogNarrow } from "../../lib/console/logNarrow";
import { useServerLogs, type LogLine } from "../../lib/console/logStore";
import { IconButton, Input } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";

export function LogNarrowMenu({ serverId, logs }: { serverId: string; logs?: readonly LogLine[] }) {
  const narrow = useLogNarrow(serverId);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (box.current?.contains(target) || target?.closest?.('[role="listbox"]')) return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const picked = [narrow.source, narrow.player].filter(Boolean).join(" · ");
  return (
    <div className="log-filter-time" ref={box}>
      <button type="button" className={`button ghost small log-narrow${isNarrowed(narrow) ? " chosen" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="filter" />
        <span>{picked || (narrow.hide.length ? tr("Some lines hidden") : tr("Filter"))}</span>
      </button>
      {open && <NarrowBox serverId={serverId} logs={logs} />}
    </div>
  );
}

function NarrowBox({ serverId, logs }: { serverId: string; logs?: readonly LogLine[] }) {
  const narrow = useLogNarrow(serverId);
  const live = useServerLogs(logs ? null : serverId);
  const rows = logs ?? live;
  const [text, setText] = useState("");
  const names = useMemo(() => ({ sources: sourcesOf(rows), players: playersOf(rows) }), [rows]);
  const options = (list: string[], picked: string, all: string) => [
    { value: "", label: all },
    ...(picked && !list.includes(picked) ? [picked, ...list] : list).map((one) => ({ value: one, label: one })),
  ];
  return (
    <div className="log-filter-pop log-narrow-pop" role="dialog" aria-label={tr("Filter")}>
      <Dropdown
        value={narrow.source}
        options={options(names.sources, narrow.source, tr("All"))}
        onChange={(source) => setNarrow(serverId, { source })}
        search={names.sources.length > 8 ? tr("Search") : undefined}
        label={tr("Mod or plugin")}
      />
      <Dropdown
        value={narrow.player}
        options={options(names.players, narrow.player, tr("All"))}
        onChange={(player) => setNarrow(serverId, { player })}
        search={names.players.length > 8 ? tr("Search") : undefined}
        label={tr("Player")}
      />
      <form
        className="log-narrow-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (hideLines(serverId, text)) setText("");
        }}
      >
        <span>{tr("Hide lines with this text")}</span>
        <div className="log-narrow-add">
          <Input value={text} onChange={(event) => setText(event.target.value)} aria-label={tr("Hide lines with this text")} />
          <button className="button secondary" disabled={text.trim().length < 2} data-tip={text.trim().length < 2 ? tr("Type at least two letters.") : undefined}>
            {tr("Hide")}
          </button>
        </div>
      </form>
      {narrow.hide.length > 0 && (
        <ul className="log-narrow-hidden">
          {narrow.hide.map((one) => (
            <li key={one}>
              <span>{one}</span>
              <IconButton icon="close" label={tr("Show again")} onClick={() => setNarrow(serverId, { hide: narrow.hide.filter((other) => other !== one) })} />
            </li>
          ))}
        </ul>
      )}
      {isNarrowed(narrow) && (
        <button type="button" className="button ghost small" onClick={() => clearNarrow(serverId)}>
          {tr("Clear filters")}
        </button>
      )}
    </div>
  );
}
