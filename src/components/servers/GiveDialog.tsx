import { useState } from "react";
import { tr } from "../../lib/i18n";
import { goodItem, MOST_GIVEN } from "../../lib/players/handItems";
import { Button, Dialog } from "../primitives";
import { ItemField, ItemPickerSource } from "../studio/StudioItemPicker";
import "../studio/Studio.css";

export function GiveDialog({ server, player, start = "", onGive, onClose }: {
  server: { id: string; version: string };
  player: string;
  start?: string;
  onGive: (id: string, count: number) => Promise<unknown>;
  onClose: () => void;
}) {
  const [item, setItem] = useState(start);
  const [count, setCount] = useState("1");
  const [busy, setBusy] = useState(false);
  const amount = Number(count);
  const id = item.trim().toLowerCase();
  const ready = goodItem(id) && Number.isInteger(amount) && amount >= 1 && amount <= MOST_GIVEN;
  const give = () => {
    if (!ready || busy) return;
    setBusy(true);
    void onGive(id, amount).finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={tr("Give {0} an item", [player])}
      body={
        <div className="give-form"><ItemPickerSource version={server.version} server={server.id} studio={[]} items={id ? [id] : []}>
          <ItemField label={tr("Item")} value={item} placeholder="minecraft:diamond" empty={false} onChange={setItem} />
          <label className="field">
            <span>{tr("Count")}</span>
            <input type="number" min={1} max={MOST_GIVEN} value={count} onChange={(event) => setCount(event.target.value)} onKeyDown={(event) => event.key === "Enter" && give()} />
          </label>
        </ItemPickerSource></div>
      }
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>{tr("Cancel")}</Button>
          <Button variant="primary" disabled={!ready || busy} onClick={give}>{tr("Give")}</Button>
        </>
      }
    />
  );
}
