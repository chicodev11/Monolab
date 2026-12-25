import { describe, expect, it } from "vitest";
import { checksSlots, giveLine, slotPlace, takeLine } from "./handItems";

const fabric = { core: "Fabric", version: "26.3" };
const paper = { core: "Paper", version: "1.21.11" };
const gem = { id: "minecraft:diamond", slot: 10, count: 64 };

describe("handItems", () => {
  it("names every slot of a player", () => {
    expect([0, 8, 9, 35, 100, 103, -106, 36].map((one) => slotPlace(one, false))).toEqual(["hotbar.0", "hotbar.8", "inventory.0", "inventory.26", "armor.feet", "armor.head", "weapon.offhand", null]);
    expect([0, 26, 27].map((one) => slotPlace(one, true))).toEqual(["enderchest.0", "enderchest.26", null]);
  });

  it("takes only when the same item is still in the slot", () => {
    expect(takeLine(fabric, "Alex", gem, false, 64)).toBe("execute if items entity Alex inventory.1 minecraft:diamond run item replace entity Alex inventory.1 with minecraft:air");
    expect(takeLine(paper, "Alex", gem, true, 5)).toBe('minecraft:execute if items entity Alex enderchest.10 minecraft:diamond run item modify entity Alex enderchest.10 {function:"minecraft:set_count",count:-5,add:true}');
  });

  it("clears by item on servers that can't check a slot", () => {
    const old = { core: "Forge", version: "1.20.1" };
    expect(checksSlots(old)).toBe(false);
    expect(takeLine(old, "Alex", gem, false, 80)).toBe("clear Alex minecraft:diamond 64");
    expect(takeLine(old, "Alex", gem, true, 1)).toBeNull();
  });

  it("gives items and refuses anything that is not a name", () => {
    expect(giveLine(fabric, "Alex", "create:cogwheel", 3)).toBe("give Alex create:cogwheel 3");
    expect(giveLine(paper, "Alex", "stone", 1)).toBe("minecraft:give Alex minecraft:stone 1");
    expect(giveLine(fabric, "Alex\nstop", "stone", 1)).toBeNull();
    expect(giveLine(fabric, "Alex", "stone 1", 1)).toBeNull();
    expect(giveLine(fabric, "Alex", "stone", 0)).toBeNull();
  });
});
