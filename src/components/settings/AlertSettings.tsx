import type { OwnSettings } from "../../lib/settings/settingRows";
import { tr } from "../../lib/i18n";
import { quietHours } from "../../lib/settings/prefs";
import { Checkbox, Switch } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { TimePicker } from "../ui/TimePicker";

const LOW = [18, 15, 12, 10, 5];
const MINUTES = [1, 3, 5, 10];

export function AlertSettings({ settings, servers, update }: { settings: OwnSettings; servers: { id: string; name: string }[]; update: (next: Partial<OwnSettings>) => void }) {
  const quiet = quietHours.use();
  const muted = settings.lagQuiet ?? [];
  const low = settings.lagTps ?? 15;
  return (
    <>
      <div className="setting-row">
        <div>
          <strong>{tr("Quiet hours")}</strong>
          <small>{tr("No Windows notifications between these times. Discord alerts still go out.")}</small>
        </div>
        {quiet.on && (
          <span className="quiet-times">
            <TimePicker value={quiet.from} onChange={(from) => quietHours.save({ ...quiet, from })} />
            <span>–</span>
            <TimePicker value={quiet.to} onChange={(to) => quietHours.save({ ...quiet, to })} />
          </span>
        )}
        <Switch checked={quiet.on} aria-label={tr("Quiet hours")} onChange={(event) => quietHours.save({ ...quiet, on: event.target.checked })} />
      </div>
      <div className="setting-row">
        <div>
          <strong>{tr("Lag alert")}</strong>
          <small>{tr("When TPS stays below this for the time you pick. Used for Windows and Discord alerts.")}</small>
        </div>
        {low > 0 && (
          <>
            <Dropdown value={String(low)} onChange={(next) => update({ lagTps: Number(next) })} options={[...new Set([...LOW, low])].sort((a, b) => b - a).map((one) => ({ value: String(one), label: `${one} TPS` }))} />
            <Dropdown value={String(settings.lagMinutes ?? 1)} onChange={(next) => update({ lagMinutes: Number(next) })} options={[...new Set([...MINUTES, settings.lagMinutes ?? 1])].sort((a, b) => a - b).map((one) => ({ value: String(one), label: tr("{0} min", [one]) }))} />
          </>
        )}
        <Switch checked={low > 0} aria-label={tr("Lag alert")} onChange={(event) => update({ lagTps: event.target.checked ? 15 : 0 })} />
      </div>
      {low > 0 && servers.length > 0 && (
        <div className="setting-row lag-servers">
          <div>
            <strong>{tr("Servers to watch for lag")}</strong>
          </div>
          <div className="lag-server-list">
            {servers.map((one) => (
              <Checkbox key={one.id} label={one.name} checked={!muted.includes(one.id)} onChange={(event) => update({ lagQuiet: event.target.checked ? muted.filter((id) => id !== one.id) : [...muted, one.id] })} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
