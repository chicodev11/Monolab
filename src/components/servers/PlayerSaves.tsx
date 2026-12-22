import { useEffect, useRef, useState } from "react";
import { commands } from "../../lib/ipc";
import type { PlayerSave, PlayerSnapshot } from "../../lib/bindings";
import type { Sent } from "../../lib/sent";
import { tr, trBack } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { Checkbox, Select } from "../primitives";
import { Icon } from "../ui/Icon";
import "./PlayerDetail.css";

type Save = Sent<PlayerSave>;
type Snapshot = Sent<PlayerSnapshot>;
const NOW = "now";
const keyOf = (one: Save) => `${one.source}/${one.fileName}`;

export function PlayerSaves({ serverId, uuid, name, stopped, shown, onShow, onRestored }: {
  serverId: string;
  uuid: string;
  name: string;
  stopped: boolean;
  shown: Snapshot | null;
  onShow: (snapshot: Snapshot | null) => void;
  onRestored: () => Promise<void>;
}) {
  const { onError, onNotice, confirm } = useServices();
  const [saves, setSaves] = useState<Save[] | null>(null);
  const [picked, setPicked] = useState(NOW);
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState({ inventory: true, ender: true, experience: false });
  const [turn, setTurn] = useState(0);
  const wanted = useRef(NOW);
  useEffect(() => {
    let live = true;
    commands.listPlayerSaves(serverId, uuid).then(
      (found) => live && setSaves(found),
      (cause) => {
        if (!live) return;
        setSaves([]);
        onError(String(cause));
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, uuid, turn]);

  const save = saves?.find((one) => keyOf(one) === picked) ?? null;
  const time = (one: Save) => new Date(one.at * 1000).toLocaleString();
  const noteOf = (one: Save) =>
    one.source === "kept" ? tr("Before a change in the app") : trBack(one.note.replace(/ (worlds only|picked)$/, "")) || tr("Backup");

  async function pick(next: string) {
    wanted.current = next;
    setPicked(next);
    onShow(null);
    const one = saves?.find((each) => keyOf(each) === next);
    if (!one) return;
    setBusy(true);
    try {
      const snapshot = await commands.readPlayerSave(serverId, uuid, one.source, one.fileName);
      if (wanted.current === next) onShow(snapshot);
    } catch (cause) {
      if (wanted.current !== next) return;
      wanted.current = NOW;
      setPicked(NOW);
      onError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function restore() {
    if (!save) return;
    const ok = await confirm(
      tr("Put back {0}'s items from {1}?", [name, time(save)]),
      tr("What you ticked is replaced with what was saved then. The current state is kept in this list, so you can go back."),
      tr("Put back"),
      true,
    );
    if (!ok) return;
    setBusy(true);
    try {
      await commands.restorePlayerSave(serverId, uuid, save.source, save.fileName, parts);
      onNotice(tr("Put back {0}'s items.", [name]));
      wanted.current = NOW;
      setPicked(NOW);
      onShow(null);
      setTurn((now) => now + 1);
      await onRestored();
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!saves) return <p className="muted player-note">{tr("Looking through the backups…")}</p>;
  if (!saves.length) return <p className="muted player-note">{tr("No backup has this player yet. Make a backup to be able to put items back later.")}</p>;
  const nothing = !parts.inventory && !parts.ender && !parts.experience;
  return (
    <div className="items-when">
      <Select
        value={picked}
        onChange={(next) => void pick(next)}
        icon="history"
        label={tr("Items at")}
        options={[
          { value: NOW, label: tr("Now") },
          ...saves.map((one) => ({ value: keyOf(one), label: time(one), hint: one.empty ? `${noteOf(one)} · ${tr("Nothing in it")}` : noteOf(one) })),
        ]}
      />
      {save && shown && (
        <>
          <Checkbox label={tr("Inventory")} checked={parts.inventory} onChange={(event) => setParts({ ...parts, inventory: event.target.checked })} />
          <Checkbox label={tr("Ender chest")} checked={parts.ender} onChange={(event) => setParts({ ...parts, ender: event.target.checked })} />
          <Checkbox label={`${tr("XP level")} ${shown.experienceLevel}`} checked={parts.experience} onChange={(event) => setParts({ ...parts, experience: event.target.checked })} />
          <button
            type="button"
            className="button primary"
            disabled={busy || !stopped || nothing}
            data-tip={!stopped ? tr("Stop the server first.") : nothing ? tr("Choose at least one thing to restore.") : undefined}
            onClick={() => void restore()}
          >
            <Icon name="undo" />
            {tr("Put back")}
          </button>
        </>
      )}
      {save && !shown && busy && <span className="muted">{tr("Loading…")}</span>}
    </div>
  );
}
