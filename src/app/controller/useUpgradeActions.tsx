import type { Instance, UpgradeHistory, CoreBuildNews, CoreBuild } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { isOff, isProxy } from "../../lib/format";

type UpgradeActionsNeeds = {
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  refresh: () => Promise<void>;
  selected: Instance | null;
  setBuildNews: Dispatch<SetStateAction<CoreBuildNews | null>>;
  setUpgradeBuild: Dispatch<SetStateAction<string>>;
  setUpgradeBuilds: Dispatch<SetStateAction<CoreBuild[]>>;
  setUpgradeBuildsBusy: Dispatch<SetStateAction<boolean>>;
  setUpgradeBusy: Dispatch<SetStateAction<boolean>>;
  setUpgradeCore: Dispatch<SetStateAction<string>>;
  setUpgradeHistory: Dispatch<SetStateAction<UpgradeHistory[]>>;
  setUpgradeSnapshots: Dispatch<SetStateAction<boolean>>;
  setUpgradeVersion: Dispatch<SetStateAction<string>>;
  setUpgradeVersions: Dispatch<SetStateAction<string[]>>;
  setVersionOpen: Dispatch<SetStateAction<boolean>>;
  upgradeBuild: string;
  upgradeCore: string;
  upgradeHistory: UpgradeHistory[];
  upgradeSnapshots: boolean;
  upgradeVersion: string;
};

export function useUpgradeActions({ call, confirmAction, refresh, selected, setBuildNews, setUpgradeBuild, setUpgradeBuilds, setUpgradeBuildsBusy, setUpgradeBusy, setUpgradeCore, setUpgradeHistory, setUpgradeSnapshots, setUpgradeVersion, setUpgradeVersions, setVersionOpen, upgradeBuild, upgradeCore, upgradeHistory, upgradeSnapshots, upgradeVersion }: UpgradeActionsNeeds) {
  async function openVersionDialog() {
    if (!selected) return;
    const instance = selected;
    setVersionOpen(true);
    setBuildNews(null);
    void commands.checkCoreBuild(instance.id).then(setBuildNews).catch(() => setBuildNews(null));
    setUpgradeCore(instance.core);
    setUpgradeVersion(instance.version);
    setUpgradeBuilds([]);
    setUpgradeBuild("");
    void commands.listUpgradeHistory(instance.id).then(setUpgradeHistory).catch(() => setUpgradeHistory([]));
    setUpgradeSnapshots(false);
    void commands.listCoreVersions(instance.core, false).then(setUpgradeVersions).catch(() => setUpgradeVersions([]));
    void loadUpgradeBuilds(instance.version);
  }
  async function switchUpgradeCore(core: string) {
    if (!selected) return;
    setUpgradeCore(core);
    setUpgradeVersions([]);
    const list = await commands.listCoreVersions(core, upgradeSnapshots).catch(() => [] as string[]);
    setUpgradeVersions(list);
    const version = list.includes(upgradeVersion) ? upgradeVersion : (list[0] ?? "");
    setUpgradeVersion(version);
    if (version) void loadUpgradeBuilds(version, core);
  }
  async function loadUpgradeBuilds(version: string, core = upgradeCore || selected?.core || "") {
    if (!selected || isProxy(selected.core)) {
      setUpgradeBuilds([]);
      setUpgradeBuild("");
      return;
    }
    setUpgradeBuildsBusy(true);
    try {
      const list = await commands.listCoreBuilds(core, version);
      setUpgradeBuilds(list);
      const first = list.find((one) => one.stable) ?? list[0];
      setUpgradeBuild(first?.id ?? "");
    } catch {
      setUpgradeBuilds([]);
      setUpgradeBuild("");
    } finally {
      setUpgradeBuildsBusy(false);
    }
  }

  const upgradeUnchanged =
    !!selected &&
    (upgradeCore || selected.core) === selected.core &&
    upgradeVersion === selected.version &&
    (!upgradeBuild || upgradeBuild === selected.coreBuild);
  async function upgradeInstance(backup: boolean) {
    if (!selected || !upgradeVersion || upgradeUnchanged) return;
    const instance = selected;
    const sameVersion = upgradeVersion === instance.version;
    const switching = !!upgradeCore && upgradeCore !== instance.core;
    const buildWord = upgradeBuild ? ` · ${tr("Build")} ${upgradeBuild}` : "";
    if (
      !(await confirmAction(
        switching
          ? tr("Switch {0} from {1} to {2}?", [instance.name, instance.core, `${upgradeCore} ${upgradeVersion}`])
          : sameVersion
          ? tr("Switch to build {0}?", [upgradeBuild])
          : tr("Update {0} to {1}?", [instance.name, upgradeVersion + buildWord]),
        backup
          ? tr("The entire server folder is backed up first, and the old core file is kept for rollback. Mods and plugins may not support the new version. Check compatibility before starting.")
          : tr("Replaces only the core file, without backing up the server folder. The old core file is kept for rollback, but worlds and settings aren't backed up. Mods and plugins may not support the new version; check before starting."),
        backup ? tr("Back up & change") : tr("Change"),
      ))
    )
      return;
    setUpgradeBusy(true);
    const waits = !isOff(instance.status);
    const ok = await call(
      () =>
        commands.upgradeInstance({
          id: instance.id,
          targetVersion: upgradeVersion,
          targetBuild: upgradeBuild || null,
          skipBackup: !backup,
          targetCore: switching ? upgradeCore : null,
        }),
      waits
        ? tr("The version changes when the server starts next.")
        : backup
        ? tr("Backed up the server and replaced the core file. Check mod and plugin compatibility before starting.")
        : tr("Core file replaced. Check mod and plugin compatibility before starting."),
      waits ? undefined : backup ? tr("Backing up and replacing the core…") : tr("Replacing the core…"),
    );
    setUpgradeBusy(false);
    if (ok) {
      setVersionOpen(false);
      await refresh();
      setBuildNews(null);
      void commands.checkCoreBuild(instance.id).then(setBuildNews).catch(() => setBuildNews(null));
    }
  }
  async function rollbackUpgrade() {
    if (!selected || !upgradeHistory.length) return;
    const waits = !isOff(selected.status);
    if (
      !(await confirmAction(
        tr("Roll back the latest upgrade?"),
        tr("Creates a full backup first, then restores the previous core file. Worlds and settings stay unchanged."),
        tr("Roll back"),
      ))
    )
      return;
    const ok = await call(
      () => commands.rollbackLastUpgrade(selected.id),
      waits
        ? tr("The previous core returns when the server starts next.")
        : tr("Backed up the current state and restored the previous jar."),
    );
    if (ok) {
      setVersionOpen(false);
      await refresh();
    }
  }
  return { loadUpgradeBuilds, openVersionDialog, rollbackUpgrade, switchUpgradeCore, upgradeInstance, upgradeUnchanged };
}
