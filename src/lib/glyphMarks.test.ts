import { describe, expect, it } from "vitest";
import { findGlyphs } from "./glyphMarks";

describe("findGlyphs", () => {
  it("finds only the names the server knows", () => {
    const known = { ruby: { url: "data:," }, coin: { url: "data:," } };
    expect(findGlyphs("a :ruby: b :nope: :coin:", known)).toEqual([
      { at: 2, name: "ruby" },
      { at: 18, name: "coin" },
    ]);
  });
  it("lets an unknown name's second colon start a known one", () => {
    expect(findGlyphs(":x:ruby:", { ruby: { url: "data:," } })).toEqual([{ at: 2, name: "ruby" }]);
  });
});
