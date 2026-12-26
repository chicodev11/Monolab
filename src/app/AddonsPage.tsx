import { TeamStorage, MemoPage, GitPage, RewindPage, DatabasesPage, StudioPage, PlayersPage, WorldsPage, ShellTab, NbtEditor } from "./lazyPages";
import { tellProblem } from "../lib/problem";
import { dragRows } from "../lib/ui/dragRows";
import { copyText } from "../lib/ui/copy";

import { Fragment, Suspense, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { commands } from "../lib/ipc";
import { liveSupported } from "../lib/liveSessions";
import { onWeb, onMonolink, monolinkTeam } from "../lib/bridge";
import { ContextMenu, type ContextItem } from "../components/ui/ContextMenu";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Icon } from "../components/ui/Icon";
import { Dropdown } from "../components/ui/Dropdown";
import type { PanelView } from "../components/remote/PanelServerTools";
import { addonKind, versionLabel } from "../lib/kinds";
import { editorsOf, personLabel, EditingChip } from "../components/servers/EditingChip";
import { ProposalsPanel } from "../components/servers/ProposalsPanel";
import { VersionDialog } from "../components/dialogs/VersionDialog";
import { BringDialog } from "../components/dialogs/BringDialog";
import { MatchDialog } from "../components/dialogs/MatchDialog";
import { DiskDialog } from "../components/dialogs/DiskDialog";
import { UpdateDialog } from "../components/dialogs/UpdateDialog";
import { tr, trBack } from "../lib/i18n";
import { EmptyState, List, ListRow, FilterTabs, DropdownMenu, SearchField, Banner, ListHeader, SegmentedControl } from "../components/primitives";
import { consoleTokens } from "../lib/console/consoleTokens";
import { ConsoleLevels, ConsoleOutput } from "../components/console/ConsoleOutput";
import { LogNarrowMenu } from "../components/console/LogNarrowMenu";
import { SavedSearches } from "../components/console/SavedSearches";
import { widthVar, Splitter } from "../components/ui/Splitter";
import { LogsPage, type LogView } from "../components/servers/LogsPage";
import { BackupsPage } from "../components/servers/BackupsPage";
import { OverviewPage } from "../components/servers/OverviewPage";
import { TestServerCard } from "../components/servers/TestServerCard";
import { NetworkPage } from "../components/servers/NetworkPage";
import { MonitorPage } from "../components/servers/MonitorPage";
import { AddonPage } from "../components/servers/AddonPage";
import { AddonGrid } from "../components/servers/AddonGrid";
import { PropertiesPage } from "../components/servers/PropertiesPage";
import { ResourceCards } from "../components/servers/ResourceCards";
import { TrashButton } from "../components/ui/TrashButton";
import { ServerTrouble } from "../components/servers/CrashBox";
import type { TroublePlace } from "../lib/trouble";
import { fileIcon } from "../components/files/FileRows";
import { TextureView } from "../components/files/TextureView";
import { languageName } from "../lib/files/fileLang";
import { isProxy, isImage, isViewable, date, isOff } from "../lib/format";
import { ArchiveView } from "../components/files/ArchiveView";
import { BrowseEntry, CodeEditor, ModelView, PANEL_VIEWS, PanelServerTools, SWITCH_CORES, isClientOnly, isNative, usesMarket } from "./shared";
import type { AppController } from "./useAppController";

export function AddonsPage({ app }: { app: AppController }) {
  const { activeFile, addDroppedWebFiles, addFilesHere, addFolderHere, addon, addonCards, addonCounts, addonDesc, addonDrag, addonDragged, addonFilter, addonGroupCounts, addonQuery, addonReport, addonSort, addonStrip, addonTab, addonUpdateBy, adminOnly, askText, backupOpen, browsePath, browseTo, buildNews, bulkDeleteAddons, bulkToggleAddons, cancelWaiting, checkingUpdates, closeFile, closeTab, command, commandColored, commandGhost, commandGhostRef, commandInputRef, compareOpen, confirmAction, consoleFilter, consoleHistory, consoleLevel, dbHostsSeen, deleteAddon, dialogBusy, dirtyTabs, diskOpen, dropping, editorCursor, editorNow, explorerPane, fileContent, fileDropRef, fileImage, fileQuery, fileSaved, fileView, glyphLooks, goFolder, groupDraft, groupOf, groupPicked, heldHints, hintAt, historyFile, historyIndex, historyView, holdAddonDrag, installAddon, installing, instances, lagCardView, launchGen, loadTool, loadUpgradeBuilds, logView, marketFileOf, marketUpdates, marketUpdating, markAddonDragged, modelShown, moreTreeRows, moveEntries, nbtDirty, nbtTabs, newFileHere, newFolderHere, openBrowse, openCrash, openFile, openFiles, openInstalledProject, openRunMenu, openTabs, openTrash, openUpdatePlan, openVersionDialog, openVersionPick, panelHosts, parentOf, pickAddonFiles, pickedAddons, pickedFiles, playerTab, propsReload, propsTab, putCommand, refresh, refreshAddons, removeAddon, reloadSshHosts, rememberOpened, retrySsh, rollbackUpgrade, runUpdatePlan, saveAllTabs, saveFile, selected, sendConsoleCommand, serverAdmin, serverIcons, setAddonFilter, setAddonQuery, setAddonDesc, setAddonSort, setBackupOpen, setCommand, setCompareOpen, setConsoleFilter, setConsoleLevel, setDbHostsOpen, setDiskOpen, setDropping, setEditorCursor, setError, setFileContent, setFileQuery, setFileSaved, setGroupDraft, setHeldHints, setHintAt, setHistoryFile, setHistoryIndex, setHistoryView, setLaunchGen, setLogView, setModal, setModelShown, setMrpackEntries, setNbtTick, setNotice, setOpenCrash, setPickedAddons, setPickedFiles, setPlayerTab, setPropsReload, setPropsTab, setServerIcons, setSettingsTab, setUpdatePlan, setUpgradeBuild, setUpgradeSnapshots, setUpgradeVersion, setUpgradeVersions, setVersionOpen, setVersionPick, shownAddons, shownHints, sshHostViews, swapVersion, switchTab, switchUpgradeCore, syncCommandGhost, tabAddons, tabBuffers, takeCommandGhost, teamRole, toggleAddon, toggleTreeFolder, tool, toolLoading, trashPicked, treeKids, treeOpen, treeTotal, unreachableState, updateBusy, updateMarketPlugins, updatePlan, upgradeBuild, upgradeBuilds, upgradeBuildsBusy, upgradeBusy, upgradeCore, upgradeHistory, upgradeInstance, upgradeSnapshots, upgradeUnchanged, upgradeVersion, upgradeVersions, versionOpen, versionPick, waiting, zipEntries } = app;
  const [addonView, setAddonView] = useState(() => localStorage.getItem("monolab-addon-view") ?? "none");
  const [addonLook, setAddonLook] = useState<"grid" | "rows">(() => (localStorage.getItem("monolab-addon-look") === "rows" ? "rows" : "grid"));
  const [addonMenu, setAddonMenu] = useState<{ fileName: string; x: number; y: number } | null>(null);
  const [folded, setFolded] = useState<string[]>([]);
  const [wideConsole, setWideConsole] = useState(false);
  const [matching, setMatching] = useState(false);
  const [showCards, setShowCards] = useState(() => localStorage.getItem("monolab-console-cards") !== "0");
  const toggleCards = () => {
    setShowCards(!showCards);
    try {
      localStorage.setItem("monolab-console-cards", showCards ? "0" : "1");
    } catch {
    }
  };
  useEffect(() => setWideConsole(false), [tool, selected?.id]);
  useEffect(() => {
    if (!wideConsole) return;
    const back = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".modal-backdrop, .dropdown-menu, .context-menu, .menu, .palette")) return;
      setWideConsole(false);
    };
    document.addEventListener("keydown", back);
    return () => document.removeEventListener("keydown", back);
  }, [wideConsole]);
  const showReport = (fileName: string | null) => {
    void loadTool("logs").then((ok) => {
      if (ok === false || !fileName) return;
      setLogView("crash");
      setOpenCrash(fileName);
    });
  };
  const openTrouble = (place: TroublePlace) => {
    if (place !== "port") {
      void loadTool(place === "startup" ? "overview" : place);
      return;
    }
    void loadTool("properties").then((ok) => {
      if (ok !== false) setPropsTab("General");
    });
  };
  const boxOf = (one: (typeof shownAddons)[number]) => (addonView === "state" ? (one.enabled ? tr("Enabled") : tr("Disabled")) : groupOf(one) || tr("No group"));
  const boxed = addonView !== "none";
  const addonPath = (one: { kind: string; fileName: string }) => `${selected?.path}\\${one.kind === "plugin" ? "plugins" : "mods"}\\${one.fileName}`;
  const boxes = boxed ? [...new Set(shownAddons.map(boxOf))].sort((a, b) => (addonView === "state" ? 0 : Number(a === tr("No group")) - Number(b === tr("No group")) || a.localeCompare(b, "en"))) : [""];
  const laidAddons = boxed ? boxes.flatMap((box) => (folded.includes(box) ? [] : shownAddons.filter((one) => boxOf(one) === box))) : shownAddons;
  const pickAddon = (fileName: string) => setPickedAddons((current) => (current.includes(fileName) ? current.filter((name) => name !== fileName) : [...current, fileName]));
  const addonItems = (one: (typeof shownAddons)[number]): ContextItem[] => {
    const card = addonCards[one.fileName];
    const picked = pickedAddons.includes(one.fileName);
    return [
      { label: one.enabled ? tr("Disable") : tr("Enable"), icon: one.enabled ? "power-off" : "power", onSelect: () => void toggleAddon(one, card?.title || one.name) },
      { label: picked ? tr("Deselect") : tr("Select"), icon: "check", onSelect: () => pickAddon(one.fileName) },
      "-",
      ...(card?.projectId || marketFileOf(one) ? [{ label: tr("View project"), icon: "info" as const, onSelect: () => openInstalledProject(one) }] : []),
      ...(card?.projectId ? [{ label: tr("Open in browser"), icon: "external" as const, onSelect: () => void app.openExternal(`https://modrinth.com/project/${card.projectId}`) }] : []),
      ...(addonUpdateBy.has(one.fileName) ? [{ label: tr("Update"), icon: "import" as const, onSelect: () => openUpdatePlan([one.fileName]) }] : []),
      { label: tr("Change version"), icon: "tag", onSelect: () => void openVersionPick(one) },
      ...(!onWeb
        ? [{
            label: tr("Show in folder"),
            icon: "folder",
            onSelect: () => void revealItemInDir(addonPath(one)).catch(tellProblem),
            shift: { label: tr("Copy path"), icon: "copy", onSelect: () => void copyText(addonPath(one)) },
          }]
        : []),
      "-",
      { label: tr("Move to trash"), icon: "trash", danger: true, onSelect: () => void deleteAddon(one) },
    ];
  };
  const menuAddon = addonMenu && shownAddons.find((one) => one.fileName === addonMenu.fileName);
  return selected && (
    <>
      {addonMenu && menuAddon && <ContextMenu x={addonMenu.x} y={addonMenu.y} head={<strong>{addonCards[menuAddon.fileName]?.title || menuAddon.name}</strong>} items={addonItems(menuAddon)} onClose={() => setAddonMenu(null)} />}
      {toolLoading && (
        <div className="tool-loading">
          {[1, 2, 3, 4].map((n) => (
            <div className="skeleton-row" key={n} />
          ))}
        </div>
      )}
      {updatePlan && selected && (
        <UpdateDialog
          rows={updatePlan}
          busy={updateBusy}
          listVersions={(projectId, kind) => commands.listAddonVersions(selected.id, projectId, kind)}
          onCancel={() => !updateBusy && setUpdatePlan(null)}
          onApply={(choices) => void runUpdatePlan(choices)}
        />
      )}
      {versionPick && selected && (
        <VersionDialog
          title={versionPick.title}
          iconUrl={versionPick.iconUrl}
          currentFile={versionPick.addon.fileName}
          versions={versionPick.list}
          error={versionPick.error}
          onRetry={() => void openVersionPick(versionPick.addon)}
          gameVersion={selected.version}
          busy={dialogBusy}
          onCancel={() => !dialogBusy && setVersionPick(null)}
          onSwap={(version) => void swapVersion(version)}
        />
      )}
      {!toolLoading && tool === "console" && (
        <div className={`tool-content overview-console ${wideConsole ? "expanded" : ""}`}>
          {!!selected.testOf && !wideConsole && isOff(selected.status) && <TestServerCard key={selected.id} server={selected} onError={setError} onNotice={setNotice} />}
          <ServerTrouble server={selected} onReport={showReport} onOpen={openTrouble}>
            {!wideConsole && showCards && <ResourceCards server={selected} onMonitor={selected.panelHost ? undefined : () => void loadTool("monitor")} />}
          </ServerTrouble>
          <div className="console-split">
          <div className="console-main">
          <div className="wb-head live-head">
            <ConsoleLevels value={consoleLevel} onChange={setConsoleLevel} />
            <LogNarrowMenu serverId={selected.id} />
            <span className="live-spacer" />
            <label className="search console-search wb-search-field">
              <Icon name="search" />
              <input
                value={consoleFilter}
                onChange={(event) => setConsoleFilter(event.target.value)}
                placeholder={tr("Search logs")}
              />
              <SavedSearches query={consoleFilter} onPick={setConsoleFilter} />
            </label>
            {!wideConsole && selected.status !== "crashed" && (
              <button
                type="button"
                className="icon-button console-wide console-cards"
                aria-pressed={showCards}
                aria-label={showCards ? tr("Hide performance graphs") : tr("Show performance graphs")}
                data-tip={showCards ? tr("Hide performance graphs") : tr("Show performance graphs")}
                onClick={toggleCards}
              >
                <Icon name="activity" />
              </button>
            )}
            <button
              type="button"
              className="icon-button console-wide"
              aria-pressed={wideConsole}
              aria-label={wideConsole ? tr("Shrink") : tr("Expand")}
              data-tip={wideConsole ? tr("Shrink (Esc)") : tr("Expand")}
              onClick={() => setWideConsole(!wideConsole)}
            >
              <Icon name={wideConsole ? "minimize" : "maximize"} />
            </button>
          </div>
          <div className="wb-console-box">
          <ConsoleOutput serverId={selected.id} filter={consoleFilter} level={consoleLevel} emptyText={isOff(selected.status) ? tr("Start the server to see its console here") : undefined} />
          </div>
          <form
            className="console-input wb-console-input"
            onSubmit={(event) => {
              event.preventDefault();
              setHistoryIndex(-1);
              void sendConsoleCommand();
            }}
          >
            <div className="console-command-field">
              <input
                ref={commandInputRef}
                value={command}
                className={commandColored ? "colored" : undefined}
                onScroll={syncCommandGhost}
                onSelect={syncCommandGhost}
                onChange={(event) => {
                  setCommand(event.target.value);
                  setHistoryIndex(-1);
                  setHeldHints(null);
                  setHintAt(0);
                }}
                onKeyDown={(event) => {
                  const list = shownHints.filter((one) => one.text);
                  const atEnd =
                    event.currentTarget.selectionStart === command.length &&
                    event.currentTarget.selectionEnd === command.length;
                  if (
                    ((event.key === "Tab" && list.length === 1 && !heldHints) ||
                      (event.key === "ArrowRight" && atEnd)) &&
                    !event.shiftKey &&
                    takeCommandGhost()
                  ) {
                    event.preventDefault();
                    return;
                  }
                  if (event.key === "Tab" && list.length) {
                    event.preventDefault();
                    const next = heldHints ? (hintAt + 1) % list.length : hintAt;
                    setHeldHints(list);
                    setHintAt(next);
                    putCommand(list[next].text);
                    return;
                  }
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                  if (list.length) {
                    event.preventDefault();
                    const step = event.key === "ArrowUp" ? -1 : 1;
                    setHeldHints(list);
                    setHintAt((at) => (at + step + list.length) % list.length);
                    return;
                  }
                  if (!consoleHistory.length) return;
                  event.preventDefault();
                  const next =
                    event.key === "ArrowUp"
                      ? Math.min(historyIndex + 1, consoleHistory.length - 1)
                      : historyIndex - 1;
                  setHistoryIndex(next);
                  setCommand(next < 0 ? "" : consoleHistory[next]);
                }}
                placeholder={
                  tr("Type a command · Tab to autocomplete")
                }
                disabled={selected.status !== "running"} data-tip={(selected.status !== "running") ? tr("Start the server first.") : undefined}
              />
              {(commandGhost || commandColored) && (
                <div className="console-ghost" ref={commandGhostRef} aria-hidden="true">
                  {commandColored ? (
                    consoleTokens(command).map((one, at) => (
                      <span key={at} className={`console-token ${one.kind}`}>
                        {one.text}
                      </span>
                    ))
                  ) : (
                    <span className="console-ghost-typed">{command}</span>
                  )}
                  <span className="console-ghost-rest">{commandGhost}</span>
                </div>
              )}
            </div>
            {shownHints.length > 0 && selected.status === "running" && (
              <div className="console-hints">
                {shownHints.map((one, index) => (
                  <button
                    type="button"
                    key={one.text || one.hint}
                    className={index === hintAt && one.text ? "first" : ""}
                    disabled={!one.text} data-tip={(!one.text) ? tr("Fill this in first.") : undefined}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      setHeldHints(shownHints.filter((two) => two.text));
                      setHintAt(index);
                      putCommand(one.text);
                    }}
                  >
                    <span>{one.text}</span>
                    <em>{one.hint}</em>
                  </button>
                ))}
              </div>
            )}
            <button
              className="wb-send"
              aria-label={tr("Send")}
              data-tip={tr("Send")}
              disabled={selected.status !== "running"}
            >
              <Icon name="arrow-up" />
            </button>
          </form>
          </div>
          </div>
        </div>
      )}
      {!toolLoading && tool === "overview" && (unreachableState() || (
        <OverviewPage
          key={`${selected.id}:${launchGen}`}
          server={selected}
          onDefaults={onWeb ? undefined : () => { setSettingsTab("server"); setModal("settings"); }}
          onVersion={() => void openVersionDialog()}
          onReport={showReport}
          onOpen={openTrouble}
        />
      ))}
      {!toolLoading && tool === "properties" && (
        <PropertiesPage
          key={selected.id}
          server={selected}
          tab={propsTab}
          onTab={setPropsTab}
          icon={serverIcons[selected.id]}
          onIcon={(icon) => setServerIcons((current) => ({ ...current, [selected.id]: icon }))}
          onImport={() => setCompareOpen("props")}
          onRetry={(host) => void retrySsh(host)}
          reload={propsReload}
          onRestart={() => void app.restartInstance(selected)}
          onLaunch={!selected.panelHost && isOff(selected.status) ? () => void loadTool("overview") : undefined}
          guarded
        />
      )}
      {!toolLoading && tool === "files" && (() => {
        const locked = false;
        const query = fileQuery.trim().toLowerCase();
        const treeSort = (list: readonly BrowseEntry[]) =>
          [...list].sort((left, right) => Number(right.isDir) - Number(left.isDir) || left.name.localeCompare(right.name));
        const rowDirty = (path: string) =>
          (path === activeFile && fileContent !== fileSaved) ||
          (() => {
            const kept = tabBuffers.current.get(path);
            return (!!kept && kept.content !== kept.saved) || nbtDirty(path);
          })();
        const treeRow = (entry: BrowseEntry, depth: number, sub?: string) => {
          const open = entry.isDir && treeOpen.has(entry.path);
          const openable = entry.isDir || entry.editable || isImage(entry.name) || isViewable(entry.name);
          return (
            <div
              key={entry.path}
              role="treeitem"
              aria-expanded={entry.isDir ? open : undefined}
              aria-selected={entry.path === activeFile}
              className={`ft-row${entry.path === activeFile ? " on" : ""}${pickedFiles.has(entry.path) ? " picked" : ""}${entry.isDir && entry.path === browsePath ? " here" : ""}${openable ? "" : " locked"}`}
              data-path={entry.path}
              data-folder={entry.isDir ? entry.path : parentOf(entry.path)}
              style={{ "--depth": depth } as CSSProperties}
            >
              <button
                type="button"
                className="ft-main"
                onPointerDown={(event) => {
                  const paths = pickedFiles.has(entry.path) ? [...pickedFiles] : [entry.path];
                  dragRows(event, paths.length > 1 ? tr("{0} selected", [paths.length]) : entry.name, paths, (folder) => void moveEntries(paths, folder));
                }}
                title={openable ? entry.path : tr("This isn't a text file, so it can't be opened here. You can still download it.")}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey) {
                    setPickedFiles((now) => {
                      const next = new Set(now);
                      if (next.has(entry.path)) next.delete(entry.path);
                      else next.add(entry.path);
                      return next;
                    });
                    return;
                  }
                  setPickedFiles(new Set());
                  if (entry.isDir) void toggleTreeFolder(entry.path);
                  else if (openable) void openFile(entry.path);
                }}
              >
                <span className={`ft-chev${open ? " open" : ""}`} aria-hidden>{entry.isDir && <Icon name="chevron" />}</span>
                <Icon name={fileIcon(entry)} />
                <span className="ft-name">{entry.name}</span>
                {sub && <small className="ft-sub">{sub}</small>}
                {(() => {
                  const editors = editorsOf(openFiles, entry.path, entry.isDir);
                  if (!editors.length) return null;
                  const names = editors.map(personLabel).join(", ");
                  return (
                    <span
                      className={`ft-editing${entry.isDir ? " inside" : ""}`}
                      role="img"
                      aria-label={entry.isDir ? tr("Editing in this folder: {0}", [names]) : tr("Editing: {0}", [names])}
                      data-tip={entry.isDir ? tr("Editing in this folder: {0}", [names]) : tr("Editing: {0}", [names])}
                    >
                      <Icon name="pencil" />
                      {editors.length > 1 && <small>{editors.length}</small>}
                    </span>
                  );
                })()}
                {rowDirty(entry.path) && <i className="ide-dot" aria-label={tr("Unsaved")} />}
              </button>
            </div>
          );
        };
        const treeRows = (path: string, depth: number): ReactNode[] => {
          const kids = treeKids[path];
          if (!kids) return depth ? [<div key={`${path}:wait`} className="ft-note" style={{ "--depth": depth } as CSSProperties}>{tr("Loading…")}</div>] : [];
          if (!kids.length && depth) return [<div key={`${path}:empty`} className="ft-note" style={{ "--depth": depth } as CSSProperties}>{tr("This folder is empty.")}</div>];
          const out: ReactNode[] = [];
          for (const entry of treeSort(kids)) {
            out.push(treeRow(entry, depth));
            if (entry.isDir && treeOpen.has(entry.path)) out.push(...treeRows(entry.path, depth + 1));
          }
          const total = treeTotal[path] ?? kids.length;
          if (kids.length < total) {
            out.push(
              <button key={`${path}:more`} type="button" className="ft-more" style={{ "--depth": depth } as CSSProperties} onClick={() => void moreTreeRows(path)}>
                {tr("More")}
              </button>,
            );
          }
          return out;
        };
        const found = query
          ? treeSort(Object.values(treeKids).flat().filter((entry) => entry.name.toLowerCase().includes(query))).slice(0, 300)
          : [];
        fileDropRef.current = { browsePath, activeFile, locked };
        const canDrop = !locked;
        return (
        <div
          className={`tool-content file-page ${dropping ? "dropping" : ""}`}
          onDragOver={(event) => {
            if (!onWeb || !canDrop) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!onWeb) return;
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDropping(false);
          }}
          onDrop={(event) => {
            if (!onWeb || !canDrop) return;
            event.preventDefault();
            setDropping(false);
            void addDroppedWebFiles([...event.dataTransfer.files]);
          }}
        >
          {dropping && canDrop && (
            <div className="drop-veil">
              <Icon name="import" />
              <strong>{tr("Drop here to add to this folder")}</strong>
              <small>{browsePath ? `/${browsePath}` : selected.name}</small>
            </div>
          )}
          <div className="ide files-ide with-split" style={widthVar("--side-w", explorerPane.width)}>
            <aside className="ide-explorer ft" aria-label={tr("Explorer")}>
              <div className="ide-explorer-head">
                <SearchField className="ft-search" value={fileQuery} onChange={setFileQuery} placeholder={tr("Find a file")} />
                <DropdownMenu
                  trigger={
                    <button className="icon-button ft-new" disabled={locked} aria-label={tr("Create new")} data-tip={locked ? tr("Files can't be changed while the server is busy.") : tr("Create new")}>
                      <Icon name="plus" />
                    </button>
                  }
                  items={[
                    { label: tr("New file"), icon: "file", onSelect: () => void newFileHere() },
                    { label: tr("New folder"), icon: "folder", onSelect: () => void newFolderHere() },
                    { label: tr("Upload files"), icon: "import", onSelect: () => void addFilesHere() },
                    ...(onWeb ? [] : [{ label: tr("Upload folder"), icon: "folder", onSelect: () => void addFolderHere() }]),
                  ]}
                />
                <DropdownMenu
                  trigger={
                    <button className="icon-button" aria-label={tr("More")} data-tip={tr("More")}>
                      <Icon name="dots" />
                    </button>
                  }
                  items={[
                    ...(onWeb || selected.remoteHost || selected.panelHost
                      ? []
                      : [{
                          label: tr("Open in Explorer"),
                          icon: "archive",
                          onSelect: () => {
                            void commands.openServerFolder(selected.id, browsePath || null).catch((cause) => setError(String(cause)));
                          },
                        }]),
                    { label: tr("Deleted files"), icon: "trash", hint: tr("Restore or delete for good"), onSelect: () => void openTrash() },
                  ]}
                />
                <button className="icon-button" aria-label={tr("Refresh")} data-tip={tr("Refresh")} onClick={() => void browseTo(browsePath)}>
                  <Icon name="refresh" />
                </button>
              </div>
              <button
                type="button"
                className={`ide-explorer-path ft-root${browsePath ? "" : " here"}`}
                data-folder=""
                title={browsePath ? tr("New files go to {0}", [`/${browsePath}`]) : selected.name}
                onClick={() => void browseTo("")}
              >
                <Icon name="home" />
                <span>{selected.name}</span>
                {browsePath && <small>/{browsePath}</small>}
              </button>
              <div className="ide-explorer-list ft-list" role="tree" aria-label={selected.name}>
                {query ? (
                  found.length ? (
                    found.map((entry) => treeRow(entry, 0, parentOf(entry.path) || undefined))
                  ) : (
                    <p className="muted ft-empty">{tr("No matching files among the open folders.")}</p>
                  )
                ) : treeKids[""] && !treeKids[""].length ? (
                  <p className="muted ft-empty">{tr("This folder is empty.")}</p>
                ) : (
                  treeRows("", 0)
                )}
              </div>
              {pickedFiles.size > 1 && (
                <div className="ft-picked" role="toolbar" aria-label={tr("Selected files")}>
                  <strong>{tr("{0} selected", [pickedFiles.size])}</strong>
                  <button className="icon-button" aria-label={tr("Compress")} data-tip={tr("Compress")} onClick={() => void zipEntries([...pickedFiles])}>
                    <Icon name="archive" />
                  </button>
                  <button className="icon-button danger" aria-label={tr("Move to trash")} data-tip={tr("Move to trash")} disabled={locked} onClick={() => void trashPicked()}>
                    <Icon name="trash" />
                  </button>
                  <button className="icon-button" aria-label={tr("Deselect")} data-tip={tr("Deselect")} onClick={() => setPickedFiles(new Set())}>
                    <Icon name="close" />
                  </button>
                </div>
              )}
            </aside>
            <Splitter pane={explorerPane} side="left" label={tr("Resize the explorer")} />
            {activeFile ? (
              <section className="ide-main">
                <EditingChip key={`${selected.id}:${activeFile}`} serverId={selected.id} path={activeFile} />
                <div className="ide-tabs" role="tablist">
                  {openTabs.map((path) => {
                    const on = path === activeFile;
                    const kept = on ? { content: fileContent, saved: fileSaved } : tabBuffers.current.get(path);
                    const dirty = (!!kept && kept.content !== kept.saved) || nbtDirty(path);
                    return (
                      <div
                        key={path}
                        role="tab"
                        aria-selected={on}
                        className={`ide-tab ${on ? "on" : ""} ${dirty ? "dirty" : ""}`}
                        data-tab={path}
                        title={path}
                        onClick={() => switchTab(path)}
                        onAuxClick={(event) => {
                          if (event.button === 1) void closeTab(path);
                        }}
                      >
                        <Icon name={isImage(path) ? "image" : "file"} />
                        <span>{path.split("/").pop()}</span>
                        <button
                          className="ide-tab-close"
                          aria-label={tr("Close")}
                          onClick={(event) => {
                            event.stopPropagation();
                            void closeTab(path);
                          }}
                        >
                          <i className="ide-dot" aria-hidden />
                          <Icon name="close" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="ide-crumbs">
                  <button onClick={() => void goFolder("")}>{selected.name}</button>
                  {activeFile
                    .split("!/")[0]
                    .split("/")
                    .slice(0, -1)
                    .map((piece, at, all) => (
                      <button key={`${piece}-${at}`} onClick={() => void goFolder(all.slice(0, at + 1).join("/"))}>
                        <Icon name="chevron" />
                        {piece}
                      </button>
                    ))}
                  <span>
                    <Icon name="chevron" />
                    {activeFile.includes("!/") ? activeFile.slice(activeFile.lastIndexOf("/", activeFile.indexOf("!/")) + 1) : activeFile.split("/").pop()}
                  </span>
                  {(locked || fileView) && <span className="chip subtle">{tr("Read-only")}</span>}
                  <span className="ide-crumbs-gap" />
                  {/\.bbmodel$/i.test(activeFile) && (
                    <button className="ide-action" onClick={() => setModelShown((now) => !now)}>
                      <Icon name={modelShown ? "file" : "box"} />
                      {modelShown ? tr("Show code") : tr("3D view")}
                    </button>
                  )}
                  {!fileImage && !fileView && !locked && fileContent !== fileSaved && (
                    <>
                      <button className="ide-action" onClick={() => setFileContent(fileSaved)}>
                        <Icon name="undo" />
                        {tr("Roll back")}
                      </button>
                      <button className="ide-action strong" onClick={() => void saveFile()} data-tip="Ctrl+S">
                        {tr("Save")}
                      </button>
                    </>
                  )}
                  {dirtyTabs().length > 1 && (
                    <button className="ide-action" onClick={() => void saveAllTabs()} data-tip="Ctrl+Shift+S">
                      {tr("Save all ({0})", [dirtyTabs().length])}
                    </button>
                  )}
                  <button
                    className="ide-action icon"
                    aria-label={tr("Close all files")}
                    data-tip={tr("Close all files")}
                    onClick={() => void closeFile()}
                  >
                    <Icon name="close" />
                  </button>
                </div>
                <div className="ide-body">
                  {nbtTabs.current.has(activeFile) ? (
                    <NbtEditor
                      key={nbtTabs.current.get(activeFile)?.session}
                      path={activeFile}
                      serverId={selected.id}
                      session={nbtTabs.current.get(activeFile)?.session ?? ""}
                      running={selected.status === "running" || selected.status === "starting"}
                      onDirty={(dirty) => {
                        const tab = nbtTabs.current.get(activeFile);
                        if (tab && tab.dirty !== dirty) {
                          tab.dirty = dirty;
                          setNbtTick((tick) => tick + 1);
                        }
                      }}
                      onError={(message) => setError(message)}
                      onNotice={(message) => setNotice(message)}
                      confirm={confirmAction}
                    />
                  ) : fileImage ? (
                    <TextureView serverId={selected.id} path={activeFile} src={fileImage} />
                  ) : modelShown && /\.bbmodel$/i.test(activeFile) ? (
                    <Suspense fallback={null}>
                      <ModelView source={fileContent} />
                    </Suspense>
                  ) : fileView?.kind === "image" ? (
                    <div className="file-view-image"><img src={fileView.text} alt={activeFile.split("/").pop()} /></div>
                  ) : fileView?.kind === "archive" ? (
                    <ArchiveView key={activeFile} entries={fileView.entries} onOpen={(entry) => void openFile(`${activeFile}!/${entry}`)} />
                  ) : (
                    <Suspense fallback={null}>
                    <CodeEditor
                      key={activeFile}
                      path={fileView?.kind === "text" ? activeFile.replace(/\.gz$/i, "") : fileView ? `${activeFile}.view` : activeFile}
                      value={fileContent}
                      readOnly={locked || !!fileView}
                      onChange={setFileContent}
                      onSave={() => {
                        if (!locked && !fileView) void saveFile();
                      }}
                      onSaveAll={() => {
                        if (!locked) void saveAllTabs();
                      }}
                      onCursor={setEditorCursor}
                      glyphs={glyphLooks}
                live={!locked && !fileView && liveSupported && selected ? { serverId: selected.id, path: activeFile } : null}
                      onLiveSaved={(text) => {
                        if (!selected || editorNow.current.path !== activeFile) return;
                        setFileSaved(text);
                        void rememberOpened(selected.id, activeFile, text);
                      }}
                    />
                    </Suspense>
                  )}
                </div>
                {!nbtTabs.current.has(activeFile) && <div className="ide-status">
                  {fileImage || fileView?.kind === "image" ? (
                    <span>{tr("Image preview")}</span>
                  ) : fileView ? (
                    <span>
                      {fileView.kind === "archive"
                        ? tr("{0, plural, one {# file} other {# files}}", [fileView.entries.length])
                        : fileView.note === "decompiled"
                          ? tr("Decompiled with Vineflower. It may differ from the original source.")
                          : fileView.kind === "nbt"
                            ? tr("NBT data, read-only")
                            : fileView.kind === "hex"
                              ? tr("Not a text file, so it's shown as bytes.")
                              : tr("Read-only")}
                      {fileView.note === "truncated" && ` · ${tr("Only the beginning is shown.")}`}
                    </span>
                  ) : fileContent !== fileSaved && !locked ? (
                    <>
                      <span className="ide-status-dirty">
                        <i className="ide-dot" aria-hidden />
                        {tr("Unsaved changes")}
                      </span>
                    </>
                  ) : (
                    <span>{locked ? tr("Read-only") : tr("Saved")}</span>
                  )}
                  <span className="ide-status-gap" />
                  {!fileImage && (!fileView || fileView.kind === "text") && !(modelShown && /\.bbmodel$/i.test(activeFile)) && (
                    <>
                      <span>
                        {tr("Ln {0}, Col {1}", [editorCursor.line, editorCursor.column])}
                        {editorCursor.selected > 0 && ` (${tr("{0, plural, one {# char} other {# chars}} selected", [editorCursor.selected])})`}
                      </span>
                      <span>{tr("{0, plural, one {# line} other {# lines}}", [editorCursor.lines])}</span>
                      <span>UTF-8</span>
                      <span>{fileContent.includes("\r\n") ? "CRLF" : "LF"}</span>
                      <span>{languageName(activeFile)}</span>
                    </>
                  )}
                </div>}
              </section>
            ) : (
              <section className="ide-main ide-empty">
                <EmptyState icon="file" title={tr("Select a file")} hint={tr("Pick a file in the list on the left to open it here.")} />
              </section>
            )}
          </div>
        </div>
        );
      })()}
      {!toolLoading && tool === "worlds" && <WorldsPage key={selected.id} server={selected} onInstallAddon={() => installAddon()} />}
      {!toolLoading && tool === "storage" && onMonolink && monolinkTeam && (
        <div className="tool-content">
          <div className="page-body">
            <TeamStorage
              key={selected.id}
              serverId={selected.id}
              servers={[{ id: selected.id, name: selected.name }]}
              canTrash={teamRole === "admin" || teamRole === "owner"}
              canPut={teamRole !== "viewer"}
              onNotice={setNotice}
              onError={setError}
              confirm={confirmAction}
            />
          </div>
        </div>
      )}
      {!toolLoading && tool === "logs" && (
        <LogsPage
          key={selected.id}
          serverId={selected.id}
          running={selected.status === "running"}
          view={logView === "team" ? "read" : (logView as LogView)}
          onView={setLogView}
          crash={openCrash}
          onCrash={setOpenCrash}
          onError={setError}
          onNotice={setNotice}
          confirm={confirmAction}
        />
      )}
      {!toolLoading && tool === "shell" && (
        <div className="tool-content config-page config-shell">
          <div className="wb-head">
            <h1>{tr("Terminal")}</h1>
            <span className="live-spacer" />
            <button type="button" className="button secondary small" onClick={() => void loadTool("console")}>
              <Icon name="arrow-left" />
              {tr("Back to the console")}
            </button>
          </div>
          <ShellTab key={selected.id} serverId={selected.id} remote={!!selected.remoteHost} onError={setError} />
        </div>
      )}
      {!toolLoading && tool === "backups" && (
        <BackupsPage key={selected.id} server={selected} open={backupOpen} onOpen={setBackupOpen} adminOnly={adminOnly} onSchedule={onWeb ? undefined : () => setModal("tasks")} onHistory={() => void loadTool("rewind")} worldsDefault={!!app.settings.backupWorldsOnly} />
      )}
      {!toolLoading && PANEL_VIEWS.includes(tool) && selected?.panelHost && (
        <Suspense fallback={null}>
        <PanelServerTools
          key={selected.id}
          view={tool as PanelView}
          instanceId={selected.id}
          panelName={panelHosts[selected.panelHost] ?? tr("Panel")}
          hostId={selected.panelHost}
          daemon={selected.panelDaemon}
          ident={selected.panelServer}
          name={selected.name}
          onError={setError}
          onNotice={setNotice}
          onRenamed={() => void commands.syncPanelServers().then(() => refresh()).catch(() => {})}
          confirm={confirmAction}
          ask={askText}
        />
        </Suspense>
      )}
      {!toolLoading && tool === "memo" && (
        <MemoPage
          key={selected.id}
          serverId={selected.id}
          onError={setError}
          confirm={confirmAction}
        />
      )}
      {!toolLoading && tool === "studio" && (
        <div className="tool-content git-tool">
          <StudioPage
            top={addonStrip(tr("Install it to use what you make here in the game."))}
            trackPlace
            key={selected.id}
            serverId={selected.id}
            running={selected.status === "running"}
            onError={setError}
            onNotice={setNotice}
            confirm={confirmAction}
            askText={askText}
            openAddons={() => void loadTool("addon")}
            openHistory={
              selected.remoteHost || selected.panelHost
                ? undefined
                : (path) => {
                    setHistoryFile(path);
                    setHistoryView("auto");
                    void loadTool("rewind");
                  }
            }
          />
        </div>
      )}
      {!toolLoading && (tool === "rewind" || tool === "git") && (() => {
        const away = unreachableState();
        if (away) return away;
        const canAuto = !selected.panelHost;
        const canGit = !onWeb;
        const view = !canAuto ? "git" : !canGit ? "auto" : historyView;
        return (
          <div className="tool-content git-tool history-tool">
            <div className="wb-head">
              {canAuto && canGit && (
                <FilterTabs
                  value={view}
                  onChange={setHistoryView}
                  label={tr("Change history")}
                  options={[
                    { value: "auto", label: tr("Auto saves") },
                    { value: "git", label: "Git" },
                  ]}
                />
              )}
            </div>
            {view === "git" ? (
              <GitPage key={selected.id} serverId={selected.id} onSsh={!!selected.remoteHost} onError={setError} onNotice={setNotice} confirm={confirmAction} />
            ) : (
              <>
                {(!onWeb || onMonolink) && (
                  <ProposalsPanel key={`p:${selected.id}`} serverId={selected.id} canAnswer={!onMonolink || teamRole === "admin" || teamRole === "owner"} onNotice={setNotice} onError={setError} />
                )}
                <RewindPage key={`${selected.id}:${historyFile}`} serverId={selected.id} onSsh={!!selected.remoteHost} file={historyFile || undefined} onError={setError} onNotice={setNotice} confirm={confirmAction} />
              </>
            )}
          </div>
        );
      })()}
      {!toolLoading && tool === "databases" && !selected.panelHost && (
        <div className="tool-content">
          <DatabasesPage
            key={selected.id}
            hostsSeen={dbHostsSeen}
            serverId={selected.id}
            remoteHost={selected.remoteHost}
            onOpenHosts={() => setDbHostsOpen(true)}
            onError={setError}
            onNotice={setNotice}
            confirm={confirmAction}
          />
        </div>
      )}
      {!toolLoading && tool === "monitor" && (
        <MonitorPage
          key={selected.id}
          server={selected}
          addon={addon}
          top={addonStrip(tr("Install it to see TPS, players and map positions."))}
          lagCard={lagCardView()}
          onDisk={() => setDiskOpen(true)}
          onUpdateAddon={async () => void (await installAddon())}
        />
      )}
      {!toolLoading && tool === "addon" && (
        <AddonPage key={selected.id} serverId={selected.id} status={addon} running={!isOff(selected.status)} onInstall={() => installAddon()} onRemove={() => removeAddon()} onError={setError} />
      )}
      {!toolLoading && tool === "reach" && (
        <NetworkPage key={selected.id} server={selected} sshHosts={sshHostViews} onHostsChanged={reloadSshHosts} />
      )}
      {diskOpen && selected && (
        <DiskDialog
          server={selected}
          confirm={confirmAction}
          onClose={() => setDiskOpen(false)}
          onDone={(message) => {
            setNotice(message);
            if (tool === "files") void browseTo(browsePath);
          }}
        />
      )}
      {matching && selected && (
        <MatchDialog
          server={selected}
          onClose={() => setMatching(false)}
          onDone={(message) => {
            setMatching(false);
            setNotice(message);
            void refreshAddons(selected).catch(() => {});
          }}
        />
      )}
      {compareOpen && selected && (
        <BringDialog
          current={selected}
          start={compareOpen}
          others={instances.filter((one) => one.id !== selected.id && isNative(one.core) === isNative(selected.core))}
          onClose={() => setCompareOpen(null)}
          onDone={(result) => {
            setCompareOpen(null);
            setNotice(result.message);
            if (result.props) setPropsReload((count) => count + 1);
            if (result.addons) void refreshAddons(selected).catch(() => {});
            void refresh().then(() => result.launch && setLaunchGen((count) => count + 1));
          }}
        />
      )}
      {versionOpen && selected && (
        <div className="modal-backdrop roomy" onClick={() => setVersionOpen(false)}>
          <div
            className="add-modal version-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="tool-top">
              <p>
                <strong>{tr("Change core version")}</strong> · {selected.core} {selected.version}
                {selected.coreBuild ? ` · ${tr("Build")} ${selected.coreBuild}` : ""}
              </p>
              <div className="modal-top-actions">
                <button className="close in-flow" data-tip={tr("Close")} aria-label={tr("Close")} onClick={() => setVersionOpen(false)}>
                  <Icon name="close" />
                </button>
              </div>
            </div>
            {!isOff(selected.status) && (
              <Banner tone="warn">{tr("The server is running. Stop it first to change the version.")}</Banner>
            )}
            {buildNews?.behind && (
              <Banner tone="info">
                {tr("A new build is available")} · {tr("Now")} <code>{buildNews.current || "?"}</code> → <code>{buildNews.newest}</code>
                {buildNews.channel ? ` (${buildNews.channel})` : ""}
              </Banner>
            )}
            <div className="version-pick">
              {(SWITCH_CORES.includes(selected.core) || selected.core === "Vanilla") && (
                <div className="version-field">
                  <span className="field-label">{tr("Core")}</span>
                  <Dropdown
                    value={upgradeCore || selected.core}
                    onChange={(core) => void switchUpgradeCore(core)}
                    options={[selected.core, ...SWITCH_CORES.filter((one) => one !== selected.core)].map((core) => ({
                      value: core,
                      label: core === selected.core ? tr("{0} (now)", [core]) : core,
                      hint: core === "Folia" && core !== selected.core ? tr("Many plugins don't run on Folia") : undefined,
                    }))}
                  />
                </div>
              )}
              <div className="version-field">
                <span className="field-label">
                  {tr("Minecraft version")}
                  <label className="wb-toggle small">
                    <span>{tr("Show versions in development")}</span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        checked={upgradeSnapshots}
                        onChange={(event) => {
                          const on = event.target.checked;
                          setUpgradeSnapshots(on);
                          void commands.listCoreVersions(upgradeCore || selected.core, on).then(setUpgradeVersions).catch(tellProblem);
                        }}
                      />
                      <span />
                    </span>
                  </label>
                </span>
                <Dropdown
                  value={upgradeVersion}
                  onChange={(version) => {
                    setUpgradeVersion(version);
                    void loadUpgradeBuilds(version);
                  }}
                  search={tr("Search versions")}
                  placeholder={upgradeVersions.length ? tr("Choose a version") : tr("Loading versions…")}
                  disabled={!upgradeVersions.length} why={tr("Loading…")}
                  options={upgradeVersions.map((version) => ({
                    value: version,
                    label: version === selected.version ? tr("{0} (now)", [versionLabel(version)]) : versionLabel(version),
                  }))}
                />
              </div>
              {!isProxy(selected.core) && (upgradeBuildsBusy || upgradeBuilds.length > 0) && (
                <div className="version-field">
                  <span className="field-label">
                    {(upgradeCore || selected.core) === "Fabric" ? tr("Loader version") : tr("Core build")}
                  </span>
                  <Dropdown
                    className="mono"
                    search={tr("Search builds")}
                    disabled={upgradeBuildsBusy} why={tr("Loading…")}
                    value={upgradeBuild}
                    placeholder={upgradeBuildsBusy ? tr("Loading builds…") : tr("Choose a build")}
                    options={upgradeBuilds.map((build) => ({
                      value: build.id,
                      label:
                        build.id === selected.coreBuild && upgradeVersion === selected.version
                          ? tr("{0} (now)", [build.label])
                          : build.label,
                      hint: build.channel || undefined,
                    }))}
                    onChange={setUpgradeBuild}
                  />
                </div>
              )}
            </div>
            <p className="muted">
              {tr("The current core file is kept for rollback. Mods and plugins may not support the new version. Back up & change backs up the entire server folder first.")}
            </p>
            <div className="modal-actions">
              <button
                className="button secondary"
                disabled={upgradeBusy || upgradeUnchanged || !isOff(selected.status) || upgradeBuildsBusy || !serverAdmin}
                data-tip={adminOnly}
                onClick={() => void upgradeInstance(true)}
              >
                {tr("Back up & change")}
              </button>
              <button
                className="button primary"
                disabled={upgradeBusy || upgradeUnchanged || !isOff(selected.status) || upgradeBuildsBusy || !serverAdmin}
                data-tip={adminOnly}
                onClick={() => void upgradeInstance(false)}
              >
                {upgradeBusy ? tr("Changing…") : tr("Change")}
              </button>
            </div>
            {upgradeHistory.length > 0 && (
              <p className="upgrade-rollback">
                <button
                  className="button ghost small"
                  disabled={upgradeBusy || !isOff(selected.status) || !serverAdmin}
                  data-tip={adminOnly ?? `${upgradeHistory[0].toVersion} → ${upgradeHistory[0].fromVersion} · ${date(upgradeHistory[0].createdAt)}`}
                  onClick={() => void rollbackUpgrade()}
                >
                  <Icon name="undo" />
                  {tr("Restore previous core")}
                </button>
              </p>
            )}
          </div>
        </div>
      )}
      {!toolLoading && tool === "players" && (
        <PlayersPage
          key={selected.id}
          server={selected}
          tab={playerTab}
          onTab={setPlayerTab}
          onOpenFile={(path) => void loadTool("files").then((ok) => {
            if (ok !== false) void openFile(path);
          })}
        />
      )}
      {!toolLoading && tool === "addons" && (
        <div className={`tool-content addon-page ${dropping ? "dropping" : ""}`}>
          {dropping && (
            <div className="drop-veil">
              <Icon name="import" />
              <strong>
                {isOff(selected.status)
                  ? tr("Drop here to install")
                  : tr("Drop here to queue for the next restart")}
              </strong>
              <small>
                {tr(".jar files only · existing plugins are replaced with the new version")}</small>
            </div>
          )}
          {addonReport && addonReport.conflicts.length > 0 && (
            <div className="conflict-box">
              <p>
                <Icon name="settings" />
                {tr("Duplicates")}{" "}{addonReport.conflicts.length}{tr("suffix.count")}</p>
              {addonReport.conflicts.map((conflict) => (
                <div key={conflict.message}>
                  <strong>{conflict.message}</strong>
                  <span>{conflict.files.join(", ")}</span>
                </div>
              ))}
            </div>
          )}
          <div className="wb-head addon-bar">
          {tabAddons.length === 0 && !addonKind(selected.core) && (
          <div className="list-toolbar">
            {!addonKind(selected.core) && tabAddons.length === 0 && (
              <p className="muted addon-note">
                {isNative(selected.core)
                  ? usesMarket(selected) && !onWeb
                    ? tr("Add .wasm files, or install from Pumpkin Market.")
                    : tr("Uses its own plugin system. Add files manually.")
                  : tr("This core doesn't support automatic installation. Add the file manually.")}
              </p>
            )}
          </div>
          )}
          {tabAddons.length > 0 && (
          <div className="list-filters list-toolbar">
              <SearchField className="addon-search list-search" value={addonQuery} onChange={setAddonQuery} placeholder={tr("Search")} />
            {addonCounts.update > 0 && (
              <button
                className="button ghost small"
                data-tip={!isOff(selected.status) && !selected.panelHost ? tr("Downloads now and applies when the server restarts.") : undefined}
                onClick={() => openUpdatePlan()}
              >
                <Icon name="import" />
                {isOff(selected.status) || selected.remoteHost ? tr("Update all") : tr("Download and queue")}
              </button>
            )}
          </div>
          )}
            {(() => {
              const canCopy = instances.some((one) => one.id !== selected.id && isNative(one.core) === isNative(selected.core));
              const kind = addonKind(selected.core);
              const canBrowse = isNative(selected.core) ? usesMarket(selected) && !onWeb : !!kind && addonTab === kind;
              const fromFile = () => void pickAddonFiles();
              const label = isNative(selected.core) ? tr("Add plugin") : addonTab === "plugin" ? tr("Add plugin") : tr("Add mod");
              const items: ContextItem[] = [
                ...(canBrowse ? [{ label: isNative(selected.core) ? tr("Pumpkin Market") : tr("Search and install"), icon: "search", onSelect: () => void openBrowse() }] : []),
                { label: tr("From a file on this PC"), icon: "import", onSelect: fromFile },
                ...(canCopy ? [{ label: tr("Copy from another server"), icon: "copy", onSelect: () => setCompareOpen("addons") }] : []),
              ];
              return (
                <>
                  {!isNative(selected.core) && kind !== "plugin" && (
                    <button
                      className="button ghost small"
                      disabled={!kind}
                      data-tip={kind ? tr("Unpack a Modrinth modpack (.mrpack) or bundle the installed mods.") : tr("This core doesn't use mods.")}
                      onClick={() => {
                        setMrpackEntries([]);
                        setModal("mrpack");
                      }}
                    >
                      <Icon name="archive" />
                      {tr("Modpack")}
                    </button>
                  )}
                  {!onWeb && !selected.remoteHost && !selected.panelHost && ["Fabric", "NeoForge", "Forge"].includes(selected.core) && (
                    <button
                      className="button ghost small"
                      data-tip={tr("Compare the mods with an instance in the Modrinth App and make them the same.")}
                      onClick={() => setMatching(true)}
                    >
                      <Icon name="package" />
                      {tr("Match with an instance")}
                    </button>
                  )}
                  <span className="wb-split">
                    <button className="button secondary wb-pill" onClick={() => (canBrowse ? void openBrowse() : fromFile())}>
                      <Icon name="plus" />
                      {label}
                    </button>
                    <button
                      className="button secondary wb-pill wb-split-more"
                      aria-label={tr("More ways to add")}
                      data-tip={tr("More ways to add")}
                      onClick={(event) => openRunMenu(event, items)}
                    >
                      <Icon name="chevron" />
                    </button>
                  </span>
                </>
              );
            })()}
            {tabAddons.length > 0 && (
              <button
                className="icon-button"
                disabled={checkingUpdates}
                aria-label={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                data-tip={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                onClick={() => void loadTool("addons")}
              >
                <Icon name="refresh" />
              </button>
            )}
          </div>

          {tabAddons.length > 0 && (
            <div className="addon-filter-row">
            <div className="filter-chips" role="group" aria-label={tr("Filter")}>
              {[
                { id: "all", label: tr("All"), count: tabAddons.length },
                ...Object.entries(addonCounts.kinds).map(([kind, count]) => ({
                  id: kind,
                  label: kind === "plugin" ? tr("Plugins") : tr("Mods"),
                  count,
                })),
                ...Object.entries(addonGroupCounts)
                  .sort(([a], [b]) => a.localeCompare(b, "en"))
                  .map(([group, count]) => ({ id: `group:${group}`, label: group, count })),
                { id: "update", label: tr("Update"), count: addonCounts.update },
                { id: "off", label: tr("Off"), count: addonCounts.off },
                {
                  id: "client",
                  label: tr("Client only"),
                  count: addonCounts.client,
                },
              ]
                .filter(
                  (chip) =>
                    chip.id === "all" ||
                    (chip.count > 0 &&
                      !(
                        Object.keys(addonCounts.kinds).length < 2 &&
                        chip.id in addonCounts.kinds
                      )),
                )
                .map((chip) => ({ value: chip.id, label: chip.label })).map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  aria-pressed={addonFilter === chip.value}
                  onClick={() => setAddonFilter(addonFilter === chip.value ? "all" : chip.value)}
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <div className="addon-arrange">
              <Dropdown
                className="addon-sort"
                label={tr("Sort by")}
                value={addonSort}
                onChange={setAddonSort}
                order={{ desc: addonDesc, onChange: setAddonDesc }}
                options={[
                  { value: "name", label: tr("Name") },
                  { value: "kind", label: tr("Type") },
                ]}
              />
              <Dropdown
                className="addon-sort"
                label={tr("Group by")}
                value={addonView}
                onChange={(next) => {
                  setAddonView(next);
                  localStorage.setItem("monolab-addon-view", next);
                }}
                options={[
                  { value: "none", label: tr("No groups") },
                  { value: "group", label: tr("Custom groups") },
                  { value: "state", label: tr("Enabled / disabled") },
                ]}
              />
              <SegmentedControl
                className="addon-look"
                value={addonLook}
                options={[
                  { value: "grid", label: <span aria-label={tr("Cards")} data-tip={tr("Cards")}><Icon name="grid" /></span> },
                  { value: "rows", label: <span aria-label={tr("List")} data-tip={tr("List")}><Icon name="list" /></span> },
                ]}
                onChange={(next) => {
                  setAddonLook(next);
                  localStorage.setItem("monolab-addon-look", next);
                }}
              />
            </div>
            </div>
          )}

          {marketUpdates.length > 0 && usesMarket(selected) && !onWeb && (
            <div className="addon-waiting">
              <div className="addon-waiting-head">
                <Icon name="import" />
                <strong>{tr("Pumpkin Market updates")}</strong>
                <span className="muted">{tr("{0, plural, one {# plugin has} other {# plugins have}} a newer version.", [marketUpdates.length])}</span>
                <span className="live-spacer" />
                {marketUpdates.length > 1 && (
                  <button className="button ghost small" disabled={marketUpdating} data-tip={(marketUpdating) ? tr("Wait until it finishes.") : undefined} onClick={() => void updateMarketPlugins(marketUpdates)}>
                    {tr("Update all")}
                  </button>
                )}
              </div>
              <List variant="plain" density="compact">
              {marketUpdates.map((one) => (
                <ListRow
                  key={one.fileName}
                  title={one.title || one.fileName}
                  subtitle={`${one.version || tr("Current version")} → ${one.latest}`}
                  actions={
                  <button
                    className="button ghost small"
                    disabled={marketUpdating || installing.has(one.projectId)} data-tip={(marketUpdating || installing.has(one.projectId)) ? tr("Wait until it finishes.") : undefined}
                    onClick={() => void updateMarketPlugins([one])}
                  >
                    {installing.has(one.projectId) ? tr("Installing…") : tr("Update")}
                  </button>
                  }
                />
              ))}
              </List>
            </div>
          )}

          {waiting.length > 0 && (
            <div className="addon-waiting">
              <div className="addon-waiting-head">
                <Icon name="refresh" />
                <strong>{tr("Applied on restart")}</strong>
                <span className="muted">
                  {waiting.length}{tr(" downloaded and waiting")}</span>
                {selected.status === "running" && (
                  <button className="button small" onClick={() => void app.restartInstance(selected)}>
                    <Icon name="restart" />
                    {tr("Restart now")}
                  </button>
                )}
              </div>
              <List variant="plain" density="compact">
              {waiting.map((one) => (
                <ListRow
                  key={one.id}
                  title={one.displayName}
                  subtitle={
                    <>
                      {one.replaces
                        ? `${one.fromVersion || tr("Current version")} → ${one.toVersion || tr("New version")}`
                        : tr("New")}
                      {" · "}
                      {one.source}
                    </>
                  }
                  actions={
                  <button
                    className="button ghost small"
                    onClick={() => void cancelWaiting(one)}
                  >
                    {tr("Remove")}</button>
                  }
                />
              ))}
              </List>
            </div>
          )}

          {pickedAddons.length > 0 && (
            <div className="file-float" role="toolbar" aria-label={tr("Selected items")}>
              <strong>{tr("{0} selected", [pickedAddons.length])}</strong>
              <button className="button small" onClick={() => setPickedAddons([])}>
                {tr("Clear")}
              </button>
              <span className="file-float-gap" />
              {pickedAddons.some((name) => addonUpdateBy.has(name)) && (
                <button className="button small" onClick={() => openUpdatePlan(pickedAddons)}>
                  <Icon name="import" />
                  {tr("Update")}
                </button>
              )}
              <button className="button small" onClick={() => void bulkToggleAddons(true)}>
                <Icon name="power" />
                {tr("Enable")}
              </button>
              <button className="button small" onClick={() => void bulkToggleAddons(false)}>
                <Icon name="power-off" />
                {tr("Disable")}
              </button>
              <button className="button small" aria-expanded={groupDraft !== null} onClick={() => setGroupDraft(groupDraft === null ? "" : null)}>
                <Icon name="layers" />
                {tr("Group")}
              </button>
              <button className="button danger small" onClick={() => void bulkDeleteAddons()}>
                <Icon name="trash" />
                {tr("Move to trash")}
              </button>
              {groupDraft !== null && (
                <form
                  className="addon-group-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    groupPicked(groupDraft);
                  }}
                >
                  <input
                    autoFocus
                    value={groupDraft}
                    maxLength={32}
                    list="addon-group-names"
                    placeholder={tr("Group name, empty = no group")}
                    aria-label={tr("Group name")}
                    onChange={(event) => setGroupDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setGroupDraft(null);
                    }}
                  />
                  <datalist id="addon-group-names">
                    {Object.keys(addonGroupCounts).map((group) => (
                      <option key={group} value={group} />
                    ))}
                  </datalist>
                  <button type="submit" className="button small">
                    {groupDraft.trim() ? tr("Put in group") : tr("Remove from group")}
                  </button>
                </form>
              )}
            </div>
          )}

          <div className="addon-drop">
          {tabAddons.length && addonLook === "grid" ? (
            <AddonGrid
              label={addonTab === "plugin" ? tr("Plugins") : tr("Mods")}
              picking={pickedAddons.length > 0}
              tiles={boxes.map((box) => ({
                name: box,
                list: (boxed ? shownAddons.filter((one) => boxOf(one) === box) : shownAddons).map((one) => {
                  const card = addonCards[one.fileName];
                  const clientOnly = isClientOnly(one, card);
                  const warn = clientOnly || !!card?.warn;
                  const fit = card?.compatibility ?? one.compatibility;
                  const update = addonUpdateBy.get(one.fileName);
                  return {
                    fileName: one.fileName,
                    title: card?.title || one.name,
                    detail: [one.version, card?.projectId ? "Modrinth" : marketFileOf(one) ? "Pumpkin Market" : tr("Local file")].filter(Boolean).join(" · "),
                    note: warn && fit ? trBack(fit) : card?.summary || one.fileName.replace(/\.disabled$/, ""),
                    warn: warn && !!fit,
                    icon: one.icon || card?.iconUrl || null,
                    enabled: one.enabled,
                    picked: pickedAddons.includes(one.fileName),
                    update: update ? `${tr("New version")} ${update.newVersion}` : "",
                  };
                }),
              }))}
              onFlip={(fileName) => {
                const one = shownAddons.find((it) => it.fileName === fileName);
                if (one) void toggleAddon(one, addonCards[fileName]?.title || one.name);
              }}
              onPick={pickAddon}
              onMenu={(fileName, x, y) => setAddonMenu({ fileName, x, y })}
            />
          ) : tabAddons.length ? (
            <List
              className="addon-list"
              columns="minmax(150px, 320px)"
              actionsWidth="190px"
              label={addonTab === "plugin" ? tr("Plugins") : tr("Mods")}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const target = event.target as HTMLElement;
                if (target.closest("button:not(.list-main), a, .switch, .addon-ver, .addon-head")) return;
                const index = Number(target.closest<HTMLElement>("[data-addon-index]")?.dataset.addonIndex);
                const names = laidAddons.map((one) => one.fileName);
                if (!Number.isFinite(index) || !names[index]) return;
                holdAddonDrag({ index, base: pickedAddons, on: !pickedAddons.includes(names[index]) });
                markAddonDragged(false);
                let scroller: HTMLElement | null = event.currentTarget.parentElement;
                while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
                  scroller = scroller.parentElement;
                }
                const onMove = (move: PointerEvent) => {
                  const start = addonDrag.current;
                  if (!start) return;
                  const here = Number(
                    document
                      .elementFromPoint(move.clientX, move.clientY)
                      ?.closest<HTMLElement>("[data-addon-index]")?.dataset.addonIndex,
                  );
                  if (!Number.isFinite(here) || (here === start.index && !addonDragged.current)) return;
                  markAddonDragged(true);
                  window.getSelection()?.removeAllRanges();
                  const [from, to] = here < start.index ? [here, start.index] : [start.index, here];
                  const span = names.slice(from, to + 1);
                  setPickedAddons(
                    start.on
                      ? [...new Set([...start.base, ...span])]
                      : start.base.filter((name) => !span.includes(name)),
                  );
                  if (scroller) {
                    const edge = scroller.getBoundingClientRect();
                    if (move.clientY > edge.bottom - 28) scroller.scrollTop += 14;
                    else if (move.clientY < edge.top + 28) scroller.scrollTop -= 14;
                  }
                };
                const onUp = () => {
                  window.removeEventListener("pointermove", onMove);
                  holdAddonDrag(null);
                  if (addonDragged.current) window.setTimeout(() => markAddonDragged(false), 0);
                };
                window.addEventListener("pointermove", onMove);
                window.addEventListener("pointerup", onUp, { once: true });
                window.addEventListener("pointercancel", onUp, { once: true });
              }}
              onClickCapture={(event) => {
                if (!addonDragged.current) return;
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <ListHeader
                className="addon-head"
                leading={
                <>
                <label className="addon-pick" data-tip={tr("Select all visible")}>
                  <input
                    type="checkbox"
                    checked={
                      shownAddons.length > 0 &&
                      shownAddons.every((one) =>
                        pickedAddons.includes(one.fileName),
                      )
                    }
                    onChange={(event) =>
                      setPickedAddons(
                        event.target.checked
                          ? shownAddons.map((one) => one.fileName)
                          : [],
                      )
                    }
                  />
                  <span>
                    <Icon name="check" />
                  </span>
                </label>
                <span className="addon-icon-space" />
                </>
                }
                title={tr("Project")}
                meta={tr("Version")}
                actions={<span className="addon-head-tasks">{tr("Actions")}</span>}
              />
              {boxes.map((box) => (
                <Fragment key={box}>
                  {boxed && (
                    <li className="addon-cut">
                      <button type="button" aria-expanded={!folded.includes(box)} onClick={() => setFolded((now) => (now.includes(box) ? now.filter((one) => one !== box) : [...now, box]))}>
                        <Icon name="chevron" />
                        {box}
                      </button>
                    </li>
                  )}
              {laidAddons.map((one, index) => {
                if (boxed && boxOf(one) !== box) return null;
                const card = addonCards[one.fileName];
                const fit = card?.compatibility ?? one.compatibility;
                const clientOnly = isClientOnly(one, card);
                const mismatch = !clientOnly && !!card?.warn;
                const update = addonUpdateBy.get(one.fileName);
                const picked = pickedAddons.includes(one.fileName);
                return (
                  <ListRow
                    className={`addon-row ${one.enabled ? "" : "off"} ${clientOnly ? "client-only" : ""}`}
                    selected={picked}
                    key={`${one.kind}-${one.fileName}`}
                    data-addon-index={index}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setAddonMenu({ fileName: one.fileName, x: event.clientX, y: event.clientY });
                    }}
                    onClick={card?.projectId || marketFileOf(one) ? () => openInstalledProject(one) : undefined}
                    leading={
                    <>
                    <label className="addon-pick">
                      <input
                        type="checkbox"
                        checked={picked}
                        onChange={() =>
                          setPickedAddons((current) =>
                            current.includes(one.fileName)
                              ? current.filter((name) => name !== one.fileName)
                              : [...current, one.fileName],
                          )
                        }
                      />
                      <span>
                        <Icon name="check" />
                      </span>
                    </label>
                    {one.icon || card?.iconUrl ? (
                      <img
                        className="addon-icon"
                        src={one.icon || card!.iconUrl!}
                        alt=""
                      />
                    ) : (
                      <span className="addon-icon empty">
                        <Icon name="puzzle" />
                      </span>
                    )}
                    </>
                    }
                    title={
                      <>
                        {card?.title || one.name}
                        {addonView !== "group" && groupOf(one) && <span className="chip subtle addon-group-chip">{groupOf(one)}</span>}
                      </>
                    }
                    subtitle={
                      <>
                        {Object.keys(addonCounts.kinds).length > 1 && <span>{one.kind === "plugin" ? tr("Plugins") : tr("Mods")} · </span>}
                        {fit && <span className={clientOnly || mismatch ? "warn" : ""}>{trBack(fit)}</span>}
                      </>
                    }
                    meta={
                    <div
                      className={`addon-ver ${card?.projectId ? "opens" : ""}`}
                      data-tip={card?.projectId ? tr("Change version") : one.fileName.replace(/\.disabled$/, "")}
                      onClick={() => { if (card?.projectId) void openVersionPick(one); }}
                    >
                      <strong>
                        {one.version || "—"}
                        {update && (
                          <button
                            className="addon-new"
                            data-tip={tr("Update")}
                            onClick={(event) => {
                              event.stopPropagation();
                              openUpdatePlan([one.fileName]);
                            }}
                          >
                            {tr("New version")}{" "}{update.newVersion}
                          </button>
                        )}
                      </strong>
                      <small>{one.fileName.replace(/\.disabled$/, "")}</small>
                    </div>
                    }
                    actions={
                    <>
                      {card?.projectId && (
                        <button type="button" className="icon-button" aria-label={tr("Change version")} data-tip={tr("Change version")} onClick={() => void openVersionPick(one)}>
                          <Icon name="swap" />
                        </button>
                      )}
                      <label
                        className="switch"
                        data-tip={one.enabled ? tr("Disable") : tr("Enable")}
                      >
                        <input
                          type="checkbox"
                          checked={one.enabled}
                          onChange={() =>
                            void toggleAddon(one, card?.title || one.name)
                          }
                        />
                        <span />
                      </label>
                      <TrashButton onTrash={(sure) => void deleteAddon(one, sure)} />
                      <button type="button" className="icon-button" aria-label={tr("More")} data-tip={tr("More")} onClick={(event) => openRunMenu(event, addonItems(one))}>
                        <Icon name="more" />
                      </button>
                    </>
                    }
                  />
                );
              })}
                </Fragment>
              ))}
              {!shownAddons.length && (
                <li className="list-row addon-none">
                <p className="muted tool-empty">
                  {tr("Nothing matches your filters.")}</p>
                </li>
              )}
            </List>
          ) : (
            <EmptyState
              icon="archive"
              title={
                addonTab === "plugin"
                  ? tr("No plugins installed")
                  : tr("No mods installed")
              }
              hint={
                onWeb
                  ? tr("Install from Browse, or upload a file using Add file.")
                  : tr("Install from Browse, or drag and drop a file onto this window.")
              }
            />
          )}
          </div>
          {addonReport?.offline && (
            <p className="muted addon-note">
              {tr("Can't connect to the internet. Only information from the jar files is shown. You can check for updates once you're online.")}</p>
          )}
        </div>
      )}
    </>
  );
}
