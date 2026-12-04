import { useEffect, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { gameRuleName } from "../../lib/gameRules";
import { useServices } from "../../lib/services";
import { FilterTabs } from "../primitives";
import { Icon } from "../ui/Icon";
import { ContentSyncPanel } from "./ContentSyncPanel";
import { LiveSettings } from "./LiveSettings";
import { RewindSettings } from "./RewindPage";
import { CloudBackup } from "../settings/CloudBackup";

/** "shell" and "backups" are old names: the shell opens from the console now, backup settings live in App settings. */
export type ConfigTab = "live" | "history" | "sync" | "backups" | "shell";
export type ConfigServer = { id: string; status: string; remoteHost?: string | null; panelHost?: string | null };

/** The parts of a server's settings besides its game settings (server.properties), in the order the tabs show them.
 * Live settings only where the server's version has a management connection (T27). */
export function useConfigTabs(server: ConfigServer, onWeb: boolean): { value: ConfigTab; label: string }[] {
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (server.panelHost || !server.id) return setLive(false);
    let gone = false;
    commands
      .msmpState(server.id)
      .then((state) => !gone && setLive(!!state?.supported))
      .catch(() => !gone && setLive(false));
    return () => {
      gone = true;
    };
  }, [server.id, server.panelHost]);
  return [
    ...(live ? [{ value: "live" as const, label: tr("Live settings") }] : []),
    ...(!server.remoteHost && !server.panelHost && !onWeb ? [{ value: "history" as const, label: tr("Change history") }] : []),
    ...(!onWeb ? [{ value: "sync" as const, label: tr("Sync") }] : []),
  ];
}

/** The rest of a server's settings (live settings, change history, sync), under Server settings with its game settings. */
export function ConfigPage({ server, tab, areas }: { server: ConfigServer; tab: ConfigTab; areas?: ReactNode }) {
  const { onError, onNotice, onWeb } = useServices();
  const tabs = useConfigTabs(server, onWeb);
  const shown = tabs.some((one) => one.value === tab) ? tab : tabs[0]?.value;
  return (
    <div className="tool-content config-page">
      <div className="wb-head">
        <h1>{tr("Server settings")}</h1>
        {areas}
      </div>
      <div className="page-body">
        {shown === "live" && <LiveSettings serverId={server.id} status={server.status} ruleName={gameRuleName} onError={onError} onNotice={onNotice} embedded />}
        {shown === "history" && <RewindSettings key={server.id} serverId={server.id} onError={onError} />}
        {shown === "sync" && <ContentSyncPanel key={server.id} serverId={server.id} onError={onError} onNotice={onNotice} />}
      </div>
    </div>
  );
}

/** Server settings on their own (a window pane): game settings live in their own pane, so this shows the rest. */
export function ConfigPane({ server }: { server: ConfigServer }) {
  const tabs = useConfigTabs(server, useServices().onWeb);
  const [tab, setTab] = useState<ConfigTab>("history");
  return <ConfigPage server={server} tab={tab} areas={tabs.length > 1 ? <FilterTabs value={tab} onChange={setTab} label={tr("Server settings")} options={tabs} /> : null} />;
}

/** Backups for every server on this PC: where they go, what scheduled ones keep, the cloud copy (App settings → Servers & data). */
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
  );
}
