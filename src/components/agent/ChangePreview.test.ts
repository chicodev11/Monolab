import { describe, expect, it } from "vitest";
import { changeOf } from "./ChangePreview";

describe("changeOf", () => {
  it("reads Claude Code's own edits", () => {
    expect(changeOf("Edit", { file_path: "server.properties", old_string: "pvp=true", new_string: "pvp=false" })).toEqual({
      path: "server.properties",
      before: "pvp=true",
      after: "pvp=false",
    });
    expect(changeOf("Write", { file_path: "a.yml", content: "x: 1" })).toEqual({ path: "a.yml", before: null, after: "x: 1" });
  });
  it("reads Monolab's tools under any MCP prefix", () => {
    expect(changeOf("mcp__monolab__edit_file", { path: "bukkit.yml", oldText: "a", newText: "b" })?.after).toBe("b");
    expect(changeOf("mcp__monolab__read_file", { path: "bukkit.yml" })).toBeNull();
  });
  it("takes an ACP diff first", () => {
    expect(changeOf("Edit", {}, [{ type: "content" }, { type: "diff", path: "p", oldText: "o", newText: "n" }])).toEqual({ path: "p", before: "o", after: "n" });
  });
});
