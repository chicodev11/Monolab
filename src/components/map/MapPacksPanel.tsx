import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { MapPack } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Checkbox } from "../primitives";
import { Icon } from "../ui/Icon";
import { ExtensionAccess } from "./ExtensionAccess";
import { MapPanel } from "./MapPanel";
import { packAbout, packName } from "./packWords";

const chosen = (packs: MapPack[]) => packs.filter((one) => one.on).map((one) => one.id);
const painting = (packs: MapPack[]) => chosen(packs.filter((one) => !one.builtIn)).join("\n");
const waits = (one: MapPack) => !!one.code && !one.code.granted;

export function MapPacksPanel({ serverId, onChange, onCode }: { serverId: string; onChange?: () => void; onCode: () => void }) {
  const [packs, setPacks] = useState<MapPack[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<MapPack | null>(null);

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
        const before = packs ?? [];
        const next = await work();
        setPacks(next);
        setError("");
        if (painting(next) !== painting(before)) onChange?.();
        onCode();
        setAsking(next.find((one) => one.on && waits(one) && !before.some((other) => other.id === one.id)) ?? null);
      } catch (cause) {
        setError(trBack(String(cause)));
      } finally {
        setBusy(false);
      }
    },
    [packs, onChange, onCode],
  );

  const toggle = (id: string, on: boolean) => {
    const pack = packs?.find((one) => one.id === id);
    if (on && pack && waits(pack)) return setAsking(pack);
    const rest = chosen(packs ?? []).filter((one) => one !== id);
    void take(() => commands.setMapPacks(serverId, on ? [id, ...rest] : rest));
  };

  const refuse = () => {
    if (asking?.on && waits(asking)) toggle(asking.id, false);
    setAsking(null);
  };

  const add = async () => {
    const picked = await open({ multiple: true, filters: [{ name: tr("Pack or extension"), extensions: ["zip"] }] });
    if (!picked) return;
    void take(() => commands.addMapPacks(serverId, Array.isArray(picked) ? picked : [picked]));
  };

  return (
    <MapPanel
      title={tr("Packs and extensions")}
      tools={
        <button type="button" className="world-side-icon" data-tip={tr("Add a pack or extension")} aria-label={tr("Add a pack or extension")} disabled={busy || !packs} onClick={() => void add()}>
          <Icon name="plus" />
        </button>
      }
    >
      {error && <p>{error}</p>}
      {!packs ? (
        !error && <p>{tr("Loading…")}</p>
      ) : !packs.length ? (
        <p>{tr("Add a resource pack for its textures, or an extension that gives mod blocks their shapes (.zip).")}</p>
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
                  <span data-tip={[packName(one), one.author, packAbout(one)].filter(Boolean).join(" · ")}>
                    {packName(one)}
                    {(one.extension || one.ofServer) && <small>{[one.on && waits(one) ? tr("Needs your permission") : one.extension && tr("Extension"), one.ofServer && tr("From the server folder")].filter(Boolean).join(" · ")}</small>}
                  </span>
                </>
              }
            />
            {one.code && (one.on || one.code.granted) && (
              <button type="button" className="world-side-icon" data-tip={tr("Permissions")} aria-label={tr("Permissions of {0}", [packName(one)])} disabled={busy} onClick={() => setAsking(one)}>
                <Icon name="shield" />
              </button>
            )}
            {!one.ofServer && !one.builtIn && (
              <button type="button" className="world-side-icon" data-tip={tr("Remove")} aria-label={tr("Remove {0}", [one.name])} disabled={busy} onClick={() => void take(() => commands.removeMapPack(serverId, one.id))}>
                <Icon name="trash" />
              </button>
            )}
          </div>
        ))
      )}
      {packs && packs.filter((one) => one.on && !one.code).length > 1 && <p>{tr("The pack on top wins. Turn one off and on to move it up.")}</p>}
      {asking && (
        <ExtensionAccess
          key={asking.id}
          pack={asking}
          onClose={refuse}
          onAllow={(permissions) => void take(() => commands.allowExtension(serverId, asking.id, asking.code?.print ?? "", permissions))}
        />
      )}
    </MapPanel>
  );
}
