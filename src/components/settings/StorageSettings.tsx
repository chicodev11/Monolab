import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { StorageUse } from "../../lib/bindings";
import type { OwnSettings } from "../../lib/settings/settingRows";
import { fileSize } from "../../lib/format";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";

const TRASH_DAYS = [0, 7, 30, 90];
const MAP_MIB = [256, 512, 1024, 2048, 4096];

export function StorageSettings({
  settings,
  update,
  onNotice,
  onError,
  openTrash,
}: {
  settings: OwnSettings;
  update: (next: Partial<OwnSettings>) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  openTrash: () => void;
}) {
  const [use, setUse] = useState<StorageUse | null>(null);
  const [busy, setBusy] = useState("");
  const load = useCallback(() => {
    void commands.storageUse().then(setUse, (cause) => onError(String(cause)));
  }, [onError]);
  useEffect(load, [load]);
  const clear = async (server: string | null) => {
    setBusy(server ?? "all");
    try {
      onNotice(tr("Freed {0}.", [fileSize(await commands.clearStorageCache(server))]));
      load();
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy("");
    }
  };
  const cache = use?.servers.reduce((sum, one) => sum + one.cache, 0) ?? 0;
  const show = (bytes: number | undefined) => (use ? fileSize(bytes ?? 0) : tr("Measuring…"));
  const line = (label: string, hint: string, bytes: number | undefined, action?: ReactNode) => (
    <div className="setting-row">
      <div>
        <strong>{label}</strong>
        <small>{hint}</small>
      </div>
      <span className="storage-size">{show(bytes)}</span>
      {action}
    </div>
  );
  return (
    <>
      <section className="settings-group">
        <h3 className="settings-group-title"><Icon name="disk" />{tr("Storage space")}</h3>
        <div className="settings-group-rows">
          {line(
            tr("Files the app can make again"),
            tr("Map pictures and copies of worlds and mods. Clearing them is safe; maps take longer to open the next time."),
            cache,
            <button type="button" className="button secondary small" disabled={!cache || !!busy} data-tip={!cache ? tr("Nothing to clear.") : undefined} onClick={() => void clear(null)}>
              {busy === "all" ? tr("Clearing…") : tr("Clear all")}
            </button>,
          )}
          {line(tr("Saved 3D map"), tr("Shared by every server."), use?.map)}
          {line(
            tr("Trash"),
            tr("Servers removed from the list."),
            use?.trash,
            <button type="button" className="button secondary small" onClick={openTrash}>
              {tr("Open")}
            </button>,
          )}
          {line(tr("Agent chats and sign-ins"), tr("Delete a chat from the Agent screen to make it smaller."), use?.chats)}
          {line(tr("Minecraft files"), tr("Used to draw blocks and to start the game."), use?.client)}
        </div>
      </section>
      <section className="settings-group">
        <h3 className="settings-group-title"><Icon name="sliders" />{tr("Limits")}</h3>
        <div className="settings-group-rows">
          <div className="setting-row">
            <div>
              <strong>{tr("Empty the trash by itself")}</strong>
              <small>{tr("Deletes a removed server for good after this many days.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown
                value={String(settings.trashDays ?? 0)}
                onChange={(next) => update({ trashDays: Number(next) })}
                options={TRASH_DAYS.map((days) => ({ value: String(days), label: days ? tr("After {0} days", [days]) : tr("Keep until I empty it") }))}
              />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <strong>{tr("Saved 3D map limit")}</strong>
              <small>{tr("The oldest pieces go first when it is full.")}</small>
            </div>
            <div className="setting-input theme-pick">
              <Dropdown
                value={String(settings.mapStoreMib ?? 512)}
                onChange={(next) => update({ mapStoreMib: Number(next) })}
                options={MAP_MIB.map((mib) => ({ value: String(mib), label: fileSize(mib * 1024 * 1024) }))}
              />
            </div>
          </div>
        </div>
      </section>
      {use && use.servers.length > 0 && (
        <section className="settings-group">
          <h3 className="settings-group-title"><Icon name="server" />{tr("Servers")}</h3>
          <div className="settings-group-rows">
            {use.servers.map((one) => (
              <div className="setting-row" key={one.id}>
                <div>
                  <strong>{one.name}</strong>
                  <small>{tr("Backups {0} · File history {1} · Can be made again {2}", [fileSize(one.backups), fileSize(one.history), fileSize(one.cache)])}</small>
                </div>
                <span className="storage-size">{fileSize(one.cache + one.backups + one.history + one.other)}</span>
                <button type="button" className="button secondary small" disabled={!one.cache || !!busy} data-tip={!one.cache ? tr("Nothing to clear.") : undefined} onClick={() => void clear(one.id)}>
                  {busy === one.id ? tr("Clearing…") : tr("Clear")}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
