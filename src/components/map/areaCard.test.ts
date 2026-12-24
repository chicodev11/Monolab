import { describe, expect, it } from "vitest";
import { placeCard } from "./AreaCard";

const card = { w: 280, h: 400 };
const room = { w: 1000, h: 600 };

describe("placeCard", () => {
  it("opens beside the point with the arrow on it", () => {
    expect(placeCard({ from: 300, to: 300, y: 200 }, card, room)).toEqual({ left: 314, top: 164, arrow: 36, side: "left" });
  });

  it("flips near the right edge and never leaves the map", () => {
    expect(placeCard({ from: 900, to: 900, y: 590 }, card, room)).toEqual({ left: 606, top: 192, arrow: 384, side: "right" });
  });

  it("drops the arrow when neither side has room", () => {
    expect(placeCard({ from: 20, to: 980, y: 200 }, card, room)).toMatchObject({ left: 712, side: null });
  });
});
