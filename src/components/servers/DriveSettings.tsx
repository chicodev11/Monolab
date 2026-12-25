import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import type { DriveServer } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { Checkbox } from "../primitives";
import { Icon } from "../ui/Icon";
import "./DriveSettings.css";

type Named = { id: string; name: string; core: string; version: string };

function noteOf(one: DriveServer) {
  if (one.needs === "addon") return tr("Install the Monolab add-on on this server first.");
  if (one.needs === "update") return tr("Update the Monolab add-on and restart the server.");
  return one.on ? tr("Follow a player in the 3D map, open first person and press the gamepad button.") : "";
}

export function DriveSettings({ servers, onError }: { servers: Named[]; onError: (text: string) => void }) {
  const [all, setAll] = useState<DriveServer[] | null>(null);

  useEffect(() => {
    let gone = false;
    commands.driveServers().then(
      (found) => !gone && setAll(found),
      (cause) => !gone && onError(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [onError]);

  const change = (id: string, on: boolean) => {
    commands.setDriveAllowed(id, on).then(
      () => setAll((was) => (was ?? []).map((one) => (one.id === id ? { ...one, on } : one))),
      (cause) => onError(trBack(String(cause))),
    );
  };

  if (!all) return null;
  const rows = all.flatMap((one) => {
    const server = servers.find((item) => item.id === one.id);
    return server ? [{ ...one, server }] : [];
  });
  return (
    <section className="settings-group">
      <h3 className="settings-group-title"><Icon name="gamepad" />{tr("Player control")}</h3>
      <div className="settings-group-rows">
        <div className="setting-row">
          <div>
            <strong>{tr("Walk, look, hit and use blocks as a player")}</strong>
            <small>{tr("The player always sees that you are in control and can sneak twice to break free. It ends after 5 minutes, and each use is written to the activity log.")}</small>
          </div>
        </div>
        {rows.map((one) => (
          <div className="setting-row drive-row" key={one.id}>
            <Checkbox
              label={<span className="drive-name"><strong>{one.server.name}</strong><small>{one.server.core} {one.server.version}</small></span>}
              checked={one.on}
              disabled={!!one.needs && !one.on}
              onChange={(event) => change(one.id, event.target.checked)}
            />
            <small>{noteOf(one)}</small>
          </div>
        ))}
        {!rows.length && (
          <div className="setting-row">
            <small>{tr("No server here can run the Monolab add-on.")}</small>
          </div>
        )}
      </div>
    </section>
  );
}
