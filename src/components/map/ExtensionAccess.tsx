import { useState } from "react";
import { createPortal } from "react-dom";
import type { MapPack } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Checkbox } from "../primitives";
import { Icon } from "../ui/Icon";
import { packAbout, packName, permissionWords } from "./packWords";

export function ExtensionAccess({ pack, onAllow, onClose }: { pack: MapPack; onAllow: (permissions: string[]) => void; onClose: () => void }) {
  const asked = pack.code?.permissions ?? [];
  const [picked, setPicked] = useState(pack.code?.granted ?? asked);
  return createPortal(
    <div className="modal-backdrop narrow" onClick={onClose}>
      <div className="add-modal extension-access" role="dialog" aria-modal="true" aria-label={tr("Permissions")} onClick={(event) => event.stopPropagation()}>
        <div className="tool-top">
          <p>
            <strong>{packName(pack)}</strong>
            {pack.author && ` · ${pack.author}`}
          </p>
          <div className="modal-top-actions">
            <button className="close in-flow" aria-label={tr("Close")} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <p className="muted">{packAbout(pack)}</p>
        <div className="extension-asks">
          {asked.length ? <strong>{tr("This extension wants to:")}</strong> : <strong>{tr("This extension asks for no permissions.")}</strong>}
          {asked.map((one) => {
            const { title, path } = permissionWords(one);
            return (
              <Checkbox
                key={one}
                checked={picked.includes(one)}
                onChange={(event) => setPicked(asked.filter((other) => (other === one ? event.target.checked : picked.includes(other))))}
                label={
                  <span>
                    {title}
                    {path && <code>{path}</code>}
                  </span>
                }
              />
            );
          })}
        </div>
        <p className="muted">{tr("It can only draw on the map. It can't change files, send commands or use the internet.")}</p>
        <div className="trim-actions">
          <button className="button primary" onClick={() => onAllow(picked)}>
            {tr("Allow")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
