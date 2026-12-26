import { describe, expect, it } from "vitest";
import { holdPage, mayLeave } from "./leaveGuard";

describe("leaving a page with unsaved settings", () => {
  it("is free when nothing holds it", () => expect(mayLeave()).toBe(true));
  it("stays while one page says no and frees up after it lets go", () => {
    const first = holdPage(() => true);
    const second = holdPage(() => false);
    expect(mayLeave()).toBe(false);
    second();
    expect(mayLeave()).toBe(true);
    first();
  });
});
