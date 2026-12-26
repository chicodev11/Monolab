import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../components/agent/ClaudeChat";
import { spotOfLink } from "./mapJump";

describe("map links", () => {
  it("reads the server, world and place", () => {
    expect(spotOfLink("map:server_1_5/minecraft:overworld/12/64/-30")).toEqual({ server: "server_1_5", world: "minecraft:overworld", x: 12, y: 64, z: -30 });
    expect(spotOfLink("map:s1/my:moon/base/1/2/3")?.world).toBe("my:moon/base");
  });
  it("becomes a button in a chat answer, and plain words when it is wrong", () => {
    const good = renderToStaticMarkup(createElement(Markdown, { text: "Alex broke [the chest](map:s1/minecraft:overworld/1/64/2) there." }));
    expect(good).toContain("chat-place");
    expect(good).toContain("the chest");
    const bad = renderToStaticMarkup(createElement(Markdown, { text: "See [the chest](map:s1/nowhere)." }));
    expect(bad).not.toContain("<button");
    expect(bad).not.toContain("map:");
  });
  it("refuses anything else", () => {
    for (const bad of ["map:s1/minecraft:overworld/1/2", "map:s1/overworld/1/2/3", "https://example.com", "map:s 1/a:b/1/2/3", "map:s1/a:b/1.5/2/3"]) expect(spotOfLink(bad)).toBeNull();
  });
});
