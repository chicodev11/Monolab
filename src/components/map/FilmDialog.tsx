import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { BlockArea, BlockBox, BlockChange, BlockSkins } from "../../lib/bindings";
import { onWeb } from "../../lib/bridge";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { offerDownload } from "../../lib/files/pickFile";
import { Button, IconButton, SegmentedControl, Switch } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { makeGrid, normal, reducedMotion } from "./BlockView3D";
import { aroundChanges } from "./blockArea";
import { FilmStage, filmStep, filmType } from "./film";
import { dryOf } from "./tileBuild";

const LENGTHS = ["15", "30", "60"] as const;
const USUAL_DAYS = 7;

function base64Of(blob: Blob) {
  return new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result);
      done(text.slice(text.indexOf(",") + 1));
    };
    reader.onerror = () => fail(new Error(tr("Couldn't read the recording.")));
    reader.readAsDataURL(blob);
  });
}

export function FilmDialog({ serverId, name, area, onClose, onNotice }: { serverId: string; name: string; area: BlockArea; onClose: () => void; onNotice: (message: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<FilmStage | null>(null);
  const [days, setDays] = useState<string[] | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [changes, setChanges] = useState<BlockChange[] | null>(null);
  const [more, setMore] = useState(false);
  const [box, setBox] = useState<BlockBox | null>(null);
  const [skins, setSkins] = useState<BlockSkins | null>(null);
  const [error, setError] = useState("");
  const [length, setLength] = useState<(typeof LENGTHS)[number]>("30");
  const [turning, setTurning] = useState(() => !reducedMotion());
  const [playing, setPlaying] = useState(false);
  const [part, setPart] = useState(1);
  const [saving, setSaving] = useState<"" | "recording" | "writing">("");
  const stop = useRef(false);

  useEffect(() => {
    let gone = false;
    commands.blockLog(serverId, "", "", area.world).then(
      (page) => {
        if (gone) return;
        setDays(page.days);
        setTo(page.days[0] ?? "");
        setFrom(page.days[Math.min(USUAL_DAYS, page.days.length) - 1] ?? "");
      },
      (cause) => !gone && setError(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [serverId, area.world]);

  useEffect(() => {
    if (!from || !to || !days) return;
    let gone = false;
    setChanges(null);
    setBox(null);
    setSkins(null);
    setError("");
    setPlaying(false);
    const wanted = days.filter((one) => one >= from && one <= to).sort();
    void (async () => {
      try {
        const page = await commands.blockFilm(serverId, area.world, [area.x0, area.y0, area.z0, area.x1, area.y1, area.z1], wanted);
        if (gone) return;
        setMore(page.more);
        setChanges(page.changes);
        if (!page.changes.length) return;
        const extra = [...new Set(page.changes.flatMap((one) => [normal(one.from), normal(one.to)]))];
        const found = await commands.blockBox(serverId, aroundChanges(area, page.changes), extra);
        const names = found.names.map(dryOf);
        for (;;) {
          const looks = await commands.blockSkins(serverId, names);
          if (gone) return;
          if (!looks.waiting) {
            setBox({ ...found, names });
            setSkins(looks);
            return;
          }
          await new Promise((done) => window.setTimeout(done, 3000));
          if (gone) return;
        }
      } catch (cause) {
        if (!gone) setError(trBack(String(cause)));
      }
    })();
    return () => {
      gone = true;
    };
  }, [serverId, area, days, from, to]);

  const grid = useMemo(() => (box && changes ? makeGrid(box, changes) : null), [box, changes]);
  const total = grid?.steps.length ?? 0;
  const turn = useRef(turning);
  useEffect(() => {
    const element = host.current;
    if (!element || !grid || !grid.steps.length) return;
    const made = new FilmStage(element, grid, skins);
    made.turning = turn.current;
    stage.current = made;
    made.show(1);
    setPart(1);
    return () => {
      stage.current = null;
      made.dispose();
    };
  }, [grid, skins]);

  useEffect(() => {
    turn.current = turning;
    if (stage.current) stage.current.turning = turning;
  }, [turning]);
  useEffect(() => {
    if (!saving) stage.current?.show(part);
  }, [part, turning, saving]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const passed = Math.min(200, now - last) / (Number(length) * 1000);
      last = now;
      setPart((was) => {
        if (was + passed < 1) return was + passed;
        setPlaying(false);
        return 1;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, length]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, saving]);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const saveFilm = async () => {
    const type = filmType();
    if (!stage.current || !type) return;
    const ending = type.startsWith("video/mp4") ? "mp4" : "webm";
    const title = `${name}-${from}-${to}.${ending}`;
    setPlaying(false);
    setError("");
    stop.current = false;
    try {
      const target = onWeb ? title : await save({ title: tr("Save video"), defaultPath: title, filters: [{ name: ending.toUpperCase(), extensions: [ending] }] });
      if (typeof target !== "string") return;
      setSaving("recording");
      const film = await stage.current.record(Number(length), setPart, () => stop.current);
      if (!film) return;
      setSaving("writing");
      const data = await base64Of(film);
      if (onWeb) offerDownload(title, data, film.type);
      else await commands.saveFilm(target, data);
      onNotice(tr("Saved the video."));
    } catch (cause) {
      setError(trBack(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setSaving("");
    }
  };

  const step = filmStep(part, total);
  const at = grid && step > 0 ? grid.steps[step - 1].change.at : null;
  const note = error
    ? error
    : days && !days.length
      ? tr("There is no block log yet. It fills up while people play on a server with the add-on.")
      : !changes
        ? tr("Reading the block log…")
        : !changes.length || (grid && !total)
          ? tr("Nothing was built here in these days. Pick other days or another place.")
          : !grid
            ? tr("Loading block textures…")
            : "";
  const options = (days ?? []).map((one) => ({ value: one, label: one }));
  return (
    <div className="modal-backdrop roomy" role="presentation" onClick={() => !saving && onClose()}>
      <div className="add-modal block-view-dialog" role="dialog" aria-label={tr("Timelapse")} onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>{tr("Timelapse")}</h3>
          <button className="close" aria-label={tr("Close")} disabled={!!saving} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="block-view-bar film-bar">
          {!!days?.length && (
            <>
              <Dropdown label={tr("First day")} value={from} options={options.filter((one) => one.value <= to)} disabled={!!saving} onChange={setFrom} />
              <Dropdown label={tr("Last day")} value={to} options={options.filter((one) => one.value >= from)} disabled={!!saving} onChange={setTo} />
              <SegmentedControl value={length} options={LENGTHS.map((one) => ({ value: one, label: tr("{0} s", [one]) }))} onChange={(next) => !saving && setLength(next)} />
              <span className="film-turn">
                <Switch checked={turning} disabled={!!saving} aria-label={tr("Turn the camera")} onChange={(event) => setTurning(event.target.checked)} />
                {tr("Turn the camera")}
              </span>
            </>
          )}
        </div>
        <div className="block-view-stage">
          {note && <p className="block-view-note">{note}</p>}
          <div ref={host} className="block-view-canvas" />
        </div>
        {total > 0 && (
          <div className="block-view-replay">
            <IconButton
              icon={playing ? "pause" : "play"}
              label={playing ? tr("Pause") : tr("Play")}
              disabled={!!saving}
              onClick={() => {
                if (!playing && part >= 1) setPart(0);
                setPlaying(!playing);
              }}
            />
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(part * 1000)}
              disabled={!!saving}
              aria-label={tr("Position in the video")}
              onChange={(event) => {
                setPlaying(false);
                setPart(Number(event.target.value) / 1000);
              }}
            />
            <span className="block-view-now">{at ? new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : from}</span>
          </div>
        )}
        <footer className="block-view-foot film-foot">
          <span className="muted">
            {saving === "recording"
              ? tr("Recording at normal speed. Keep this window open.")
              : saving === "writing"
                ? tr("Saving…")
                : more
                  ? tr("There are too many changes for one video, so only the first ones are shown. Pick fewer days.")
                  : tr("Built from the block log, so only what players changed is in it.")}
          </span>
          {saving === "recording" ? (
            <Button
              onClick={() => {
                stop.current = true;
              }}
            >
              {tr("Cancel")}
            </Button>
          ) : (
            <Button variant="primary" disabled={!total || !!saving || !filmType()} onClick={() => void saveFilm()}>
              {tr("Save video")}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}
