import { expect, test } from "vitest";
import { tailStart } from "./chatTail";

test("short chats are drawn whole and long ones from near the end", () => {
  expect(tailStart(0, null)).toBe(0);
  expect(tailStart(60, null)).toBe(0);
  expect(tailStart(800, null)).toBe(740);
  expect(tailStart(819, null)).toBe(740);
});

test("a held start stays while new messages arrive and never passes the end", () => {
  expect(tailStart(900, 680)).toBe(680);
  expect(tailStart(100, 680)).toBe(40);
  expect(tailStart(900, 0)).toBe(0);
});
