import { describe, expect, it } from "vitest";
import { effortStep, fastBlocked, isOlder, takesEffort, takesFast, takesUltracode } from "./agentModels";

describe("agent models", () => {
  it("knows which Claude Code is too old", () => {
    expect(isOlder("2.1.345", "2.1.354")).toBe(true);
    expect(isOlder("2.1.354", "2.1.354")).toBe(false);
    expect(isOlder("2.2.0", "2.1.354")).toBe(false);
    expect(isOlder("1.9.999", "2.1.354")).toBe(true);
    expect(isOlder("", "2.1.354")).toBe(false);
  });

  it("puts the slider where the model starts", () => {
    expect(effortStep("default", "claude-opus-5-6")).toBe(1);
    expect(effortStep("default", "claude-fable-5-2")).toBe(2);
    expect(effortStep("max", "claude-opus-5-6")).toBe(4);
    expect(takesEffort("claude-haiku-4-5")).toBe(false);
  });

  it("offers fast and Ultracode only where they work", () => {
    expect(takesFast("claude-opus-5-5")).toBe(true);
    expect(takesFast("claude-opus-5-6")).toBe(false);
    expect(takesFast("default")).toBe(false);
    expect(takesUltracode("claude-haiku-5-5")).toBe(true);
    expect(takesUltracode("claude-haiku-4-5")).toBe(false);
    expect(fastBlocked("pending")).toBe("");
    expect(fastBlocked("sdk_opt_in_required")).toBe("");
    expect(fastBlocked("extra_usage_disabled")).not.toBe("");
  });
});
