import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { commands } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

type Output = { session: string; data: string; at: number };
type Exit = { session: string; message: string };

function bytesOf(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) out[index] = raw.charCodeAt(index);
  return out;
}

function themeOf(element: HTMLElement, hideCursor = false) {
  const style = getComputedStyle(element);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: pick("--raise", "#141414"),
    foreground: pick("--text", "#e8e8e8"),
    cursor: hideCursor ? "#00000000" : pick("--text", "#e8e8e8"),
    selectionBackground: pick("--line", "#444444"),
  };
}

type Live = {
  host: HTMLDivElement;
  term: Terminal;
  fit: FitAddon;
  round: number;
  ended: string | null;
  onEnded: (message: string | null) => void;
  onError: (message: string) => void;
  dispose: () => void;
};

const kept = new Map<string, Live>();

function dropTerminal(keep: string) {
  const live = kept.get(keep);
  if (!live) return;
  kept.delete(keep);
  live.dispose();
}

function openLive(
  parent: HTMLElement,
  round: number,
  start: (cols: number, rows: number) => Promise<string>,
  onEnded: (message: string | null) => void,
  onError: (message: string) => void,
  attach = false,
  onTyped?: () => void,
  hideCursor = false,
): Live {
  const host = document.createElement("div");
  host.className = "pty-host";
  parent.appendChild(host);
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const term = new Terminal({
    cursorBlink: !reduce,
    fontFamily: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", Menlo, monospace',
    fontSize: 13,
    scrollback: 5000,
    theme: themeOf(parent, hideCursor),
    allowProposedApi: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  try {
    fit.fit();
  } catch {
  }
  let session: string | null = null;
  let gone = false;
  const offs: (() => void)[] = [];
  const live: Live = { host, term, fit, round, ended: null, onEnded, onError, dispose: () => {} };
  const end = (message: string | null) => {
    live.ended = message;
    live.onEnded(message);
  };
  let waiting = "";
  let sending = false;
  const flush = async () => {
    if (sending) return;
    sending = true;
    while (waiting && session) {
      const data = waiting;
      waiting = "";
      await commands.shellInput(session, data).catch(() => {});
    }
    sending = false;
  };
  const typed = term.onData((data) => {
    if (!session) return;
    // eslint-disable-next-line no-control-regex
    const sent = attach ? data.replace(/\x1b\[\d+;\d+R/g, "") : data;
    if (!sent) return;
    onTyped?.();
    waiting += sent;
    void flush();
  });
  const copySelection = () => {
    const picked = term.getSelection();
    if (!picked) return false;
    void navigator.clipboard.writeText(picked).catch(() => {});
    term.clearSelection();
    return true;
  };
  const pasteClipboard = async () => {
    const text = await navigator.clipboard.readText().catch(() => "");
    if (text) {
      term.paste(text);
      return;
    }
    const items = await navigator.clipboard.read().catch(() => []);
    if (items.some((item) => item.types.some((type) => type.startsWith("image/")))) term.input("\x1bv", true);
  };
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown" || !(event.ctrlKey || event.metaKey) || event.altKey) return true;
    const key = event.key.toLowerCase();
    if (key === "c" && (event.shiftKey || term.hasSelection())) {
      event.preventDefault();
      copySelection();
      return false;
    }
    if (key === "v") {
      event.preventDefault();
      void pasteClipboard();
      return false;
    }
    return true;
  });
  term.attachCustomWheelEventHandler((event) => {
    const buffer = term.buffer.active;
    if (buffer.type !== "normal" || buffer.baseY === 0 || event.deltaY === 0) return true;
    term.scrollLines(Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / 40)));
    event.preventDefault();
    return false;
  });
  const rightClick = (event: MouseEvent) => {
    event.preventDefault();
    if (!copySelection()) void pasteClipboard();
  };
  host.addEventListener("contextmenu", rightClick);
  const sized = term.onResize(({ cols, rows }) => {
    if (session) void commands.shellResize(session, cols, rows).catch(() => {});
  });
  const watch = new ResizeObserver(() => {
    if (!host.isConnected || !host.clientWidth || !host.clientHeight) return;
    try {
      fit.fit();
    } catch {
    }
  });
  watch.observe(host);
  let unplace = () => {};
  if (hideCursor) {
    const view = host.querySelector<HTMLElement>(".composition-view");
    const area = term.textarea;
    const screen = host.querySelector<HTMLElement>(".xterm-screen");
    if (view && area && screen) {
      const drawnCursor = () => {
        const buffer = term.buffer.active;
        for (let row = term.rows - 1; row >= 0; row -= 1) {
          const line = buffer.getLine(buffer.viewportY + row);
          if (!line) continue;
          for (let column = 0; column < term.cols; column += 1) {
            if (line.getCell(column)?.isInverse()) return { row, column };
          }
        }
        return null;
      };
      const place = () => {
        if (!view.classList.contains("active")) return;
        const spot = drawnCursor();
        if (!spot) return;
        const left = `${(spot.column * screen.clientWidth) / term.cols}px`;
        const top = `${(spot.row * screen.clientHeight) / term.rows}px`;
        if (view.style.left !== left || view.style.top !== top) {
          view.style.left = left;
          view.style.top = top;
        }
        if (area.style.left !== left || area.style.top !== top) {
          area.style.left = left;
          area.style.top = top;
        }
      };
      const moved = new MutationObserver(place);
      moved.observe(view, { attributes: true, attributeFilter: ["style", "class"] });
      unplace = () => moved.disconnect();
    }
  }
  const colors = window.matchMedia("(prefers-color-scheme: dark)");
  const recolor = () => {
    term.options.theme = themeOf(host.parentElement ?? host, hideCursor);
  };
  colors.addEventListener("change", recolor);

  void (async () => {
    const keep = (off: () => void) => (gone ? off() : offs.push(off));
    keep(await listen<Output>("shell-output", (event) => {
      if (event.payload.session !== session) return;
      term.write(bytesOf(event.payload.data));
    }));
    keep(await listen<Exit>("shell-exit", (event) => {
      if (event.payload.session !== session) return;
      session = null;
      end(event.payload.message || tr("The shell ended."));
    }));
    if (gone) return;
    try {
      const opened = await start(term.cols, term.rows);
      if (gone) {
        if (!attach) void commands.shellClose(opened);
        return;
      }
      if (attach) {
        session = opened;
        term.reset();
        const { cols, rows } = term;
        await commands.shellResize(opened, Math.max(cols - 1, 20), rows).catch(() => {});
        await new Promise((done) => window.setTimeout(done, 120));
        if (gone) return;
        await commands.shellResize(opened, term.cols, term.rows).catch(() => {});
      } else {
        session = opened;
      }
      if (host.isConnected) term.focus();
    } catch (cause) {
      end(String(cause));
      live.onError(String(cause));
    }
  })();

  live.dispose = () => {
    gone = true;
    if (session && !attach) void commands.shellClose(session);
    offs.forEach((off) => off());
    typed.dispose();
    sized.dispose();
    watch.disconnect();
    unplace();
    host.removeEventListener("contextmenu", rightClick);
    colors.removeEventListener("change", recolor);
    host.remove();
    window.requestAnimationFrame(() => window.setTimeout(() => term.dispose(), 0));
  };
  return live;
}

export function PtyTerminal({
  start,
  round,
  keep,
  className,
  attach = false,
  hideCursor = false,
  onTyped,
  onEnded,
  onError,
}: {
  start: (cols: number, rows: number) => Promise<string>;
  round: number;
  keep?: string;
  className?: string;
  attach?: boolean;
  hideCursor?: boolean;
  onTyped?: () => void;
  onEnded: (message: string | null) => void;
  onError: (message: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const startRef = useRef(start);
  startRef.current = start;
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const typedRef = useRef(onTyped);
  typedRef.current = onTyped;

  useEffect(() => {
    const parent = box.current;
    if (!parent) return;
    const ended = (message: string | null) => endedRef.current(message);
    const begin = (cols: number, rows: number) => startRef.current(cols, rows);
    if (!keep) {
      ended(null);
      const live = openLive(parent, round, begin, ended, onError, attach, () => typedRef.current?.(), hideCursor);
      return () => live.dispose();
    }
    let live = kept.get(keep);
    if (live && live.round !== round) {
      dropTerminal(keep);
      live = undefined;
    }
    if (live) {
      live.onEnded = ended;
      live.onError = onError;
      parent.appendChild(live.host);
      ended(live.ended);
      const shown = live;
      window.requestAnimationFrame(() => {
        if (!shown.host.isConnected) return;
        try {
          shown.fit.fit();
        } catch {
        }
        shown.term.refresh(0, shown.term.rows - 1);
        shown.term.focus();
      });
    } else {
      ended(null);
      live = openLive(parent, round, begin, ended, onError, attach, () => typedRef.current?.(), hideCursor);
      kept.set(keep, live);
    }
    const mine = live;
    return () => {
      if (kept.get(keep) !== mine) return;
      mine.onEnded = () => {};
      if (mine.host.parentElement === parent) mine.host.remove();
    };
  }, [round, keep, onError, attach, hideCursor]);

  return <div className={className} ref={box} />;
}
