import { beforeEach, expect, it } from "vitest";
import { changedScreenPrefs, inTabOrder, isQuiet, moveTab, screenPrefs, takeScreenPrefs, textSize } from "./prefs";
import { keysOf, usableKeys } from "./shortcuts";

beforeEach(() => localStorage.clear());
const same = (one: string) => one;

it("falls back when the saved value is not allowed", () => {
  localStorage.setItem("monolab-text-size", "500");
  expect(textSize.read()).toBe(100);
  textSize.save(110);
  expect(textSize.read()).toBe(110);
});

it("knows quiet hours that pass midnight", () => {
  const quiet = { on: true, from: "23:00", to: "08:00" };
  expect(isQuiet(quiet, new Date(2026, 0, 1, 23, 30))).toBe(true);
  expect(isQuiet(quiet, new Date(2026, 0, 1, 7, 59))).toBe(true);
  expect(isQuiet(quiet, new Date(2026, 0, 1, 8, 0))).toBe(false);
  expect(isQuiet({ ...quiet, on: false }, new Date(2026, 0, 1, 23, 30))).toBe(false);
});

it("orders tabs and treats overview and console as one place", () => {
  const order = moveTab(["overview", "files", "addons"], [], "addons", 0);
  expect(order).toEqual(["addons", "home", "files"]);
  expect(inTabOrder(["console", "files", "addons"], same, order)).toEqual(["addons", "console", "files"]);
});

it("keeps tabs the order does not know where they were", () => {
  expect(inTabOrder(["a", "new", "b"], same, ["b", "a"])).toEqual(["b", "new", "a"]);
});

it("keeps the place of tabs this server does not show", () => {
  expect(moveTab(["a", "c"], ["a", "b", "c"], "c", 0)).toEqual(["c", "b", "a"]);
});

it("moves screen settings but never full access for the agent", () => {
  takeScreenPrefs({ "monolab-look-speed": "150" });
  expect(screenPrefs()).toEqual({ "monolab-look-speed": "150" });
  expect(changedScreenPrefs({ "monolab-look-speed": "150", "monolab-snow": "0", "monolab-claude-permission-2": "bypassPermissions", other: "x" })).toEqual({ "monolab-snow": "0" });
});

it("names key presses and refuses plain letters", () => {
  const press = (key: string, code: string, held: object = {}) => keysOf({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...held });
  expect(press("ㅏ", "KeyK", { ctrlKey: true })).toBe("Ctrl+K");
  expect(press("Control", "ControlLeft", { ctrlKey: true })).toBe("");
  expect(usableKeys("K")).toBe(false);
  expect(usableKeys("Ctrl+K")).toBe(true);
});
