import type { AppSettings } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { commands } from "../../lib/ipc";
import { settingLabel, settingValue } from "../../lib/settings/settingsImport";
import { open, save } from "@tauri-apps/plugin-dialog";
import { type AskRequest } from "../../components/dialogs/AskDialog";
import { tr } from "../../lib/i18n";
import { changedScreenPrefs, screenPrefs, takeScreenPrefs } from "../../lib/settings/prefs";

type SettingsTransferNeeds = {
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  compact: boolean;
  refresh: () => Promise<void>;
  setAsk: Dispatch<SetStateAction<AskRequest | null>>;
  setCompact: (next: boolean) => void;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setSettings: Dispatch<SetStateAction<AppSettings>>;
};

export function useSettingsTransfer({ call, compact, refresh, setAsk, setCompact, setError, setNotice, setSettings }: SettingsTransferNeeds) {
  async function exportSettings() {
    try {
      const target = await save({
        title: tr("Export settings"),
        defaultPath: "monolab-settings.json",
        filters: [{ name: tr("Config files"), extensions: ["json"] }],
      });
      if (typeof target !== "string") return;
      await call(
        () => commands.exportSettings(target, JSON.stringify({ compact, prefs: screenPrefs() })),
        tr("Settings exported to a file."),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function importSettings() {
    try {
      const source = await open({
        multiple: false,
        title: tr("Import settings"),
        filters: [{ name: tr("Config files"), extensions: ["json"] }],
      });
      if (typeof source !== "string") return;
      const preview = await commands.previewSettingsImport(source);
      let display: { compact?: unknown; prefs?: unknown } = {};
      try {
        display = preview.display ? (JSON.parse(preview.display) as typeof display) : {};
      } catch {
        display = {};
      }
      const nextCompact = typeof display.compact === "boolean" && display.compact !== compact ? display.compact : null;
      const nextPrefs = changedScreenPrefs(display.prefs);
      const lines = [
        ...(Object.keys(nextPrefs).length ? [tr("Screen settings: map, agent, shortcuts and tab order")] : []),
        ...preview.changes.map((change) => tr("{0}: {1} → {2}", [settingLabel(change.key), settingValue(change.from), settingValue(change.to)])),
        ...(nextCompact !== null ? [tr("{0}: {1} → {2}", [tr("Compact lists"), settingValue(String(compact)), settingValue(String(nextCompact))])] : []),
        ...(preview.newServers.length ? [tr("Adds servers: {0}", [preview.newServers.join(", ")])] : []),
        ...(preview.newBookmarks ? [tr("Adds {0} coordinate bookmarks", [preview.newBookmarks])] : []),
        ...(preview.skippedServers ? [tr("Skips {0} servers that already exist or have no folder here", [preview.skippedServers])] : []),
      ];
      if (!lines.length) {
        setNotice(tr("This file matches your settings. Nothing to import."));
        return;
      }
      const accepted = await new Promise<boolean>((resolve) =>
        setAsk({
          title: tr("Import settings?"),
          body: tr("These will change. Web panel accounts, invites, roles and Monolink teams are never in the file."),
          lines,
          confirmLabel: tr("Import"),
          resolve: (value) => resolve(value !== null),
        }),
      );
      if (!accepted) return;
      if (nextCompact !== null) setCompact(nextCompact);
      takeScreenPrefs(nextPrefs);
      const summary = await commands.importSettings(source);
      setSettings(await commands.getAppSettings());
      setNotice(
        tr("Imported {0, plural, one {# server} other {# servers}} and {1, plural, one {# bookmark} other {# bookmarks}}.{2}", [summary.instances, summary.bookmarks, summary.skipped ? " " + tr("Skipped {0} that already exist or have no folder.", [summary.skipped]) : ""]),
      );
      await refresh();
    } catch (cause) {
      setError(String(cause));
    }
  }
  return { exportSettings, importSettings };
}
