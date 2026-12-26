import { describe, expect, it } from "vitest";
import { countChange, turnChanges, type AgentChange, type TurnRow } from "./turnChanges";

const asked = (): TurnRow => ({ starts: true, owner: {}, change: () => null });
const did = (change: AgentChange | null): TurnRow => ({ starts: false, owner: {}, change: () => change });

describe("turn changes", () => {
  it("counts lines", () => {
    expect(countChange({ path: "a", before: null, after: "1\n2\n" })).toEqual({ added: 2, removed: 0, exact: true });
    expect(countChange({ path: "a", before: "1\n2\n3", after: "1\n4\n5\n3" })).toEqual({ added: 2, removed: 1, exact: true });
  });

  it("joins edits of one file and waits for the end of the turn", () => {
    const rows = [
      asked(),
      did({ path: "x\\a.yml", before: "a", after: "b" }),
      did({ path: "x/a.yml", before: "c", after: "d" }),
      did(null),
      asked(),
      did({ path: "b.yml", before: null, after: "1" }),
    ];
    const busy = turnChanges(rows, true);
    expect([...busy.keys()]).toEqual([3]);
    expect(busy.get(3)).toMatchObject([{ path: "x/a.yml", added: 2, removed: 2 }]);
    expect([...turnChanges(rows, false).keys()]).toEqual([3, 5]);
  });
});
