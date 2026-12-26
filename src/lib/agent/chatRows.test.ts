import { expect, it } from "vitest";
import { chatRows, type RowKind } from "./chatRows";

const rows = (...kinds: RowKind[]) => chatRows(kinds, (one) => one);

it("puts work that follows other work in one row", () => {
  expect(rows("own", "work", "work", "own", "work")).toEqual([
    { from: 0, to: 0, work: [] },
    { from: 1, to: 2, work: [1, 2] },
    { from: 3, to: 3, work: [] },
    { from: 4, to: 4, work: [4] },
  ]);
});

it("keeps a run together across hidden items and covers every item", () => {
  expect(rows("own", "hidden", "work", "hidden", "work", "hidden")).toEqual([
    { from: 0, to: 1, work: [] },
    { from: 2, to: 5, work: [2, 4] },
  ]);
});
