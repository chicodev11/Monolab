import { useEffect, useState, type MutableRefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { onWeb, onMonolink } from "../lib/bridge";
import { commands } from "../lib/ipc";
import { tr, trBack } from "../lib/i18n";
import { isOff } from "../lib/format";
import { pickFiles } from "../lib/files/pickFile";
import type { CatalogHit, CfPack, Instance, MrpackEntry } from "./shared";

type ModpackDeps = {
  selected: Instance | null;
  catalogQuery: string;
  lastSearchedRef: MutableRefObject<string | null>;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean) => Promise<boolean>;
  refreshAddons: () => Promise<unknown>;
  setError: (message: string | null) => void;
  setNotice: (message: string | null) => void;
};

export function useModpack({ selected, catalogQuery, lastSearchedRef, call, confirmAction, refreshAddons, setError, setNotice }: ModpackDeps) {
  const [mrpackPath, setMrpackPath] = useState("");
  const [packQuery, setPackQuery] = useState("");
  const [packHits, setPackHits] = useState<CatalogHit[]>([]);
  const [packBusy, setPackBusy] = useState(false);
  const [packSource, setPackSource] = useState<"modrinth" | "ftb">("modrinth");
  const [cfKeySet, setCfKeySet] = useState(false);
  const [cfKeyDraft, setCfKeyDraft] = useState("");
  useEffect(() => {
    if (onWeb || onMonolink) return;
    void commands.curseforgeKeySet().then(setCfKeySet).catch(() => {});
  }, []);
  const [packGetting, setPackGetting] = useState("");
  const [packSearched, setPackSearched] = useState(false);
  const [cfPack, setCfPack] = useState<CfPack | null>(null);
  const [mrpackEntries, setMrpackEntries] = useState<MrpackEntry[]>([]);
  const [includeClientOnlyMods, setIncludeClientOnlyMods] = useState(false);
  async function pickMrpackFile() {
    try {
      let picked: string | null = null;
      if (onWeb) {
        const [file] = await pickFiles(".mrpack,.zip");
        if (!file) return;
        picked = await commands.stashUpload(file.name, file.data);
      } else {
        const chosen = await open({
          multiple: false,
          title: tr("Choose a modpack file"),
          filters: [
            { name: tr("Modpack"), extensions: ["mrpack", "zip"] },
          ],
        });
        picked = typeof chosen === "string" ? chosen : null;
      }
      if (typeof picked !== "string") return;
      setMrpackPath(picked);
      await previewPack(picked);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function searchPacks(query = packQuery, source = packSource) {
    try {
      setError(null);
      setPackBusy(true);
      setPackSearched(true);
      lastSearchedRef.current = query;
      if (source === "ftb") {
        setPackHits(cfKeySet ? await commands.searchFtbPacks(query) : []);
        return;
      }
      const result = await commands.searchModpacks(query, 0);
      setPackHits(result.hits);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPackBusy(false);
    }
  }
  async function getPack(hit: CatalogHit) {
    try {
      setError(null);
      setPackGetting(hit.projectId);
      setMrpackEntries([]);
      setCfPack(null);
      const path = hit.source === "curseforge" ? await commands.downloadCurseforgePack(hit.projectId) : await commands.downloadModpack(hit.projectId);
      setMrpackPath(path);
      await previewPack(path);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPackGetting("");
    }
  }
  async function previewPack(path = mrpackPath) {
    if (!path.trim()) return;
    setCfPack(null);
    setMrpackEntries([]);
    setError(null);
    try {
      setMrpackEntries(
        await commands.previewMrpack(path.trim()),
      );
      return;
    } catch {}
    try {
      setCfPack(await commands.previewCfpack(path.trim()));
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function importCfPack() {
    if (!selected || !cfPack) return;
    const target = selected;
    const waits = !isOff(target.status);
    const fetchMods = cfKeySet && !target.remoteHost && !target.panelHost && cfPack.mods.length > 0;
    if (
      !(await confirmAction(
        tr("Import settings from {0}?", [cfPack.name]),
        fetchMods
          ? tr("{0, plural, one {# config file} other {# config files}} will overwrite the current settings, and {1, plural, one {# mod} other {# mods}} are downloaded with your CurseForge key. Mods whose authors block downloads outside CurseForge stay on a download list in the server folder. The entire server folder is backed up first.", [cfPack.overrideCount, cfPack.mods.length])
          : tr("{0, plural, one {# config file} other {# config files}} will overwrite the current settings. You'll need to download {1, plural, one {# mod} other {# mods}} from CurseForge manually. A download list is saved in the server folder. The entire server folder is backed up first.", [cfPack.overrideCount, cfPack.mods.length]),
        tr("Import settings"),
      ))
    )
      return;
    const ok = await call(
      () =>
        commands.importCfpack(target.id, mrpackPath.trim()),
      waits
        ? fetchMods ? tr("Downloading the mods…") : tr("The modpack is added when the server starts next.")
        : fetchMods ? tr("Settings imported. Downloading the mods…") : tr("Settings imported! Use the list to download the mods manually."),
    );
    if (ok && fetchMods) {
      try {
        const done = await commands.fetchCurseforgeMods(target.id, mrpackPath.trim());
        setNotice(
          waits && !done.left
            ? tr("The modpack is added when the server starts next.")
            : done.left
            ? tr("Downloaded {0} mods. {1} must be downloaded by hand: see the list in the server folder.", [done.fetched, done.left])
            : tr("Downloaded all {0} mods. The modpack is ready to start.", [done.fetched]),
        );
      } catch (cause) {
        setError(trBack(String(cause)));
      }
    }
    if (ok) void refreshAddons();
  }
  async function saveCfKey(key: string) {
    try {
      const saved = await commands.setCurseforgeKey(key);
      setCfKeySet(saved);
      setCfKeyDraft("");
      setNotice(saved ? tr("CurseForge key saved.") : tr("CurseForge key removed."));
      if (saved && packSource === "ftb") {
        setPackBusy(true);
        setPackHits(await commands.searchFtbPacks(catalogQuery).finally(() => setPackBusy(false)));
      }
    } catch (cause) {
      setError(trBack(String(cause)));
    }
  }
  async function importMrpack() {
    if (!selected || !mrpackPath.trim() || !mrpackEntries.length) return;
    const clientOnly = mrpackEntries.filter(
      (entry) => entry.compatibility === "Client only",
    ).length;
    if (
      !(await confirmAction(
        tr("Import {0, plural, one {# item} other {# items}} from the modpack?", [mrpackEntries.length]),
        tr("Config files in the modpack overwrite the current ones. {0}", [includeClientOnlyMods ? tr("Client-only mods are installed too.") : tr("{0} client-only mods are left out.", [clientOnly])]),
        tr("Add modpack"),
      ))
    )
      return;
    const ok = await call(
      () =>
        commands.importMrpack({
            id: selected.id,
            path: mrpackPath.trim(),
            includeClientOnly: includeClientOnlyMods,
          }),
      isOff(selected.status) ? tr("Modpack added!") : tr("The modpack is added when the server starts next."),
    );
    if (ok) void refreshAddons();
  }
  return { cfKeyDraft, cfKeySet, cfPack, getPack, importCfPack, importMrpack, includeClientOnlyMods, mrpackEntries, mrpackPath, packBusy, packGetting, packHits, packQuery, packSearched, packSource, pickMrpackFile, previewPack, saveCfKey, searchPacks, setCfKeyDraft, setCfPack, setIncludeClientOnlyMods, setMrpackEntries, setMrpackPath, setPackHits, setPackQuery, setPackSource };
}
