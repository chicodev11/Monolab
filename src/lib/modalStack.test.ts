import { describe, expect, it } from "vitest";
import { nextModal } from "../app/shared";

describe("nextModal", () => {
  it("keeps the page under the settings and returns to it", () => {
    const open = nextModal({ modal: "sftp", under: "none" }, "settings");
    expect(open).toEqual({ modal: "settings", under: "sftp" });
    expect(nextModal(open, "none")).toEqual({ modal: "sftp", under: "none" });
  });
  it("closes to nothing when no page was open", () => {
    const open = nextModal({ modal: "none", under: "none" }, "settings");
    expect(open).toEqual({ modal: "settings", under: "none" });
    expect(nextModal(open, "none")).toEqual({ modal: "none", under: "none" });
  });
  it("replaces the page when another one opens", () => {
    expect(nextModal({ modal: "settings", under: "web" }, "tasks")).toEqual({ modal: "tasks", under: "none" });
  });
});
