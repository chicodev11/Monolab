import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { commands } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

type Output = { session: string; data: string };
type Exit = { session: string; message: string };

function bytesOf(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) out[index] = raw.charCodeAt(index);
  return out;
}

/** Terminal colors from the app's own tokens, so the terminal follows light and dark. */
function themeOf(element: HTMLElement) {
  const style = getComputedStyle(element);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: pick("--raise", "#141414"),
    foreground: pick("--text", "#e8e8e8"),
    cursor: pick("--text", "#e8e8e8"),
    selectionBackground: pick("--line", "#444444"),
  };
}

/**
 * One terminal on a pseudo terminal the app opened (`shell-output`/`shell-exit` events, `shell*` calls).
 * `start` opens it at the given size and resolves its session id; a new `round` opens a fresh one.
 */
export function PtyTerminal({
  start,
  round,
  className,
  onEnded,
  onError,
}: {
  start: (cols: number, rows: number) => Promise<string>;
  round: number;
  className?: string;
  onEnded: (message: string | null) => void;
  onError: (message: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const startRef = useRef(start);
  startRef.current = start;
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;

  useEffect(() => {
    const host = box.current;
    if (!host) return;
    endedRef.current(null);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const term = new Terminal({
      cursorBlink: !reduce,
      // A real fixed-width font: the app's --mono is the UI font, and xterm needs equal cell widths.
      fontFamily: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", Menlo, monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: themeOf(host),
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    let session: string | null = null;
    let gone = false;
    const offs: (() => void)[] = [];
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
      waiting += data;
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
    const rightClick = (event: MouseEvent) => {
      event.preventDefault();
      if (!copySelection()) pasteClipboard();
    };
    host.addEventListener("contextmenu", rightClick);
    const sized = term.onResize(({ cols, rows }) => {
      if (session) void commands.shellResize(session, cols, rows).catch(() => {});
    });
    const watch = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // Hidden or zero size: fit again on the next change.
      }
    });
    watch.observe(host);
    const colors = window.matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => {
      term.options.theme = themeOf(host);
    };
    colors.addEventListener("change", recolor);

    void (async () => {
      const keep = (off: () => void) => (gone ? off() : offs.push(off));
      keep(await listen<Output>("shell-output", (event) => {
        if (event.payload.session === session) term.write(bytesOf(event.payload.data));
      }));
      keep(await listen<Exit>("shell-exit", (event) => {
        if (event.payload.session !== session) return;
        session = null;
        endedRef.current(event.payload.message || tr("The shell ended."));
      }));
      if (gone) return;
      try {
        const opened = await startRef.current(term.cols, term.rows);
        if (gone) {
          void commands.shellClose(opened);
          return;
        }
        session = opened;
        term.focus();
      } catch (cause) {
        endedRef.current(String(cause));
        onError(String(cause));
      }
    })();

    return () => {
      gone = true;
      if (session) void commands.shellClose(session);
      offs.forEach((off) => off());
      typed.dispose();
      sized.dispose();
      watch.disconnect();
      host.removeEventListener("contextmenu", rightClick);
      colors.removeEventListener("change", recolor);
      // xterm still has a frame queued right after opening (React opens twice in development); disposing in the
      // same frame makes that callback read a renderer that's gone.
      window.requestAnimationFrame(() => window.setTimeout(() => term.dispose(), 0));
    };
  }, [round, onError]);

  return <div className={className} ref={box} />;
}
