import { tr } from "../../lib/i18n";

const SHOWN_KEY = "monolab-drive-keys";

export function keysShown() {
  try {
    return localStorage.getItem(SHOWN_KEY) !== "0";
  } catch {
    return true;
  }
}

export function showKeys(on: boolean) {
  try {
    localStorage.setItem(SHOWN_KEY, on ? "1" : "0");
  } catch {
    return on;
  }
  return on;
}

export function DriveKeys({ full }: { full: boolean }) {
  const rows: [string[], string][] = full
    ? [
        [["W", "A", "S", "D"], tr("Walk")],
        [["Space"], tr("Jump")],
        [["Shift"], tr("Sneak")],
        [["Ctrl"], tr("Sprint")],
        [[tr("Left click")], tr("Hit, hold to mine")],
        [[tr("Right click")], tr("Use, hold to eat")],
        [["1 – 9"], tr("Pick a hotbar slot")],
        [["E"], tr("Inventory")],
        [["Q"], tr("Drop")],
        [["F"], tr("Swap hands")],
        [["Esc"], tr("Free the mouse, then stop")],
      ]
    : [
        [["W", "A", "S", "D"], tr("Walk")],
        [["Space"], tr("Jump")],
        [[tr("Drag")], tr("Look around")],
        [[tr("Left click")], tr("Hit")],
        [[tr("Right click")], tr("Use a block")],
        [["E"], tr("Close a chest")],
        [["Esc"], tr("Stop")],
      ];
  return (
    <dl className="drive-help" aria-label={tr("Controls")}>
      {rows.map(([keys, what]) => (
        <div key={what}>
          <dt>
            {keys.map((one) => (
              <kbd key={one}>{one}</kbd>
            ))}
          </dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}
