import { useEffect, useState } from "react";
import type { Alert, Conduct, Mark, Report } from "../../lib/bindings";
import { listenTo } from "../../lib/bridge";
import { commands } from "../../lib/ipc";
import { relativeTime } from "../../lib/format";
import { tr } from "../../lib/i18n";
import type { Sent } from "../../lib/sent";
import { Badge, Button, Dialog, EmptyState, IconButton, Input, List, ListRow, SegmentedControl, Switch } from "../primitives";
import { Icon } from "../ui/Icon";
import "./PlayerConduct.css";

export type BanChoice = { minutes: number; reason: string };

const LENGTHS = [
  [60, () => tr("1 hour")],
  [1440, () => tr("1 day")],
  [10080, () => tr("7 days")],
  [43200, () => tr("30 days")],
  [0, () => tr("Forever")],
] as const;

export function BanDialog({ name, onClose, onBan }: { name: string; onClose: () => void; onBan: (choice: BanChoice) => void }) {
  const [minutes, setMinutes] = useState("0");
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={tr("Ban {0}?", [name])}
      actions={
        <>
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <Button variant="danger" onClick={() => onBan({ minutes: Number(minutes), reason: reason.trim() })}>{tr("Ban")}</Button>
        </>
      }
      body={
        <div className="ban-dialog">
          <SegmentedControl value={minutes} onChange={setMinutes} options={LENGTHS.map(([value, label]) => ({ value: String(value), label: label() }))} />
          <Input autoFocus value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} placeholder={tr("Reason (they see this)")} aria-label={tr("Reason (they see this)")} />
          {minutes !== "0" && <small>{tr("Monolab lifts the ban when the time is up. If Monolab is closed then, it's lifted the next time it opens.")}</small>}
        </div>
      }
    >
      {tr("They can't join the server. If they're online, they'll be disconnected immediately. You can unban them from the Banned tab.")}
    </Dialog>
  );
}

function useConduct(serverId: string, onError: (message: string) => void) {
  const [conduct, setConduct] = useState<Sent<Conduct> | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    commands.conductOf(serverId).then((next) => !gone && setConduct(next), (error) => !gone && onError(String(error)));
    return () => {
      gone = true;
    };
  }, [serverId, round, onError]);
  useEffect(() => {
    const heard = listenTo<string>("conduct", (id) => id === serverId && setRound((now) => now + 1));
    return () => void heard.then((stop) => stop());
  }, [serverId]);
  return { conduct, again: () => setRound((now) => now + 1) };
}

export function markTitle(mark: Sent<Mark>): string {
  if (mark.kind === "warn") return tr("Warning");
  if (mark.kind === "note") return tr("Note");
  return mark.until ? tr("Banned until {0}", [new Date(mark.until * 1000).toLocaleString()]) : tr("Banned forever");
}

export function PlayerMarks({ serverId, name, uuid, onError }: { serverId: string; name: string; uuid: string; onError: (message: string) => void }) {
  const { conduct, again } = useConduct(serverId, onError);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const marks = (conduct?.marks ?? []).filter((one) => (one.uuid.length > 8 && uuid.length > 8 ? one.uuid.toLowerCase() === uuid.toLowerCase() : one.name.toLowerCase() === name.toLowerCase()));
  const add = (kind: "warn" | "note") => {
    setBusy(true);
    commands.notePlayer(serverId, name, uuid, kind, text)
      .then(() => setText(""), (error) => onError(String(error)))
      .finally(() => {
        setBusy(false);
        again();
      });
  };
  return (
    <div className="conduct">
      <form className="conduct-add" onSubmit={(event) => event.preventDefault()}>
        <Input value={text} maxLength={200} onChange={(event) => setText(event.target.value)} placeholder={tr("What happened?")} aria-label={tr("What happened?")} />
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => add("note")}>{tr("Save note")}</Button>
        <Button size="sm" disabled={busy || !text.trim()} data-tip={tr("They see it in chat if they're online.")} onClick={() => add("warn")}>{tr("Warn")}</Button>
      </form>
      {marks.length ? (
        <List variant="box">
          {marks.map((one) => (
            <ListRow
              key={one.id}
              leading={<Icon name={one.kind === "ban" ? "ban" : one.kind === "warn" ? "alert" : "pencil"} />}
              title={<>{markTitle(one)} {one.kind === "ban" && one.liftedAt > 0 && <Badge>{tr("Lifted")}</Badge>}</>}
              subtitle={<>{one.reason && <>{one.reason} · </>}{relativeTime(one.at)}</>}
              actions={(one.kind !== "ban" || one.liftedAt > 0) && (
                <IconButton icon="trash" label={tr("Delete")} onClick={() => void commands.removeConduct(serverId, one.id).then(again, (error) => onError(String(error)))} />
              )}
            />
          ))}
        </List>
      ) : conduct && <p className="muted player-note">{tr("No bans, warnings or notes yet.")}</p>}
    </div>
  );
}

export function alertText(one: Sent<Alert>): { title: string; hint: string } {
  if (one.kind === "ore")
    return { title: tr("Found {0} rare ores in 10 minutes", [one.count]), hint: tr("Mined {0} other blocks meanwhile. That's a lot of ore for so little digging, which can mean X-ray. Check on the map before deciding.", [Math.max(0, one.total - one.count)]) };
  if (one.kind === "others")
    return { title: tr("Broke {0} blocks others placed", [one.count]), hint: tr("Mostly placed by {0}. They may be building together, so ask first.", [one.other]) };
  if (one.kind === "float") return { title: tr("Kicked for flying"), hint: tr("Can also happen with lag or some mods.") };
  return { title: tr("Moved too fast {0} times in 5 minutes", [one.count]), hint: tr("Can also happen with lag or fast elytra flights.") };
}

function ReportRow({ one, onSettle, onPlayer }: { one: Sent<Report>; onSettle: () => void; onPlayer: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const spot = one.there ?? one.here;
  return (
    <li className={`conduct-report${one.settled ? " settled" : ""}`}>
      <div className="conduct-report-head">
        <div>
          <strong><button type="button" onClick={() => onPlayer(one.target)}>{one.target}</button></strong>
          <p>{one.reason}</p>
          <small>
            {tr("Reported by {0}", [one.player])} · {relativeTime(Math.floor(one.at / 1000))}
            {spot && <> · {spot.world.replace("minecraft:", "")} {spot.x}, {spot.y}, {spot.z}</>}
          </small>
        </div>
        {(one.chat ?? []).length > 0 && <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tr("Hide chat") : tr("Show chat")}</Button>}
        <Button size="sm" onClick={onSettle}>{one.settled ? tr("Reopen") : tr("Done")}</Button>
      </div>
      {open && <pre>{(one.chat ?? []).join("\n")}</pre>}
    </li>
  );
}

export function ConductPage({ serverId, onPlayer, onError }: { serverId: string; onPlayer: (name: string) => void; onError: (message: string) => void }) {
  const { conduct, again } = useConduct(serverId, onError);
  if (!conduct) return <p className="muted player-note">{tr("Loading…")}</p>;
  const act = (job: Promise<unknown>) => void job.then(again, (error) => onError(String(error)));
  const reports = [...conduct.reports].sort((left, right) => Number(left.settled) - Number(right.settled) || right.at - left.at);
  return (
    <div className="conduct">
      <section>
        <div className="conduct-head">
          <h3>{tr("Reports")}</h3>
          <Button size="sm" variant="ghost" icon="refresh" onClick={again}>{tr("Refresh")}</Button>
        </div>
        {!conduct.canReport ? (
          <p className="muted">{tr("Reports from the game work on Paper, Purpur, Folia and Leaf servers.")}</p>
        ) : reports.length ? (
          <ul className="conduct-reports">
            {reports.map((one) => <ReportRow key={one.id} one={one} onPlayer={onPlayer} onSettle={() => act(commands.settleReport(serverId, one.id ?? "", !one.settled))} />)}
          </ul>
        ) : (
          <EmptyState icon="shield-check" title={tr("No reports")} hint={tr("Players can type /report <player> <reason> in the game. Needs the latest Monolab add-on.")} />
        )}
      </section>
      <section>
        <div className="conduct-head">
          <h3>{tr("Suspicious activity")}</h3>
          {conduct.alerts.length > 0 && <Button size="sm" variant="ghost" onClick={() => act(commands.clearAlerts(serverId))}>{tr("Clear")}</Button>}
          <Switch checked={conduct.watch} aria-label={tr("Watch for suspicious activity")} onChange={(event) => act(commands.watchConduct(serverId, event.target.checked))} />
        </div>
        <p className="muted">{tr("Only tells you. It never punishes anyone by itself. Ores and broken blocks need the Monolab add-on on a Paper server on this PC.")}</p>
        {conduct.alerts.length > 0 && (
          <List variant="box">
            {conduct.alerts.map((one, at) => {
              const said = alertText(one);
              return <ListRow key={at} leading={<Icon name="alert" />} title={<>{one.player} · {said.title}</>} subtitle={<>{relativeTime(one.at)} · {said.hint}</>} onClick={() => onPlayer(one.player)} />;
            })}
          </List>
        )}
      </section>
    </div>
  );
}
