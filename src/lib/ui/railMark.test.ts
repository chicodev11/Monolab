import { describe, expect, it } from "vitest";
import { railMarks } from "./railMark";

const server = (id: string, name: string, core = "Paper") => ({ id, name, core });
const none = () => false;

describe("railMarks", () => {
  it("marks only servers that would show the same picture", () => {
    const marks = railMarks([server("a", "Lobby"), server("b", "RPG"), server("c", "Alex", "Fabric")], none);
    expect([...marks]).toEqual([["a", "LO"], ["b", "RP"]]);
  });

  it("leaves servers with their own picture alone", () => {
    expect(railMarks([server("a", "Lobby"), server("b", "RPG")], (id) => id === "b").size).toBe(0);
  });

  it("tells apart names that start the same", () => {
    const marks = railMarks([server("a", "테스트용"), server("b", "테스트"), server("c", "server 1"), server("d", "server 2")], none);
    expect([...marks.values()]).toEqual(["테용", "테스", "S1", "S2"]);
  });
});
