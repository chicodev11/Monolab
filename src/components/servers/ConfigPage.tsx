import { open } from "@tauri-apps/plugin-dialog";
import { tr } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import { CloudBackup } from "../settings/CloudBackup";
import { DriveBackup } from "../settings/DriveBackup";

export function BackupSettings() {
  const { onError, onNotice, settings, updateSettings } = useServices();
  async function pickBackupRoot() {
    try {
      const picked = await open({ directory: true, title: tr("Choose a folder for backups") });
      if (typeof picked !== "string") return;
      await updateSettings({ backupRoot: picked });
      onNotice(tr("Future backups will be stored here."));
    } catch (cause) {
      onError(String(cause));
    }
  }
  return (
    <section className="settings-group">
      <h3 className="settings-group-title"><Icon name="archive" />{tr("Backups")}</h3>
      <div className="settings-group-rows">
    <div className="setting-row">
      <div>
        <strong>{tr("Backup location")}</strong>
        <small className="setting-path">
          {settings.backupRoot ||
            tr("Inside the server folder (a different drive is recommended)")}
        </small>
      </div>
      <div className="setting-buttons">
        <button
          className="button secondary small"
          onClick={() => void pickBackupRoot()}
        >
          {tr("Choose folder")}</button>
        {settings.backupRoot && (
          <button
            className="button ghost small"
            onClick={() => void updateSettings({ backupRoot: "" })}
          >
            {tr("Restore")}</button>
        )}
      </div>
    </div>
    <div className="setting-row">
      <div>
        <strong>{tr("Scheduled backups: worlds only")}</strong>
        <small>
          {tr("With lots of mods, hundreds of MB are compressed again every day, even though only the world changes.")}{" "}<b>{tr("Back up now always includes")}</b>{" "}
          {tr("the entire server folder.")}</small>
      </div>
      <label className="switch">
        <input
          type="checkbox"
          checked={!!settings.backupWorldsOnly}
          onChange={(event) =>
            void updateSettings({ backupWorldsOnly: event.target.checked })
          }
        />
        <span />
      </label>
    </div>
    <div className="setting-row">
      <div>
        <strong>{tr("Store only what changed")}</strong>
        <small>{tr("New backups keep only the parts that changed since the last one, so they take far less space. You can still restore any single backup whole. Older ZIP backups keep working. Don't move or edit files in the parts folder.")}</small>
      </div>
      <label className="switch">
        <input
          type="checkbox"
          checked={!!settings.backupOnlyChanges}
          onChange={(event) => void updateSettings({ backupOnlyChanges: event.target.checked })}
        />
        <span />
      </label>
    </div>
    <div className="setting-row">
      <div>
        <strong>{tr("Include git history in backups")}</strong>
        <small>{tr("The .git folder of servers kept in git. Off keeps backups small.")}</small>
      </div>
      <label className="switch">
        <input
          type="checkbox"
          checked={!!settings.backupIncludeGit}
          onChange={(event) => void updateSettings({ backupIncludeGit: event.target.checked })}
        />
        <span />
      </label>
    </div>
    <DriveBackup onNotice={onNotice} onError={onError} />
    <CloudBackup onNotice={onNotice} onError={onError} />
    <div className="setting-row">
      <div>
        <strong>{tr("Keep backups for")}</strong>
        <small>
          {tr("Backups older than this are removed automatically. 0 keeps them forever.")}</small>
      </div>
      <div className="setting-input">
        <input
          type="number"
          min={0}
          max={3650}
          value={settings.keepBackupDays}
          onChange={(event) =>
            void updateSettings({
              keepBackupDays: Number(event.target.value) || 0,
            })
          }
        />
        <span>{tr(" days")}</span>
      </div>
    </div>
    <div className="setting-row">
      <div>
        <strong>{tr("Scheduled backups to keep")}</strong>
        <small>
          {tr("Older scheduled backups are removed once there are more than this. Manual backups stay. 0 keeps them all.")}</small>
      </div>
      <div className="setting-input">
        <input
          type="number"
          min={0}
          max={1000}
          value={settings.keepAutoBackups}
          onChange={(event) =>
            void updateSettings({
              keepAutoBackups: Number(event.target.value) || 0,
            })
          }
        />
        <span>{tr(" backups")}</span>
      </div>
    </div>
      </div>
    </section>
  );
}
