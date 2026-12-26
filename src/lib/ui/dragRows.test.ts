import { expect, it } from "vitest";
import { canDropInto } from "./dragRows";

it("takes a folder only when something really moves", () => {
  expect(canDropInto(["plugins/a.jar"], "")).toBe(true);
  expect(canDropInto(["plugins/a.jar"], "plugins")).toBe(false);
  expect(canDropInto(["plugins"], "plugins/old")).toBe(false);
  expect(canDropInto(["plugins"], "plugins")).toBe(false);
  expect(canDropInto(["a.txt", "plugins/b.txt"], "plugins")).toBe(true);
});
