import { describe, expect, it } from "vitest";
import { atPlace, summarize } from "./listSummary";

const row = (id: string, status: string, core = "Paper") => ({ id, status, core, maxMemoryMib: 1024 });
const java = (core: string) => core !== "Bedrock";

describe("summarize", () => {
  it("adds up running servers wherever they are", () => {
    const servers = [{ ...row("a", "stopped"), remoteHost: "" }, { ...row("b", "running"), remoteHost: "far" }, { ...row("c", "stopping", "Bedrock"), remoteHost: "" }];
    const found = summarize(servers, { b: { cpuPercent: 30, memoryMib: 500 }, c: { cpuPercent: null, memoryMib: 20 } }, { b: { online: 2, names: ["A", "B"] }, c: { online: 1, names: ["A"] } }, java);
    expect(found).toMatchObject({ all: 3, cpu: 30, online: 3, names: ["A", "B"], memory: 520, memoryTop: 1024 });
    expect(found.live.map((one) => one.id)).toEqual(["b", "c"]);
  });

  it("tells what every server may take when none runs", () => {
    expect(summarize([row("a", "stopped"), row("b", "crashed"), row("c", "stopped", "Bedrock")], {}, {}, java)).toMatchObject({ live: [], cpu: 0, online: 0, memory: 0, memoryTop: 2048 });
  });
});

describe("atPlace", () => {
  it("puts each server under one connection", () => {
    const servers = [{ remoteHost: "", panelHost: "" }, { remoteHost: "home", panelHost: "" }, { remoteHost: "", panelHost: "p1" }];
    expect(["local", "home", "panel:p1"].map((place) => servers.map((one) => atPlace(one, place)))).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
    ]);
  });
});
