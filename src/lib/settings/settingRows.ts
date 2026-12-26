import { tk, tr } from "../i18n";
import type { AppSettings } from "../bindings";
import { onWeb } from "../bridge";

export type OwnSettings = Pick<AppSettings, "agentCrash" | "agentMorning" | "lagTps" | "lagMinutes" | "lagQuiet" | "trashDays" | "mapStoreMib">;
export type SettingsTab = "general" | "server" | "agent" | "notify" | "keys" | "storage" | "about";

const ROWS: { tab: SettingsTab; labels: string[] }[] = [
  { tab: "general", labels: [tk("Language"), tk("Text size"), tk("Compact lists"), tk("Server tab order"), tk("When you close the window"), tk("Keep this PC awake"), tk("Discord status"), tk("Start with Windows"), tk("3D when zoomed in"), tk("How far the 3D map shows"), tk("Connected glass in the 3D map"), tk("Mouse sensitivity in the 3D map")] },
  { tab: "server", labels: [tk("Console history size"), tk("Server location"), tk("Default memory"), tk("Default JVM options"), tk("Memory slider max"), tk("Downloaded Java"), tk("Move settings")] },
  { tab: "agent", labels: [tk("Model for new chats"), tk("Effort"), tk("Permissions"), tk("Summarize the chat at"), tk("Claude's own skills"), tk("Look into crashes"), tk("Morning check")] },
  { tab: "notify", labels: [tk("Windows notifications"), tk("Players join and leave"), tk("Quiet hours"), tk("Lag alert"), tk("Update channel"), tk("Install another version")] },
  { tab: "keys", labels: [tk("Shortcuts")] },
  { tab: "storage", labels: [tk("Storage space"), tk("Empty the trash by itself"), tk("Saved 3D map limit")] },
];

export function settingRows(): { label: string; tab: SettingsTab }[] {
  return onWeb ? [] : ROWS.flatMap(({ tab, labels }) => labels.map((label) => ({ label: tr(label), tab })));
}

export function filterSettings(box: HTMLElement, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (text: string | null) => words.every((word) => (text ?? "").toLowerCase().includes(word));
  let any = false;
  for (const group of box.querySelectorAll<HTMLElement>("section.settings-group")) {
    const whole = words.length > 0 && fits(group.querySelector(".settings-group-title")?.textContent ?? "");
    let shown = 0;
    const rows = group.querySelectorAll<HTMLElement>(".setting-row");
    for (const row of rows) {
      const show = whole || fits(row.textContent);
      row.toggleAttribute("data-unmatched", !show);
      if (show) shown += 1;
    }
    const show = shown > 0 || (rows.length === 0 && fits(group.textContent));
    group.toggleAttribute("data-unmatched", !show);
    any ||= show;
  }
  return any;
}
