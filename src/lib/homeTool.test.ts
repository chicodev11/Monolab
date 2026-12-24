import { expect, it } from "vitest";
import { homeTool } from "../app/shared";

it("shows the overview while a server is off and the console while it is on", () => {
  expect(homeTool({ status: "stopped" })).toBe("overview");
  expect(homeTool({ status: "crashed" })).toBe("overview");
  expect(homeTool({ status: "running" })).toBe("console");
  expect(homeTool({ status: "stopping" })).toBe("console");
});

it("keeps the console during a start and for panel servers", () => {
  expect(homeTool({ status: "stopped" }, true)).toBe("console");
  expect(homeTool({ status: "stopped", panelHost: "panel" })).toBe("console");
});
