import { beforeEach, describe, expect, it } from "vitest";
import { clearNarrow, entryOf, hideLines, isNarrowed, likeness, narrowLogs, narrowOf, playerOf, playersOf, setNarrow, sourceOf, sourcesOf } from "./logNarrow";

const NONE = { source: "", player: "", hide: [] };
const rows = [
  "[12:27:10] [main/INFO]: Loading 2 mods:",
  "\t- create 1.0",
  "[12:27:26] [Server thread/INFO]: [com.zurrtum.create.Create] Belt moved 3",
  "[12:44:19] [Server thread/INFO]: System chat: Alex_1 joined the game",
  "[12:55:54] [Server thread/INFO]: <Alex_1> hi there",
  "[12:59:06] [Server thread/INFO]: Player Alex_1 standing on air - force-sending blocks below",
  "[13:00:00] [Server thread/ERROR]: [Jade] Error executing task",
  "\tat a.b.C(C.java:1)",
  "[13:01:00] [Server thread/INFO]: Alex_12 left the game",
].map((line) => ({ line, stream: "stdout" }));
const lines = (list: readonly { line: string }[]) => list.map((one) => rows.findIndex((row) => row.line === one.line));

describe("who wrote a line", () => {
  it("names the mod the short way", () => {
    expect(sourcesOf(rows)).toEqual(["Create", "Jade"]);
    expect(sourceOf("[12:00:00] [main/INFO]: (Iris) Ready to go")).toBe("Iris");
    expect(sourceOf("[12:00:00.123] [main/INFO] [net.minecraft.server.MinecraftServer/]: Done")).toBeNull();
    expect(sourceOf("[12:00:00] [Server thread/INFO]: [Not Secure] <Alex> hi")).toBeNull();
    expect(sourceOf("[12:04:11 INFO]: [Essentials] Loaded 30 kits")).toBe("Essentials");
  });
  it("finds players", () => {
    expect(playersOf(rows)).toEqual(["Alex_1", "Alex_12"]);
    expect(playerOf("[12:00:00] [Server thread/INFO]: [Not Secure] <Alex> hi")).toBe("Alex");
    expect(playerOf("[12:00:00] [Server thread/INFO]: Sam[/127.0.0.1:5000] logged in with entity id 4")).toBe("Sam");
    expect(playerOf("19:33:00  INFO <Sam> hello")).toBe("Sam");
  });
});

describe("narrowLogs", () => {
  it("leaves everything alone without a filter", () => {
    expect(narrowLogs(rows, NONE)).toBe(rows);
  });
  it("keeps the stack under its line", () => {
    expect(lines(narrowLogs(rows, { ...NONE, source: "Jade" }))).toEqual([6, 7]);
    expect(lines(narrowLogs(rows, { ...NONE, hide: ["ERROR EXECUTING"] }))).toEqual([0, 1, 2, 3, 4, 5, 8]);
    expect(lines(narrowLogs(rows, NONE, "12:59", "13:00"))).toEqual([5, 6, 7]);
  });
  it("matches the whole player name", () => {
    expect(lines(narrowLogs(rows, { ...NONE, player: "Alex_1" }))).toEqual([3, 4, 5]);
  });
  it("shows sent commands only when nothing is picked", () => {
    const sent = { line: "say hi", stream: "input" };
    expect(narrowLogs([...rows, sent], { ...NONE, hide: ["belt"] })).toContain(sent);
    expect(narrowLogs([...rows, sent], { ...NONE, source: "Jade" })).not.toContain(sent);
  });
});

describe("hiding lines like one", () => {
  it("leaves out names and numbers", () => {
    expect(likeness(rows[5].line, ["Alex_1"])).toBe("standing on air - force-sending blocks below");
    expect(likeness("[12:00:00] [Server thread/INFO]: Alex moved too quickly! 1.5,2.0,3", ["Alex"])).toBe("moved too quickly!");
    expect(likeness("[12:00:00] [Server thread/INFO]: ok 12", [])).toBe("ok 12");
  });
  it("uses the line a stack belongs to", () => {
    expect(entryOf(rows, rows[7])).toBe(rows[6]);
  });
});

describe("what is kept per server", () => {
  beforeEach(() => clearNarrow("a"));
  it("remembers hidden text once and skips one letter", () => {
    expect(hideLines("a", " Belt moved ")).toBe(true);
    hideLines("a", "belt MOVED");
    expect(hideLines("a", "x")).toBe(false);
    expect(narrowOf("a").hide).toEqual(["Belt moved"]);
    expect(localStorage.getItem("monolab.hiddenLogLines")).toBe('{"a":["Belt moved"]}');
    expect(isNarrowed(narrowOf("b"))).toBe(false);
    setNarrow("a", { player: "Sam" });
    clearNarrow("a");
    expect(isNarrowed(narrowOf("a"))).toBe(false);
    expect(localStorage.getItem("monolab.hiddenLogLines")).toBe("{}");
  });
});
