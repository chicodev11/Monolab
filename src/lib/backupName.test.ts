import { describe, expect, it } from "vitest";
import { backupNameIssue, storedBackupName } from "./backupName";

describe("naming a backup", () => {
  it("shows the name the way the file keeps it", () => expect(storedBackupName(" v1.2 new_map ")).toBe("v1 2 new map"));
  it("accepts an empty or a plain name", () => {
    expect(backupNameIssue("", [])).toBeNull();
    expect(backupNameIssue("Before the event", [])).toBeNull();
  });
  it("refuses names the cleanup or the restore would read as something else", () => {
    expect(backupNameIssue("Autosave", [])).toBe("auto");
    expect(backupNameIssue("my worlds_only", [])).toBe("kind");
    expect(backupNameIssue("handpicked", [])).toBe("kind");
  });
  it("points out a name already in use", () => expect(backupNameIssue("spawn", ["Spawn"])).toBe("same"));
});
