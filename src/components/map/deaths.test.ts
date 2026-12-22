import { describe, expect, it } from "vitest";
import { deathsIn, mergeDeaths, whenDied } from "./deaths";

const death = (uuid: string, at: number, more = {}) => ({ player: uuid.toUpperCase(), uuid, dimension: "minecraft:overworld", x: 10.4, y: 64, z: -5.6, at, text: "fell", ...more });
const spot = (uuid: string, lastDeath: { dimension: string; x: number; y: number; z: number } | null) => ({ name: uuid, uuid, dimension: "minecraft:overworld", x: 0, y: 0, z: 0, savedAt: 500, lastDeath });

describe("mergeDeaths", () => {
  it("adds a saved last death only when the add-on did not record it", () => {
    const at = { dimension: "minecraft:overworld", x: 10, y: 64, z: -6 };
    const marks = mergeDeaths([death("a", 900)], [spot("A", at), spot("b", at), spot("c", null), spot("a", { ...at, x: 300 })]);
    expect(marks.map((one) => [one.uuid, one.at, one.x])).toEqual([["a", 900, 10.4], ["b", null, 10.5], ["a", null, 300.5]]);
    expect(new Set(marks.map((one) => one.key)).size).toBe(3);
  });
});

describe("deathsIn", () => {
  const marks = mergeDeaths(
    [death("a", 100), death("b", 900), death("a", 300, { dimension: "minecraft:the_nether" }), death("a", 400, { dimension: "aether:the_aether/deep" })],
    [spot("c", { dimension: "the_nether", x: 1, y: 2, z: 3 })],
  );
  it("keeps the shown dimension, newest first", () => {
    expect(deathsIn(marks, "overworld").map((one) => one.uuid)).toEqual(["b", "a"]);
    expect(deathsIn(marks, "nether").map((one) => one.uuid)).toEqual(["c", "a"]);
    expect(deathsIn(marks, "aether.the_aether.deep").map((one) => one.at)).toEqual([400]);
    expect(deathsIn(marks, "end")).toEqual([]);
  });
  it("keeps one player", () => {
    expect(deathsIn(marks, "overworld", "a").map((one) => one.at)).toEqual([100]);
  });
});

describe("whenDied", () => {
  it("does not claim a time it does not know", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(whenDied({ at: now - 7200, before: 0 })).toBe("2 h ago");
    expect(whenDied({ at: null, before: now - 7200 })).toBe("Before 2 h ago");
    expect(whenDied({ at: null, before: 0 })).toBe("Time unknown");
  });
});
