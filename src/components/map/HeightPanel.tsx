import { useState } from "react";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { MapPanel } from "./MapPanel";
import { heightOf } from "./heightOf";

export function HeightPanel({ low, high, cut, busy, onCut, onClose }: { low: number; high: number; cut: number | null; busy: boolean; onCut: (next: number | null) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const move = (next: number) => onCut(heightOf(next, low, high));
  const at = cut ?? high;
  return (
    <MapPanel title={tr("Height")} onClose={onClose}>
      <div className="height-row" onWheel={(event) => move(at - Math.sign(event.deltaY))}>
        <button type="button" className="map-tool" data-tip={tr("One block down")} aria-label={tr("One block down")} disabled={at <= low} onClick={() => move(at - 1)}>
          <Icon name="minus" />
        </button>
        <input
          className="height-value"
          inputMode="numeric"
          aria-label={tr("Visible height")}
          value={draft ?? (cut === null ? tr("Surface") : `Y ${cut}`)}
          onFocus={() => setDraft(cut === null ? "" : String(cut))}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            const typed = Number(draft);
            if (draft?.trim() && Number.isFinite(typed)) move(Math.round(typed));
            setDraft(null);
          }}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        />
        <button type="button" className="map-tool" data-tip={tr("One block up")} aria-label={tr("One block up")} disabled={cut === null} onClick={() => move(at + 1)}>
          <Icon name="plus" />
        </button>
        <button type="button" className="button ghost small height-top" disabled={cut === null} onClick={() => onCut(null)}>
          {tr("Back to the surface")}
        </button>
      </div>
      <input
        className="height-slider"
        type="range"
        min={low}
        max={high}
        step={1}
        value={at}
        aria-label={tr("Visible height")}
        aria-valuetext={cut === null ? tr("Surface") : `Y ${cut}`}
        aria-busy={busy}
        onChange={(event) => move(Number(event.target.value))}
      />
      <div className="height-ends">
        <span>{`Y ${low}`}</span>
        <span>{tr("Surface")}</span>
      </div>
    </MapPanel>
  );
}
