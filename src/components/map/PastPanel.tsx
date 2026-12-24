import { useEffect, useState } from "react";
import type { PastPoint } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

const SETTLE_MS = 250;
const MOST_DOTS = 60;

export function pastDate(at: number) {
  return new Date(at * 1000).toLocaleString([], { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function PastPanel({ serverId, world, shown, onPick }: { serverId: string; world: string; shown: PastPoint | null; onPick: (point: PastPoint | null) => void }) {
  const [points, setPoints] = useState<PastPoint[] | null>(null);
  const [error, setError] = useState("");
  const [spot, setSpot] = useState<number | null>(null);

  useEffect(() => {
    let gone = false;
    setPoints(null);
    setSpot(null);
    commands.pastPoints(serverId, world).then(
      (found) => !gone && setPoints(found),
      (cause) => !gone && setError(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [serverId, world]);

  useEffect(() => {
    if (spot === null || !points) return;
    const timer = window.setTimeout(() => {
      setSpot(null);
      onPick(points[spot] ?? null);
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [spot, points, onPick]);

  const last = points?.length ?? 0;
  const held = shown && points ? points.findIndex((one) => one.file === shown.file) : -1;
  const now = spot ?? (held < 0 ? last : held);
  const point = points?.[now] ?? null;
  const label = point ? pastDate(point.at) : tr("Now");
  return (
    <div className="map-float map-float-past map-float-box" role="group" aria-label={tr("Past terrain")}>
      {error ? (
        <p>{error}</p>
      ) : !points ? (
        <p>{tr("Reading backups…")}</p>
      ) : !last ? (
        <p>{tr("There is no backup of this world yet. Make one in the Backups tab to look back at it here.")}</p>
      ) : (
        <>
          <button type="button" className="map-tool" data-tip={tr("Older backup")} aria-label={tr("Older backup")} disabled={now <= 0} onClick={() => setSpot(now - 1)}>
            <Icon name="chevron-left" />
          </button>
          <div className="past-track">
            <input type="range" min={0} max={last} step={1} value={now} aria-label={tr("Past terrain")} aria-valuetext={label} onChange={(event) => setSpot(Number(event.target.value))} />
            {last <= MOST_DOTS && (
              <div className="past-dots" aria-hidden="true">
                {Array.from({ length: last + 1 }, (_, at) => (
                  <i key={at} className={at === now ? "on" : ""} />
                ))}
              </div>
            )}
          </div>
          <button type="button" className="map-tool" data-tip={tr("Newer backup")} aria-label={tr("Newer backup")} disabled={now >= last} onClick={() => setSpot(now + 1)}>
            <Icon name="chevron-right" />
          </button>
          <span className="past-when">
            <strong>{label}</strong>
            {point && <small>{trBack(point.note.replace(/ (worlds only|picked)$/, "")) || tr("Backup")}</small>}
          </span>
        </>
      )}
    </div>
  );
}
