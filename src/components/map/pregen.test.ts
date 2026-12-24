import { expect, test } from "vitest";
import { pregenIn } from "./pregen";

test("finds the dimension a pre-generation runs in", () => {
  expect(pregenIn("world", "overworld")).toBe(true);
  expect(pregenIn("world_nether", "nether")).toBe(true);
  expect(pregenIn("world_nether", "overworld")).toBe(false);
  expect(pregenIn("world_the_end", "end")).toBe(true);
  expect(pregenIn("minecraft:overworld", "overworld")).toBe(true);
  expect(pregenIn("minecraft:the_nether", "nether")).toBe(true);
  expect(pregenIn("minecraft:the_nether", "overworld")).toBe(false);
});
