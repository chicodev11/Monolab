import { tr } from "../i18n";

export function settingLabel(key: string): string {
  const labels: Record<string, string> = {
    autoBackupOnSave: tr("Back up before saving files"),
    openConsoleOnStart: tr("Open the console on start"),
    defaultMemoryMib: tr("Default memory"),
    defaultJvmArgs: tr("Default JVM options"),
    keepBackupDays: tr("Keep backups for"),
    keepAutoBackups: tr("Scheduled backups to keep"),
    consoleLineLimit: tr("Console history size"),
    backupRoot: tr("Backup location"),
    backupWorldsOnly: tr("Scheduled backups: worlds only"),
    backupIncludeGit: tr("Include git history in backups"),
    backupOnlyChanges: tr("Store only what changed"),
    closeToTray: tr("Hide to the tray"),
    keepAwake: tr("Keep this PC awake"),
    agentCrash: tr("Look into crashes"),
    agentMorning: tr("Morning check"),
    discordPresence: tr("Discord status"),
    updateChannel: tr("Update channel"),
    lagTps: tr("Lag alert"),
    lagMinutes: tr("Lag alert time in minutes"),
    lagQuiet: tr("Servers without lag alerts"),
    trashDays: tr("Empty the trash by itself"),
    mapStoreMib: tr("Saved 3D map limit"),
  };
  return labels[key] ?? key;
}

export function settingValue(json: string): string {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return json;
  }
  if (value === true) return tr("on");
  if (value === false) return tr("off");
  if (value === "" || value === null) return tr("default");
  return typeof value === "string" ? value : JSON.stringify(value);
}
