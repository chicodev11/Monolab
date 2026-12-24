import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Checkbox } from "../primitives";
import "./DriveSettings.css";

export function DriveSettings({ servers, onError }: { servers: { id: string; name: string }[]; onError: (text: string) => void }) {
  const [on, setOn] = useState<string[] | null>(null);

  useEffect(() => {
    let gone = false;
    commands.driveServers().then(
      (all) => !gone && setOn(all),
      (cause) => !gone && onError(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [onError]);

  const change = (id: string, next: boolean) => {
    commands.setDriveAllowed(id, next).then(
      () => setOn((all) => (next ? [...(all ?? []), id] : (all ?? []).filter((one) => one !== id))),
      (cause) => onError(trBack(String(cause))),
    );
  };

  if (!servers.length || !on) return null;
  return (
    <div className="setting-row drive-row">
      <div>
        <strong>{tr("Player control")}</strong>
        <small>{tr("Alpha. Lets you move a player from the first-person view in the 3D map. Paper servers on this computer or over SSH. The player always sees that you are in control and can sneak twice to break free. Each use is written to the activity log.")}</small>
      </div>
      <div className="drive-servers" role="group" aria-label={tr("Player control")}>
        {servers.map((one) => (
          <Checkbox key={one.id} label={one.name} checked={on.includes(one.id)} onChange={(event) => change(one.id, event.target.checked)} />
        ))}
      </div>
    </div>
  );
}
