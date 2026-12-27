import { EditorView } from "@codemirror/view";
import { Compartment, EditorState } from "@codemirror/state";
import { ChangeSet, Text } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";

type Wire = { clientID: string; changes: unknown };
const host = { doc: Text.of([""]), version: 0, log: [] as Wire[], members: new Set<string>() };
const listeners = new Map<string, ((payload: unknown) => void)[]>();
let delay = 0;
const calls: string[] = [];
const later = (value: unknown) => new Promise<string>((done) => setTimeout(() => done(JSON.stringify(value)), delay));

let offline = false;
let dropLive = false;
function emit(event: string, payload: unknown) {
  if (dropLive && event === "file-live") return;
  for (const one of listeners.get(event) ?? []) setTimeout(() => one(payload), delay);
}

vi.mock("../bridge", () => ({
  onMonolink: false,
  onWeb: false,
  listenTo: async (event: string, handler: (payload: unknown) => void) => {
    listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    return () => listeners.set(event, (listeners.get(event) ?? []).filter((one) => one !== handler));
  },
  call: async (_command: string, raw: { id: string; path: string; op: string; body: string }) => {
    const args = { ...raw, path: raw.path.replace(/^\/+/, "") };
    const body = JSON.parse(args.body);
    calls.push(args.op + ":" + (body.version ?? ""));
    switch (args.op) {
      case "join":
        if (offline) throw new Error("offline");
        if (!host.members.size) host.doc = Text.of(String(body.text).split("\n"));
        host.members.add(body.clientID);
        return later({ version: host.version, doc: host.doc.toString(), canEdit: true });
      case "push": {
        if (offline) throw new Error("offline");
        if (!host.members.has(body.clientID)) return later({ ok: false, gone: true });
        if (body.version !== host.version) return later({ ok: false });
        const start = host.version;
        for (const update of body.updates as Wire[]) {
          host.doc = ChangeSet.fromJSON(update.changes).apply(host.doc);
          host.log.push(update);
          host.version += 1;
        }
        emit("file-live", { serverId: args.id, path: args.path, version: start, updates: body.updates });
        return later({ ok: true });
      }
      case "cursor":
        emit("file-live-cursor", { serverId: args.id, path: args.path, who: "@" + body.clientID, clientID: body.clientID, version: body.version, anchor: body.anchor, head: body.head });
        return later({ ok: true });
      case "pull":
        if (offline) throw new Error("offline");
        if (!host.members.has(body.clientID)) return later({ gone: true });
        return later({ version: body.version, updates: host.log.slice(body.version) });
      case "saved":
        if (body.version === host.version) emit("file-live-saved", { serverId: args.id, path: args.path, version: host.version, by: "host" });
        return later({ ok: true });
      default:
        return later({ ok: true });
    }
  },
}));

const { smallestChange, startLive } = await import("./liveFile");

function editor(text: string) {
  const slot = new Compartment();
  const view = new EditorView({ state: EditorState.create({ doc: text, extensions: [slot.of([])] }) });
  const saved: string[] = [];
  const stop = startLive(view, slot, { serverId: "s", path: "/config.yml" }, (one) => saved.push(one), () => {});
  return { view, stop, saved };
}

const settle = async () => {
  for (let round = 0; round < 40; round += 1) await new Promise((done) => setTimeout(done, 25));
};

afterEach(() => {
  host.doc = Text.of([""]);
  host.version = 0;
  host.log = [];
  host.members.clear();
  listeners.clear();
  dropLive = false;
  offline = false;
  calls.length = 0;
});

describe("live editing", { timeout: 40_000 }, () => {
  it("brings a late window the shared text and keeps typing from both sides in one order", async () => {
    delay = 5;
    const amy = editor("motd: hello\nport: 25565");
    await settle();
    amy.view.dispatch({ changes: { from: 11, insert: " world" } });
    const bob = editor("motd: hello\nport: 25565");
    await settle();
    expect(bob.view.state.doc.toString()).toBe("motd: hello world\nport: 25565");
    amy.view.dispatch({ changes: { from: 0, insert: "# amy\n" } });
    bob.view.dispatch({ changes: { from: bob.view.state.doc.length, insert: "\nmax-players: 20" } });
    await settle();
    const expected = "# amy\nmotd: hello world\nport: 25565\nmax-players: 20";
    expect(host.doc.toString()).toBe(expected);
    expect(amy.view.state.doc.toString()).toBe(expected);
    expect(bob.view.state.doc.toString()).toBe(expected);
    amy.stop();
    bob.stop();
  });

  it("tells everyone in step when the file was saved", async () => {
    delay = 0;
    const amy = editor("a");
    const bob = editor("a");
    await settle();
    amy.view.dispatch({ changes: { from: 1, insert: "b" } });
    await settle();
    const { liveSaved } = await import("../liveSessions");
    liveSaved("s", "config.yml");
    await settle();
    expect(bob.saved).toEqual(["ab"]);
    amy.stop();
    bob.stop();
  });

  const carets = (view: EditorView) => [...view.dom.querySelectorAll(".cm-live-caret")].map((one) => view.posAtDOM(one));

  it("shows each other's caret where it really is, also to a late window and after typing", async () => {
    delay = 5;
    const amy = editor("one\ntwo\nthree");
    await settle();
    amy.view.dispatch({ selection: { anchor: 5 } });
    await settle();
    const bob = editor("one\ntwo\nthree");
    await settle();
    expect(carets(bob.view)).toEqual([5]);
    bob.view.dispatch({ selection: { anchor: 8 } });
    for (const letter of "hello") {
      const at = bob.view.state.selection.main.head;
      bob.view.dispatch({ changes: { from: at, insert: letter }, selection: { anchor: at + 1 } });
      amy.view.dispatch({ changes: { from: 0, insert: "#" } });
      await new Promise((done) => setTimeout(done, 30));
    }
    await settle();
    expect(amy.view.state.doc.toString()).toBe("#####one\ntwo\nhellothree");
    expect(bob.view.state.doc.toString()).toBe(amy.view.state.doc.toString());
    expect(carets(amy.view)).toEqual([bob.view.state.selection.main.head]);
    expect(carets(bob.view)).toEqual([amy.view.state.selection.main.head]);
    amy.stop();
    bob.stop();
  });

  it("keeps what was typed while the connection was gone", async () => {
    delay = 2;
    const amy = editor("one\ntwo");
    const bob = editor("one\ntwo");
    await settle();
    offline = true;
    bob.view.dispatch({ changes: { from: 7, insert: " bob" }, selection: { anchor: 11 } });
    await settle();
    host.doc = Text.of(["amy one", "two"]);
    host.log.push({ clientID: "x", changes: [[0, "amy "], 7] });
    host.version += 1;
    for (const id of [...host.members].slice(1)) host.members.delete(id);
    offline = false;
    for (let round = 0; round < 5; round += 1) await settle();
    expect(bob.view.state.doc.toString()).toBe("amy one\ntwo bob");
    expect(host.doc.toString()).toBe("amy one\ntwo bob");
    expect(bob.view.state.selection.main.head).toBe(15);
    amy.stop();
    bob.stop();
  });

  it("changes only the part that differs and never splits an emoji", () => {
    expect(smallestChange("a\nb\nc", "a\nX\nc")).toEqual({ from: 2, to: 3, insert: "X" });
    expect(smallestChange("a😀b", "a😁b")).toEqual({ from: 1, to: 3, insert: "😁" });
    expect(smallestChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
  });

  it("catches up by pulling when change events are lost", async () => {
    delay = 2;
    dropLive = true;
    const amy = editor("x");
    const bob = editor("x");
    await settle();
    amy.view.dispatch({ changes: { from: 1, insert: "1" } });
    bob.view.dispatch({ changes: { from: 0, insert: "2" } });
    for (let round = 0; round < 4; round += 1) await settle();
    amy.view.dispatch({ changes: { from: 0, insert: "a" } });
    for (let round = 0; round < 3; round += 1) await settle();
    bob.view.dispatch({ changes: { from: bob.view.state.doc.length, insert: "b" } });
    for (let round = 0; round < 6; round += 1) await settle();
    expect(host.doc.toString().length).toBe(5);
    expect(bob.view.state.doc.toString()).toBe(host.doc.toString());
    expect(host.doc.toString().startsWith(amy.view.state.doc.toString())).toBe(true);
    amy.stop();
    bob.stop();
  });
});
