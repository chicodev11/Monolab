import { useEffect, useState } from "react";
import type { DriveInfo } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { commands } from "../../lib/ipc";

const names = { google: "Google Drive", microsoft: "OneDrive" } as const;
type Kind = keyof typeof names;

export function DriveBackup({ onNotice, onError }: { onNotice: (text: string) => void; onError: (text: string) => void }) {
  const [info, setInfo] = useState<DriveInfo | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [keep, setKeep] = useState("");
  const take = (one: DriveInfo) => {
    setInfo(one);
    setKeep(String(one.keep));
  };
  useEffect(() => {
    void commands.driveInfo().then(take, () => undefined);
  }, []);
  if (!info || (!info.google && !info.microsoft && !info.kind)) return null;
  const kind = info.kind as Kind | "";
  const run = async (work: () => Promise<DriveInfo>, notice: string) => {
    try {
      take(await work());
      onNotice(notice);
    } catch (error) {
      onError(trBack(String(error)));
    }
  };
  const signIn = async (one: Kind) => {
    setWaiting(true);
    await run(() => commands.driveSignIn(one), tr("Signed in to {0}. New backups are copied there.", [names[one]]));
    setWaiting(false);
  };
  const saveKeep = () => {
    const next = Math.min(1000, Math.max(0, Math.round(Number(keep)) || 0));
    if (next === info.keep) setKeep(String(next));
    else void run(() => commands.driveKeep(next), tr("Cloud copy settings saved."));
  };
  return (
    <div className="setting-row cloud-backup">
      <div>
        <strong>{tr("Copy backups to your cloud drive")}</strong>
        <small>
          {kind
            ? tr("Each new backup is copied as a ZIP to the Monolab folder in {0}. Monolab can only see files it made there.", [names[kind]])
            : tr("Sign in once, and each new backup is copied as a ZIP to your own drive. Monolab can only see files it made there.")}
          {info.last && (
            <>
              <br />
              {tr("Last copy:")} {trBack(info.last)}
            </>
          )}
        </small>
      </div>
      {waiting ? (
        <button type="button" className="button small secondary" onClick={() => void commands.driveCancel()}>
          {tr("Cancel")}
        </button>
      ) : kind ? (
        <button type="button" className="button small secondary" onClick={() => void run(() => commands.driveSignOut(), tr("Signed out. Copies already there stay."))}>
          {tr("Sign out")}
        </button>
      ) : (
        <>
          {(["google", "microsoft"] as const)
            .filter((one) => info[one])
            .map((one) => (
              <button key={one} type="button" className="button small secondary" onClick={() => void signIn(one)}>
                {names[one]}
              </button>
            ))}
        </>
      )}
      {kind && (
        <label className="field cloud-keep">
          <span>{tr("Copies to keep for each server. Older ones are deleted from the drive. 0 keeps them all.")}</span>
          <input type="number" min={0} max={1000} value={keep} onChange={(event) => setKeep(event.target.value)} onBlur={saveKeep} />
        </label>
      )}
    </div>
  );
}
