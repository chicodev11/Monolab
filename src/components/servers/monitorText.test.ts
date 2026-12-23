import { describe, expect, it } from "vitest";
import type { AddonStatus } from "../../lib/bindings";
import { tpsEmpty } from "./monitorText";

const status = (more: Partial<AddonStatus>): AddonStatus => ({ supported: true, reason: "", kind: "plugin", installed: true, installedVersion: 43, latestVersion: 43, needsUpdate: false, running: true, folder: "", ...more });

describe("tpsEmpty", () => {
  it("keeps the usual text while data is on its way", () => {
    expect(tpsEmpty(status({}))).toBeUndefined();
    expect(tpsEmpty(null)).toBeUndefined();
  });
  it("explains an add-on that is quiet", () => {
    expect(tpsEmpty(status({}), true)).toContain("An empty server pauses");
  });
  it("asks for the add-on when it is missing", () => {
    expect(tpsEmpty(status({ installed: false }))).toContain("needs the Monolab add-on");
    expect(tpsEmpty(status({ installed: false, supported: false }))).toContain("doesn't run on this server");
  });
});
