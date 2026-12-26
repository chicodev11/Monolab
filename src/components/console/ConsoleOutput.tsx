import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { hasStyle, parseAnsi, type AnsiPiece } from "../../lib/console/ansi";
import { groupConsole, readChat, readNotice, readPlayerCommand, rowTone, splitConsole, tidyLogLine } from "../../lib/console/console";
import { useHead } from "../../lib/players/heads";
import { tr } from "../../lib/i18n";
import { entryOf, hideLines, likeness, namesPlayer, narrowLogs, playerOf, playersOf, setNarrow, sourceOf, useLogNarrow } from "../../lib/console/logNarrow";
import { useServerLogs, type LogLine } from "../../lib/console/logStore";
import { copyText } from "../../lib/ui/copy";
import { maskParts } from "../../lib/mask";
import { ContextMenu, type ContextItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { EmptyState } from "../primitives";
import "./ConsoleOutput.css";

const LINE_ESTIMATE = 22;

export type ConsoleLevel = "all" | "error" | "warn" | "info";

export function ConsoleOutput({
  serverId,
  filter,
  level = "all",
  emptyText,
}: {
  serverId: string;
  filter: string;
  level?: ConsoleLevel;
  emptyText?: string;
}) {
  const logs = useServerLogs(serverId);
  return <LogLines serverId={serverId} logs={logs} filter={filter} level={level} emptyText={logs.length ? undefined : emptyText} />;
}

export function ConsoleLevels({
  value,
  onChange,
}: {
  value: ConsoleLevel;
  onChange: (level: ConsoleLevel) => void;
}) {
  const options: { value: ConsoleLevel; label: string }[] = [
    { value: "all", label: tr("All") },
    { value: "error", label: tr("Errors") },
    { value: "warn", label: tr("Warnings") },
    { value: "info", label: tr("Info") },
  ];
  return (
    <div className="wb-chips" role="tablist" aria-label={tr("Log level")}>
      {options.map((one) => (
        <button
          key={one.value}
          type="button"
          role="tab"
          aria-selected={value === one.value}
          className={`wb-chip ${value === one.value ? "on" : ""}`}
          onClick={() => onChange(one.value)}
        >
          {one.label}
        </button>
      ))}
    </div>
  );
}

export function shownLogs(logs: readonly LogLine[], filter: string, levelKey: string): readonly LogLine[] {
  const needle = filter.trim().toLowerCase();
  const mine = needle ? logs.filter((log) => log.line.toLowerCase().includes(needle)) : logs;
  if (levelKey === "" || levelKey.split(",").includes("all")) return mine;
  const wanted = new Set(levelKey.split(","));
  return mine.filter((log) => wanted.has(rowTone(log) ?? "info"));
}

export function LogLines({
  serverId,
  logs,
  filter,
  level = "all",
  from,
  to,
  emptyText,
}: {
  serverId: string;
  logs: readonly LogLine[];
  filter: string;
  level?: ConsoleLevel | readonly ConsoleLevel[];
  from?: string;
  to?: string;
  emptyText?: string;
}) {
  const levelKey = typeof level === "string" ? level : level.join();
  const narrow = useLogNarrow(serverId);
  const chunks = useMemo(() => {
    return groupConsole(shownLogs(narrowLogs(logs, narrow, from, to), filter, levelKey), true);
  }, [logs, narrow, from, to, filter, levelKey]);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextItem[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openMenu = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>(".console-item");
    const chunk = item ? chunks[Number(item.dataset.index)] : undefined;
    if (!item || !chunk) return;
    const group = item.querySelector(".console-group");
    const at = group ? [...group.children].findIndex((one) => one.contains(target)) : -1;
    const row = chunk.kind === "line" ? chunk.row : chunk.rows[Math.max(0, at)];
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, items: lineItems(serverId, logs, row) });
  };

  const [followTail, setFollowTail] = useState(true);
  const userMoved = useRef(false);
  const box = useRef<HTMLDivElement | null>(null);
  const glide = useRef(0);
  const born = useRef(performance.now());
  const virtualizer = useVirtualizer({
    count: chunks.length,
    getScrollElement: () => box.current,
    estimateSize: () => LINE_ESTIMATE,
    getItemKey: (index) => index,
    overscan: 12,
  });
  const total = virtualizer.getTotalSize();
  const attach = useCallback((node: HTMLDivElement | null) => {
    box.current = node;
    if (node) node.scrollTop = node.scrollHeight;
  }, []);
  useEffect(() => {
    if (!followTail) return;
    if (glide.current) cancelAnimationFrame(glide.current);
    const step = () => {
      glide.current = 0;
      const node = box.current;
      if (!node) return;
      const target = node.scrollHeight - node.clientHeight;
      const gap = target - node.scrollTop;
      if (gap <= 1 || (userMoved.current && gap > 60 && gap < node.clientHeight * 2)) return;
      const settling = performance.now() - born.current < 1500;
      node.scrollTop = settling || gap > node.clientHeight * 2 ? target : node.scrollTop + Math.max(1, gap * 0.35);
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
    return () => {
      if (glide.current) cancelAnimationFrame(glide.current);
      glide.current = 0;
    };
  }, [chunks, followTail, total]);
  const followRef = useRef(followTail);
  followRef.current = followTail;
  const anchor = useRef<{ row: LogLine; index: number; offset: number } | null>(null);
  useLayoutEffect(() => {
    const node = box.current;
    const held = anchor.current;
    if (!node || followTail || !held) return;
    const index = chunks.findIndex((chunk) => (chunk.kind !== "line" ? chunk.rows.includes(held.row) : chunk.row === held.row));
    if (index < 0 || index === held.index) return;
    const start = virtualizer.getOffsetForIndex(index, "start")?.[0];
    if (start === undefined) return;
    held.index = index;
    node.scrollTop = start + held.offset;
  }, [chunks, followTail, virtualizer]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let lastHeight = node.clientHeight;
    const watch = new ResizeObserver(() => {
      const shrunk = node.clientHeight !== lastHeight;
      lastHeight = node.clientHeight;
      if (shrunk && followRef.current && !userMoved.current) node.scrollTop = node.scrollHeight - node.clientHeight;
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const onScroll = (node: HTMLDivElement) => {
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
    const top = virtualizer.getVirtualItems().find((item) => item.end > node.scrollTop);
    const chunk = top ? chunks[top.index] : undefined;
    anchor.current = !atBottom && top && chunk ? { row: chunk.kind !== "line" ? chunk.rows[0] : chunk.row, index: top.index, offset: node.scrollTop - top.start } : null;
    if (atBottom) {
      userMoved.current = false;
      setFollowTail(true);
      return;
    }
    if (userMoved.current) setFollowTail(false);
  };
  const moved = () => {
    userMoved.current = true;
  };

  return (
    <>
      <div
        className="console-output live raw"
        ref={attach}
        onWheel={moved}
        onTouchMove={moved}
        onPointerDown={moved}
        onContextMenu={openMenu}
        onScroll={(event) => onScroll(event.currentTarget)}
      >
        {chunks.length ? (
          <div className="console-virtual" style={{ height: total }}>
            {virtualizer.getVirtualItems().map((item) => {
              const chunk = chunks[item.index];
              return (
                <div
                  key={item.key}
                  className="console-item"
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {chunk.kind !== "line" ? (
                    <div className={`console-group ${chunk.kind}`}>
                      {chunk.rows.map((row, at) => (
                        <RawLine key={at} row={row} />
                      ))}
                    </div>
                  ) : (
                    <RawLine row={chunk.row} />
                  )}
                </div>
              );
            })}
          </div>
        ) : emptyText || logs.length ? (
          <div className="log-lines-empty">
            <EmptyState icon="logs" title={logs.length ? tr("No lines match this filter.") : emptyText} />
          </div>
        ) : null}
      </div>
      {menu && <ContextMenu {...menu} onClose={closeMenu} />}
      {!followTail && (
        <button
          className="console-tail"
          type="button"
          aria-label={tr("Jump to latest")}
          data-tip={tr("Jump to latest")}
          onClick={() => {
            userMoved.current = false;
            setFollowTail(true);
          }}
        >
          <Icon name="arrow-down" />
        </button>
      )}
    </>
  );
}

function lineItems(serverId: string, logs: readonly LogLine[], row: LogLine): ContextItem[] {
  const picked = (window.getSelection()?.toString() ?? "").trim();
  const items: ContextItem[] = [{ label: picked ? tr("Copy") : tr("Copy line"), icon: "copy", onSelect: () => void copyText(picked || row.line) }];
  if (row.stream === "input") return items;
  const entry = entryOf(logs, row).line;
  const source = sourceOf(entry);
  const players = playersOf(logs);
  const player = playerOf(entry) ?? players.find((one) => namesPlayer(entry, one));
  const text = picked && !picked.includes("\n") ? picked : likeness(entry, players);
  items.push("-");
  if (source) items.push({ label: tr("Show only {0}", [source]), icon: "filter", onSelect: () => setNarrow(serverId, { source }) });
  if (player) items.push({ label: tr("Show only {0}", [player]), icon: "user", onSelect: () => setNarrow(serverId, { player }) });
  items.push({ label: text === picked ? tr("Hide lines with the selected text") : tr("Hide lines like this"), icon: "eye-off", disabled: text.length < 2, onSelect: () => void hideLines(serverId, text) });
  return items;
}

function pieceStyle(piece: AnsiPiece): CSSProperties | undefined {
  const { color, background, bold, dim, italic, underline, strike } = piece.style;
  if (!color && !background && !bold && !dim && !italic && !underline && !strike) return undefined;
  return {
    color,
    background,
    fontWeight: bold ? 600 : undefined,
    opacity: dim ? 0.65 : undefined,
    fontStyle: italic ? "italic" : undefined,
    textDecoration: [underline && "underline", strike && "line-through"].filter(Boolean).join(" ") || undefined,
  };
}

const RawLine = memo(function RawLine({ row }: { row: LogLine }) {
  if (row.stream === "input") return <SentLine text={row.line} by={row.by} />;
  const chat = readChat(row.line);
  if (chat) return <ChatLine player={chat.player} text={chat.text} />;
  const typed = readPlayerCommand(row.line);
  if (typed) return <PlayerCommandLine player={typed.player} command={typed.command} />;
  const split = splitConsole(tidyLogLine(row.line));
  const notice = readNotice(split.body);
  if (notice) return <NoticeLine {...notice} time={split.time} raw={row.line} />;
  return <PlainLine row={row} />;
});

function NoticeLine({ say, tone, player, time, raw }: { say: string; tone: "ready" | "good" | "info"; player?: string; time?: string; raw: string }) {
  return (
    <div className={`console-cmd console-notice ${tone}`} title={raw}>
      {player ? (
        <Head name={player} />
      ) : (
        <span className="console-cmd-mark" aria-hidden>
          <Icon name="check" />
        </span>
      )}
      <span>{say}</span>
      {time && <time>{time}</time>}
    </div>
  );
}

function Masked({ text }: { text: string }) {
  const parts = useMemo(() => maskParts(text), [text]);
  if (parts.length === 1 && !parts[0].hidden) return <>{text}</>;
  return (
    <>
      {parts.map((part, at) => (part.hidden ? <Secret key={at} text={part.text} /> : part.text))}
    </>
  );
}

function Secret({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  return (
    <button
      type="button"
      className={`console-secret${shown ? " shown" : ""}`}
      aria-label={shown ? text : tr("Hidden. Click to show.")}
      data-tip={shown ? undefined : tr("Click to show")}
      onClick={() => setShown(!shown)}
    >
      {text}
    </button>
  );
}

function Head({ name }: { name: string }) {
  const head = useHead(name);
  return head ? (
    <img className="console-face" src={head} alt="" />
  ) : (
    <span className="console-face letter" aria-hidden>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function ChatLine({ player, text }: { player: string; text: string }) {
  return (
    <div className="console-chat">
      <Head name={player} />
      <div className="console-chat-body">
        <b>{player}</b>
        <p className="console-bubble">
          <Masked text={text} />
        </p>
      </div>
    </div>
  );
}

function PlayerCommandLine({ player, command }: { player: string; command: string }) {
  return (
    <div className="console-cmd">
      <Head name={player} />
      <b>{player}</b>
      <code>
        <Masked text={command} />
      </code>
    </div>
  );
}

function SentLine({ text, by }: { text: string; by?: string }) {
  return (
    <div className={by ? "console-cmd" : "console-cmd mine"}>
      <span className="console-cmd-mark" aria-hidden>
        <Icon name="terminal" />
      </span>
      <b>{by ? `@${by}` : tr("Me")}</b>
      <code>
        <Masked text={text.startsWith("/") ? text : "/" + text} />
      </code>
    </div>
  );
}

const STAMP = /^\s*\[[^\]]*\d{1,2}:\d{2}[^\]]*\](?:\s*\[[^\]]*\])?:?/;

function PlainLine({ row }: { row: LogLine }) {
  const pieces = useMemo(() => parseAnsi(tidyLogLine(row.ansi || row.line)), [row.ansi, row.line]);
  const tone = hasStyle(pieces)
    ? ""
    : (rowTone(row) ?? "info");
  return (
    <p className={`console-line raw ${tone}`}>
      {pieces.map((piece, at) => {
        const stamp = at === 0 ? (STAMP.exec(piece.text)?.[0] ?? "") : "";
        return (
          <span key={at} style={pieceStyle(piece)}>
            {stamp && <span className="console-stamp">{stamp}</span>}
            <Masked text={piece.text.slice(stamp.length)} />
          </span>
        );
      })}
    </p>
  );
}
