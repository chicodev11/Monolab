import { expect, it } from "vitest";
import { fixSlashes, isFullPath, joinPath } from "./agentPath";

it("tells full paths from paths inside a folder", () => {
  expect(isFullPath("C:/work/a.txt")).toBe(true);
  expect(isFullPath("/home/a")).toBe(true);
  expect(isFullPath("plugins/a.yml")).toBe(false);
});

it("joins with the separators of the root", () => {
  expect(joinPath("C:\\servers\\one", "plugins/a.yml")).toBe("C:\\servers\\one\\plugins\\a.yml");
  expect(joinPath("/srv/one/", "plugins/a.yml")).toBe("/srv/one/plugins/a.yml");
  expect(joinPath("C:\\servers\\one", "")).toBe("C:\\servers\\one");
  expect(fixSlashes("C:/work/a.txt")).toBe("C:\\work\\a.txt");
});
