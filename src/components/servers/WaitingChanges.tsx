import type { WaitingAddon } from "../../app/shared";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { List, ListRow } from "../primitives";

function whatHappens(one: WaitingAddon) {
  if (one.action === "remove") return tr("Moves to the trash");
  if (one.action === "toggle") return /\.(disabled|deactivated)$/.test(one.fileName) ? tr("Turns off") : tr("Turns on");
  if (one.action === "world") return tr("World settings");
  if (one.action === "core") return `${one.fromVersion} → ${one.toVersion}`;
  return one.replaces ? `${one.fromVersion || tr("Current version")} → ${one.toVersion || tr("New version")}` : tr("Added");
}

export function WaitingChanges({ waiting, onCancel, onRestart }: { waiting: WaitingAddon[]; onCancel: (one: WaitingAddon) => void; onRestart?: () => void }) {
  if (!waiting.length) return null;
  return (
    <div className="addon-waiting">
      <div className="addon-waiting-head">
        <Icon name="refresh" />
        <strong>{tr("Applied on restart")}</strong>
        <span className="live-spacer" />
        {onRestart && (
          <button className="button small" onClick={onRestart}>
            <Icon name="restart" />
            {tr("Restart now")}
          </button>
        )}
      </div>
      <List variant="plain" density="compact">
        {waiting.map((one) => (
          <ListRow
            key={one.id}
            title={one.displayName}
            subtitle={whatHappens(one)}
            actions={
              <button className="button ghost small" onClick={() => onCancel(one)}>
                {tr("Cancel")}
              </button>
            }
          />
        ))}
      </List>
    </div>
  );
}
