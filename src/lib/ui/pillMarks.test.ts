// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { touchesRow } from "./pillMarks";

const page = () => {
  document.body.innerHTML = '<div class="srv-tabs"><button class="on">A</button></div><section><p>line</p></section>';
  return { tab: document.querySelector("button")!, list: document.querySelector("section")! };
};
const record = (target: Node, added: Node[] = []) => ({ target, addedNodes: added as unknown as NodeList });

describe("which page changes move a tab marker", () => {
  it("ignores lines added to a list", () => {
    const { list } = page();
    expect(touchesRow(record(list, [document.createElement("p"), document.createTextNode("x")]))).toBe(false);
  });

  it("sees a picked tab and a new tab row", () => {
    const { tab, list } = page();
    expect(touchesRow(record(tab))).toBe(true);
    const fresh = document.createElement("div");
    fresh.innerHTML = '<div class="segmented"></div>';
    expect(touchesRow(record(list, [fresh]))).toBe(true);
  });
});
