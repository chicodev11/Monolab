import type { ReactNode } from "react";
import { tr } from "../../lib/i18n";
import { List, ListRow } from "../primitives";
import { Icon } from "../ui/Icon";
import { MapPanel } from "./MapPanel";
import type { MapPin } from "./pins";

export function realmLabel(realm: string) {
  if (realm === "nether") return tr("Nether");
  if (realm === "end") return tr("End");
  if (realm === "overworld") return tr("Overworld");
  return realm.replace(".", ":");
}

export function PlacesPanel({ people, realm, pins, onPerson, onFocus, onWatch, onMenu, onRemoveMark, onManageMarks, children }: {
  people: MapPin[];
  realm: string;
  pins: MapPin[];
  onPerson: (pin: MapPin) => void;
  onFocus: (x: number, z: number) => void;
  onWatch: ((pin: MapPin, eyes: boolean) => void) | null;
  onMenu: ((pin: MapPin, x: number, y: number) => void) | null;
  onRemoveMark: (id: string) => void;
  onManageMarks: () => void;
  children?: ReactNode;
}) {
  const marks = pins.filter((one) => one.kind === "spawn" || one.kind === "mark");
  const spot = (one: MapPin) => `${Math.round(one.x)}, ${Math.round(one.z)}`;
  return (
    <>
      <MapPanel title={tr("Players")}>
        <List variant="plain" density="compact" className="world-side-list" empty={<p className="world-side-empty">{tr("Nobody has joined this server yet.")}</p>}>
          {people.map((one) => (
            <ListRow
              key={one.key}
              onClick={() => onPerson(one)}
              onContextMenu={(event) => {
                if (!onMenu || !one.online) return;
                event.preventDefault();
                event.stopPropagation();
                onMenu(one, event.clientX, event.clientY);
              }}
              leading={<span className={`world-spot-face ${one.online ? "on" : ""}`}>{one.icon ? <img src={one.icon} alt="" /> : <i />}</span>}
              title={one.label}
              subtitle={<>{[!one.online ? tr("Offline") : !one.realm || one.realm === realm ? tr("Online now") : "", one.realm && one.realm !== realm ? realmLabel(one.realm) : "", spot(one)].filter(Boolean).join(" · ")}</>}
              actions={
                onWatch && one.online ? (
                  <>
                    <button className="world-side-icon" data-tip={tr("Follow")} aria-label={tr("Follow")} onClick={() => onWatch(one, false)}>
                      <Icon name="compass" />
                    </button>
                    <button className="world-side-icon" data-tip={tr("First person")} aria-label={tr("First person")} onClick={() => onWatch(one, true)}>
                      <Icon name="eye" />
                    </button>
                  </>
                ) : undefined
              }
            />
          ))}
        </List>
      </MapPanel>
      <MapPanel
        title={tr("Bookmarks")}
        tools={
          <button className="world-side-icon" data-tip={tr("Manage bookmarks")} aria-label={tr("Manage bookmarks")} onClick={onManageMarks}>
            <Icon name="plus" />
          </button>
        }
      >
        <List variant="plain" density="compact" className="world-side-list" empty={<p className="world-side-empty">{tr("Right-click the map to keep a place here.")}</p>}>
          {marks.map((one) => (
            <ListRow
              key={one.key}
              onClick={() => onFocus(Math.round(one.x), Math.round(one.z))}
              leading={<span className={`world-spot-mark ${one.kind}`} />}
              title={one.label}
              subtitle={spot(one)}
              actions={
                one.kind === "mark" ? (
                  <button className="world-side-icon danger" data-tip={tr("Delete")} aria-label={tr("Delete")} onClick={() => onRemoveMark(one.key.slice("mark-".length))}>
                    <Icon name="trash" />
                  </button>
                ) : undefined
              }
            />
          ))}
        </List>
      </MapPanel>
      {children}
    </>
  );
}
