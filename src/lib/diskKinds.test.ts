import { expect, it } from "vitest";
import { diskKinds } from "./diskKinds";

const entry = (path: string, bytes: number, directory = true) => ({ path, bytes, directory });

it("sorts the server folder into kinds", () => {
  const found = diskKinds({
    totalBytes: 1000,
    backupsBytes: 50,
    trashBytes: 0,
    entries: [entry("world", 400), entry("world/level.dat", 1, false), entry("plugins", 200), entry("libraries", 100), entry("server.jar", 60, false), entry("logs", 30), entry("heap.hprof", 10, false), entry("notes.txt", 5, false), entry("empty", 2)],
  });
  expect(found).toEqual([
    { kind: "worlds", bytes: 400 },
    { kind: "addons", bytes: 200 },
    { kind: "backups", bytes: 50 },
    { kind: "core", bytes: 160 },
    { kind: "logs", bytes: 40 },
    { kind: "other", bytes: 7 },
  ]);
});
