import type { ReactNode } from "react";
import { tr } from "../../lib/i18n";
import { EmptyState } from "../primitives";
import { Icon } from "../ui/Icon";

export type AddonTile = {
  fileName: string;
  title: string;
  detail: string;
  note: string;
  warn: boolean;
  icon: string | null;
  enabled: boolean;
  picked: boolean;
  update: string;
};

export function AddonGrid({ label, tiles, picking, onFlip, onPick, onMenu }: {
  label: string;
  tiles: { name: string; list: AddonTile[] }[];
  picking: boolean;
  onFlip: (fileName: string) => void;
  onPick: (fileName: string) => void;
  onMenu: (fileName: string, x: number, y: number) => void;
}) {
  const tile = (one: AddonTile): ReactNode => (
    <li
      key={one.fileName.replace(/\.disabled$/, "")}
      className={`addon-tile ${one.enabled ? "" : "off"} ${one.picked ? "picked" : ""}`}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(one.fileName, event.clientX, event.clientY);
      }}
    >
      <button
        type="button"
        className="addon-tile-main"
        aria-pressed={picking ? one.picked : one.enabled}
        onClick={(event) => (picking || event.ctrlKey || event.metaKey || event.shiftKey ? onPick(one.fileName) : onFlip(one.fileName))}
      >
        {one.icon ? (
          <img className="addon-icon" src={one.icon} alt="" loading="lazy" />
        ) : (
          <span className="addon-icon empty">
            <Icon name="puzzle" />
          </span>
        )}
        <span className="addon-tile-name">
          <strong>{one.title}</strong>
          <small>{one.detail}</small>
        </span>
        <span className={`addon-tile-note ${one.warn ? "warn" : ""}`}>{one.note}</span>
        {one.update && <span className="chip subtle addon-tile-new">{one.update}</span>}
      </button>
      {one.picked && (
        <i className="addon-tile-check">
          <Icon name="check" />
        </i>
      )}
      <button
        type="button"
        className="icon-button addon-tile-more"
        aria-label={tr("More")}
        data-tip={tr("More")}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onMenu(one.fileName, box.left, box.bottom + 4);
        }}
      >
        <Icon name="more" />
      </button>
    </li>
  );
  if (!tiles.some((one) => one.list.length)) return <EmptyState icon="search" title={tr("Nothing matches your filters.")} />;
  return (
    <div className="addon-tiles" aria-label={label}>
      {tiles.map((group) => (
        <section key={group.name}>
          {group.name && <h3>{group.name}</h3>}
          <ul>{group.list.map(tile)}</ul>
        </section>
      ))}
    </div>
  );
}
