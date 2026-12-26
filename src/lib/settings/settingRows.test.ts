import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { filterSettings, settingRows } from "./settingRows";

const screens = ["app/modals/AppSettings", "components/settings/AgentSettings", "components/settings/AlertSettings", "components/settings/KeySettings", "components/settings/StorageSettings"]
  .map((name) => readFileSync(`src/${name}.tsx`, "utf8"))
  .join("\n");

function box() {
  const root = document.createElement("div");
  root.innerHTML = `
    <section class="settings-group"><h3 class="settings-group-title">Maps</h3>
      <div class="setting-row"><strong>Text size</strong></div><div class="setting-row"><strong>Quiet hours</strong></div></section>
    <section class="settings-group"><h3 class="settings-group-title">Backups</h3><div class="setting-row"><strong>Folder</strong></div></section>`;
  return root;
}
const hidden = (root: HTMLElement) => [...root.querySelectorAll("[data-unmatched]")].map((one) => one.querySelector("strong, h3")?.textContent);

describe("settings search", () => {
  it("lists only settings the screen really has", () => {
    const lost = settingRows().filter((one) => !screens.includes(`tr("${one.label}")`));
    expect(lost).toEqual([]);
  });

  it("hides what does not match and brings it back", () => {
    const root = box();
    expect(filterSettings(root, "quiet")).toBe(true);
    expect(hidden(root)).toEqual(["Text size", "Backups", "Folder"]);
    expect(filterSettings(root, "maps")).toBe(true);
    expect(hidden(root)).toEqual(["Backups", "Folder"]);
    expect(filterSettings(root, "zzz")).toBe(false);
    expect(filterSettings(root, "")).toBe(true);
    expect(hidden(root)).toEqual([]);
  });
});
