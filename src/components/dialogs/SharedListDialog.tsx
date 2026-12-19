import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "../../lib/ipc";
import type { InstanceView } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

type Kind = "ban" | "whitelist";

export function SharedListDialog({ serverId, kind, onClose, onError, onNotice }: {
  serverId: string;
  kind: Kind;
  onClose: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [servers, setServers] = useState<InstanceView[]>([]);
  const [picked, setPicked] = useState<string[]>([serverId]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    void Promise.all([commands.listInstances(), commands.sharedLists()])
      .then(([all, lists]) => {
        if (gone) return;
        setServers(all);
        const group = kind === "ban" ? lists.ban : lists.whitelist;
        setPicked(group.includes(serverId) ? group : [serverId]);
      })
      .catch((error) => onError(String(error)));
    return () => {
      gone = true;
    };
  }, [serverId, kind, onError]);

  const toggle = (id: string, on: boolean) => setPicked((was) => (on ? [...was.filter((one) => one !== id), id] : was.filter((one) => one !== id)));

  const save = async () => {
    setBusy(true);
    try {
      await commands.setSharedList(kind, picked.length > 1 ? picked : []);
      onNotice(picked.length > 1 ? tr("The list is shared now.") : tr("The list isn't shared anymore."));
      onClose();
    } catch (error) {
      onError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const title = kind === "ban" ? tr("Share the ban list") : tr("Share the whitelist");
  return createPortal(
    <div className="modal-backdrop roomy" onClick={() => !busy && onClose()}>
      <div className="add-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className="tool-top">
          <p>
            <strong>{title}</strong>
          </p>
          <div className="modal-top-actions">
            <button className="close in-flow" aria-label={tr("Close")} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <p className="muted trim-lead">
          {kind === "ban"
            ? tr("Banning or unbanning someone in Monolab does the same on every checked server. When a checked server starts, it also takes the bans from the others.")
            : tr("Adding or removing someone in Monolab does the same on every checked server. When a checked server starts, it also takes the names from the others.")}
        </p>
        <div className="role-perms" role="group" aria-label={tr("Servers")}>
          {servers.map((server) => {
            const on = picked.includes(server.id);
            const self = server.id === serverId;
            return (
              <label key={server.id} className={`role-perm${on ? " on" : ""}`}>
                <input type="checkbox" className="role-check" checked={on} disabled={self || busy} onChange={(event) => toggle(server.id, event.target.checked)} />
                <span>
                  <strong>{server.name}</strong>
                  <small className="muted">{self ? tr("This server") : `${server.core} ${server.version}`}</small>
                </span>
              </label>
            );
          })}
        </div>
        <div className="modal-actions">
          <button type="button" className="button ghost" disabled={busy} onClick={onClose}>
            {tr("Cancel")}
          </button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
            {tr("Save")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
