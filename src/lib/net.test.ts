import { describe, expect, it } from "vitest";
import { canBlock, hideIp, pingVerdict } from "./net";

const people = (...pings: number[]) => pings.map((ping, at) => ({ name: `p${at}`, ping }));

describe("pingVerdict", () => {
  it("tells one slow player from a slow server", () => {
    expect(pingVerdict([]).kind).toBe("none");
    expect(pingVerdict(people(20, 40, 90)).kind).toBe("good");
    expect(pingVerdict(people(20, 40, 400, 30))).toEqual({ kind: "some", names: ["p2"] });
    expect(pingVerdict(people(200, 300, 400, 30)).kind).toBe("all");
  });
  it("does not blame anyone when there is nobody to compare with", () => {
    expect(pingVerdict(people(400, 30)).kind).toBe("few");
  });
});

describe("canBlock", () => {
  it("only offers outside addresses", () => {
    expect(canBlock("203.0.113.5")).toBe(true);
    expect(canBlock("2001:db8::1")).toBe(true);
    for (const ip of ["", "127.0.0.1", "192.168.0.2", "10.1.1.1", "172.20.0.1", "::1", "fe80::1", "fd00::1", "1.2.3.4; stop"]) expect(canBlock(ip)).toBe(false);
  });
});

describe("hideIp", () => {
  it("keeps only the shape", () => {
    expect(hideIp("203.0.113.5")).toBe("000.0.000.0");
  });
});
