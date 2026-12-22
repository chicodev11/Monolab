import { describe, expect, it } from "vitest";
import { plain } from "./StudioDialogEditor";
import { valueLabel, valueOptions } from "./studioLabels";

describe("names for saved values", () => {
  it("shows a name and keeps the saved value next to it", () => expect(valueOptions(["large_biomes"])).toEqual([{ value: "large_biomes", label: "Large biomes", hint: "large_biomes" }]));
  it("leaves unknown values as they are", () => {
    expect(valueOptions(["90"])).toEqual([{ value: "90", label: "90", hint: undefined }]);
    expect(valueLabel("new_thing")).toBe("new thing");
  });
  it("lets a list use its own name", () => expect(valueOptions(["normal"], { normal: "Overworld" })[0].label).toBe("Overworld"));
});

describe("dialog rows in the outline", () => {
  it("drops styling but keeps placeholders", () => {
    expect(plain("<b>Glad you're here, <player>.</b>")).toBe("Glad you're here, <player>.");
    expect(plain("<#ff0000><gradient:red:blue>Coins <pvar:coins></gradient>")).toBe("Coins <pvar:coins>");
  });
});
