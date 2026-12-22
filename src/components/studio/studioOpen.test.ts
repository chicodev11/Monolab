import { describe, expect, it } from "vitest";
import { afterSave, edited, isDirty, type Open } from "./studioOpen";

const file: Open = { kind: "item", id: "sword", text: "a", hash: "1", edited: "b" };

describe("the open studio file", () => {
  it("is clean again when the old text is back", () => {
    expect(isDirty(file)).toBe(true);
    expect(isDirty(edited(file, "a"))).toBe(false);
    expect(edited(null, "a")).toBeNull();
  });
  it("is clean after saving", () => expect(afterSave(file, file, "2")).toEqual({ ...file, text: "b", hash: "2", edited: null }));
  it("keeps what was typed while it saved", () => {
    const later = afterSave(edited(file, "bc"), file, "2");
    expect(later).toEqual({ ...file, text: "b", hash: "2", edited: "bc" });
    expect(isDirty(later)).toBe(true);
  });
  it("keeps an edit that went back to the old text while it saved", () => expect(afterSave(edited(file, "a"), file, "2")?.edited).toBe("a"));
  it("leaves another file alone", () => {
    const other = { ...file, id: "bow" };
    expect(afterSave(other, file, "2")).toBe(other);
  });
});
