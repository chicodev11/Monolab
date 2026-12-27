import { collab, getSyncedVersion, receiveUpdates, sendableUpdates, type Update } from "@codemirror/collab";
import { ChangeSet, Compartment, StateEffect, StateField, Text, Transaction, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { call, listenTo, onMonolink } from "../bridge";
import { cleanLivePath as clean, liveKey as keyOf, liveSessions as sessions } from "../liveSessions";
import { faceOf, loadFaces, personColor, personName } from "./people";

export type LiveTarget = { serverId: string; path: string; role?: string };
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

type Remote = { who: string; anchor: number; head: number; seen: number; moved: number };
const setRemote = StateEffect.define<{ id: string; one: Remote | null }>();
const dropQuiet = StateEffect.define<number>();

class Caret extends WidgetType {
  constructor(
    readonly serverId: string,
    readonly who: string,
    readonly moved: number,
    readonly below: boolean,
    readonly avatar: string,
  ) {
    super();
  }
  eq(other: Caret) {
    return other.who === this.who && other.moved === this.moved && other.below === this.below && other.avatar === this.avatar;
  }
  toDOM() {
    const label = personName(this.serverId, this.who);
    const color = personColor(this.who);
    const caret = document.createElement("span");
    caret.className = this.below ? "cm-live-caret below" : "cm-live-caret";
    caret.style.borderLeftColor = color;
    caret.setAttribute("aria-label", label);
    const name = document.createElement("span");
    name.className = "cm-live-name";
    name.style.backgroundColor = color;
    if (this.avatar) {
      const face = document.createElement("img");
      face.src = this.avatar;
      face.alt = "";
      name.appendChild(face);
    }
    name.appendChild(document.createTextNode(label));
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
});

function drawRemote(serverId: string) {
  return EditorView.decorations.compute([remoteField], (state): DecorationSet => {
    const marks = [];
    for (const one of state.field(remoteField).values()) {
      const from = Math.min(one.anchor, one.head);
      const to = Math.max(one.anchor, one.head);
      if (from < to) {
        marks.push(Decoration.mark({ class: "cm-live-pick", attributes: { style: "background-color: " + personColor(one.who) + "33" } }).range(from, to));
      }
      const below = state.doc.lineAt(one.head).number === 1;
      const widget = new Caret(serverId, one.who, one.moved, below, faceOf(serverId, one.who)?.avatar ?? "");
      marks.push(Decoration.widget({ widget, side: 1 }).range(one.head));
    }
    return Decoration.set(marks, true);
  });
}

const look = EditorView.theme({
  ".cm-live-caret": { position: "relative", marginLeft: "-1px", borderLeft: "2px solid", pointerEvents: "auto" },
  ".cm-live-name": {
    position: "absolute",
    bottom: "100%",
    left: "-2px",
    zIndex: "5",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "1px 6px 1px 4px",
    borderRadius: "6px 6px 6px 0",
    color: "#111",
    fontFamily: "var(--sans)",
    fontSize: "11px",
    fontWeight: "600",
    lineHeight: "16px",
    whiteSpace: "nowrap",
    opacity: "0",
    animation: "live-name-fade 2.6s",
    pointerEvents: "none",
  },
  ".cm-live-name img": { width: "14px", height: "14px", borderRadius: "50%", objectFit: "cover" },
  ".cm-live-caret.below .cm-live-name": { bottom: "auto", top: "100%", borderRadius: "0 6px 6px 6px" },
  ".cm-live-caret:hover .cm-live-name": { opacity: "1" },
});

const linesOf = (text: string) => Text.of(text.split("\n"));
const pairStart = (code: number) => (code & 0xfc00) === 0xd800;
const pairEnd = (code: number) => (code & 0xfc00) === 0xdc00;

export function smallestChange(from: string, to: string): { from: number; to: number; insert: string } {
  const most = Math.min(from.length, to.length);
  let head = 0;
  while (head < most && from.charCodeAt(head) === to.charCodeAt(head)) head += 1;
  if (head && pairStart(from.charCodeAt(head - 1))) head -= 1;
  let tail = 0;
  while (tail < most - head && from.charCodeAt(from.length - 1 - tail) === to.charCodeAt(to.length - 1 - tail)) tail += 1;
  if (tail && pairEnd(from.charCodeAt(from.length - tail))) tail -= 1;
  return { from: head, to: from.length - tail, insert: to.slice(head, to.length - tail) };
}

function changeBetween(from: string, to: string): ChangeSet {
  const one = smallestChange(from, to);
  return ChangeSet.of({ from: one.from, to: one.to, insert: linesOf(one.insert) }, from.length);
}

function parse(updates: readonly Wire[]): Update[] {
  return updates.map((one) => ({ clientID: one.clientID, changes: ChangeSet.fromJSON(one.changes) }));
}

function plain(state: EditorState): string {
  return state.doc.toString();
}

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
  let joinTimer = 0;
  let joining = false;
  let attached = false;
  let failures = 0;
  let base = Text.empty;
  let cursorTimer = 0;
  let lastCursor = "";
  const stops: (() => void)[] = [];

  const synced = () => getSyncedVersion(view.state);

  function unsent(): ChangeSet | null {
    const mine = attached ? sendableUpdates(view.state) : [];
    return mine.length ? mine.map((one) => one.changes).reduce((all, one) => all.compose(one)) : null;
  }

  function setDoc(doc: string) {
    const now = plain(view.state);
    if (doc === now) return;
    const one = smallestChange(now, doc);
    view.dispatch({
      changes: { from: one.from, to: one.to, insert: linesOf(one.insert) },
      annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
    });
  }

  function adopt(doc: string, version: number, before: string, mine: ChangeSet | null) {
    let again: ChangeSet | null = null;
    let anchor = view.state.selection.main.anchor;
    let head = view.state.selection.main.head;
    if (mine && !mine.empty && doc !== plain(view.state)) {
      const theirs = changeBetween(before, doc);
      again = mine.map(theirs);
      const over = theirs.map(mine, true);
      anchor = over.mapPos(anchor);
      head = over.mapPos(head);
    }
    view.dispatch({ effects: slot.reconfigure([]) });
    setDoc(doc);
    attach(version);
    base = linesOf(doc);
    joined = true;
    waitFor = -1;
    if (again) view.dispatch({ changes: again, selection: { anchor, head } });
    scheduleCursor();
  }

  function attach(version: number) {
    view.dispatch({
      effects: slot.reconfigure([
        collab({ startVersion: version, clientID }),
        remoteField,
        drawRemote(target.serverId),
        look,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && update.transactions.some((one) => !one.annotation(Transaction.remote))) schedulePush();
          if (update.selectionSet || update.docChanged) scheduleCursor();
        }),
      ]),
    });
    attached = true;
  }

  async function join() {
    if (joining || gone) return;
    joining = true;
    joined = false;
    try {
      const sent = plain(view.state);
      const answer = await step<Joined>(target, "join", { clientID, text: sent });
      if (gone) return;
      canEdit = answer.canEdit;
      failures = 0;
      onRole(canEdit);
      if (attached && answer.doc !== sent) adopt(answer.doc, answer.version, base.toString(), unsent());
      else adopt(answer.doc, answer.version, sent, changeBetween(sent, plain(view.state)));
    } catch {
      if (!gone && !joinTimer) {
        joinTimer = window.setTimeout(() => {
          joinTimer = 0;
          void join();
        }, wait());
      }
    } finally {
      joining = false;
    }
  }

  function wait() {
    failures += 1;
    return Math.min(500 * 2 ** failures, 10_000);
  }

  function apply(start: number, updates: readonly Wire[]) {
    if (!joined || gone) return;
    const now = synced();
    if (start > now) {
      void pull().catch(() => {});
      return;
    }
    const fresh = updates.slice(now - start);
    if (!fresh.length) return;
    for (let from = 0; from < fresh.length; ) {
      const author = fresh[from].clientID;
      let to = from + 1;
      while (to < fresh.length && fresh[to].clientID === author) to += 1;
      const run = parse(fresh.slice(from, to));
      from = to;
      const one = author === clientID ? undefined : view.state.field(remoteField).get(author);
      const received = receiveUpdates(view.state, run);
      for (const update of run) base = update.changes.apply(base);
      view.dispatch(received);
      if (one) {
        const at = Date.now();
        const moved = { ...one, anchor: received.changes.mapPos(one.anchor, 1), head: received.changes.mapPos(one.head, 1), seen: at, moved: at };
        view.dispatch({ effects: setRemote.of({ id: author, one: moved }) });
      }
    }
    if (waitFor >= 0 && synced() >= waitFor) {
      waitFor = -1;
      window.clearTimeout(pushTimer);
      pushTimer = 0;
    }
    if (sendableUpdates(view.state).length) schedulePush();
    scheduleCursor();
  }

  async function pull() {
    if (!joined || gone) return;
    const answer = await step<Pulled>(target, "pull", { clientID, version: synced() });
    if (gone) return;
    if (answer.gone) {
      await join();
      return;
    }
    if (answer.reset) {
      adopt(answer.doc ?? "", answer.version, base.toString(), unsent());
      return;
    }
    apply(answer.version, answer.updates ?? []);
  }

  function schedulePush(after = 60) {
    if (!canEdit || pushTimer) return;
    pushTimer = window.setTimeout(() => {
      pushTimer = 0;
      void push();
    }, after);
  }

  async function push() {
    if (!joined || gone || pushing || !canEdit) return;
    if (waitFor >= 0 && synced() < waitFor) {
      pushTimer = window.setTimeout(() => {
        pushTimer = 0;
        if (waitFor >= 0 && synced() < waitFor) void pull().catch(() => {}).then(() => schedulePush());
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
      failures = 0;
      if (answer.gone) await join();
      else if (answer.ok) waitFor = synced() < version + updates.length ? version + updates.length : -1;
      else await pull();
    } catch {
      const after = wait();
      const heard = await pull().then(
        () => true,
        () => false,
      );
      if (heard && failures >= 3) {
        canEdit = false;
        if (!gone) onRole(false);
      }
      pushing = false;
      if (!gone && sendableUpdates(view.state).length) schedulePush(after);
      return;
    }
    pushing = false;
    if (!gone && sendableUpdates(view.state).length) schedulePush();
  }

  function scheduleCursor() {
    if (cursorTimer) return;
    cursorTimer = window.setTimeout(() => {
      cursorTimer = 0;
      if (!joined || gone) return;
      const back = unsent()?.invertedDesc;
      const main = view.state.selection.main;
      const anchor = back ? back.mapPos(main.anchor) : main.anchor;
      const head = back ? back.mapPos(main.head) : main.head;
      const now = [synced(), anchor, head].join(":");
      if (now === lastCursor) return;
      lastCursor = now;
      void step(target, "cursor", { clientID, version: synced(), anchor, head }).catch(() => {});
    }, 150);
  }

  loadFaces(target.serverId);
  void listenTo<LiveEvent>("file-live", (event) => {
    if (event.serverId === target.serverId && event.path === clean(target.path)) apply(event.version, event.updates);
  }).then((stop) => (gone ? stop() : stops.push(stop)));
  void listenTo<CursorEvent>("file-live-cursor", (event) => {
    if (gone || !joined || event.serverId !== target.serverId || event.path !== clean(target.path) || event.clientID === clientID) return;
    if (event.head < 0) {
      view.dispatch({ effects: setRemote.of({ id: event.clientID, one: null }) });
      return;
    }
    const known = view.state.field(remoteField).get(event.clientID);
    if (known && event.version < synced()) return;
    const mine = unsent();
    const place = (at: number) => (mine ? mine.mapPos(Math.min(at, mine.length)) : Math.min(at, view.state.doc.length));
    const at = Date.now();
    const anchor = place(event.anchor);
    const head = place(event.head);
    const still = known && known.anchor === anchor && known.head === head;
    view.dispatch({ effects: setRemote.of({ id: event.clientID, one: { who: event.who, anchor, head, seen: at, moved: still ? known.moved : at } }) });
    if (!known) {
      lastCursor = "";
      scheduleCursor();
    }
  }).then((stop) => (gone ? stop() : stops.push(stop)));
  void listenTo<SavedEvent>("file-live-saved", (event) => {
    if (gone || !joined || event.serverId !== target.serverId || event.path !== clean(target.path)) return;
    if (event.version === synced() && !sendableUpdates(view.state).length) onSaved(view.state.sliceDoc());
  }).then((stop) => (gone ? stop() : stops.push(stop)));

  const beat = window.setInterval(() => {
    void pull().catch(() => {});
    if (!joined) return;
    view.dispatch({ effects: dropQuiet.of(Date.now() - 90_000) });
    lastCursor = "";
    scheduleCursor();
  }, 30_000);

  sessions.set(key, {
    saved: () => {
      if (joined && !sendableUpdates(view.state).length) void step(target, "saved", { clientID, version: synced() }).catch(() => {});
    },
  });

  void join();

  return () => {
    gone = true;
    window.clearInterval(beat);
    window.clearTimeout(pushTimer);
    window.clearTimeout(joinTimer);
    window.clearTimeout(cursorTimer);
    stops.forEach((stop) => stop());
    sessions.delete(key);
    void step(target, "leave", { clientID }).catch(() => {});
  };
}
