import { describe, expect, it } from "vitest";
import { bareId, gameTime, linked, plainName, playCalendar, playLevel, rootOf, treeSpots } from "./playerData";

describe("names", () => {
  it("turns ids into words", () => {
    expect(bareId("minecraft:stone")).toBe("stone");
    expect(bareId("pack:stone")).toBe("pack:stone");
    expect(plainName("minecraft:zombified_piglin")).toBe("Zombified Piglin");
    expect(plainName("pack:quests/first_step")).toBe("First Step");
  });
});

describe("advancement tree", () => {
  const nodes = [
    { id: "r", parent: "" },
    { id: "a", parent: "r" },
    { id: "b", parent: "r" },
    { id: "a1", parent: "a" },
    { id: "a2", parent: "a" },
    { id: "b1", parent: "b" },
  ];
  it("finds the root and survives loops", () => {
    const byId = new Map(nodes.map((one) => [one.id, one]));
    expect(rootOf("a2", byId)).toBe("r");
    const loop = new Map([["x", { id: "x", parent: "y" }], ["y", { id: "y", parent: "x" }]]);
    expect(rootOf("x", loop)).toBe("x");
  });
  it("never puts two on one spot and centers parents", () => {
    const { spots, columns, rows } = treeSpots("r", nodes);
    expect(spots.size).toBe(6);
    expect(columns).toBe(3);
    expect(rows).toBe(3);
    const seen = [...spots.values()].map((one) => `${one.x},${one.y}`);
    expect(new Set(seen).size).toBe(6);
    expect(spots.get("a")!.y).toBe((spots.get("a1")!.y + spots.get("a2")!.y) / 2);
    expect(Math.min(...[...spots.values()].map((one) => one.y))).toBe(0);
  });
});

describe("times", () => {
  it("reads the game's date", () => {
    expect(gameTime("2026-12-18 10:00:00 +0900")).toBe(Date.parse("2026-12-18T10:00:00+09:00"));
    expect(gameTime("")).toBe(0);
  });
  it("splits a session over midnight", () => {
    const start = new Date(2026, 11, 20, 23, 30).getTime() / 1000;
    const end = new Date(2026, 11, 21, 1, 0).getTime() / 1000;
    const now = new Date(2026, 11, 22, 12, 0).getTime();
    const weeks = playCalendar([{ start, end }], now, 2, 0);
    const days = weeks.flat();
    expect(days.length).toBe(14);
    expect(days.filter((one) => one.seconds).map((one) => one.seconds)).toEqual([1800, 3600]);
    expect(days.filter((one) => one.ahead).length).toBe(4);
  });
  it("grades the time", () => {
    expect([0, 60, 3600, 9000, 90000].map(playLevel)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("linked", () => {
  it("finds the steps before and after one", () => {
    const byId = new Map([["r", ""], ["a", "r"], ["b", "a"], ["c", "r"]].map(([id, parent]) => [id, { id, parent }]));
    expect(linked("b", byId, "before")).toEqual(["r", "a"]);
    expect(linked("a", byId, "after")).toEqual(["b"]);
    expect(linked("r", byId, "after")).toEqual(["a", "b", "c"]);
  });
  it("stops on a loop", () => {
    const byId = new Map([["x", "y"], ["y", "x"]].map(([id, parent]) => [id, { id, parent }]));
    expect(linked("x", byId, "before")).toEqual(["y"]);
  });
});
