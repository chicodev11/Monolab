import { describe, expect, it } from "vitest";
import { firstPicks, matchGroups, picksOf } from "./matchMods";

const rows = [
  { id: "a", name: "A", server: { file: "a-1.jar", version: "1" }, instance: { file: "a-2.jar", version: "2" } },
  { id: "b", name: "B", server: null, instance: { file: "b.jar", version: "" } },
  { id: "c", name: "C", server: { file: "c.jar", version: "3" }, instance: null },
];

describe("matching mods", () => {
  it("turns the list around with the target", () => {
    const server = matchGroups(rows, "server");
    expect([server.change[0].from, server.change[0].to, server.add[0].to, server.remove[0].from]).toEqual(["1", "2", "b.jar", "3"]);
    const instance = matchGroups(rows, "instance");
    expect([instance.change[0].to, instance.add[0].key, instance.remove[0].key]).toEqual(["1", "c", "b"]);
  });
  it("never removes anything unless asked", () => {
    const groups = matchGroups(rows, "server");
    expect(picksOf(groups, firstPicks(groups))).toEqual({ take: ["a-2.jar", "b.jar"], remove: [] });
    expect(picksOf(groups, new Set(["c"]))).toEqual({ take: [], remove: ["c.jar"] });
  });
});
