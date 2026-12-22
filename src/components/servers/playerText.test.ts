import { describe, expect, it } from "vitest";
import { awayText } from "./playerText";

describe("awayText", () => {
  it("says only what is known", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(awayText(undefined)).toBe("Offline");
    expect(awayText({ lastSeen: 0, playSeconds: null })).toBe("Offline");
    expect(awayText({ lastSeen: now - 7200, playSeconds: null })).toBe("Last seen 2 h ago");
    expect(awayText({ lastSeen: now - 7200, playSeconds: 5400 })).toBe("Last seen 2 h ago · Played 1h 30m");
    expect(awayText({ lastSeen: 0, playSeconds: 59 })).toBe("Offline");
    expect(awayText({ lastSeen: 0, playSeconds: 60 })).toBe("Offline · Played 1m");
  });
});
