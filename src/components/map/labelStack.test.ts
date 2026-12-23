import { describe, expect, it } from "vitest";
import { stack } from "./labelStack";

const tag = (x: number, y: number, stays = true) => ({ x, y, width: 60, height: 22, stays });

describe("stack", () => {
  it("leaves labels that do not touch where they are", () => {
    expect(stack([tag(100, 100), tag(300, 100), tag(100, 160)])).toEqual([0, 0, 0]);
  });
  it("piles people up instead of drawing them over each other", () => {
    expect(stack([tag(100, 100), tag(105, 102), tag(98, 99)])).toEqual([0, 27, 49]);
  });
  it("drops a mob name that would cover another", () => {
    expect(stack([tag(100, 100), tag(105, 102, false), tag(300, 100, false)])).toEqual([0, null, 0]);
  });
});
