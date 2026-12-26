import { tellProblem } from "../../lib/problem";
import { copyText } from "../../lib/ui/copy";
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

type Live = { dispose: () => void };

function openLive(
  parent: HTMLElement,
  start: (cols: number, rows: number) => Promise<string>,
  onEnded: (message: string | null) => void,
  onError: (message: string) => void,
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
    theme: themeOf(parent),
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
  const copySelection = () => {
    const picked = term.getSelection();
    if (!picked) return false;
    void copyText(picked).catch(tellProblem);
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
  const colors = window.matchMedia("(prefers-color-scheme: dark)");
  const recolor = () => {
    term.options.theme = themeOf(host.parentElement ?? host);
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
      onEnded(event.payload.message || tr("The shell ended."));
    }));
    if (gone) return;
    try {
      const opened = await start(term.cols, term.rows);
      if (gone) {
        void commands.shellClose(opened);
        return;
      }
      session = opened;
      if (host.isConnected) term.focus();
    } catch (cause) {
      onEnded(String(cause));
      onError(String(cause));
    }
  })();

  const dispose = () => {
    gone = true;
    if (session) void commands.shellClose(session);
    offs.forEach((off) => off());
    typed.dispose();
    sized.dispose();
    watch.disconnect();
    host.removeEventListener("contextmenu", rightClick);
    colors.removeEventListener("change", recolor);
    host.remove();
    window.requestAnimationFrame(() => window.setTimeout(() => term.dispose(), 0));
  };
  return { dispose };
}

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
    const parent = box.current;
    if (!parent) return;
    const ended = (message: string | null) => endedRef.current(message);
    ended(null);
    const live = openLive(parent, (cols, rows) => startRef.current(cols, rows), ended, onError);
    return () => live.dispose();
  }, [round, onError]);

  return <div className={className} ref={box} />;
}
