import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { MOBS, boundsOf, isOwn, learnMob, mobOf, piecesOf } from "./mobModels";
import shapes from "./mobShapes.json";

const picture = (shape: string) => {
  const wide = (shapes as Record<string, { wide: number }>)[shape].wide;
  return { width: wide, height: wide };
};

function boxOf(name: string, still = false) {
  const look = mobOf(name)!;
  const box = new THREE.Box3();
  for (const piece of piecesOf(look.shape, picture(look.shape), look, still)) {
    piece.geometry.computeBoundingBox();
    box.union(piece.geometry.boundingBox!.clone().translate(piece.at));
  }
  return box;
}

describe("mob models", () => {
  it("has a shape for every mob in the table", () => {
    for (const [name, look] of Object.entries(MOBS)) {
      expect(piecesOf(look.shape, picture(look.shape), look).length, name).toBeGreaterThan(0);
      if (look.over) expect(piecesOf(look.over, picture(look.over), look).length, name).toBeGreaterThan(0);
    }
  });

  it("stands every walking mob on the ground at about its real height", () => {
    for (const name of ["cow", "pig", "sheep", "chicken", "villager", "creeper", "zombie", "enderman", "horse", "wolf", "cat", "iron_golem", "slime"]) {
      const box = boxOf(`minecraft:${name}`);
      const { height } = boundsOf(`minecraft:${name}`, 1);
      expect(Math.abs(box.min.y), name).toBeLessThan(0.12);
      expect(box.max.y / height, name).toBeGreaterThan(0.75);
      expect(box.max.y / height, name).toBeLessThan(1.5);
    }
  });

  it("looks the way the game turns it, with the head to the south", () => {
    const box = boxOf("minecraft:cow");
    expect(box.max.z).toBeGreaterThan(0.8);
    expect(box.max.z).toBeGreaterThan(-box.min.z);
  });

  it("moves legs apart from the body, or bakes them in when standing still", () => {
    const look = mobOf("minecraft:cow")!;
    expect(piecesOf(look.shape, picture("cow"), look).filter((one) => one.swing).length).toBe(4);
    expect(piecesOf(look.shape, picture("cow"), look, true).length).toBe(1);
    const box = boxOf("minecraft:cow", true);
    expect(box.max.y).toBeCloseTo(boxOf("minecraft:cow").max.y, 4);
  });

  it("points every face outwards", () => {
    for (const shape of ["creeper", "cow", "zombie"]) {
      const [body] = piecesOf(shape, picture(shape), {}, true);
      const spots = body.geometry.getAttribute("position"), normals = body.geometry.getAttribute("normal"), list = body.geometry.index!;
      const at = (n: number) => new THREE.Vector3().fromBufferAttribute(spots, list.getX(n));
      for (let face = 0; face < list.count; face += 36) {
        const middle = new THREE.Vector3();
        for (let n = 0; n < 36; n++) middle.add(at(face + n));
        middle.divideScalar(36);
        for (let n = 0; n < 36; n += 6) expect(at(face + n).sub(middle).dot(new THREE.Vector3().fromBufferAttribute(normals, list.getX(face + n)))).toBeGreaterThan(0);
      }
    }
  });

  it("skips parts an older picture does not have", () => {
    const now = piecesOf("cow", { width: 64, height: 64 }, {}, true)[0].geometry.index!.count;
    const old = piecesOf("cow", { width: 64, height: 32 }, {}, true)[0].geometry.index!.count;
    expect(old).toBe(now - 36);
  });

  it("learns a modded mob from the shape in its mod", () => {
    const leg = { at: [2, 12, 0], swing: 1, cubes: [[0, 0, -1, 0, -1, 2, 12, 2, 0, 0]] };
    const shape = JSON.stringify({ wide: 32, root: { kids: [{ at: [0, 12, 0], cubes: [[0, 0, -4, -8, -4, 8, 8, 8, 0, 0]], kids: [] }, leg] } });
    expect(learnMob("minecraft:cow", { shape, like: "" }, { width: 32, height: 32 })).toBe(false);
    expect(learnMob("a:yak", { shape, like: "" }, { width: 32, height: 32 })).toBe(true);
    expect(boundsOf("a:yak", 1).height).toBeCloseTo(20 / 16, 2);
    expect(piecesOf("a:yak", { width: 32, height: 32 }).map((one) => one.swing)).toEqual([0, 1]);
    expect(isOwn("a:yak")).toBe(true);
    expect(learnMob("a:ox", { shape: "", like: "cow" }, { width: 64, height: 64 })).toBe(true);
    expect(mobOf("a:ox")?.shape).toBe("cow");
    expect(learnMob("a:blob", { shape: "", like: "nothing" }, { width: 64, height: 64 })).toBe(false);
  });

  it("knows boats and carts by wood and load, and leaves modded mobs to a box", () => {
    expect(mobOf("minecraft:cherry_boat")?.shape).toBe("boat");
    expect(mobOf("minecraft:oak_chest_boat")?.shape).toBe("chest_boat");
    expect(mobOf("minecraft:hopper_minecart")?.shape).toBe("minecart");
    expect(mobOf("somemod:cow")).toBeNull();
    expect(mobOf("minecraft:warden")).toBeNull();
    expect(boundsOf("somemod:cow", 1)).toEqual({ width: 0.6, height: 0.6 });
  });
});
