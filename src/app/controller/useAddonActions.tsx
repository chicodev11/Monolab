import type { Instance, AddonUpdate } from "../shared";
import type { AddonRollbackEntry } from "../../lib/bindings";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { commands } from "../../lib/ipc";
import { waitingName } from "../../components/servers/WaitingChanges";
import { neededBy } from "../../lib/addonNeeds";
import { type AddonVersion } from "../../components/dialogs/VersionDialog";
import { type UpdateRow, type UpdateChoice } from "../../components/dialogs/UpdateDialog";
import { tr, trBack } from "../../lib/i18n";
import { isOff } from "../../lib/format";
import { Addon, WaitingAddon } from "../shared";

type AddonActionsNeeds = {
  addonCards: Record<string, { title: string; summary?: string; iconUrl: string | null; compatibility: string; warn: boolean; projectId: string; version?: string; }>;
  addonDrag: RefObject<{ index: number; base: string[]; on: boolean; } | null>;
  addonDragged: RefObject<boolean>;
  addons: Addon[];
  addonUpdateBy: Map<string, AddonUpdate>;
  addonUpdates: AddonUpdate[] | null;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  pickedAddons: string[];
  refreshAddons: (instance?: Instance | null) => Promise<void>;
  selected: Instance | null;
  setAddonCards: Dispatch<SetStateAction<Record<string, { title: string; summary?: string; iconUrl: string | null; compatibility: string; warn: boolean; projectId: string; version?: string; }>>>;
  setAddons: Dispatch<SetStateAction<Addon[]>>;
  setAddonUpdates: Dispatch<SetStateAction<AddonUpdate[] | null>>;
  setCheckingUpdates: Dispatch<SetStateAction<boolean>>;
  setDialogBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setPickedAddons: Dispatch<SetStateAction<string[]>>;
  setUpdateBusy: Dispatch<SetStateAction<boolean>>;
  setUpdatePlan: Dispatch<SetStateAction<UpdateRow[] | null>>;
  setVersionPick: Dispatch<SetStateAction<{ addon: Addon; projectId: string; title: string; iconUrl: string | null; list: AddonVersion[] | null; error: string; } | null>>;
  setWaiting: Dispatch<SetStateAction<WaitingAddon[]>>;
  updatePlan: UpdateRow[] | null;
  versionPick: { addon: Addon; projectId: string; title: string; iconUrl: string | null; list: AddonVersion[] | null; error: string; } | null;
};

export function useAddonActions({ addonCards, addonDrag, addonDragged, addons, addonUpdateBy, addonUpdates, call, confirmAction, pickedAddons, refreshAddons, selected, setAddonCards, setAddons, setAddonUpdates, setCheckingUpdates, setDialogBusy, setError, setNotice, setPickedAddons, setUpdateBusy, setUpdatePlan, setVersionPick, setWaiting, updatePlan, versionPick }: AddonActionsNeeds) {
  const waits = !!selected && !selected.panelHost && !isOff(selected.status);
  const later = () => (waits ? " " + tr("Applies on the next start.") : "");
  async function loadWaiting(instance = selected) {
    if (!instance) return;
    try {
      setWaiting(
        await commands.listPendingAddons(instance.id),
      );
    } catch {
      setWaiting([]);
    }
  }
  async function cancelWaiting(entry: WaitingAddon) {
    if (!selected) return;
    const ok = await call(
      () =>
        commands.cancelPendingAddon(selected.id, entry.id),
      tr("Removed {0} from the queue.", [waitingName(entry)]),
    );
    if (ok) void loadWaiting();
  }
  async function checkAddonUpdates(quiet = false) {
    if (!selected) return;
    setCheckingUpdates(true);
    try {
      if (!quiet) setError(null);
      const found = await commands.checkAddonUpdates(selected.id);
      setAddonUpdates(found);
    } catch (cause) {
      if (!quiet) setError(String(cause));
      setAddonUpdates(null);
    } finally {
      setCheckingUpdates(false);
    }
  }
  function openUpdatePlan(only?: string[]) {
    const rows: UpdateRow[] = (addonUpdates ?? []).filter((update) => !only || only.includes(update.fileName)).map((update) => {
      const card = addonCards[update.fileName];
      const addon = addons.find((one) => one.fileName === update.fileName);
      return {
        update,
        title: card?.title || update.displayName || addon?.name || update.fileName,
        iconUrl: card?.iconUrl ?? null,
        projectId: card?.projectId ?? null,
        kind: addon?.kind === "plugin" ? "plugin" : "mod",
      };
    });
    if (rows.length) setUpdatePlan(rows);
  }
  async function runUpdatePlan(choices: UpdateChoice[]) {
    if (!selected || !updatePlan) return;
    const latest = choices.filter((one) => one.versionId === null).map((one) => one.fileName);
    const pinned = choices.filter((one) => one.versionId !== null);
    setUpdateBusy(true);
    try {
      if (latest.length) await applyAddonUpdates(latest, false);
      for (const one of pinned) {
        const row = updatePlan.find((item) => item.update.fileName === one.fileName);
        const addon = addons.find((item) => item.fileName === one.fileName);
        if (!row?.projectId || !addon || !one.versionId) continue;
        const versionId = one.versionId;
        await call(
          () =>
            commands.deleteAddon(selected.id, addon.fileName, addon.kind)
              .then(() => commands.installModrinth(selected.id, row.projectId!, row.kind, versionId)),
          tr("Changed {0} to {1}.", [row.title, one.versionName]) + later(),
        );
      }
      void refreshAddons();
    } finally {
      setUpdateBusy(false);
      setUpdatePlan(null);
    }
  }
  async function applyAddonUpdates(fileNames: string[], ask = true) {
    if (!selected || !fileNames.length) return;
    if (
      ask &&
      !(await confirmAction(
        fileNames.length === 1
          ? tr("Update to the latest version?")
          : tr("Update {0, plural, one {# item} other {# items}} to the latest version?", [fileNames.length]),
        isOff(selected.status)
          ? tr("Downloads the new file and verifies its SHA‑512 hash before removing the old file. The old file is kept so you can roll back.")
          : tr("The server is running, so this can't be changed yet. The new file will be downloaded now and applied on the next start. The current version keeps running until then."),
        tr("Update"),
      ))
    )
      return;
    const done = await call(
      () =>
        commands.applyAddonUpdates(selected.id, fileNames).then((result) => {
          setNotice(
            result.queued
              ? tr("{0} downloaded. Will apply when the server restarts.", [result.queued])
              : tr("Update applied. The previous file was kept."),
          );
          return result;
        }),
    );
    if (done) {
      void refreshAddons();
      void loadWaiting();
    }
  }
  async function bulkToggleAddons(on: boolean) {
    if (!selected) return;
    const targets = addons.filter(
      (one) => pickedAddons.includes(one.fileName) && one.enabled !== on,
    );
    if (!targets.length) return;
    const left = on ? [] : neededBy(addons, targets.map((one) => one.fileName));
    if (
      left.length &&
      !(await confirmAction(tr("Other add-ons need these"), tr("These may not load without them."), tr("Disable anyway"), true, left.map((one) => one.name)))
    )
      return;
    const ok = await call(async () => {
      for (const one of targets) {
        await commands.toggleAddon(selected.id, one.fileName, one.kind);
      }
    }, (on ? tr("Turned on {0}.", [targets.length]) : tr("Turned off {0}.", [targets.length])) + later());
    if (ok) {
      setPickedAddons([]);
      void refreshAddons();
    }
  }
  async function bulkDeleteAddons() {
    if (!selected || !pickedAddons.length) return;
    const left = neededBy(addons, pickedAddons);
    if (
      !(await confirmAction(
        tr("Move {0, plural, one {# item} other {# items}} to the trash?", [pickedAddons.length]),
        left.length
          ? tr("Add-ons that stay need some of these and may not load without them: {0}", [left.map((one) => one.name).join(", ")])
          : tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
        addons.filter((one) => pickedAddons.includes(one.fileName)).map((one) => one.name),
      ))
    )
      return;
    const targets = addons.filter((one) => pickedAddons.includes(one.fileName));
    const ok = await call(async () => {
      for (const one of targets) {
        await commands.deleteAddon(selected.id, one.fileName, one.kind);
      }
    }, tr("Moved {0, plural, one {# item} other {# items}} to the trash.", [targets.length]) + later());
    if (ok) {
      setPickedAddons([]);
      void refreshAddons();
    }
  }
  async function openVersionPick(one: Addon) {
    if (!selected) return;
    const card = addonCards[one.fileName];
    const projectId = card?.projectId;
    if (!projectId) {
      setError(
        tr("Couldn't find {0} on Modrinth, so you can't change its version here. Download and add it manually.", [one.name]),
      );
      return;
    }
    const title = card?.title ?? one.name;
    setVersionPick({
      addon: one,
      projectId,
      title,
      iconUrl: card?.iconUrl ?? null,
      list: null,
      error: "",
    });
    try {
      const list = await commands.listAddonVersions(selected.id, projectId, one.kind === "plugin" ? "plugin" : "mod");
      setVersionPick((open) => (open?.projectId === projectId ? { ...open, list } : open));
    } catch (cause) {
      const error = trBack(String(cause));
      setVersionPick((open) => (open?.projectId === projectId ? { ...open, list: [], error } : open));
    }
  }
  async function swapVersion(version: AddonVersion) {
    if (!selected || !versionPick) return;
    const { addon, projectId, title } = versionPick;
    if (!isOff(selected.status) && addonUpdateBy.get(addon.fileName)?.newVersion === version.name) {
      setDialogBusy(true);
      await applyAddonUpdates([addon.fileName], false);
      setDialogBusy(false);
      setVersionPick(null);
      return;
    }
    setDialogBusy(true);
    await call(
      () =>
        commands.deleteAddon(selected.id, addon.fileName, addon.kind)
          .then(() =>
            commands.installModrinth(selected.id, projectId, addon.kind === "plugin" ? "plugin" : "mod", version.id),
          )
          .then(() => refreshAddons()),
      tr("Changed {0} to {1}.", [title, version.name]) + later(),
    );
    setDialogBusy(false);
    setVersionPick(null);
  }
  function holdAddonDrag(next: typeof addonDrag.current) {
    addonDrag.current = next;
  }
  function markAddonDragged(on: boolean) {
    addonDragged.current = on;
  }
  async function toggleAddon(one: Addon, title: string) {
    if (!selected) return;
    const left = one.enabled ? neededBy(addons, [one.fileName]) : [];
    if (
      left.length &&
      !(await confirmAction(tr("Other add-ons need {0}", [title]), tr("These may not load without it."), tr("Disable anyway"), true, left.map((item) => item.name)))
    )
      return;
    await call(
      () =>
        commands.toggleAddon(selected.id, one.fileName, one.kind).then((renamed) => {
          void loadWaiting();
          if (renamed === one.fileName) return;
          setAddons((list) => list.map((it) => (it.fileName === one.fileName ? { ...it, fileName: renamed, enabled: !it.enabled } : it)));
          setAddonCards((cards) => {
            const { [one.fileName]: moved, ...rest } = cards;
            return moved ? { ...rest, [renamed]: moved } : cards;
          });
        }),
      waits ? tr("{0} changes when the server starts next.", [title]) : one.enabled ? tr("Disabled {0}.", [title]) : tr("Enabled {0}.", [title]),
    );
  }
  async function revertAddon(kept: AddonRollbackEntry, title: string) {
    if (!selected) return;
    const ok = await call(
      () => commands.rollbackAddonUpdate(selected.id, kept.storedName).then(() => refreshAddons()),
      tr("Changed {0} to {1}.", [title, kept.version || kept.fileName]) + later(),
    );
    if (ok) void loadWaiting();
  }
  async function deleteAddon(one: Addon, sure = false) {
    if (!selected) return;
    const left = neededBy(addons, [one.fileName]);
    if (
      (!sure || left.length > 0) &&
      !(await confirmAction(
        tr("Move {0} to the trash?", [one.name]),
        left.length
          ? tr("Other add-ons need it. These may not load without it.")
          : tr("Moves it to the app's storage folder instead of deleting it. It's removed from the server folder, but you can restore it later."),
        tr("Move to trash"),
        true,
        left.map((item) => item.name),
      ))
    )
      return;
    await call(
      () =>
        commands.deleteAddon(selected.id, one.fileName, one.kind).then(() => refreshAddons()),
      waits ? tr("{0} moves to the trash when the server starts next.", [one.name]) : tr("Moved {0} to the trash.", [one.name]),
    );
  }
  return { applyAddonUpdates, bulkDeleteAddons, bulkToggleAddons, cancelWaiting, checkAddonUpdates, deleteAddon, holdAddonDrag, loadWaiting, markAddonDragged, openUpdatePlan, openVersionPick, revertAddon, runUpdatePlan, swapVersion, toggleAddon };
}
