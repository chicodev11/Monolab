import type { Dispatch, SetStateAction, RefObject } from "react";
import { useState, useEffect, useRef } from "react";
import { commands } from "../../lib/ipc";
import type { FileView } from "../../lib/bindings";
import { liveSaved } from "../../lib/liveSessions";
import { onWeb, onMonolink, monolinkWhoAmI, webSession } from "../../lib/bridge";
import { offerDownload, uploadRaw, pickRawFiles } from "../../lib/files/pickFile";
import { open, save } from "@tauri-apps/plugin-dialog";
import { flashRow, rowOf } from "../../lib/ui/flashRow";
import { type AskRequest } from "../../components/dialogs/AskDialog";
import { sha256Hex, isSavedOver } from "../../lib/hash";
import { tr, trBack } from "../../lib/i18n";
import { isNbtEditable } from "../../lib/files/nbtFile";
import { isImage, isViewable } from "../../lib/format";
import { BrowseEntry, FileMove, Instance, Modal, Tool, TrashFile } from "../shared";

type FileActionsNeeds = {
  lastSaved: RefObject<number>;
  myHandle: RefObject<string>;
  activeFile: string | null;
  askFor: (request: Omit<AskRequest, "resolve">) => Promise<string | null>;
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  browsePath: string;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  dropNbt: (path?: string) => void;
  editorNow: RefObject<{ path: string | null; content: string; saved: string; }>;
  fileContent: string;
  fileDropRef: RefObject<{ browsePath: string; activeFile: string | null; locked: boolean; }>;
  fileImage: string | null;
  fileSaved: string;
  fileView: FileView | null;
  leaveEditorRef: RefObject<() => Promise<boolean>>;
  modal: Modal;
  nbtDirty: (path: string) => boolean;
  nbtTabs: RefObject<Map<string, { session: string; dirty: boolean; }>>;
  openTabs: string[];
  page: "home" | "instance";
  pickedFiles: Set<string>;
  sayWith: (text: string, label: string, run: () => void) => void;
  selected: Instance | null;
  setActiveFile: Dispatch<SetStateAction<string | null>>;
  setAsk: Dispatch<SetStateAction<AskRequest | null>>;
  setBrowseEntries: Dispatch<SetStateAction<BrowseEntry[]>>;
  setBrowsePath: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setFileContent: Dispatch<SetStateAction<string>>;
  setFileImage: Dispatch<SetStateAction<string | null>>;
  setFileQuery: Dispatch<SetStateAction<string>>;
  setFileSaved: Dispatch<SetStateAction<string>>;
  setFileView: Dispatch<SetStateAction<FileView | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setOpenTabs: Dispatch<SetStateAction<string[]>>;
  setPickedFiles: Dispatch<SetStateAction<Set<string>>>;
  setTrashBusy: Dispatch<SetStateAction<boolean>>;
  setTrashList: Dispatch<SetStateAction<TrashFile[] | null>>;
  tabBuffers: RefObject<Map<string, { content: string; saved: string; image: string | null; view?: FileView | null; }>>;
  tool: Tool;
};

export function useFileActions({ lastSaved, myHandle, activeFile, askFor, askText, browsePath, call, confirmAction, dropNbt, editorNow, fileContent, fileDropRef, fileImage, fileSaved, fileView, leaveEditorRef, modal, nbtDirty, nbtTabs, openTabs, page, pickedFiles, sayWith, selected, setActiveFile, setAsk, setBrowseEntries, setBrowsePath, setError, setFileContent, setFileImage, setFileQuery, setFileSaved, setFileView, setNotice, setOpenTabs, setPickedFiles, setTrashBusy, setTrashList, tabBuffers, tool }: FileActionsNeeds) {
  const [treeKids, setTreeKids] = useState<Record<string, BrowseEntry[]>>({});
  const [treeTotal, setTreeTotal] = useState<Record<string, number>>({});
  const [treeOpen, setTreeOpen] = useState<Set<string>>(new Set());
  const treeServer = selected?.id ?? null;
  useEffect(() => {
    setTreeKids({});
    setTreeTotal({});
    setTreeOpen(new Set());
  }, [treeServer]);
  async function loadTreeFolder(path: string) {
    if (!selected) return null;
    const page = await commands.browseServerFiles(selected.id, path, null, null);
    setTreeKids((now) => ({ ...now, [path]: page.entries }));
    setTreeTotal((now) => ({ ...now, [path]: page.total }));
    return page;
  }
  async function browseTo(path: string) {
    if (!selected) return;
    try {
      setError(null);
      const page = await commands.browseServerFiles(selected.id, path, null, null);
      setBrowseEntries(page.entries);
      setBrowsePath(path);
      setFileQuery("");
      setPickedFiles((now) => new Set([...now].filter((one) => page.entries.some((entry) => entry.path === one))));
      setTreeKids((now) => ({ ...now, [path]: page.entries }));
      setTreeTotal((now) => ({ ...now, [path]: page.total }));
      const pieces = path.split("/").filter(Boolean);
      const above = pieces.map((_, at) => pieces.slice(0, at + 1).join("/"));
      setTreeOpen((now) => new Set([...now, ...above]));
      for (const one of ["", ...above.slice(0, -1)]) if (!treeKids[one]) void loadTreeFolder(one).catch(() => undefined);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function toggleTreeFolder(path: string) {
    if (treeOpen.has(path)) {
      setTreeOpen((now) => {
        const next = new Set(now);
        for (const one of now) if (one === path || one.startsWith(`${path}/`)) next.delete(one);
        return next;
      });
      if (browsePath === path || browsePath.startsWith(`${path}/`)) setBrowsePath(path.split("/").slice(0, -1).join("/"));
      return;
    }
    await browseTo(path);
  }
  async function moreTreeRows(path: string) {
    if (!selected) return;
    try {
      const have = treeKids[path] ?? [];
      const page = await commands.browseServerFiles(selected.id, path, have.length, null);
      const seen = new Set(have.map((entry) => entry.path));
      setTreeKids((now) => ({ ...now, [path]: (now[path] ?? []).concat(page.entries.filter((entry) => !seen.has(entry.path))) }));
      setTreeTotal((now) => ({ ...now, [path]: page.total }));
      if (path === browsePath) setBrowseEntries((now) => now.concat(page.entries.filter((entry) => !seen.has(entry.path))));
    } catch (cause) {
      setError(String(cause));
    }
  }
  const fileSteps = useRef<Record<string, { done: FileMove[][]; undone: FileMove[][] }>>({});
  const stepping = useRef(false);
  const stepFilesRef = useRef<(back: boolean) => Promise<void>>(async () => undefined);
  const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
  function stashActive() {
    const now = editorNow.current;
    if (now.path) tabBuffers.current.set(now.path, { content: now.content, saved: now.saved, image: fileImage, view: fileView });
  }
  function showBuffer(path: string) {
    const kept = tabBuffers.current.get(path);
    tabBuffers.current.delete(path);
    editorNow.current = { path, content: kept?.content ?? "", saved: kept?.saved ?? "" };
    setActiveFile(path);
    setFileContent(kept?.content ?? "");
    setFileSaved(kept?.saved ?? "");
    setFileImage(kept?.image ?? null);
    setFileView(kept?.view ?? null);
  }
  function clearActive() {
    editorNow.current = { path: null, content: "", saved: "" };
    setActiveFile(null);
    setFileImage(null);
    setFileView(null);
    setFileContent("");
    setFileSaved("");
  }
  function dirtyTabs(): string[] {
    const out: string[] = [];
    const now = editorNow.current;
    if (now.path && now.content !== now.saved) out.push(now.path);
    for (const [path, one] of tabBuffers.current) if (one.content !== one.saved) out.push(path);
    for (const [path, one] of nbtTabs.current) if (one.dirty && !out.includes(path)) out.push(path);
    return out;
  }
  async function mayLeaveFile(): Promise<boolean> {
    const dirty = dirtyTabs();
    if (!dirty.length) return true;
    return confirmAction(
      tr("Leave without saving?"),
      tr("Your changes to {0} will be lost.", [dirty.map((one) => one.split("/").pop()).join(", ")]),
      tr("Exit"),
      true,
    );
  }
  function editorDirtyHere() {
    return page === "instance" && tool === "files" && dirtyTabs().length > 0;
  }
  async function leaveEditor(): Promise<boolean> {
    const dirty = dirtyTabs();
    if (!dirty.length || !selected) return true;
    const answer = await new Promise<string | null>((resolve) =>
      setAsk({
        title: tr("Save changes?"),
        body: tr("{0} has unsaved changes.", [dirty.map((one) => one.split("/").pop()).join(", ")]),
        confirmLabel: tr("Save"),
        altLabel: tr("Don't save"),
        resolve,
      }),
    );
    if (answer === null) return false;
    const now = editorNow.current;
    if (answer === "alt") {
      const dropped = dirty.filter(nbtDirty);
      if (dropped.length) {
        dropped.forEach((one) => dropNbt(one));
        setOpenTabs((tabs) => tabs.filter((one) => !dropped.includes(one)));
        if (now.path && dropped.includes(now.path)) clearActive();
      }
      for (const one of tabBuffers.current.values()) one.content = one.saved;
      editorNow.current = { ...now, content: now.saved };
      setFileContent(now.saved);
      return true;
    }
    try {
      for (const path of dirty) {
        const nbt = nbtTabs.current.get(path);
        if (nbt?.dirty) {
          await commands.nbtSave(selected.id, nbt.session, false);
          nbt.dirty = false;
          continue;
        }
        const kept = path === now.path ? now : tabBuffers.current.get(path);
        if (!kept) continue;
        if (await saveChecked(selected.id, path, kept.content)) kept.saved = kept.content;
      }
    } catch (cause) {
      setError(String(cause));
      return false;
    }
    editorNow.current = { ...now };
    setFileSaved(now.content);
    setNotice(tr("File saved!"));
    return true;
  }
  leaveEditorRef.current = leaveEditor;
  async function goFolder(path: string) {
    await browseTo(path);
  }
  async function closeFile() {
    if (!(await mayLeaveFile())) return;
    tabBuffers.current.clear();
    dropNbt();
    setOpenTabs([]);
    clearActive();
  }
  function forgetTab(path: string) {
    dropNbt(path);
    const rest = openTabs.filter((one) => one !== path);
    setOpenTabs(rest);
    if (path !== activeFile) {
      tabBuffers.current.delete(path);
      return;
    }
    const at = openTabs.indexOf(path);
    const next = rest[Math.min(Math.max(at, 0), rest.length - 1)];
    if (next) showBuffer(next);
    else clearActive();
  }
  async function closeTab(path: string) {
    const kept = path === activeFile ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(path);
    if (
      ((kept && kept.content !== kept.saved) || nbtDirty(path)) &&
      !(await confirmAction(
        tr("Close without saving?"),
        tr("Your changes to {0} will be lost.", [path.split("/").pop() ?? path]),
        tr("Close"),
        true,
      ))
    )
      return;
    forgetTab(path);
  }
  async function closeOtherTabs(keep: string) {
    const others = openTabs.filter((one) => one !== keep);
    const dirty = others.filter((one) => {
      const kept = one === activeFile ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(one);
      return (!!kept && kept.content !== kept.saved) || nbtDirty(one);
    });
    if (dirty.length && !(await confirmAction(tr("Close without saving?"), tr("Your changes to {0} will be lost.", [dirty.map((one) => one.split("/").pop()).join(", ")]), tr("Close"), true))) return;
    if (keep !== activeFile) switchTab(keep);
    for (const one of others) tabBuffers.current.delete(one);
    setOpenTabs([keep]);
  }
  function switchTab(path: string) {
    if (path === editorNow.current.path) return;
    stashActive();
    showBuffer(path);
  }
  async function openFile(path: string) {
    if (!selected) return;
    if (path === editorNow.current.path) return;
    if (tabBuffers.current.has(path)) {
      switchTab(path);
      return;
    }
    try {
      if (isImage(path) && !path.includes("!/")) {
        const url = await commands.readServerImage(selected.id, path);
        stashActive();
        setActiveFile(path);
        setFileImage(url);
        setFileView(null);
        setFileContent("");
        setFileSaved("");
        return;
      }
      if (isNbtEditable(path) && !selected.remoteHost && !selected.panelHost) {
        const opened = await commands.nbtOpen(selected.id, path).catch(() => null);
        if (opened) {
          stashActive();
          nbtTabs.current.set(path, { session: opened.session, dirty: false });
          editorNow.current = { path, content: "", saved: "" };
          setActiveFile(path);
          setFileImage(null);
          setFileView(null);
          setFileContent("");
          setFileSaved("");
          return;
        }
      }
      if (isViewable(path)) {
        const view = await commands.viewServerFile(selected.id, path);
        const text = view.kind === "archive" || view.kind === "image" ? "" : view.text;
        stashActive();
        setActiveFile(path);
        setFileImage(null);
        setFileView(view);
        setFileContent(text);
        setFileSaved(text);
        return;
      }
      const text = await commands.readEditableFile(selected.id, path);
      void rememberOpened(selected.id, path, text);
      stashActive();
      setActiveFile(path);
      setFileImage(null);
      setFileView(null);
      setFileContent(text);
      setFileSaved(text);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function renameEntry(entry: BrowseEntry) {
    if (!selected) return;
    const next = await askText(
      tr("Rename"),
      tr("New name"),
      entry.name,
      tr("Change"),
    );
    if (next === null || next.trim() === entry.name) return;
    const instance = selected;
    let path = "";
    const ok = await call(async () => {
      path = await commands.renameServerPath(instance.id, entry.path, next);
    });
    if (!ok) return;
    followMoves([{ from: entry.path, to: path }]);
    keepStep(instance.id, [{ from: entry.path, to: path }], tr("Renamed."));
  }
  function followMoves(moves: FileMove[]) {
    const moved = (one: string) =>
      moves.reduce((at, { from, to }) => (at === from ? to : at.startsWith(`${from}/`) ? to + at.slice(from.length) : at), one);
    setOpenTabs((now) => now.map(moved));
    for (const [old, kept] of [...tabBuffers.current]) {
      if (moved(old) !== old) {
        tabBuffers.current.delete(old);
        tabBuffers.current.set(moved(old), kept);
      }
    }
    const now = editorNow.current.path;
    if (now && moved(now) !== now) {
      editorNow.current = { ...editorNow.current, path: moved(now) };
      setActiveFile(moved(now));
    }
    setPickedFiles(new Set());
    setTreeKids((kids) => Object.fromEntries(Object.entries(kids).filter(([path]) => moved(path) === path)));
    const last = moves[moves.length - 1];
    for (const folder of new Set(moves.map((one) => parentOf(one.from)))) if (folder !== parentOf(last.to)) void loadTreeFolder(folder).catch(() => undefined);
    void browseTo(parentOf(last.to)).then(() => flashRow(rowOf("path", last.to)));
  }
  function keepStep(serverId: string, moves: FileMove[], text: string) {
    const kept = fileSteps.current[serverId] ?? { done: [], undone: [] };
    fileSteps.current[serverId] = { done: [...kept.done, moves].slice(-50), undone: [] };
    sayWith(text, tr("Undo"), () => void stepFilesRef.current(true));
  }
  async function runMoves(serverId: string, moves: FileMove[]) {
    const done: FileMove[] = [];
    await call(async () => {
      for (const one of moves) done.push({ from: one.from, to: await commands.moveServerPath(serverId, one.from, one.to) });
    });
    if (done.length) followMoves(done);
    return done;
  }
  async function moveEntries(paths: string[], folder: string) {
    if (!selected) return;
    const id = selected.id;
    const moves = paths
      .filter((one) => parentOf(one) !== folder && !paths.some((other) => one.startsWith(`${other}/`)))
      .map((one) => ({ from: one, to: [folder, one.split("/").pop()].filter(Boolean).join("/") }));
    if (!moves.length) return;
    const done = await runMoves(id, moves);
    const where = folder || selected.name;
    if (done.length) keepStep(id, done, done.length === 1 ? tr("Moved {0} into {1}.", [done[0].to.split("/").pop(), where]) : tr("Moved {0, plural, one {# item} other {# items}} to {1}.", [done.length, where]));
  }
  async function askMove(paths: string[]) {
    const name = paths[0].split("/").pop() ?? "";
    const folder = await askFor({
      title: paths.length === 1 ? tr("Move {0}", [name]) : tr("Move {0, plural, one {# item} other {# items}}", [paths.length]),
      body: tr("Type the folder to move into. Leave it empty for the server folder itself."),
      input: { label: tr("Folder"), value: parentOf(paths[0]), placeholder: "plugins/Example", optional: true },
      confirmLabel: tr("Move"),
    });
    if (folder !== null) await moveEntries(paths, folder.replaceAll("\\", "/").replace(/^[./]+|\/+$/g, ""));
  }
  async function stepFiles(back: boolean) {
    if (!selected || stepping.current) return;
    const id = selected.id;
    const kept = fileSteps.current[id];
    const moves = (back ? kept?.done : kept?.undone)?.at(-1);
    if (!kept || !moves) return;
    stepping.current = true;
    const done = await runMoves(id, back ? [...moves].reverse().map((one) => ({ from: one.to, to: one.from })) : moves);
    stepping.current = false;
    const whole = done.length === moves.length;
    fileSteps.current[id] = back
      ? { done: kept.done.slice(0, -1), undone: whole ? [...kept.undone, moves] : kept.undone }
      : { done: whole ? [...kept.done, moves] : kept.done, undone: kept.undone.slice(0, -1) };
    if (whole) sayWith(back ? tr("Put it back.") : tr("Moved it again."), back ? tr("Redo") : tr("Undo"), () => void stepFilesRef.current(!back));
  }
  stepFilesRef.current = stepFiles;
  useEffect(() => {
    if (page !== "instance" || tool !== "files" || modal !== "none") return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true'], .cm-editor, .ide-main, .modal-backdrop")) return;
      event.preventDefault();
      void stepFilesRef.current(key === "z" && !event.shiftKey);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, tool, modal]);
  async function trashEntry(entry: BrowseEntry, sure = false) {
    if (!selected) return;
    if (
      !sure &&
      !(await confirmAction(
        tr("Move {0} to the trash?", [entry.name]),
        entry.isDir
          ? tr("Moves the folder and all its contents to the app's storage folder. It's removed from the server folder.")
          : tr("Moves it to the app's storage folder instead of deleting it from disk. It's removed from the server folder."),
        tr("Move to trash"),
        true,
      ))
    )
      return;
    const instance = selected;
    const ok = await call(
      () => commands.trashServerPath(instance.id, entry.path),
      tr("Moved {0} to the trash.", [entry.name]),
    );
    if (ok) {
      for (const one of openTabs) if (one === entry.path || one.startsWith(`${entry.path}/`)) forgetTab(one);
      void browseTo(parentOf(entry.path));
    }
  }
  async function downloadEntry(entry: BrowseEntry) {
    if (!selected) return;
    const instance = selected;
    try {
      if (onWeb) {
        setError(null);
        const handed = await commands.readServerFileDownload(instance.id, entry.path);
        offerDownload(handed.name, handed.data);
        setNotice(tr("Downloaded {0}.", [entry.name]));
        return;
      }
      const target = await save({ title: tr("Save to another location"), defaultPath: entry.name });
      if (typeof target !== "string") return;
      await call(
        () => commands.copyServerFileOut(instance.id, entry.path, target),
        tr("Saved {0}.", [entry.name]),
      );
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function zipEntries(paths: string[]) {
    if (!selected || !paths.length) return;
    const first = paths[0].split("/").pop() ?? "archive";
    const here = parentOf(paths[0]);
    const guess = paths.length === 1 ? first.replace(/\.[^.]+$/, "") : (here.split("/").pop() || selected.name);
    const name = await askText(tr("Compress"), tr("Zip file name"), `${guess}.zip`, tr("Compress"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const ok = await call(
      () => commands.zipServerPaths(instance.id, paths, name).then((made) => setNotice(tr("Compressed to {0}.", [made]))),
    );
    if (ok) {
      setPickedFiles(new Set());
      void browseTo(here);
    }
  }
  async function unzipEntry(entry: BrowseEntry) {
    if (!selected) return;
    const instance = selected;
    const here = parentOf(entry.path);
    const ok = await call(
      () => commands.unzipServerPath(instance.id, entry.path).then((made) => setNotice(tr("Extracted to {0}.", [made]))),
    );
    if (ok) void browseTo(here);
  }
  async function trashPicked() {
    if (!selected || !pickedFiles.size) return;
    const list = [...pickedFiles];
    if (
      !(await confirmAction(
        tr("Move {0, plural, one {# item} other {# items}} to the trash?", [list.length]),
        tr("Moves it to the app's storage folder instead of deleting it from disk. It's removed from the server folder."),
        tr("Move to trash"),
        true,
        list,
      ))
    )
      return;
    const instance = selected;
    const here = parentOf(list[0]);
    let failed = 0;
    for (const one of list) {
      try {
        await commands.trashServerPath(instance.id, one);
      } catch (cause) {
        failed += 1;
        setError(String(cause));
      }
    }
    setNotice(tr("Moved {0, plural, one {# item} other {# items}} to the trash.", [list.length - failed]));
    setPickedFiles(new Set());
    for (const one of openTabs) if (list.includes(one)) forgetTab(one);
    void browseTo(here);
  }
  async function newFolderHere() {
    if (!selected) return;
    const name = await askText(tr("New folder"), tr("Folder name"), "", tr("Create"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const ok = await call(
      () => commands.createServerFolder(instance.id, browsePath, name),
      tr("Folder created."),
    );
    if (ok) void browseTo(browsePath);
  }
  async function openTrash() {
    if (!selected) return;
    setTrashList([]);
    setTrashBusy(true);
    try {
      setTrashList(await commands.listServerTrash(selected.id));
    } catch (cause) {
      setTrashList(null);
      setError(String(cause));
    } finally {
      setTrashBusy(false);
    }
  }
  async function reloadTrash() {
    if (!selected) return;
    setTrashList(await commands.listServerTrash(selected.id).catch(() => [] as TrashFile[]));
  }
  async function newFileHere() {
    if (!selected) return;
    const name = await askText(tr("New file"), tr("File name (e.g. config.yml)"), "", tr("Create"));
    if (name === null || !name.trim()) return;
    const instance = selected;
    const here = browsePath;
    try {
      setError(null);
      const path = await commands.createServerFile(instance.id, here, name);
      setNotice(tr("Created {0}.", [name.trim()]));
      await browseTo(here);
      stashActive();
      setActiveFile(path);
      setFileImage(null);
      setFileContent("");
      setFileSaved("");
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function askFolderMerge(instance: Instance, here: string, sources: string[]) {
    const there = await commands.foldersInTheWay(instance.id, here, sources);
    if (!there.length) return false;
    const ok = await confirmAction(
      tr("{0} already exists. Merge folders?", [there.join(", ")]),
      tr("Adds the folder's contents. Files with the same name are replaced. Existing files that aren't in the new folder are kept."),
      tr("Merge"),
    );
    return ok ? true : null;
  }
  async function addDroppedFiles(paths: string[]) {
    if (!selected || !paths.length) return;
    const { browsePath: here, activeFile: open, locked: shut } = fileDropRef.current;
    if (open || shut) return;
    const instance = selected;
    let merge = false;
    try {
      const asked = await askFolderMerge(instance, here, paths);
      if (asked === null) return;
      merge = asked;
    } catch (cause) {
      setError(String(cause));
      return;
    }
    const ok = await call(
      () => commands.addServerFiles(instance.id, here, paths, merge),
      tr("Files added."),
    );
    if (ok) await browseTo(here);
  }
  async function addDroppedWebFiles(files: File[]) {
    if (!selected || !files.length) return;
    const { browsePath: here, activeFile: open, locked: shut } = fileDropRef.current;
    if (open || shut) return;
    const instance = selected;
    try {
      const tokens: string[] = [];
      for (const [at, file] of files.entries()) {
        setNotice(tr("Uploading… {0}/{1} · {2}", [at + 1, files.length, file.name]));
        tokens.push(await uploadRaw(file, webSession()));
      }
      const ok = await call(
        () => commands.addServerUploads(instance.id, here, tokens),
        tr("Files added."),
      );
      if (ok) await browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function addFilesHere() {
    if (!selected) return;
    const instance = selected;
    const here = browsePath;
    try {
      if (onWeb) {
        const files = await pickRawFiles("*", true);
        if (!files.length) return;
        const tokens: string[] = [];
        for (const [at, file] of files.entries()) {
          setNotice(tr("Uploading… {0}/{1} · {2}", [at + 1, files.length, file.name]));
          tokens.push(await uploadRaw(file, webSession()));
        }
        const ok = await call(
          () => commands.addServerUploads(instance.id, here, tokens),
          tr("Files added."),
        );
        if (ok) void browseTo(here);
        return;
      }
      const picked = await open({ multiple: true, title: tr("Add files") });
      if (!picked) return;
      const sources = Array.isArray(picked) ? picked : [picked];
      const ok = await call(
        () => commands.addServerFiles(instance.id, here, sources, false),
        tr("Files added."),
      );
      if (ok) void browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  async function addFolderHere() {
    if (!selected) return;
    const instance = selected;
    const here = browsePath;
    try {
      const picked = await open({ multiple: true, directory: true, title: tr("Add folder") });
      if (!picked) return;
      const sources = Array.isArray(picked) ? picked : [picked];
      const merge = await askFolderMerge(instance, here, sources);
      if (merge === null) return;
      const count = await call(
        () => commands.addServerFolders(instance.id, here, sources, merge),
        merge ? tr("Merged the folder.") : tr("Added the folder."),
        tr("Adding the folder…"),
      );
      if (count !== null) void browseTo(here);
    } catch (cause) {
      setError(String(cause));
    }
  }
  const openedHashes = useRef(new Map<string, string>());
  useEffect(() => {
    if (onMonolink) {
      void monolinkWhoAmI().then((who) => (myHandle.current = who.name), () => {});
      return;
    }
    if (onWeb) return;
    void commands.accountState().then((account) => {
      try {
        const handle = (JSON.parse(account.user ?? "{}") as { handle?: string }).handle;
        myHandle.current = handle ? `@${handle}` : "";
      } catch {
        myHandle.current = "";
      }
    }, () => {});
  }, [myHandle]);
  async function rememberOpened(id: string, path: string, text: string) {
    openedHashes.current.set(`${id}\u0000${path}`, await sha256Hex(text));
  }
  async function saveChecked(id: string, path: string, content: string): Promise<boolean> {
    const key = `${id}\u0000${path}`;
    try {
      const answer = (await commands.saveEditableFile(id, path, content, openedHashes.current.get(key) ?? null)) as unknown;
      if (answer && typeof answer === "object" && "proposed" in answer) {
        setNotice(tr("Sent for review. It goes in once an admin merges it."));
        return false;
      }
    } catch (cause) {
      if (!isSavedOver(cause)) throw cause;
      const choice = await new Promise<string | null>((resolve) =>
        setAsk({
          title: tr("Someone else saved {0}", [path.split("/").pop() ?? path]),
          body: `${trBack(String(cause).replace(/^Error:\s*/, ""))} ${tr("Saving now replaces their changes. Reloading shows theirs and drops yours.")}`,
          confirmLabel: tr("Save anyway"),
          altLabel: tr("Reload theirs"),
          cancelLabel: tr("Keep editing"),
          danger: true,
          resolve,
        }),
      );
      if (choice === "alt") {
        const theirs = await commands.readEditableFile(id, path);
        await rememberOpened(id, path, theirs);
        if (editorNow.current.path === path) {
          setFileContent(theirs);
          setFileSaved(theirs);
        } else {
          const kept = tabBuffers.current.get(path);
          if (kept) tabBuffers.current.set(path, { ...kept, content: theirs, saved: theirs });
        }
        return false;
      }
      if (choice === null) return false;
      await commands.saveEditableFile(id, path, content, null);
    }
    await rememberOpened(id, path, content);
    lastSaved.current = Date.now();
    return true;
  }
  async function saveFile() {
    if (!selected || !activeFile) return;
    const kept = fileContent;
    let saved = false;
    const ok = await call(
      async () => {
        saved = await saveChecked(selected.id, activeFile, fileContent);
      },
    );
    if (ok && saved) setNotice(tr("File saved!"));
    if (!saved) return;
    liveSaved(selected.id, activeFile);
    if (ok) {
      setFileSaved(kept);
      void browseTo(browsePath);
    }
  }
  async function saveAllTabs() {
    if (!selected) return;
    const id = selected.id;
    const now = editorNow.current;
    const jobs: { path: string; content: string; active: boolean }[] = [];
    if (now.path && now.content !== now.saved && !fileImage && !fileView) jobs.push({ path: now.path, content: now.content, active: true });
    for (const [path, one] of tabBuffers.current) {
      if (one.content !== one.saved && !one.image && !one.view) jobs.push({ path, content: one.content, active: false });
    }
    if (!jobs.length) return;
    const ok = await call(async () => {
      for (const job of jobs) {
        if (!(await saveChecked(id, job.path, job.content))) continue;
        if (job.active) {
          liveSaved(id, job.path);
          if (editorNow.current.path === job.path) editorNow.current = { ...editorNow.current, saved: job.content };
          setFileSaved(job.content);
        } else {
          const kept = tabBuffers.current.get(job.path);
          if (kept) tabBuffers.current.set(job.path, { ...kept, saved: job.content });
        }
      }
    }, tr("Saved {0, plural, one {# file} other {# files}}.", [jobs.length]));
    setOpenTabs((tabs) => [...tabs]);
    if (ok) void browseTo(browsePath);
  }
  return { addDroppedFiles, addDroppedWebFiles, addFilesHere, addFolderHere, askFolderMerge, askMove, browseTo, clearActive, closeFile, closeOtherTabs, closeTab, dirtyTabs, downloadEntry, editorDirtyHere, fileSteps, forgetTab, goFolder, leaveEditor, loadTreeFolder, mayLeaveFile, moreTreeRows, moveEntries, newFileHere, newFolderHere, openedHashes, openFile, openTrash, parentOf, reloadTrash, rememberOpened, renameEntry, saveAllTabs, saveChecked, saveFile, setTreeKids, setTreeOpen, setTreeTotal, showBuffer, stashActive, stepFiles, switchTab, toggleTreeFolder, trashEntry, trashPicked, treeKids, treeOpen, treeServer, treeTotal, unzipEntry, zipEntries };
}
