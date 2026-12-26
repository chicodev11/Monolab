import { describe, expect, it } from "vitest";
import { listPace, shownServerName, wholeMinutes, withShownNames } from "./serverName";

describe("default server names", () => {
  it("shows the default name in the app's language and leaves picked names alone", () => {
    expect(shownServerName("\uC11C\uBC84 3")).toBe("Server 3");
    expect(shownServerName("Server 2")).toBe("Server 2");
    expect(shownServerName("\uC11C\uBC84 3", true)).toBe("\uC11C\uBC84 3");
    expect(shownServerName("skyblock")).toBe("skyblock");
    expect(shownServerName("Server 2 copy")).toBe("Server 2 copy");
  });

  it("keeps the same object when nothing changes", () => {
    const list = [{ name: "skyblock" }, { name: "\uC11C\uBC84 1", named: false }];
    const shown = withShownNames(list);
    expect(shown[0]).toBe(list[0]);
    expect(shown[1].name).toBe("Server 1");
  });
});

describe("reading the server list", () => {
  it("cuts the uptime to whole minutes, so the list only changes once a minute", () => {
    const list = [{ uptimeSeconds: 125 }, { uptimeSeconds: 120 }, { uptimeSeconds: null }, { uptimeSeconds: 7 }];
    const out = wholeMinutes(list);
    expect(out.map((one) => one.uptimeSeconds)).toEqual([120, 120, null, 0]);
    expect(out[1]).toBe(list[1]);
  });

  it("asks often only while something is changing", () => {
    expect(listPace([{ status: "stopped" }])).toBeNull();
    expect(listPace([{ status: "running", ready: true }])).toBe(5_000);
    expect(listPace([{ status: "running", ready: false }])).toBe(1_500);
    expect(listPace([{ status: "running", ready: true }, { status: "stopping" }])).toBe(1_500);
    expect(listPace([{ status: "stopped", remoteHost: "home" }])).toBe(3_000);
  });
});
