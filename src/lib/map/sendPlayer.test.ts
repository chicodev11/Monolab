import { describe, expect, test } from "vitest";
import { nearPlace, readPlace, sendCommand } from "./sendPlayer";

describe("sending a player", () => {
  test("always names the dimension", () => {
    expect(sendCommand("Alex", "minecraft:overworld", { x: 10, y: 64, z: -4 })).toBe("execute in minecraft:overworld run tp Alex 10.5 64 -3.5");
    expect(sendCommand("Alex", "aether:the_aether", { x: 0, y: null, z: 0 })).toBe("execute in aether:the_aether run spreadplayers 0.5 0.5 0 1 false Alex");
  });
  test("stays below the nether roof", () => {
    expect(sendCommand("Alex", "minecraft:the_nether", { x: 0, y: null, z: 0 })).toBe("execute in minecraft:the_nether run spreadplayers 0.5 0.5 0 8 under 120 false Alex");
  });
  test("knows when the player got there", () => {
    expect(nearPlace({ x: 105.5, z: -3 }, 100, 0)).toBe(true);
    expect(nearPlace({ x: 130, z: 0 }, 100, 0)).toBe(false);
    expect(nearPlace({ x: null, z: 0 }, 0, 0)).toBe(false);
  });
  test("reads typed coordinates", () => {
    expect(readPlace(" 10", "64", "-3.2 ")).toEqual({ x: 10, y: 64, z: -4 });
    expect(readPlace("10", "", "-20")).toEqual({ x: 10, y: null, z: -20 });
    expect(readPlace("10", "64", "")).toBeNull();
    expect(readPlace("~", "64", "~")).toBeNull();
    expect(readPlace("99999999", "", "0")).toBeNull();
  });
});
