import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Clip, ClipList_Serialize as ClipList, Incident } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { List, ListRow, Switch } from "../primitives";
import { Icon } from "../ui/Icon";
import { actorName } from "./rollback";

function title(one: Incident) {
  if (one.kind === "death") return tr("{0} died", [one.player]);
  if (one.kind === "explosion") return one.player ? tr("Explosion by {0}", [actorName(one.player)]) : tr("Explosion");
  return tr("{0} broke a lot of blocks", [one.player]);
}

function icon(one: Incident) {
  if (one.kind === "death") return "skull";
  return one.kind === "explosion" ? "flame" : "hammer";
}

function when(at: number) {
  return new Date(at).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function ClipsPanel({ serverId, onOpen }: { serverId: string; onOpen: (clip: Clip) => void }) {
  const [list, setList] = useState<ClipList | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const take = useCallback((work: Promise<ClipList>) => {
    setBusy(true);
    return work
      .then(
        (got) => {
          setList(got);
          setError("");
        },
        (cause) => setError(trBack(String(cause))),
      )
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    let gone = false;
    let stop = () => {};
    const load = () =>
      void commands.clips(serverId).then(
        (got) => !gone && setList(got),
        (cause) => !gone && setError(trBack(String(cause))),
      );
    load();
    void listen<string>("clips-changed", (event) => {
      if (event.payload === serverId) load();
    }).then((unlisten) => {
      if (gone) unlisten();
      else stop = unlisten;
    });
    return () => {
      gone = true;
      stop();
    };
  }, [serverId]);

  const open = (one: Incident) => {
    setBusy(true);
    commands
      .clip(serverId, one.id)
      .then(onOpen, (cause) => setError(trBack(String(cause))))
      .finally(() => setBusy(false));
  };

  const clips = list?.clips ?? [];
  return (
    <section className="dock-part">
      <header>
        <strong>{tr("Recordings")}</strong>
        <Switch checked={!!list?.on} disabled={!list || busy} aria-label={tr("Record deaths, explosions and mass breaking")} onChange={(event) => void take(commands.setClipsOn(serverId, event.target.checked))} />
      </header>
      {error && <p className="world-side-empty">{error}</p>}
      {!list ? (
        !error && <p className="world-side-empty">{tr("Loading…")}</p>
      ) : !clips.length ? (
        <p className="world-side-empty">
          {list.on
            ? tr("Deaths, explosions and mass breaking show up here a minute after they happen.")
            : tr("Turn this on to keep the minutes around deaths, explosions and mass breaking.")}
        </p>
      ) : (
        <List variant="plain" density="compact" className="world-side-list">
          {clips.map((one) => (
            <ListRow
              key={one.id}
              onClick={() => open(one)}
              leading={<span className="world-spot-face plain"><Icon name={icon(one)} /></span>}
              title={title(one)}
              subtitle={
                <span data-tip={[`${when(one.at)} · ${one.x}, ${one.y}, ${one.z}`, one.text].filter(Boolean).join(" · ")}>
                  {when(one.at)} · {one.x}, {one.y}, {one.z}
                </span>
              }
              actions={
                <button type="button" className="icon-button danger" aria-label={tr("Delete recording")} data-tip={tr("Delete recording")} disabled={busy} onClick={() => void take(commands.removeClip(serverId, one.id))}>
                  <Icon name="trash" />
                </button>
              }
            />
          ))}
        </List>
      )}
    </section>
  );
}
