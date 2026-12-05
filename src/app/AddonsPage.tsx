
import { Suspense, type CSSProperties, type ReactNode } from "react";
import { commands } from "../lib/ipc";
import { liveSupported } from "../lib/liveSessions";
import { onWeb, onMonolink, monolinkTeam } from "../lib/bridge";
import { type ContextItem } from "../components/ui/ContextMenu";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Icon } from "../components/ui/Icon";
import { Dropdown } from "../components/ui/Dropdown";
import type { PanelView } from "../components/remote/PanelServerTools";
import { addonKind, versionLabel } from "../lib/kinds";
import { editorsOf, personLabel, EditingChip } from "../components/servers/EditingChip";
import { TeamStorage } from "../components/team/TeamStorage";
import { ProposalsPanel } from "../components/servers/ProposalsPanel";
import { VersionDialog } from "../components/dialogs/VersionDialog";
import { BringDialog } from "../components/dialogs/BringDialog";
import { DiskDialog } from "../components/dialogs/DiskDialog";
import { UpdateDialog } from "../components/dialogs/UpdateDialog";
import { tr, trBack } from "../lib/i18n";
import { EmptyState, List, ListRow, FilterTabs, DropdownMenu, SearchField, Banner, ListHeader } from "../components/primitives";
import { consoleTokens } from "../lib/consoleTokens";
import { ConsoleLevels, ConsoleOutput } from "../components/console/ConsoleOutput";
import { SavedSearches } from "../components/console/SavedSearches";
import { ServerStats } from "../components/console/ServerStats";
import { widthVar, Splitter } from "../components/ui/Splitter";
import { MemoPage } from "../components/servers/MemoPage";
import { GitPage } from "../components/servers/GitPage";
import { RewindPage } from "../components/servers/RewindPage";
import { DatabasesPage } from "../components/databases/DatabasesPage";
import { StudioPage } from "../components/studio/StudioPage";
import { LogsPage, type LogView } from "../components/servers/LogsPage";
import { BackupsPage } from "../components/servers/BackupsPage";
import { OverviewPage } from "../components/servers/OverviewPage";
import { PlayersPage } from "../components/servers/PlayersPage";
import { WorldsPage } from "../components/servers/WorldsPage";
import { NetworkPage } from "../components/servers/NetworkPage";
import { MonitorPage } from "../components/servers/MonitorPage";
import { PropertiesPage } from "../components/servers/PropertiesPage";
import { ConfigPage } from "../components/servers/ConfigPage";
import { ShellTab } from "../components/servers/ShellTab";
import { fileIcon } from "../components/files/FileRows";
import { TextureView } from "../components/files/TextureView";
import { NbtEditor } from "../components/files/NbtEditor";
import { languageName } from "../lib/fileLang";
import { isProxy, isImage, isViewable, date, fileSize } from "../lib/format";
import { BrowseEntry, CodeEditor, ModelView, OWN_TITLE, PANEL_VIEWS, PanelServerTools, SWITCH_CORES, instanceNav, isClientOnly, isNative, panelNav, usesMarket } from "./shared";
import type { AppController } from "./useAppController";

export function AddonsPage({ app }: { app: AppController }) {
  const { activeFile, addDroppedWebFiles, addFilesHere, addFolderHere, addon, addonCards, addonCounts, addonDrag, addonDragged, addonFilter, addonGroupCounts, addonQuery, addonReport, addonSettingsOpen, addonSort, addonStrip, addonTab, addonUpdateBy, adminOnly, askText, backupOpen, browsePath, browseTo, buildNews, bulkDeleteAddons, bulkToggleAddons, call, cancelWaiting, checkingUpdates, closeFile, closeSide, closeTab, command, commandColored, commandGhost, commandGhostRef, commandInputRef, compareOpen, configTab, confirmAction, consoleFilter, consoleHistory, consoleLevel, dbHostsSeen, deleteAddon, dialogBusy, dirtyTabs, diskOpen, dropping, editorCursor, editorNow, explorerPane, fileContent, fileDropRef, fileImage, fileQuery, fileSaved, fileView, glyphLooks, goFolder, groupDraft, groupOf, groupPicked, heldHints, hintAt, historyFile, historyIndex, historyView, installAddon, installing, instances, lagCardView, launchGen, loadTool, loadUpgradeBuilds, logView, marketFileOf, marketUpdates, marketUpdating, modelShown, moreTreeRows, nbtDirty, nbtTabs, newFileHere, newFolderHere, openBrowse, openCrash, openFile, openFiles, openInstalledProject, openRunMenu, openTabs, openTrash, openUpdatePlan, openVersionDialog, openVersionPick, panelHosts, parentOf, pickAddonFiles, pickedAddons, pickedFiles, playerTab, playit, playitCard, propsReload, propsTab, putCommand, refresh, refreshAddons, rememberOpened, retrySsh, rollbackUpgrade, runUpdatePlan, saveAllTabs, saveFile, selected, sendConsoleCommand, serverAdmin, serverIcons, setAddonCards, setAddonFilter, setAddonQuery, setAddonSettingsOpen, setAddonSort, setAddons, setBackupOpen, setCommand, setCompareOpen, setConsoleFilter, setConsoleLevel, setDbHostsOpen, setDiskOpen, setDropping, setEditorCursor, setError, setFileContent, setFileQuery, setFileSaved, setGroupDraft, setHeldHints, setHintAt, setHistoryFile, setHistoryIndex, setHistoryView, setLaunchGen, setLogView, setModal, setModelShown, setMrpackEntries, setNbtTick, setNotice, setOpenCrash, setPickedAddons, setPickedFiles, setPlayerTab, setPropsReload, setPropsTab, setServerIcons, setUpdatePlan, setUpgradeBuild, setUpgradeSnapshots, setUpgradeVersion, setUpgradeVersions, setVersionOpen, setVersionPick, settingsAreas, shownAddons, shownHints, sideClosed, sshHostViews, swapVersion, switchTab, switchUpgradeCore, syncCommandGhost, tabAddons, tabBuffers, takeCommandGhost, teamRole, toggleTreeFolder, tool, toolLoading, trashPicked, treeKids, treeOpen, treeTotal, unreachableState, updateBusy, updateMarketPlugins, updatePlan, upgradeBuild, upgradeBuilds, upgradeBuildsBusy, upgradeBusy, upgradeCore, upgradeHistory, upgradeInstance, upgradeSnapshots, upgradeUnchanged, upgradeVersion, upgradeVersions, versionOpen, versionPick, waiting, wide, zipEntries } = app;
  return selected && (
    <>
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
          gameVersion={selected.version}
          busy={dialogBusy}
          onCancel={() => !dialogBusy && setVersionPick(null)}
          onSwap={(version) => void swapVersion(version)}
        />
      )}
      {!toolLoading && !OWN_TITLE.has(tool) && (
        <div className="wb-head tool-title">
          <h1>{(selected.panelHost ? panelNav : instanceNav).find((one) => one.id === tool)?.label ?? ""}</h1>
        </div>
      )}
      {!toolLoading && tool === "console" && (
        <div className="tool-content overview-console">
          <div className="console-split">
          <div className="console-main">
          <div className="wb-head live-head">
            <h1>{tr("Console")}</h1>
            <ConsoleLevels serverId={selected.id} value={consoleLevel} onChange={setConsoleLevel} />
            <span className="live-spacer" />
            {!onWeb && !selected.panelHost && (
              <button type="button" className="button ghost small" data-tip={tr("A command line in the server folder")} onClick={() => void loadTool("shell")}>
                <Icon name="terminal" />
                {tr("Open terminal")}
              </button>
            )}
            <label className="search console-search wb-search-field">
              <Icon name="search" />
              <input
                value={consoleFilter}
                onChange={(event) => setConsoleFilter(event.target.value)}
                placeholder={tr("Search logs")}
              />
              <SavedSearches query={consoleFilter} onPick={setConsoleFilter} />
            </label>
            {sideClosed && (
              <button type="button" className="wb-icon" aria-label={tr("Show status panel")} data-tip={tr("Show status panel")} onClick={() => closeSide(false)}>
                <Icon name="panel-right" />
              </button>
            )}
          </div>
          <div className="wb-console-box">
          <ConsoleOutput serverId={selected.id} filter={consoleFilter} level={consoleLevel} />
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
          {!wide && <ServerStats server={{ id: selected.id, name: selected.name, panelHost: selected.panelHost, maxMemoryMib: selected.maxMemoryMib, port: selected.port, status: selected.status, uptimeSeconds: selected.uptimeSeconds }} onOpenPlayer={() => void loadTool("players")} onOpenTool={(next) => void (next === "disk" ? loadTool("monitor").then(() => setDiskOpen(true)) : loadTool(next))} />}
          </div>
        </div>
      )}
      {!toolLoading && tool === "overview" && (
        <OverviewPage
          key={`${selected.id}:${launchGen}`}
          server={selected}
          panelName={selected.panelHost ? panelHosts[selected.panelHost] : undefined}
          onVersion={() => void openVersionDialog()}
        />
      )}
      {!toolLoading && tool === "properties" && (
        <PropertiesPage
          key={selected.id}
          server={selected}
          tab={propsTab}
          onTab={setPropsTab}
          icon={serverIcons[selected.id]}
          onIcon={(icon) => setServerIcons((current) => ({ ...current, [selected.id]: icon }))}
          onImport={() => setCompareOpen("props")}
          areas={settingsAreas}
          onRetry={(host) => void retrySsh(host)}
          reload={propsReload}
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
              style={{ "--depth": depth } as CSSProperties}
            >
              <button
                type="button"
                className="ft-main"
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
          if (!kids.length && depth) return [<div key={`${path}:empty`} className="ft-note" style={{ "--depth": depth } as CSSProperties}>{tr("Empty")}</div>];
          const out: ReactNode[] = [];
          for (const entry of treeSort(kids)) {
            out.push(treeRow(entry, depth));
            if (entry.isDir && treeOpen.has(entry.path)) out.push(...treeRows(entry.path, depth + 1));
          }
          const total = treeTotal[path] ?? kids.length;
          if (kids.length < total) {
            out.push(
              <button key={`${path}:more`} type="button" className="ft-more" style={{ "--depth": depth } as CSSProperties} onClick={() => void moreTreeRows(path)}>
                {tr("Show more · {0} left", [total - kids.length])}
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
                <span>{tr("Explorer")}</span>
                <DropdownMenu
                  trigger={
                    <button className="button secondary small ft-new" disabled={locked} data-tip={locked ? tr("Files can't be changed while the server is busy.") : undefined}>
                      <Icon name="plus" />
                      {tr("Create new")}
                      <Icon name="chevron" />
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
              <SearchField className="ft-search" value={fileQuery} onChange={setFileQuery} placeholder={tr("Find a file")} />
              <button
                type="button"
                className={`ide-explorer-path ft-root${browsePath ? "" : " here"}`}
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
                    <div className="file-view-archive">
                      <List variant="plain" density="compact">
                        {fileView.entries.map((entry) => (
                          <ListRow
                            key={entry.path}
                            onClick={() => void openFile(`${activeFile}!/${entry.path}`)}
                            leading={<Icon name={isImage(entry.path) ? "image" : /\.(jar|zip)$/i.test(entry.path) ? "archive" : "file"} />}
                            title={entry.path}
                            meta={fileSize(entry.size)}
                          />
                        ))}
                      </List>
                    </div>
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
      {!toolLoading && tool === "config" && <ConfigPage key={selected.id} server={selected} tab={configTab} areas={settingsAreas} />}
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
        <BackupsPage key={selected.id} server={selected} open={backupOpen} onOpen={setBackupOpen} adminOnly={adminOnly} onSchedule={onWeb ? undefined : () => setModal("tasks")} onHistory={() => void loadTool("rewind")} heading />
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
            top={addonStrip(tr("Not installed."))}
            key={selected.id}
            serverId={selected.id}
            running={selected.status === "running"}
            onError={setError}
            onNotice={setNotice}
            confirm={confirmAction}
            askText={askText}
            openAddons={() => void loadTool("monitor").then(() => setAddonSettingsOpen(true))}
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
        const canAuto = !selected.remoteHost;
        const canGit = !onWeb;
        const view = !canAuto ? "git" : !canGit ? "auto" : historyView;
        return (
          <div className="tool-content git-tool history-tool">
            <div className="wb-head">
              <h1>{tr("Change history")}</h1>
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
                <RewindPage key={`${selected.id}:${historyFile}`} serverId={selected.id} file={historyFile || undefined} onError={setError} onNotice={setNotice} confirm={confirmAction} />
              </>
            )}
          </div>
        );
      })()}
      {!toolLoading && tool === "databases" && !selected.panelHost && (
        <div className="tool-content">
          <div className="wb-head">
            <h1>{tr("Databases")}</h1>
          </div>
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
          top={addonStrip(tr("Not installed. Install it to see TPS, players and map positions."))}
          lagCard={lagCardView()}
          onDisk={() => setDiskOpen(true)}
          settingsOpen={addonSettingsOpen}
          onSettings={setAddonSettingsOpen}
          onUpdateAddon={async () => void (await installAddon())}
        />
      )}
      {!toolLoading && tool === "reach" && (
        <NetworkPage key={selected.id} server={selected} playit={playit} playitCard={playitCard(selected)} sshHosts={sshHostViews} />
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
            {selected.status !== "stopped" && (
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
                          void commands.listCoreVersions(upgradeCore || selected.core, on).then(setUpgradeVersions).catch(() => {});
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
                disabled={upgradeBusy || upgradeUnchanged || selected.status !== "stopped" || upgradeBuildsBusy || !serverAdmin}
                data-tip={adminOnly}
                onClick={() => void upgradeInstance(true)}
              >
                {tr("Back up & change")}
              </button>
              <button
                className="button primary"
                disabled={upgradeBusy || upgradeUnchanged || selected.status !== "stopped" || upgradeBuildsBusy || !serverAdmin}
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
                  disabled={upgradeBusy || selected.status !== "stopped" || !serverAdmin}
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
                {selected.status === "stopped"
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
            <h1>{addonKind(selected.core) === "mod" ? tr("Mods") : tr("Plugins")}</h1>
          </div>
          <div className="list-toolbar">
            {tabAddons.length > 0 && (
              <SearchField className="addon-search list-search" value={addonQuery} onChange={setAddonQuery} placeholder={tr("Search {0, plural, one {# item} other {# items}}…", [tabAddons.length])} />
            )}
            {!addonKind(selected.core) && tabAddons.length === 0 && (
              <p className="muted addon-note">
                {isNative(selected.core)
                  ? usesMarket(selected) && !onWeb
                    ? tr("Add .wasm files, or install from Pumpkin Market.")
                    : tr("Uses its own plugin system. Add files manually.")
                  : tr("This core doesn't support automatic installation. Add the file manually.")}
              </p>
            )}
            {tabAddons.length === 0 && <span className="live-spacer" />}
            {(() => {
              const canCopy = instances.some((one) => one.id !== selected.id && isNative(one.core) === isNative(selected.core));
              const running = selected.status !== "stopped";
              const kind = addonKind(selected.core);
              const canBrowse = isNative(selected.core) ? usesMarket(selected) && !onWeb : !!kind && addonTab === kind;
              const fromFile = () => (running ? setError(tr("Stop the server first, then add the file.")) : void pickAddonFiles());
              const label = isNative(selected.core) ? tr("Add plugin") : addonTab === "plugin" ? tr("Add plugin") : tr("Add mod");
              const items: ContextItem[] = [
                ...(canBrowse ? [{ label: isNative(selected.core) ? tr("Pumpkin Market") : tr("Search and install"), icon: "search", onSelect: () => void openBrowse() }] : []),
                { label: tr("From a file on this PC"), icon: "import", hint: running ? tr("Stop the server first") : undefined, onSelect: fromFile },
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
                  <span className="wb-split">
                    <button className="button primary wb-pill" onClick={() => (canBrowse ? void openBrowse() : fromFile())}>
                      <Icon name="plus" />
                      {label}
                    </button>
                    <button
                      className="button primary wb-pill wb-split-more"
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
          </div>
          {tabAddons.length > 0 && (
          <div className="list-filters">
            {tabAddons.length > 0 && (
              <Dropdown
                className="addon-sort"
                label={tr("Sort by")}
                value={addonSort}
                onChange={setAddonSort}
                options={[
                  { value: "name", label: "A → Z" },
                  { value: "name-desc", label: "Z → A" },
                  { value: "kind", label: tr("By type") },
                ]}
              />
            )}
            <FilterTabs
              value={addonFilter}
              onChange={setAddonFilter}
              label={tr("Filter")}
              options={[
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
                .map((chip) => ({ value: chip.id, label: chip.label, count: chip.count }))}
            />
            <span className="live-spacer" />
            {addonCounts.update > 0 && (
              <button
                className="button ghost small"
                data-tip={selected.status !== "stopped" && !selected.panelHost ? tr("Downloads now and applies when the server restarts.") : undefined}
                onClick={openUpdatePlan}
              >
                <Icon name="import" />
                {selected.status === "stopped" || selected.remoteHost ? tr("Update all") : tr("Download and queue")}{" "}
                {addonCounts.update}
              </button>
            )}
            {tabAddons.length > 0 && (
              <button
                className="button ghost small"
                disabled={checkingUpdates}
                aria-label={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                data-tip={checkingUpdates ? tr("Checking…") : tr("Refresh")}
                onClick={() => void loadTool("addons")}
              >
                <Icon name="refresh" />
                {checkingUpdates ? tr("Checking…") : tr("Refresh")}
              </button>
            )}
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
              <button className="icon-button" aria-label={tr("Enable")} data-tip={tr("Enable")} onClick={() => void bulkToggleAddons(true)}>
                <Icon name="power" />
              </button>
              <button className="icon-button" aria-label={tr("Disable")} data-tip={tr("Disable")} onClick={() => void bulkToggleAddons(false)}>
                <Icon name="power-off" />
              </button>
              <button className="icon-button" aria-label={tr("Put in a group")} data-tip={tr("Put in a group")} onClick={() => setGroupDraft(groupDraft === null ? "" : null)}>
                <Icon name="layers" />
              </button>
              <button className="icon-button danger" aria-label={tr("Move to trash")} data-tip={tr("Move to trash")} onClick={() => void bulkDeleteAddons()}>
                <Icon name="trash" />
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
              <span className="file-float-gap" />
              <button className="icon-button" aria-label={tr("Deselect")} data-tip={tr("Deselect")} onClick={() => setPickedAddons([])}>
                <Icon name="close" />
              </button>
            </div>
          )}

          <div className="addon-drop">
          {tabAddons.length ? (
            <List
              className="addon-list"
              columns="minmax(150px, 240px)"
              actionsWidth="184px"
              label={addonTab === "plugin" ? tr("Plugins") : tr("Mods")}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const target = event.target as HTMLElement;
                if (target.closest("button:not(.list-main), a, .switch, .addon-ver, .addon-head")) return;
                const index = Number(target.closest<HTMLElement>("[data-addon-index]")?.dataset.addonIndex);
                const names = shownAddons.map((one) => one.fileName);
                if (!Number.isFinite(index) || !names[index]) return;
                addonDrag.current = { index, base: pickedAddons, on: !pickedAddons.includes(names[index]) };
                addonDragged.current = false;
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
                  addonDragged.current = true;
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
                  addonDrag.current = null;
                  if (addonDragged.current) window.setTimeout(() => { addonDragged.current = false; }, 0);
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
              {shownAddons.map((one, index) => {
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
                        {groupOf(one) && <span className="chip subtle addon-group-chip">{groupOf(one)}</span>}
                      </>
                    }
                    subtitle={
                      <>
                        {Object.keys(addonCounts.kinds).length > 1 && <span>{one.kind === "plugin" ? tr("Plugins") : tr("Mods")} · </span>}
                        {fit ? (
                          <span className={clientOnly || mismatch ? "warn" : ""}>{trBack(fit)}</span>
                        ) : (
                          <span className="addon-file">{one.fileName.replace(/\.disabled$/, "")}</span>
                        )}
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
                            data-tip={tr("Change version")}
                            onClick={(event) => {
                              event.stopPropagation();
                              void openVersionPick(one);
                            }}
                          >
                            {tr("New version")}{" "}{update.newVersion}
                          </button>
                        )}
                      </strong>
                    </div>
                    }
                    actions={
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={tr("Change version")}
                        data-tip={tr("Change version")}
                        onClick={() => void openVersionPick(one)}
                      >
                        <Icon name="tag" />
                      </button>
                      {!onWeb && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={tr("Show in folder")}
                          data-tip={tr("Show in folder")}
                          onClick={() =>
                            void revealItemInDir(
                              `${selected.path}\\${one.kind === "plugin" ? "plugins" : "mods"}\\${one.fileName}`,
                            ).catch(() => undefined)
                          }
                        >
                          <Icon name="folder" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button danger"
                        aria-label={tr("Move to trash")}
                        data-tip={tr("Move to trash")}
                        onClick={() => void deleteAddon(one)}
                      >
                        <Icon name="trash" />
                      </button>
                      <label
                        className="switch"
                        data-tip={one.enabled ? tr("Disable") : tr("Enable")}
                      >
                        <input
                          type="checkbox"
                          checked={one.enabled}
                          onChange={() =>
                            void call(
                              () =>
                                commands.toggleAddon(selected.id, one.fileName, one.kind).then((renamed) => {
                                  setAddons((list) =>
                                    list.map((it) =>
                                      it.fileName === one.fileName
                                        ? { ...it, fileName: renamed, enabled: !it.enabled }
                                        : it,
                                    ),
                                  );
                                  setAddonCards((cards) => {
                                    const { [one.fileName]: moved, ...rest } = cards;
                                    return moved ? { ...rest, [renamed]: moved } : cards;
                                  });
                                }),
                              one.enabled
                                ? tr("Disabled {0}.", [card?.title || one.name])
                                : tr("Enabled {0}.", [card?.title || one.name]),
                            )
                          }
                        />
                        <span />
                      </label>
                    </>
                    }
                  />
                );
              })}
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
