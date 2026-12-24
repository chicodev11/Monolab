import { useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import type { Pregen } from "./pregen";

export function PregenChip({
  serverId,
  pregen,
  onError,
}: {
  serverId: string;
  pregen: Pregen;
  onError: (cause: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const act = async (action: "pause" | "continue" | "cancel") => {
    setBusy(true);
    try {
      await commands.chunkyRun(
        serverId,
        action,
        pregen.world,
        0,
        0,
        0,
        0,
        "square",
      );
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };
  const percent = pregen.percent ?? 0;
  const running = pregen.state === "running";
  const done = pregen.state === "finished";
  return (
    <div className="map-float map-float-box map-float-pregen">
      <div className="map-pregen-row">
        <strong>
          {done
            ? tr("Chunks generated")
            : running
              ? tr("Generating chunks")
              : tr("Chunk generation paused")}
        </strong>
        <span>{percent.toFixed(1)}%</span>
        {!done && (
          <>
            <button
              className="map-tool"
              disabled={busy}
              data-tip={running ? tr("Pause") : tr("Continue")}
              aria-label={running ? tr("Pause") : tr("Continue")}
              onClick={() => void act(running ? "pause" : "continue")}
            >
              <Icon name={running ? "pause" : "play"} />
            </button>
            <button
              className="map-tool"
              disabled={busy}
              data-tip={tr("Cancel")}
              aria-label={tr("Cancel")}
              onClick={() => void act("cancel")}
            >
              <Icon name="close" />
            </button>
          </>
        )}
      </div>
      <div className="progress-track">
        <span style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
      {running && pregen.eta && (
        <small className="muted">{tr("{0} to go", [pregen.eta])}</small>
      )}
    </div>
  );
}
