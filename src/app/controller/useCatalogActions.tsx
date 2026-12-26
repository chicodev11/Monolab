import type { Instance } from "../shared";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { realVersion, isOff } from "../../lib/format";
import { CatalogHit, InstallPlan, MARKET, ProjectDetail, ProjectVersion } from "../shared";
import { turnPage } from "../../lib/ui/motion";

type CatalogActionsNeeds = {
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  catalogCategories: string[];
  catalogEnvironment: string;
  catalogExcluded: string[];
  catalogLoader: string;
  catalogQuery: string;
  catalogVersions: string[];
  installedProjectIds: Set<string>;
  lastSearchedRef: RefObject<string | null>;
  markInstalling: (projectId: string, on: boolean) => void;
  refreshAddons: (instance?: Instance | null) => Promise<void>;
  selected: Instance | null;
  setBrowseKind: Dispatch<SetStateAction<"addon" | "modpack" | "datapack">>;
  setBrowseOpen: Dispatch<SetStateAction<boolean>>;
  setBrowseVersionList: Dispatch<SetStateAction<string[]>>;
  setCatalogBusy: Dispatch<SetStateAction<boolean>>;
  setCatalogCategories: Dispatch<SetStateAction<string[]>>;
  setCatalogExcluded: Dispatch<SetStateAction<string[]>>;
  setCatalogHits: Dispatch<SetStateAction<CatalogHit[]>>;
  setCatalogMore: Dispatch<SetStateAction<boolean>>;
  setCatalogPage: Dispatch<SetStateAction<number>>;
  setCatalogQuery: Dispatch<SetStateAction<string>>;
  setCatalogVersions: Dispatch<SetStateAction<string[]>>;
  setDepAsk: Dispatch<SetStateAction<{ item: CatalogHit; plan: InstallPlan; chosen: string[]; } | null>>;
  setDialogBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setProjectView: Dispatch<SetStateAction<{ hit: CatalogHit; tab: "overview" | "gallery" | "versions" | "changelog"; detail: ProjectDetail | null; versions: ProjectVersion[] | null; } | null>>;
};

export function useCatalogActions({ call, catalogCategories, catalogEnvironment, catalogExcluded, catalogLoader, catalogQuery, catalogVersions, installedProjectIds, lastSearchedRef, markInstalling, refreshAddons, selected, setBrowseKind, setBrowseOpen, setBrowseVersionList, setCatalogBusy, setCatalogCategories, setCatalogExcluded, setCatalogHits, setCatalogMore, setCatalogPage, setCatalogQuery, setCatalogVersions, setDepAsk, setDialogBusy, setError, setProjectView }: CatalogActionsNeeds) {
  async function openBrowse() {
    if (!selected) return;
    setProjectView(null);
    const versions = realVersion(selected.version) ? [selected.version] : [];
    setCatalogQuery("");
    setCatalogHits([]);
    setCatalogCategories([]);
    setCatalogExcluded([]);
    setCatalogVersions(versions);
    setBrowseVersionList(versions);
    setBrowseKind("addon");
    turnPage("next", () => setBrowseOpen(true));
    void searchCatalog("", 0, [], catalogEnvironment, versions, catalogLoader, []);
    const core = selected.core;
    void commands.listCoreVersions(core, false)
      .then((list) => {
        const merged =
          !realVersion(selected.version) || list.includes(selected.version)
            ? list
            : [selected.version, ...list];
        setBrowseVersionList(merged);
      })
      .catch(() => {});
  }
  async function installWithDependencies(item: CatalogHit) {
    if (!selected) return;
    if (item.source === MARKET) {
      markInstalling(item.projectId, true);
      const ok = await call(
        () => commands.installMarketPlugin(selected.id, item.projectId),
        tr("Installed {0}.", [item.title]) + (!isOff(selected.status) ? " " + tr("Applies on the next start.") : ""),
      );
      if (ok) await refreshAddons(selected);
      markInstalling(item.projectId, false);
      return;
    }
    let plan: InstallPlan;
    try {
      setError(null);
      plan = await commands.planAddonInstall(selected.id, item.projectId, [...installedProjectIds]);
    } catch (cause) {
      setError(String(cause));
      return;
    }
    const pending = plan.dependencies.filter(
      (dependency) => !dependency.alreadyInstalled,
    );
    if (!pending.length) {
      await runInstall(item, []);
      return;
    }
    setDepAsk({
      item,
      plan,
      chosen: pending
        .filter((dependency) => dependency.required)
        .map((dependency) => dependency.projectId),
    });
  }
  async function runInstall(item: CatalogHit, chosen: string[]) {
    if (!selected) return;
    setDialogBusy(true);
    markInstalling(item.projectId, true);
    const ok = await call(
      () =>
        commands.installAddonWithDependencies(selected.id, item.projectId, chosen, [...installedProjectIds]),
      (chosen.length
        ? tr("Installed {0} with {1} required dependencies.", [item.title, chosen.length])
        : tr("Installed {0}.", [item.title])) + (!isOff(selected.status) ? " " + tr("Applies on the next start.") : ""),
    );
    setDialogBusy(false);
    setDepAsk(null);
    if (ok) await refreshAddons(selected);
    markInstalling(item.projectId, false);
  }
  function pickCatalogCategories(only: string[], without: string[]) {
    setCatalogCategories(only);
    setCatalogExcluded(without);
    void searchCatalog(catalogQuery, 0, only, catalogEnvironment, catalogVersions, catalogLoader, without);
  }
  async function searchCatalog(
    query = catalogQuery,
    page = 0,
    categories = catalogCategories,
    environment = catalogEnvironment,
    versions = catalogVersions,
    loader = catalogLoader,
    excluded = catalogExcluded,
  ) {
    if (!selected) return;
    try {
      setError(null);
      setCatalogBusy(true);
      lastSearchedRef.current = query;
      const result = await commands.searchAddonCatalog(selected.id, query, page, categories, environment, versions, loader, excluded);
      setCatalogHits(result.hits);
      setCatalogMore(result.hasMore);
      setCatalogPage(result.page);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setCatalogBusy(false);
    }
  }
  return { installWithDependencies, openBrowse, pickCatalogCategories, runInstall, searchCatalog };
}
