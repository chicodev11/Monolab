import type { ReactNode } from "react";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

export function MapPanel({ title, onClose, tools, children }: { title: string; onClose: () => void; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="map-panel map-float-box" aria-label={title}>
      <header>
        <strong>{title}</strong>
        {tools}
        <button type="button" className="map-tool" data-tip={tr("Close")} aria-label={tr("Close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </section>
  );
}
