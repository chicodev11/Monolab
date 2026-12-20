export const BACKUP_NAME_MAX = 48;

export type BackupNameIssue = "auto" | "kind" | "same" | null;

export function storedBackupName(name: string) {
  return name.trim().replace(/[^\p{L}\p{N}-]/gu, " ");
}

export function backupNameIssue(name: string, taken: string[]): BackupNameIssue {
  const stored = storedBackupName(name);
  if (!stored) return null;
  if (stored.startsWith("Auto")) return "auto";
  if (/(worlds only|picked)$/.test(stored)) return "kind";
  return taken.some((one) => one.toLowerCase() === stored.toLowerCase()) ? "same" : null;
}
