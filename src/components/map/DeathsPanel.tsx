import { tr } from "../../lib/i18n";
import { List, ListRow, Switch } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { whenDied, type DeathMark } from "./deaths";

const SHOWN = 100;

export function DeathsPanel({ on, marks, players, player, heads, onToggle, onPlayer, onFocus }: {
  on: boolean;
  marks: DeathMark[];
  players: { uuid: string; name: string }[];
  player: string;
  heads: Record<string, string>;
  onToggle: (on: boolean) => void;
  onPlayer: (uuid: string) => void;
  onFocus: (mark: DeathMark) => void;
}) {
  return (
    <>
      <header>
        <strong>{tr("Death locations")}</strong>
        <Switch checked={on} aria-label={tr("Show death locations on the map")} onChange={(event) => onToggle(event.target.checked)} />
      </header>
      {on && players.length > 1 && (
        <div className="block-log-filters">
          <Dropdown
            value={player}
            options={[{ value: "", label: tr("All players") }, ...players.map((one) => ({ value: one.uuid, label: one.name }))]}
            onChange={onPlayer}
          />
        </div>
      )}
      {!on ? (
        <p className="world-side-empty">{tr("Turn this on to see where players died.")}</p>
      ) : !marks.length ? (
        <p className="world-side-empty">{tr("Nobody has died in this dimension yet.")}</p>
      ) : (
        <List variant="plain" density="compact" className="world-side-list">
          {marks.slice(0, SHOWN).map((one) => (
            <ListRow
              key={one.key}
              onClick={() => onFocus(one)}
              leading={<span className="world-spot-face plain">{heads[one.uuid] ? <img src={heads[one.uuid]} alt="" /> : <Icon name="skull" />}</span>}
              title={one.name}
              subtitle={
                <span data-tip={one.text || undefined}>
                  {whenDied(one)} · {Math.floor(one.x)}, {Math.floor(one.y)}, {Math.floor(one.z)}
                </span>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}
