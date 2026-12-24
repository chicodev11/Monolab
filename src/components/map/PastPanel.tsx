import { useCallback, useEffect, useState } from "react";
import type { PastPoint, TerrainState } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Button, Switch } from "../primitives";
import { size } from "../servers/NamesCard";
import { Icon } from "../ui/Icon";
import { MapPanel } from "./MapPanel";

const SETTLE_MS = 250;
const MOST_DOTS = 60;
const BUSY_MS = 1500;
const FRESH_MS = 30_000;

export function pastDate(at: number) {
  return new Date(at * 1000).toLocaleString([], { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function PastPanel({ serverId, world, shown, onPick, onClose }: { serverId: string; world: string; shown: PastPoint | null; onPick: (point: PastPoint | null) => void; onClose: () => void; }) {
  const [points, setPoints] = useState<PastPoint[] | null>(null);
  const [error, setError] = useState("");
  const [spot, setSpot] = useState<number | null>(null);
  const [record, setRecord] = useState<TerrainState | null>(null);
  const [sure, setSure] = useState(false);
  const [problem, setProblem] = useState("");

  const change = useCallback((work: Promise<TerrainState>) => {
    setProblem("");
    setSure(false);
    work.then(setRecord, (cause) => setProblem(trBack(String(cause))));
  }, []);

  useEffect(() => {
    let gone = false;
    setRecord(null);
    commands.terrainState(serverId).then(
      (found) => !gone && setRecord(found),
      (cause) => !gone && setProblem(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [serverId]);

  const busy = record?.busy ?? false;
  const on = record?.on ?? false;
  useEffect(() => {
    if (!busy && !on) return;
    let gone = false;
    const timer = window.setInterval(
      () => {
        commands.terrainState(serverId).then((found) => !gone && setRecord(found), () => {});
        commands.pastPoints(serverId, world).then((found) => !gone && setPoints(found), () => {});
      },
      busy ? BUSY_MS : FRESH_MS,
    );
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [serverId, world, busy, on]);

  const clear = () => {
    if (shown?.recorded) onPick(null);
    change(
      commands.clearTerrainRecord(serverId).then((found) => {
        setSpot(null);
        setPoints((all) => all?.filter((one) => !one.recorded) ?? null);
        return found;
      }),
    );
  };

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
    <MapPanel title={tr("Past terrain")} onClose={onClose}>
      {error ? (
        <p>{error}</p>
      ) : !points ? (
        <p>{tr("Reading past terrain…")}</p>
      ) : !last ? (
        <p>{tr("Nothing to look back at yet. Record the terrain, or make a backup in the Backups tab.")}</p>
      ) : (
        <>
        <span className="past-when">
          <strong>{label}</strong>
          {point && <small>{point.recorded ? tr("Terrain record") : trBack(point.note.replace(/ (worlds only|picked)$/, "")) || tr("Backup")}</small>}
        </span>
        <div className="past-row">
          <button type="button" className="map-tool" data-tip={tr("Earlier point")} aria-label={tr("Earlier point")} disabled={now <= 0} onClick={() => setSpot(now - 1)}>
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
          <button type="button" className="map-tool" data-tip={tr("Later point")} aria-label={tr("Later point")} disabled={now >= last} onClick={() => setSpot(now + 1)}>
            <Icon name="chevron-right" />
          </button>
        </div>
        </>
      )}
      {record && (
        <div className="past-row past-record">
          <div className="past-switch" data-tip={tr("Every 10 minutes and when the server stops. Land nobody stayed on shows how it looks today.")}>
            <Switch checked={on} aria-label={tr("Record the terrain")} onChange={(event) => change(commands.setTerrainRecord(serverId, event.target.checked))} />
            <span>{tr("Record the terrain")}</span>
          </div>
          {busy ? <small role="status">{tr("Recording…")}</small> : !!record.sizeMib && <small>{size(record.sizeMib * 1_048_576)}</small>}
          {!on && !busy && !!record.sizeMib && (
            <Button size="sm" onClick={() => (sure ? clear() : setSure(true))}>
              {sure ? tr("Delete for good") : tr("Delete records")}
            </Button>
          )}
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
    </MapPanel>
  );
}
