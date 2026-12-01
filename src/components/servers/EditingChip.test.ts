import { describe, expect, it } from "vitest";
import { cleanPath, editingLine, editorsOf } from "./EditingChip";

describe("editingLine", () => {
  it("leaves me out", () => {
    expect(editingLine(["host"], "host")).toBeNull();
    expect(editingLine(["@amy", "host"], "host")).toBe("@amy is editing");
  });
  it("counts the others", () => {
    expect(editingLine(["@amy", "@bob", "host"], "host")).toBe("@amy and 1 more are editing");
  });
  it("names the host", () => {
    expect(editingLine(["host"], "@amy")).toBe("the host is editing");
  });
});

describe("editorsOf", () => {
  const open = new Map([
    ["plugins/Essentials/config.yml", ["@amy"]],
    ["plugins/Essentials/kits.yml", ["@bob", "host"]],
    ["server.properties", ["@cat"]],
  ]);
  it("finds a file by any spelling of its path", () => {
    expect(cleanPath("\\plugins\\Essentials\\config.yml")).toBe("plugins/Essentials/config.yml");
    expect(editorsOf(open, "/plugins/Essentials/config.yml", false)).toEqual(["@amy"]);
    expect(editorsOf(open, "plugins/Essentials", false)).toEqual([]);
  });
  it("gathers everyone inside a folder", () => {
    expect(editorsOf(open, "plugins", true)).toEqual(["@amy", "@bob", "host"]);
    expect(editorsOf(open, "plugins/Ess", true)).toEqual([]);
  });
});
