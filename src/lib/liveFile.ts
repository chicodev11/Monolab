import { collab, getSyncedVersion, receiveUpdates, sendableUpdates, type Update } from "@codemirror/collab";
import { ChangeSet, Compartment, StateEffect, StateField, Text, Transaction, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { call, listenTo, onMonolink } from "./bridge";
import { cleanLivePath as clean, liveKey as keyOf, liveSessions as sessions } from "./liveSessions";
import { tr } from "./i18n";

/**
 * F2 live: several windows edit one text file together. The host keeps the document and orders every change
 * (live_file.rs); this side is @codemirror/collab plus the others' cursors. A change made on an older version is
 * turned away; then this window pulls what it missed, collab rebases its own edits on top, and it sends them again.
 * Saving stays the normal Save; a save at the current version tells everyone the file is saved.
 */

export type LiveTarget = { serverId: string; path: string };
type Wire = { clientID: string; changes: unknown };
type Pushed = { ok?: boolean; gone?: boolean };
type Pulled = { gone?: boolean; reset?: boolean; doc?: string; version: number; updates?: Wire[] };
type Joined = { version: number; doc: string; canEdit: boolean };
type LiveEvent = { serverId: string; path: string; version: number; updates: Wire[] };
type CursorEvent = { serverId: string; path: string; who: string; clientID: string; version: number; anchor: number; head: number };
type SavedEvent = { serverId: string; path: string; version: number; by: string };

function step<T>(target: LiveTarget, op: string, body: Record<string, unknown>): Promise<T> {
  return onMonolink
    ? call<T>("__live", { id: target.serverId, path: target.path, op, ...body })
    : call<string>("live_file", { id: target.serverId, path: target.path, op, body: JSON.stringify(body) }).then((text) => JSON.parse(text) as T);
}

const COLORS = ["#e85d75", "#4d96ff", "#6bcb77", "#ffb84c", "#9d4edd", "#00b4d8", "#f28482", "#43aa8b"];

/** The same colour for the same person on every screen. */
export function colorOf(who: string): string {
  let hash = 0;
  for (const char of who) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length];
}

/** How a name reads on a cursor: the host's own window is "the host". */
function nameOf(who: string): string {
  return who === "host" ? tr("the host") : who;
}

type Remote = { who: string; anchor: number; head: number; seen: number };
const setRemote = StateEffect.define<{ id: string; one: Remote | null }>();
const dropQuiet = StateEffect.define<number>();

class Caret extends WidgetType {
  constructor(readonly who: string) {
    super();
  }
  eq(other: Caret) {
    return other.who === this.who;
  }
  toDOM() {
    const caret = document.createElement("span");
    caret.className = "cm-live-caret";
    caret.style.borderLeftColor = colorOf(this.who);
    caret.setAttribute("data-tip", nameOf(this.who));
    caret.setAttribute("aria-label", nameOf(this.who));
    const name = document.createElement("span");
    name.className = "cm-live-name";
    name.style.backgroundColor = colorOf(this.who);
    name.textContent = nameOf(this.who);
    caret.appendChild(name);
    return caret;
  }
  ignoreEvent() {
    return false;
  }
}

const remoteField = StateField.define<ReadonlyMap<string, Remote>>({
  create: () => new Map(),
  update(value, transaction) {
    let next = value;
    if (transaction.docChanged && value.size) {
      const moved = new Map<string, Remote>();
      for (const [id, one] of value) {
        moved.set(id, { ...one, anchor: transaction.changes.mapPos(one.anchor), head: transaction.changes.mapPos(one.head) });
      }
      next = moved;
    }
    for (const effect of transaction.effects) {
      if (effect.is(setRemote)) {
        const changed = new Map(next);
        if (effect.value.one) changed.set(effect.value.id, effect.value.one);
        else changed.delete(effect.value.id);
        next = changed;
      } else if (effect.is(dropQuiet)) {
        next = new Map([...next].filter(([, one]) => one.seen >= effect.value));
      }
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (remote): DecorationSet => {
      const marks = [];
      for (const one of remote.values()) {
        const from = Math.min(one.anchor, one.head);
        const to = Math.max(one.anchor, one.head);
        if (from < to) {
          marks.push(Decoration.mark({ class: "cm-live-pick", attributes: { style: "background-color: " + colorOf(one.who) + "33" } }).range(from, to));
        }
        marks.push(Decoration.widget({ widget: new Caret(one.who), side: 1 }).range(one.head));
      }
      return Decoration.set(marks, true);
    }),
});

const look = EditorView.theme({
  ".cm-live-caret": { position: "relative", marginLeft: "-1px", borderLeft: "2px solid", pointerEvents: "auto" },
  ".cm-live-name": {
    position: "absolute",
    bottom: "100%",
    left: "-2px",
    padding: "0 4px",
    borderRadius: "3px 3px 3px 0",
    color: "#111",
    fontFamily: "var(--sans)",
    fontSize: "10.5px",
    lineHeight: "15px",
    whiteSpace: "nowrap",
    opacity: "0",
    transition: "opacity 120ms",
    pointerEvents: "none",
  },
  ".cm-live-caret:hover .cm-live-name": { opacity: "1" },
});

function parse(updates: readonly Wire[]): Update[] {
  return updates.map((one) => ({ clientID: one.clientID, changes: ChangeSet.fromJSON(one.changes) }));
}

/** The document as the host keeps it: a plain newline between lines whatever the file uses. */
function plain(state: EditorState): string {
  return state.doc.toString();
}


/**
 * Joins the live session of target with this editor and keeps it in step until the returned function is called.
 * slot must be an empty compartment of the editor. onSaved gets the editor's text when someone saved the
 * version this window shows; onRole says whether this window may change the file (false: it still follows).
 */
export function startLive(
  view: EditorView,
  slot: Compartment,
  target: LiveTarget,
  onSaved: (text: string) => void,
  onRole: (canEdit: boolean) => void,
): () => void {
  const clientID = crypto.randomUUID();
  const key = keyOf(target.serverId, target.path);
  let gone = false;
  let joined = false;
  let canEdit = false;
  let pushing = false;
  let waitFor = -1;
  let pushTimer = 0;
  let cursorTimer = 0;
  let lastCursor = "";
  const stops: (() => void)[] = [];

  const synced = () => getSyncedVersion(view.state);

  function setDoc(doc: string) {
    if (doc === plain(view.state)) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: Text.of(doc.split("\n")) },
      annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
    });
  }

  function attach(version: number) {
    view.dispatch({
      effects: slot.reconfigure([
        collab({ startVersion: version, clientID }),
        remoteField,
        look,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && update.transactions.some((one) => !one.annotation(Transaction.remote))) schedulePush();
          if (update.selectionSet || update.docChanged) scheduleCursor();
        }),
      ]),
    });
  }

  async function join() {
    const answer = await step<Joined>(target, "join", { clientID, text: plain(view.state) });
    if (gone) return;
    canEdit = answer.canEdit;
    onRole(canEdit);
    view.dispatch({ effects: slot.reconfigure([]) });
    setDoc(answer.doc);
    attach(answer.version);
    joined = true;
    waitFor = -1;
    scheduleCursor();
  }

  function apply(start: number, updates: readonly Wire[]) {
    if (!joined || gone) return;
    const now = synced();
    if (start > now) {
      void pull();
      return;
    }
    const fresh = updates.slice(now - start);
    if (!fresh.length) return;
    view.dispatch(receiveUpdates(view.state, parse(fresh)));
    if (waitFor >= 0 && synced() >= waitFor) waitFor = -1;
    if (sendableUpdates(view.state).length) schedulePush();
  }

  async function pull() {
    if (!joined || gone) return;
    const answer = await step<Pulled>(target, "pull", { clientID, version: synced() });
    if (gone) return;
    if (answer.gone) {
      joined = false;
      await join();
      return;
    }
    if (answer.reset) {
      joined = false;
      view.dispatch({ effects: slot.reconfigure([]) });
      setDoc(answer.doc ?? "");
      attach(answer.version);
      joined = true;
      waitFor = -1;
      return;
    }
    apply(answer.version, answer.updates ?? []);
  }

  function schedulePush() {
    if (!canEdit || pushTimer) return;
    pushTimer = window.setTimeout(() => {
      pushTimer = 0;
      void push();
    }, 60);
  }

  async function push() {
    if (!joined || gone || pushing || !canEdit) return;
    // Wait for the last batch to come back; a lost echo is caught by the pull.
    if (waitFor >= 0 && synced() < waitFor) {
      pushTimer = window.setTimeout(() => {
        pushTimer = 0;
        if (waitFor >= 0 && synced() < waitFor) void pull().then(() => schedulePush());
        else void push();
      }, 1500);
      return;
    }
    const updates = sendableUpdates(view.state);
    if (!updates.length) return;
    pushing = true;
    const version = synced();
    try {
      const answer = await step<Pushed>(target, "push", {
        clientID,
        version,
        updates: updates.map((one) => ({ clientID: one.clientID, changes: one.changes.toJSON() })),
      });
      if (gone) return;
      if (answer.gone) {
        joined = false;
        await join();
      } else if (answer.ok) {
        waitFor = version + updates.length;
      } else {
        await pull();
      }
    } catch {
      // A failed send stays unconfirmed and goes again with the next edit or check.
    } finally {
      pushing = false;
    }
    if (!gone && sendableUpdates(view.state).length) schedulePush();
  }

  function scheduleCursor() {
    if (cursorTimer) return;
    cursorTimer = window.setTimeout(() => {
      cursorTimer = 0;
      if (!joined || gone) return;
      const { anchor, head } = view.state.selection.main;
      const now = [synced(), anchor, head].join(":");
      if (now === lastCursor) return;
      lastCursor = now;
      void step(target, "cursor", { clientID, version: synced(), anchor, head }).catch(() => {});
    }, 150);
  }

  void listenTo<LiveEvent>("file-live", (event) => {
    if (event.serverId === target.serverId && event.path === clean(target.path)) apply(event.version, event.updates);
  }).then((stop) => (gone ? stop() : stops.push(stop)));
  void listenTo<CursorEvent>("file-live-cursor", (event) => {
    if (gone || !joined || event.serverId !== target.serverId || event.path !== clean(target.path) || event.clientID === clientID) return;
    const length = view.state.doc.length;
    const one =
      event.head < 0 ? null : { who: event.who, anchor: Math.min(event.anchor, length), head: Math.min(event.head, length), seen: Date.now() };
    view.dispatch({ effects: setRemote.of({ id: event.clientID, one }) });
  }).then((stop) => (gone ? stop() : stops.push(stop)));
  void listenTo<SavedEvent>("file-live-saved", (event) => {
    if (gone || !joined || event.serverId !== target.serverId || event.path !== clean(target.path)) return;
    if (event.version === synced() && !sendableUpdates(view.state).length) onSaved(view.state.sliceDoc());
  }).then((stop) => (gone ? stop() : stops.push(stop)));

  // Every 30 seconds: catch anything missed (and stay a member); forget cursors quiet for 90 seconds.
  const beat = window.setInterval(() => {
    void pull().catch(() => {});
    if (joined) view.dispatch({ effects: dropQuiet.of(Date.now() - 90_000) });
  }, 30_000);

  sessions.set(key, {
    saved: () => {
      if (joined && !sendableUpdates(view.state).length) void step(target, "saved", { clientID, version: synced() }).catch(() => {});
    },
  });

  void join().catch(() => {});

  return () => {
    gone = true;
    window.clearInterval(beat);
    window.clearTimeout(pushTimer);
    window.clearTimeout(cursorTimer);
    stops.forEach((stop) => stop());
    sessions.delete(key);
    void step(target, "leave", { clientID }).catch(() => {});
  };
}
