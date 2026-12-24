import { describe, expect, it } from "vitest";
import { layoutPins, type PlacedPin } from "./pinLayout";

const at = (label: string, x: number, y: number, kind: PlacedPin["pin"]["kind"] = "player", online = false): PlacedPin => ({ pin: { key: label, kind, label, online }, x, y });
const wide = () => 60;

describe("layoutPins", () => {
  it("leaves names that do not touch and piles up close ones by name", () => {
    const { lifts } = layoutPins([at("bob", 100, 100), at("amy", 102, 100), at("far", 400, 100)], wide);
    expect(Object.fromEntries(lifts)).toEqual({ amy: 0, bob: 25, far: 0 });
  });
  it("puts people who are online first and leaves deaths alone", () => {
    const { lifts } = layoutPins([at("amy", 100, 100), at("zed", 100, 100, "player", true), at("rip", 100, 100, "death")], wide);
    expect(Object.fromEntries(lifts)).toEqual({ zed: 0, amy: 25 });
  });
  it("lets the spawn label sit on the other side", () => {
    const { lifts } = layoutPins([at("Spawn", 100, 100, "spawn"), at("amy", 125, 100)], wide);
    expect(Object.fromEntries(lifts)).toEqual({ Spawn: 0, amy: 0 });
  });
  it("gives up on names when a crowd gets too tall", () => {
    const crowd = Array.from({ length: 20 }, (_, one) => at(`p${String(one).padStart(2, "0")}`, 100, 100));
    const { lifts, tags } = layoutPins(crowd, wide);
    expect([...lifts.values()].filter((one) => one === null)).toHaveLength(9);
    expect(tags).toHaveLength(11);
  });
});
