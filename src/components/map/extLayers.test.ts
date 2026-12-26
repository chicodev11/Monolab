import { describe, expect, it } from "vitest";
import type { ExtShape } from "../../lib/bindings";
import { boxOf, geoOf, hitAt, layersIn, placeLabels, type LayerView } from "./extLayers";

const shape = (more: Partial<ExtShape>): ExtShape => ({ kind: "point", world: "w", at: [0, 0], high: [], color: "#ffffff", width: 3, label: "", info: [], ...more });
const view = (...shapes: ExtShape[]): LayerView[] => [{ key: "a/b", pack: "a", layer: { id: "b", name: "B", note: "", shapes } }];

describe("layers an extension draws", () => {
  it("outlines joined chunks once", () => {
    const { edges, runs, box } = geoOf(shape({ kind: "chunks", at: [0, 0, 1, 0, 1, 0] }));
    expect(edges.length / 4).toBe(6);
    expect(runs).toEqual([0, 0, 32, 16]);
    expect(box).toEqual([0, 0, 32, 16]);
  });

  it("picks points before lines before land", () => {
    const land = shape({ kind: "chunks", at: [0, 0], label: "land" });
    const line = shape({ kind: "line", at: [0, 8, 16, 8], label: "line" });
    const point = shape({ at: [8, 8], label: "point" });
    const all = view(land, line, point);
    expect(hitAt(all, 8, 8, 2)?.shape.label).toBe("point");
    expect(hitAt(all, 2, 9, 2)?.shape.label).toBe("line");
    expect(hitAt(all, 2, 2, 2)?.shape.label).toBe("land");
    expect(hitAt(all, 8, 8, 2, true)?.shape.label).toBe("land");
    expect(hitAt(all, 40, 40, 2)).toBeNull();
  });

  it("finds the inside of a bent area", () => {
    const bent = view(shape({ kind: "area", at: [0, 0, 10, 0, 10, 10, 5, 5, 0, 10] }));
    expect(hitAt(bent, 2, 5, 0)).not.toBeNull();
    expect(hitAt(bent, 5, 9, 0)).toBeNull();
  });

  it("keeps to one dimension", () => {
    const all = view(shape({ world: "nether" }), shape({ at: [4, 6] }));
    expect(layersIn(all, "w")[0].layer.shapes).toHaveLength(1);
    expect(layersIn(all, "end")).toEqual([]);
    expect(boxOf(layersIn(all, "w")[0].layer.shapes)).toEqual([4, 6, 4, 6]);
  });

  it("hides names that would overlap", () => {
    const item = (x: number) => ({ x, y: 50, text: "name", color: "#fff", dot: true });
    const placed = placeLabels([item(60), item(62), item(64), item(66), item(68), item(180)], 300, 100, () => 40);
    expect(placed.map((one) => one.text)).toEqual(["name", "name", "name", "name", "", "name"]);
  });
});
