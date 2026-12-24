import { useEffect, useState } from "react";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { MapPanel } from "./MapPanel";
import { heightOf } from "./heightOf";

const SHOWN_MS = 1200;

export function HeightPanel({ low, high, cut, busy, onCut, onClose }: { low: number; high: number; cut: number | null; busy: boolean; onCut: (next: number | null) => void; onClose: () => void }) {
  const [moved, setMoved] = useState(0);
  useEffect(() => {
    if (!moved) return;
    const timer = window.setTimeout(() => setMoved(0), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [moved]);
  const move = (next: number) => {
    onCut(heightOf(next, low, high));
    setMoved((was) => was + 1);
  };
  const at = cut ?? high;
  const name = cut === null ? tr("Surface") : `Y ${cut}`;
  const part = high > low ? (at - low) / (high - low) : 1;
  return (
    <MapPanel title={tr("Height")} onClose={onClose}>
      <div className="height-row" onWheel={(event) => move(at - Math.sign(event.deltaY))}>
        <button type="button" className="map-tool" data-tip={tr("One block down")} aria-label={tr("One block down")} disabled={at <= low} onClick={() => move(at - 1)}>
          <Icon name="minus" />
        </button>
        <div className="height-track">
          {moved > 0 && (
            <span className="height-now" aria-hidden="true" style={{ left: `calc(8px + (100% - 16px) * ${part})` }}>
              {name}
            </span>
          )}
          <input
            className="height-slider"
            type="range"
            min={low}
            max={high}
            step={1}
            value={at}
            aria-label={tr("Visible height")}
            aria-valuetext={name}
            aria-busy={busy}
            onChange={(event) => move(Number(event.target.value))}
          />
        </div>
        <button type="button" className="map-tool" data-tip={tr("One block up")} aria-label={tr("One block up")} disabled={cut === null} onClick={() => move(at + 1)}>
          <Icon name="plus" />
        </button>
      </div>
      <button type="button" className="button ghost small height-top" disabled={cut === null} onClick={() => onCut(null)}>
        {tr("Back to the surface")}
      </button>
    </MapPanel>
  );
}
