import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { MapPack } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Checkbox } from "../primitives";
import { Icon } from "../ui/Icon";

const chosen = (packs: MapPack[]) => packs.filter((one) => one.on).map((one) => one.id);

export function MapPacksPanel({ serverId, onChange }: { serverId: string; onChange: () => void }) {
  const [packs, setPacks] = useState<MapPack[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    commands.mapPacks(serverId).then(
      (found) => !gone && setPacks(found),
      (cause) => !gone && setError(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [serverId]);

  const take = useCallback(
    async (work: () => Promise<MapPack[]>) => {
      setBusy(true);
      try {
        const before = chosen(packs ?? []).join("\n");
        const next = await work();
        setPacks(next);
        setError("");
        if (chosen(next).join("\n") !== before) onChange();
      } catch (cause) {
        setError(trBack(String(cause)));
      } finally {
        setBusy(false);
      }
    },
    [packs, onChange],
  );

  const toggle = (id: string, on: boolean) => {
    const rest = chosen(packs ?? []).filter((one) => one !== id);
    void take(() => commands.setMapPacks(serverId, on ? [id, ...rest] : rest));
  };

  const add = async () => {
    const picked = await open({ multiple: true, filters: [{ name: tr("Resource pack"), extensions: ["zip"] }] });
    if (!picked) return;
    void take(() => commands.addMapPacks(serverId, Array.isArray(picked) ? picked : [picked]));
  };

  return (
    <div className="map-float map-float-packs map-float-box" role="group" aria-label={tr("Resource packs")}>
      <header>
        <strong>{tr("Resource packs")}</strong>
        <button type="button" className="map-tool" data-tip={tr("Add resource pack")} aria-label={tr("Add resource pack")} disabled={busy || !packs} onClick={() => void add()}>
          <Icon name="plus" />
        </button>
      </header>
      {error && <p>{error}</p>}
      {!packs ? (
        !error && <p>{tr("Loading…")}</p>
      ) : !packs.length ? (
        <p>{tr("Add a resource pack (.zip) to see the map with its textures.")}</p>
      ) : (
        packs.map((one) => (
          <div className="map-pack" key={one.id}>
            <Checkbox
              checked={one.on}
              disabled={busy}
              onChange={(event) => toggle(one.id, event.target.checked)}
              label={
                <>
                  {one.icon ? <img src={one.icon} alt="" /> : <Icon name="package" />}
                  <span data-tip={[one.name, one.about].filter(Boolean).join(" · ")}>
                    {one.name}
                    {one.ofServer && <small>{tr("From the server folder")}</small>}
                  </span>
                </>
              }
            />
            {!one.ofServer && (
              <button type="button" className="map-tool" data-tip={tr("Remove")} aria-label={tr("Remove {0}", [one.name])} disabled={busy} onClick={() => void take(() => commands.removeMapPack(serverId, one.id))}>
                <Icon name="trash" />
              </button>
            )}
          </div>
        ))
      )}
      {packs && packs.filter((one) => one.on).length > 1 && <p>{tr("The pack on top wins. Turn one off and on to move it up.")}</p>}
    </div>
  );
}
