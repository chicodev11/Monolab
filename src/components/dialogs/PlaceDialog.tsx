import { useState } from "react";
import { tr } from "../../lib/i18n";
import { readPlace, type Place } from "../../lib/map/sendPlayer";
import { Button, Dialog } from "../primitives";

const AXES = ["X", "Y", "Z"];

export function PlaceDialog({ title, onClose, onPick }: { title: string; onClose: () => void; onPick: (place: Place) => void }) {
  const [typed, setTyped] = useState(["", "", ""]);
  const place = readPlace(typed[0], typed[1], typed[2]);
  const send = () => place && onPick(place);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      body={
        <form
          id="place-form"
          className="place-fields"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {AXES.map((axis, at) => (
            <label className="field ask-field" key={axis}>
              <span>{axis}</span>
              <input
                autoFocus={at === 0}
                inputMode="numeric"
                autoComplete="off"
                value={typed[at]}
                placeholder={at === 1 ? tr("Surface") : "0"}
                onChange={(event) => setTyped(typed.map((one, index) => (index === at ? event.target.value : one)))}
                onPaste={(event) => {
                  const parts = event.clipboardData.getData("text").trim().split(/[\s,]+/);
                  if (parts.length < 2 || parts.length > 3) return;
                  event.preventDefault();
                  setTyped(parts.length === 3 ? parts : [parts[0], "", parts[1]]);
                }}
              />
            </label>
          ))}
        </form>
      }
      actions={
        <>
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <button type="submit" form="place-form" className="button primary" disabled={!place}>
            {tr("Move")}
          </button>
        </>
      }
    >
      {tr("Leave Y empty to put them on the surface.")}
    </Dialog>
  );
}
