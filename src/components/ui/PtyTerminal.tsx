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

/** Terminal colors from the app's own tokens, so the terminal follows light and dark. */
function themeOf(element: HTMLElement, hideCursor = false) {
  const style = getComputedStyle(element);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: pick("--raise", "#141414"),
    foreground: pick("--text", "#e8e8e8"),
    // A program that draws its own cursor (Claude Code) leaves the real one wherever its last redraw stopped.
    cursor: hideCursor ? "#00000000" : pick("--text", "#e8e8e8"),
    selectionBackground: pick("--line", "#444444"),
  };
}

type Live = {
  host: HTMLDivElement;
  term: Terminal;
  fit: FitAddon;
  round: number;
  /** The message the shell ended with, kept while nobody shows the terminal. */
  ended: string | null;
  onEnded: (message: string | null) => void;
  onError: (message: string) => void;
  dispose: () => void;
};

/** Terminals given a `keep` name: they stay open (and their program keeps running) while their screen is away. */
const kept = new Map<string, Live>();

/** Closes a kept terminal and the program in it. */
export function dropTerminal(keep: string) {
  const live = kept.get(keep);
  if (!live) return;
  kept.delete(keep);
  live.dispose();
}

export function hasTerminal(keep: string) {
  return kept.has(keep);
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
    // A real fixed-width font: the app's --mono is the UI font, and xterm needs equal cell widths.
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
    // Zero size: fit on the next change.
  }
  let session: string | null = null;
  let gone = false;
  const offs: (() => void)[] = [];
  const live: Live = { host, term, fit, round, ended: null, onEnded, onError, dispose: () => {} };
  const end = (message: string | null) => {
    live.ended = message;
    live.onEnded(message);
  };
  // Keys go out one call at a time, in order (calls can otherwise overtake each other); what's typed meanwhile
  // goes in the next call.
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
    // The app already answers where the cursor is for a program it runs (also to what the backlog replays).
    // eslint-disable-next-line no-control-regex
    const sent = attach ? data.replace(/\x1b\[\d+;\d+R/g, "") : data;
    if (!sent) return;
    onTyped?.();
    waiting += sent;
    void flush();
  });
  // Copy and paste: Ctrl+C copies when something is selected (otherwise it stays the interrupt key), Ctrl+V and
  // Ctrl+Shift+V paste, Ctrl+Shift+C copies. A right click pastes, like Windows Terminal.
  const copySelection = () => {
    const picked = term.getSelection();
    if (!picked) return false;
    void navigator.clipboard.writeText(picked).catch(() => {});
    term.clearSelection();
    return true;
  };
  const pasteClipboard = () => {
    void navigator.clipboard
      .readText()
      .then((text) => {
        if (text) term.paste(text);
      })
      .catch(() => {});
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
      // The browser's own paste would put it in a second time.
      event.preventDefault();
      pasteClipboard();
      return false;
    }
    return true;
  });
  // The wheel scrolls back through what the terminal has shown, also while the program asks for the mouse (the
  // console in between drops mouse input, so the wheel would do nothing).
  term.attachCustomWheelEventHandler((event) => {
    const buffer = term.buffer.active;
    if (buffer.type !== "normal" || buffer.baseY === 0 || event.deltaY === 0) return true;
    term.scrollLines(Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / 40)));
    event.preventDefault();
    return false;
  });
  const rightClick = (event: MouseEvent) => {
    event.preventDefault();
    if (!copySelection()) pasteClipboard();
  };
  host.addEventListener("contextmenu", rightClick);
  const sized = term.onResize(({ cols, rows }) => {
    if (session) void commands.shellResize(session, cols, rows).catch(() => {});
  });
  const watch = new ResizeObserver(() => {
    // Away from the screen (no size): keep the last size until it's shown again.
    if (!host.isConnected || !host.clientWidth || !host.clientHeight) return;
    try {
      fit.fit();
    } catch {
      // Fit again on the next change.
    }
  });
  watch.observe(host);
  // Korean and other IMEs draw the letter being put together at the terminal's cursor, which a program that draws
  // its own cursor leaves wherever its last redraw stopped. Move it to the drawn cursor (an inverted cell).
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
        // Already running, drawn at another size: replaying what it printed would land in the wrong places. Size it
        // to this terminal instead and nudge the width, so the console and the program draw the whole screen again.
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
    // An attached terminal only shows a program something else owns; it keeps running.
    if (session && !attach) void commands.shellClose(session);
    offs.forEach((off) => off());
    typed.dispose();
    sized.dispose();
    watch.disconnect();
    unplace();
    host.removeEventListener("contextmenu", rightClick);
    colors.removeEventListener("change", recolor);
    host.remove();
    // xterm still has a frame queued right after opening (React opens twice in development); disposing in the
    // same frame makes that callback read a renderer that's gone.
    window.requestAnimationFrame(() => window.setTimeout(() => term.dispose(), 0));
  };
  return live;
}

/**
 * One terminal on a pseudo terminal the app opened (`shell-output`/`shell-exit` events, `shell*` calls).
 * `start` opens it at the given size and resolves its session id; a new `round` opens a fresh one.
 * With `keep`, leaving the screen doesn't close it: the next terminal with the same `keep` and `round` picks it
 * up where it was. `dropTerminal(keep)` closes it for good.
 */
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
  /** `start` names a session that is already running (and stays running when this closes); it draws again at this size. */
  attach?: boolean;
  /** The program draws its own cursor, so the terminal's stays hidden. */
  hideCursor?: boolean;
  /** The user typed into it. */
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
          // Fit on the next change.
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
      // Still kept: only take it off this screen. Another screen may have picked it up already.
      if (kept.get(keep) !== mine) return;
      mine.onEnded = () => {};
      if (mine.host.parentElement === parent) mine.host.remove();
    };
  }, [round, keep, onError, attach, hideCursor]);

  return <div className={className} ref={box} />;
}
