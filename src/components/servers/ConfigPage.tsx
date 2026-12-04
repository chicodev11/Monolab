import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { tr } from "../../lib/i18n";
import { gameRuleName } from "../../lib/gameRules";
import { useServices } from "../../lib/services";
import { FilterTabs } from "../primitives";
import { Icon } from "../ui/Icon";
import { ShellTab } from "./ShellTab";
import { ContentSyncPanel } from "./ContentSyncPanel";
import { LiveSettings } from "./LiveSettings";
import { RewindSettings } from "./RewindPage";
import { CloudBackup } from "../settings/CloudBackup";

export type ConfigTab = "live" | "history" | "backups" | "sync" | "shell";
export type ConfigServer = { id: string; status: string; remoteHost?: string | null; panelHost?: string | null };

/** A server's Settings tool: things that change how the app treats this server (live settings, history, backups, a shell). */
export function ConfigPage({ server, tab, onTab }: { server: ConfigServer; tab: ConfigTab; onTab: (tab: ConfigTab) => void }) {
  const { onError, onNotice, settings, updateSettings, onWeb } = useServices();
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
  // The server's own settings page (a tab like the others, not a popup): things that change how the app treats this server.
  const tabs = [
    ...(!server.panelHost ? [{ value: "live" as const, label: tr("Live settings") }] : []),
    ...(!server.remoteHost && !server.panelHost && !onWeb ? [{ value: "history" as const, label: tr("Change history") }] : []),
    { value: "backups" as const, label: tr("Backups") },
    ...(!onWeb ? [{ value: "sync" as const, label: tr("Sync") }] : []),
    ...(!onWeb && !server.panelHost ? [{ value: "shell" as const, label: tr("Shell") }] : []),
  ];
  const shown = tabs.some((one) => one.value === tab) ? tab : "backups";
  return (
  <div className={`tool-content config-page ${shown === "shell" ? "config-shell" : ""}`}>
    <div className="wb-head">
      <h1>{tr("Settings")}</h1>
      {tabs.length > 1 && <FilterTabs value={shown} onChange={onTab} label={tr("Settings")} options={tabs} />}
    </div>
    {shown === "shell" ? (
      <ShellTab key={server.id} serverId={server.id} remote={!!server.remoteHost} onError={onError} />
    ) : (
    <div className="page-body">
    {shown === "live" && (
      <LiveSettings serverId={server.id} status={server.status} ruleName={gameRuleName} onError={onError} onNotice={onNotice} embedded />
    )}
    {shown === "history" && <RewindSettings key={server.id} serverId={server.id} onError={onError} />}
          {shown === "sync" && <ContentSyncPanel key={server.id} serverId={server.id} onError={onError} onNotice={onNotice} />}
    {shown === "backups" && (
    <>
    <p className="muted config-note">{tr("These backup settings apply to every server on this PC.")}</p>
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
    </>
    )}
    </div>
    )}
  </div>
  );
}

/** The Settings tool on its own (a window pane). */
export function ConfigPane({ server }: { server: ConfigServer }) {
  const [tab, setTab] = useState<ConfigTab>("backups");
  return <ConfigPage server={server} tab={tab} onTab={setTab} />;
}
