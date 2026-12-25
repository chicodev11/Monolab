import type { ReactNode } from "react";
import { tr } from "../../lib/i18n";
import { Switch } from "../primitives";
import { Icon } from "../ui/Icon";

export function MapPanel({ title, onClose, tools, children }: { title: string; onClose?: () => void; tools?: ReactNode; children?: ReactNode }) {
  return (
    <section className="dock-part map-panel" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <span className="world-side-actions">
          {tools}
          {onClose && (
            <button type="button" className="world-side-icon" data-tip={tr("Close")} aria-label={tr("Close")} onClick={onClose}>
              <Icon name="close" />
            </button>
          )}
        </span>
      </header>
      {children}
    </section>
  );
}

export function ViewRow({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <div className="dock-row">
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <Switch checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
    </div>
  );
}
