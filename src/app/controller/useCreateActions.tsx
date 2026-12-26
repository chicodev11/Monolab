import type { AppSettings, Instance, CoreBuild } from "../shared";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { useEffect, useRef } from "react";
import { commands } from "../../lib/ipc";
import { linkInstance } from "../../lib/instanceLink";
import type { LauncherInstance } from "../../lib/bindings";
import { onWeb } from "../../lib/bridge";
import { pickFiles } from "../../lib/files/pickFile";
import { open } from "@tauri-apps/plugin-dialog";
import { flashRow, rowOf } from "../../lib/ui/flashRow";
import { has, PUMPKIN_FORK } from "../../lib/kinds";
import { tr } from "../../lib/i18n";
import { isProxy } from "../../lib/format";
import { ArchiveProgress, CatalogHit, DownloadProgress, Modal, SLASH_TAIL, fallbackVersions } from "../shared";

type CreateActionsNeeds = {
  arrivingServerId: string | null;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  createOperationId: string | null;
  createSnapshots: boolean;
  createWhere: string;
  form: { name: string; core: string; version: string; coreBuild: string; maxMemoryMib: number; eulaAccepted: boolean; };
  importWhere: "keep" | "managed";
  instancesRef: RefObject<Instance[]>;
  page: "home" | "instance";
  place: string;
  refresh: () => Promise<void>;
  reloadSshHosts: () => void;
  selected: Instance | null;
  setArchive: Dispatch<SetStateAction<ArchiveProgress | null>>;
  setArrivingServerId: Dispatch<SetStateAction<string | null>>;
  setBuildsBusy: Dispatch<SetStateAction<boolean>>;
  setCoreBuilds: Dispatch<SetStateAction<CoreBuild[]>>;
  setCreateFree: Dispatch<SetStateAction<number | null>>;
  setCreateOperationId: Dispatch<SetStateAction<string | null>>;
  setCreateSnapshots: Dispatch<SetStateAction<boolean>>;
  setCreateStep: Dispatch<SetStateAction<"core" | "instance" | "pick" | "modpack" | "import">>;
  setCreateWhere: Dispatch<SetStateAction<string>>;
  setCreating: Dispatch<SetStateAction<boolean>>;
  setDownload: Dispatch<SetStateAction<DownloadProgress | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setForm: Dispatch<SetStateAction<{ name: string; core: string; version: string; coreBuild: string; maxMemoryMib: number; eulaAccepted: boolean; }>>;
  setImporting: Dispatch<SetStateAction<boolean>>;
  setInstances: Dispatch<SetStateAction<Instance[]>>;
  setModal: (next: Modal) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setPackCreating: Dispatch<SetStateAction<string | null>>;
  setPage: Dispatch<SetStateAction<"home" | "instance">>;
  setPlace: Dispatch<SetStateAction<string>>;
  setSuggestedName: Dispatch<SetStateAction<string>>;
  settings: AppSettings;
  setVersions: Dispatch<SetStateAction<string[]>>;
  setVersionsBusy: Dispatch<SetStateAction<boolean>>;
  sshHosts: Record<string, string>;
  suggestedName: string;
  versions: string[];
};

export function useCreateActions({ arrivingServerId, call, createOperationId, createSnapshots, createWhere, form, importWhere, instancesRef, page, place, refresh, reloadSshHosts, selected, setArchive, setArrivingServerId, setBuildsBusy, setCoreBuilds, setCreateFree, setCreateOperationId, setCreateSnapshots, setCreateStep, setCreateWhere, setCreating, setDownload, setError, setForm, setImporting, setInstances, setModal, setNotice, setPackCreating, setPage, setPlace, setSuggestedName, settings, setVersions, setVersionsBusy, sshHosts, suggestedName, versions }: CreateActionsNeeds) {
  function resetForm() {
    setForm({
      name: "",
      core: "",
      version: versions[0] ?? "1.21.4",
      coreBuild: "",
      maxMemoryMib: settings.defaultMemoryMib,
      eulaAccepted: false,
    });
    setCoreBuilds([]);
  }
  async function openCreate(step: "pick" | "import" = "pick") {
    resetForm();
    setCreateStep(step);
    setCreateSnapshots(false);
    const shown = page === "instance" && selected ? selected.remoteHost : place;
    setCreateWhere(!onWeb && shown && shown in sshHosts ? shown : "local");
    reloadSshHosts();
    setCreateFree(null);
    setModal("create");
    if (!onWeb) void commands.serversRootFreeBytes().then(setCreateFree).catch(() => setCreateFree(null));
    try {
      setSuggestedName(await commands.suggestServerName());
    } catch {
      setSuggestedName(tr("New server"));
    }
  }
  async function chooseCore(core: string, pinned?: string) {
    const versionless = !has(core, "versions");
    setForm({ ...form, core, version: versionless ? "latest" : pinned ?? "", coreBuild: "" });
    setCoreBuilds([]);
    if (versionless) return;
    if (pinned) {
      void loadCoreBuilds(core, pinned);
      return;
    }
    setVersionsBusy(true);
    try {
      const list = (await commands.listCoreVersions(core, createSnapshots)).filter((one) => one !== PUMPKIN_FORK);
      const shown = list.length ? list : fallbackVersions;
      setVersions(shown);
      setForm((now) => (now.core === core && !now.version ? { ...now, version: shown[0] } : now));
      void loadCoreBuilds(core, shown[0]);
    } catch (cause) {
      setError(String(cause));
      setVersions(fallbackVersions);
    } finally {
      setVersionsBusy(false);
    }
  }
  async function loadCoreBuilds(core: string, version: string) {
    if (!core || !version || isProxy(core)) {
      setCoreBuilds([]);
      return;
    }
    setBuildsBusy(true);
    try {
      const list = await commands.listCoreBuilds(core, version);
      setCoreBuilds(list);
      const first = list.find((one) => one.stable) ?? list[0];
      if (first) setForm((now) => ({ ...now, coreBuild: first.id }));
    } catch {
      setCoreBuilds([]);
    } finally {
      setBuildsBusy(false);
    }
  }
  async function pickFolderToImport() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: tr("Choose the server folder"),
      });
      if (typeof picked !== "string") return;
      const copy = importWhere === "managed";
      if (copy) {
        setModal("none");
        setImporting(true);
        setArchive({ stage: "copying" });
      }
      try {
        const ok = await call(
          () => commands.importInstance(picked, copy),
          copy ? tr("Server copied to the app folder and imported.") : tr("Server imported."),
        );
        if (ok) setModal("none");
      } finally {
        if (copy) {
          setImporting(false);
          setArchive(null);
        }
      }
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function pickArchiveToImport() {
    try {
      const picked = await open({
        multiple: false,
        title: tr("Choose a server archive"),
        filters: [{ name: tr("Archive"), extensions: ["zip"] }],
      });
      if (typeof picked !== "string") return;
      const beside = SLASH_TAIL.test(picked)
        ? picked.replace(SLASH_TAIL, "")
        : "";
      let into: string | null = null;
      if (importWhere === "keep") {
        const chosen = await open({
          directory: true,
          multiple: false,
          title: tr("Choose where to extract the server"),
          defaultPath: beside || undefined,
        });
        if (typeof chosen !== "string") return;
        into = chosen;
      }
      setModal("none");
      setImporting(true);
      setArchive({ stage: "extracting" });
      await call(
        () => commands.importInstanceArchive(picked, into),
        tr("Imported the server from the archive."),
      );
    } catch (cause) {
      setError(String(cause));
    } finally {
      setImporting(false);
      setArchive(null);
    }
  }
  async function createFromJar() {
    try {
      const picked = await open({
        multiple: false,
        title: tr("Choose a server core file"),
        filters: [{ name: tr("Server core"), extensions: ["jar"] }],
      });
      if (typeof picked !== "string") return;
      const name = suggestedName;
      setModal("none");
      const ok = await call(
        () => commands.createInstanceFromJar(picked),
        tr("Created {0}.", [name]),
      );
      if (ok) resetForm();
    } catch (cause) {
      setError(String(cause));
    }
  }
  const lastCreate = useRef<() => Promise<unknown>>(() => Promise.resolve());
  const retryCreate = () => lastCreate.current();
  async function create(wanted = form, host = createWhere, fallback = suggestedName) {
    lastCreate.current = () => create(wanted, host, fallback);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    const name = wanted.name.trim() || fallback;
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setCreateOperationId(operationId);
    setDownload({ stage: "resolving", core: wanted.core, version: wanted.version });
    setModal("none");
    const ok = await call(
      () =>
        commands.createInstance({
            ...wanted,
            minMemoryMib: wanted.maxMemoryMib,
            name: wanted.name.trim(),
            eulaAccepted: true,
            operationId,
          }),
      tr("Created {0}.", [name]),
    );
    setCreating(false);
    setCreateOperationId(null);
    setDownload(null);
    if (!ok) return;
    if (!(await moveToChosenHost(before, name, host))) return;
    celebrateCreatedServer(before);
    resetForm();
  }
  async function chosenHostAnswers(host = createWhere) {
    if (host === "local") return true;
    try {
      await commands.testSshHost(host);
      return true;
    } catch (cause) {
      setCreating(false);
      setError(String(cause));
      return false;
    }
  }
  async function moveToChosenHost(before: Set<string>, name: string, host = createWhere) {
    if (host === "local") return true;
    await refresh();
    const made = instancesRef.current.find((instance) => !before.has(instance.id));
    if (!made) return true;
    const moved = await call(() => commands.moveInstanceToHost(made.id, host), tr("Created {0} on the SSH server.", [name]));
    await refresh();
    if (!moved) setNotice(tr("{0} stays on this computer. Upload it later from Import a server.", [name]));
    return !!moved;
  }
  async function createFromModpack(hit: CatalogHit, host = createWhere, memory = form.maxMemoryMib) {
    lastCreate.current = () => createFromModpack(hit, host, memory);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setPackCreating(hit.title);
    setCreateOperationId(operationId);
    setDownload({ stage: "pack", core: "", version: "" });
    setModal("none");
    const ok = await call(
      () =>
        commands.createFromModpack({ projectId: hit.projectId, path: null, operationId, maxMemoryMib: memory }),
      tr("Created server {0}!", [hit.title]),
    );
    setCreating(false);
    setPackCreating(null);
    setCreateOperationId(null);
    setDownload(null);
    if (ok && (await moveToChosenHost(before, hit.title, host))) {
      celebrateCreatedServer(before);
      resetForm();
    }
  }
  async function createFromLauncher(from: LauncherInstance, mods: string[], world: string, host = createWhere, memory = form.maxMemoryMib) {
    lastCreate.current = () => createFromLauncher(from, mods, world, host, memory);
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    const operationId = crypto.randomUUID();
    setCreating(true);
    if (!(await chosenHostAnswers(host))) return;
    setPackCreating(from.name);
    setCreateOperationId(operationId);
    setDownload({ stage: "resolving", core: from.core, version: from.version });
    setModal("none");
    const ok = await call(
      () => commands.createFromLauncher({ id: from.id, mods, world, operationId, maxMemoryMib: memory }),
      tr("Created server {0}!", [from.name]),
    );
    setCreating(false);
    setPackCreating(null);
    setCreateOperationId(null);
    setDownload(null);
    if (ok && (await moveToChosenHost(before, from.name, host))) {
      const made = instancesRef.current.find((instance) => !before.has(instance.id));
      if (made) linkInstance(made.id, from.id);
      celebrateCreatedServer(before);
      resetForm();
    }
  }
  function celebrateCreatedServer(before: Set<string>) {
    const created = instancesRef.current.find((instance) => !before.has(instance.id));
    if (!created) return;
    const ordered = [
      ...instancesRef.current.filter((instance) => instance.id !== created.id),
      created,
    ];
    instancesRef.current = ordered;
    setInstances(ordered);
    void commands.reorderInstances(ordered.map((instance) => instance.id));
    setPage("home");
    if (created.remoteHost) setPlace(created.remoteHost);
    setArrivingServerId(created.id);
  }
  useEffect(() => {
    if (!arrivingServerId) return;
    const frame = window.requestAnimationFrame(() => {
      flashRow(rowOf("server-id", arrivingServerId));
      setArrivingServerId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [arrivingServerId, setArrivingServerId]);
  async function createFromModpackFile(again: string | null = null, host = createWhere, memory = form.maxMemoryMib) {
    const before = new Set(instancesRef.current.map((instance) => instance.id));
    try {
      let path = again;
      if (path === null && onWeb) {
        const [file] = await pickFiles(".mrpack");
        if (!file) return;
        path = await commands.stashUpload(file.name, file.data);
      } else if (path === null) {
        const picked = await open({
          multiple: false,
          title: tr("Choose a modpack file"),
          filters: [{ name: tr("Modrinth modpack"), extensions: ["mrpack"] }],
        });
        path = typeof picked === "string" ? picked : null;
      }
      if (!path) return;
      const chosen = path;
      lastCreate.current = () => createFromModpackFile(chosen, host, memory);
      const operationId = crypto.randomUUID();
      setCreating(true);
      if (!(await chosenHostAnswers(host))) return;
      setPackCreating(tr("Selected modpack"));
      setCreateOperationId(operationId);
      setDownload({ stage: "pack", core: "", version: "" });
      setModal("none");
      const ok = await call(
        () => commands.createFromModpack({ projectId: "", path: chosen, operationId, maxMemoryMib: memory }),
        tr("Modpack server created!"),
      );
      setCreating(false);
      setPackCreating(null);
      setCreateOperationId(null);
      setDownload(null);
      if (ok && (await moveToChosenHost(before, tr("Selected modpack"), host))) {
        celebrateCreatedServer(before);
        resetForm();
      }
    } catch (cause) {
      setCreating(false);
      setPackCreating(null);
      setCreateOperationId(null);
      setDownload(null);
      setError(String(cause));
    }
  }
  async function cancelCreate() {
    if (!createOperationId) return;
    await commands.cancelCreateDownload(createOperationId);
    setNotice(tr("Download cancellation requested."));
  }
  return { cancelCreate, celebrateCreatedServer, chooseCore, create, createFromJar, createFromLauncher, createFromModpack, createFromModpackFile, loadCoreBuilds, moveToChosenHost, openCreate, pickArchiveToImport, pickFolderToImport, resetForm, retryCreate };
}
