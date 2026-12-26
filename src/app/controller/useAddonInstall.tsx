import type { AddonStatus } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { commands } from "../../lib/ipc";
import { onWeb } from "../../lib/bridge";
import { pickFiles } from "../../lib/files/pickFile";
import { open } from "@tauri-apps/plugin-dialog";
import { type AskRequest } from "../../components/dialogs/AskDialog";
import { tr } from "../../lib/i18n";
import { isOff } from "../../lib/format";
import { Instance, Tool, isNative, sayWhatHappened } from "../shared";

type AddonInstallNeeds = {
  addon: AddonStatus | null;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  loadTool: (next: Tool, instance?: Instance | null, keepBrowse?: boolean) => Promise<false | undefined>;
  loadWaiting: (instance?: Instance | null) => Promise<void>;
  refreshAddons: (instance?: Instance | null) => Promise<void>;
  selected: Instance | null;
  setAddon: Dispatch<SetStateAction<AddonStatus | null>>;
  setAsk: Dispatch<SetStateAction<AskRequest | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
};

export function useAddonInstall({ addon, call, confirmAction, loadTool, loadWaiting, refreshAddons, selected, setAddon, setAsk, setError, setNotice }: AddonInstallNeeds) {
  async function addAddonFiles(paths: string[]) {
    if (!selected || !paths.length) return;
    const native = isNative(selected.core);
    const jars = paths.filter((one) => {
      const low = one.toLowerCase();
      return native
        ? low.endsWith(".wasm") || low.endsWith(".dll")
        : low.endsWith(".jar");
    });
    if (!jars.length) {
      setError(
        native
          ? tr("Only Pumpkin plugin (.wasm) files can be added.")
          : tr("Only .jar files can be added."),
      );
      return;
    }
    const instance = selected;
    await call(() =>
      commands.addAddonFiles(instance.id, jars).then((result) => setNotice(sayWhatHappened(result))),
    );
    await refreshAddons();
    void loadWaiting();
  }
  async function pickAddonFiles() {
    if (onWeb) {
      if (!selected) return;
      const files = await pickFiles(isNative(selected.core) ? ".wasm,.dll" : ".jar", true);
      if (!files.length) return;
      const instance = selected;
      await call(() =>
        commands.addAddonUpload(instance.id, files).then((result) => {
          setNotice(sayWhatHappened(result));
          void loadTool("addons", instance);
          void loadWaiting(instance);
        }),
      );
      return;
    }
    if (!selected) return;
    const picked = await open({
      multiple: true,
      filters: [
        isNative(selected.core)
          ? { name: tr("Pumpkin plugin"), extensions: ["wasm", "dll"] }
          : { name: tr("Mods & plugins"), extensions: ["jar"] },
      ],
    });
    if (!picked) return;
    await addAddonFiles(Array.isArray(picked) ? picked : [picked]);
  }
  function askPumpkinPermission(): Promise<boolean | null> {
    return new Promise((resolve) =>
      setAsk({
        title: tr("Let the Monolab add-on use its data folder?"),
        body: tr(
          "Pumpkin asks before a plugin may read and write files. Monolab keeps the map, monitor records and studio files in plugins/data/monolab. If you don't allow it, the plugin is installed but Pumpkin won't load it. You can change this later in the add-on settings.",
        ),
        confirmLabel: tr("Allow"),
        altLabel: tr("Don't allow"),
        resolve: (value) => resolve(value === null ? null : value !== "alt"),
      }),
    );
  }
  async function installAddon(target?: Instance): Promise<boolean> {
    const instance = target ?? selected;
    if (!instance) return false;
    const here = instance.id === selected?.id;
    const asks = instance.core === "Pumpkin" && !(here && addon?.installed);
    const live = instance.status !== "stopped" && instance.status !== "crashed";
    const update = here && !!addon?.installed;
    const allow = asks ? await askPumpkinPermission() : null;
    if (asks && allow === null) return false;
    let done = false;
    await call(
      async () => {
        const status = await commands.installAddon(instance.id);
        if (allow !== null) await commands.setPumpkinAddonAllowed(instance.id, allow);
        if (here) setAddon(status);
        done = true;
      },
      allow === false
        ? tr("Installed, but Pumpkin won't load it until you allow it in the add-on settings.")
        : live && update
          ? tr("The new add-on goes in when the server starts next.")
          : live
            ? tr("Installed Monolab {0}. Restart the server to load it.", [addon?.kind ?? tr("add-on")])
            : tr("Installed Monolab {0}. Start the server to see data in the Monitor tab.", [addon?.kind ?? tr("add-on")]),
    );
    return done;
  }
  async function removeAddon() {
    if (!selected) return;
    const instance = selected;
    if (
      !(await confirmAction(
        tr("Remove Monolab {0}?", [addon?.kind ?? tr("add-on")]),
        tr("Only removes the installed file. TPS, player data and map positions will no longer be shown."),
        tr("Remove"),
      ))
    )
      return;
    await call(
      () =>
        commands.removeAddon(instance.id).then(setAddon),
      tr("Removed Monolab {0}.", [addon?.kind ?? tr("add-on")]) + (instance.panelHost || isOff(instance.status) ? "" : " " + tr("Applies on the next start.")),
    );
  }
  return { addAddonFiles, askPumpkinPermission, installAddon, pickAddonFiles, removeAddon };
}
