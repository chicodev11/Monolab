import { shownServerName } from "../lib/serverName";
import { commands } from "../lib/ipc";
import { cancelJob } from "../lib/jobs";
import { onWeb } from "../lib/bridge";
import { ContextMenu } from "../components/ui/ContextMenu";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import { AskDialog } from "../components/dialogs/AskDialog";
import { PanelHosts } from "../components/panels/PanelHosts";
import { SshHosts } from "../components/panels/SshHosts";
import { tr, trBack } from "../lib/i18n";
import { List, ListRow, EmptyState, IconButton } from "../components/primitives";
import { DbHosts } from "../components/servers/DbHosts";
import { AccountSettings } from "../components/settings/MonolinkTeams";
import { TeamAgentAsks, askWords } from "../components/dialogs/TeamAgentAsks";
import { statusInfo, shownStatus, date, fileSize, relativeTime, isProxy } from "../lib/format";
import { AccountPopup, CHANGELOG_URL } from "./shared";
import type { AppController } from "./useAppController";

/** Everything drawn over the page: menus, popups, dialogs and the toasts in the corner. */
export function Overlays({ app }: { app: AppController }) {
  const { accountOpen, answerInvite, archive, ask, browsePath, browseTo, call, cancelCreate, closeBlockedBy, closeContextMenu, confirmAction, contextMenu, creating, dbHostsOpen, desktopAlertsEnabled, dismissError, dismissNotice, download, error, errorLeaving, form, importing, installUpdate, invitePops, jobs, notice, noticeKey, noticeLeaving, noticeMorph, noticePending, openExternal, packCreating, percent, refresh, reloadPanelHosts, reloadSshHosts, reloadTrash, selected, sessionOpen, setAccountOpen, setAsk, setCloseBlockedBy, setDbHostsOpen, setDbHostsSeen, setError, setInvitePops, setNotice, setSessionOpen, setShotView, setTrashList, setUpdateSnoozed, shotView, sshUpload, suggestedName, trashBusy, trashList, updateSnoozed, updateState } = app;
  return (
<>
{contextMenu && (
        <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} onClose={closeContextMenu} />
      )}
      {!onWeb && (
        <TeamAgentAsks
          onError={setError}
          onShow={() => undefined}
          onAway={(ask) => {
            if (desktopAlertsEnabled)
              sendNotification({ title: `Monolab · ${tr("A teammate's agent is waiting")}`, body: tr("{0}'s agent wants to {1}", [ask.who, askWords(ask)]) });
          }}
        />
      )}

      {closeBlockedBy.length > 0 && (
        <div
          className="modal-backdrop ask-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCloseBlockedBy([]);
          }}
        >
          <section className="ask-dialog close-guard-dialog" role="alertdialog" aria-modal="true">
            <div className="close-guard-icon"><Icon name="server" /></div>
            <h2>{tr("Stop your servers before closing the app.")}</h2>
            <p className="modal-copy">
              {tr("These servers are still running. You can close the app after they shut down safely.")}
            </p>
            <List variant="box" density="compact" className="close-server-list" label={tr("Running servers")}>
              {closeBlockedBy.map((instance) => {
                const status = statusInfo(shownStatus(instance));
                return (
                  <ListRow
                    key={instance.id}
                    leading={<span className={`status-dot status-${shownStatus(instance)}`} />}
                    title={instance.name}
                    meta={status.label}
                  />
                );
              })}
            </List>
            <div className="modal-actions">
              <button className="button primary" onClick={() => setCloseBlockedBy([])}>
                {tr("Close")}
              </button>
            </div>
          </section>
        </div>
      )}
      {accountOpen && !onWeb && (
        <AccountPopup onClose={() => setAccountOpen(false)}>
          <AccountSettings onError={setError} onNotice={setNotice} confirm={confirmAction} />
        </AccountPopup>
      )}
      {sessionOpen && !onWeb && (
        <div className="modal-backdrop roomy session-page session-pop" onClick={() => setSessionOpen(null)}>
          <section className="add-modal modal-session" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <button className="close session-close" data-tip={tr("Close")} aria-label={tr("Close")} onClick={() => setSessionOpen(null)}>
              <Icon name="close" />
            </button>
            <div className="session-wrap">
              <h1 className="wb-create-title">{sessionOpen.adding ? tr("New session") : tr("Manage sessions")}</h1>
              <div className="session-kinds" role="tablist">
                {([
                  { value: "ssh", icon: "plug", label: "SSH", hint: tr("Another computer over SSH") },
                  { value: "panel", icon: "cloud", label: tr("Panel"), hint: "Pterodactyl · Pelican · Hydrodactyl" },
                ] as const).map((one) => (
                  <button
                    key={one.value}
                    type="button"
                    role="tab"
                    aria-selected={sessionOpen.tab === one.value}
                    className={sessionOpen.tab === one.value ? "on" : ""}
                    onClick={() => setSessionOpen({ ...sessionOpen, tab: one.value })}
                  >
                    <span className="session-kind-mark"><Icon name={one.icon} /></span>
                    <span className="session-kind-text">
                      <strong>{one.label}</strong>
                      <small>{one.hint}</small>
                    </span>
                  </button>
                ))}
              </div>
              <div className="ssh-dialog-body session-body" key={sessionOpen.tab}>
                {sessionOpen.tab === "ssh" ? (
                  <SshHosts
                    startAdding={sessionOpen.adding}
                    confirm={confirmAction}
                    onError={(message) => setError(message)}
                    onNotice={(message) => setNotice(message)}
                    onImported={() => void refresh()}
                    onChanged={reloadSshHosts}
                  />
                ) : (
                  <PanelHosts
                    startAdding={sessionOpen.adding}
                    confirm={confirmAction}
                    onError={(message) => setError(message)}
                    onNotice={(message) => setNotice(message)}
                    onChanged={reloadPanelHosts}
                  />
                )}
              </div>
            </div>
          </section>
        </div>
      )}
      {dbHostsOpen && (
        <div
          className="modal-backdrop roomy"
          onClick={() => {
            setDbHostsOpen(false);
            setDbHostsSeen((now) => now + 1);
          }}
          role="presentation"
        >
          <div className="add-modal db-hosts-dialog" onClick={(event) => event.stopPropagation()}>
            <header>
              <h3>{tr("Database hosts")}</h3>
              <button
                className="close"
                aria-label={tr("Close")}
                onClick={() => {
                  setDbHostsOpen(false);
                  setDbHostsSeen((now) => now + 1);
                }}
              >
                <Icon name="close" />
              </button>
            </header>
            <DbHosts onError={setError} onNotice={setNotice} confirm={confirmAction} />
          </div>
        </div>
      )}
      {trashList && selected && (
        <div className="modal-backdrop roomy" onClick={() => setTrashList(null)} role="presentation">
          <div className="add-modal trash-dialog" onClick={(event) => event.stopPropagation()}>
            <header>
              <h3>{tr("Trash")}</h3>
              <button className="close" aria-label={tr("Close")} onClick={() => setTrashList(null)}>
                <Icon name="close" />
              </button>
            </header>
            <p className="muted trash-note">
              {selected.remoteHost || selected.panelHost
                ? tr("Files deleted from SSH or panel servers are kept in the server folder (.monolab-trash). You can restore them or delete them permanently.")
                : tr("Files deleted from the Files tab are kept here instead of being removed immediately. You can restore them or delete them permanently.")}
            </p>
            {trashBusy && !trashList.length ? (
              <div className="skeleton-row" />
            ) : trashList.length === 0 ? (
              <EmptyState icon="trash" title={tr("The trash is empty.")} hint={tr("Files deleted from the Files tab are kept here.")} />
            ) : (
              <List variant="box" className="trash-files">
                {trashList.map((one) => (
                  <ListRow
                    key={one.stored}
                    leading={<Icon name={one.directory ? "folder" : "file"} />}
                    title={one.name}
                    subtitle={
                      <span data-tip={one.at ? date(one.at) : undefined}>
                        {one.cameFrom}
                        {one.directory ? "" : ' · ' + fileSize(one.sizeBytes)}
                        {one.at ? ' · ' + relativeTime(one.at) : ""}
                      </span>
                    }
                    actions={
                    <>
                    <button
                      className="button ghost small"
                      onClick={() => {
                        void (async () => {
                          const back = await call(
                            () => commands.restoreServerTrash(selected.id, one.stored),
                            tr("Restored to {0}.", [one.cameFrom]),
                          );
                          if (back !== null) {
                            await reloadTrash();
                            await browseTo(browsePath);
                          }
                        })();
                      }}
                    >
                      <Icon name="undo" />
                      {tr("Restore")}
                    </button>
                    <button
                      className="icon-button danger"
                      aria-label={tr("Delete permanently")}
                      data-tip={tr("Delete permanently")}
                      onClick={() => {
                        void (async () => {
                          if (!(await confirmAction(
                            tr("Permanently delete {0}?", [one.name]),
                            tr("Also deletes it from the trash. This can't be undone."),
                            tr("Delete permanently"),
                            true,
                          ))) return;
                          const gone = await call(
                            () => commands.deleteServerTrash(selected.id, one.stored),
                            tr("Deleted {0}.", [one.name]),
                          );
                          if (gone !== null) await reloadTrash();
                        })();
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                    </>
                    }
                  />
                ))}
              </List>
            )}
            {trashList.length > 0 && (
              <footer className="trash-foot">
                <span className="muted">
                  {tr("{0} items · {1} in total", [
                    trashList.length,
                    fileSize(trashList.reduce((sum, one) => sum + one.sizeBytes, 0)),
                  ])}
                </span>
                <button
                  className="button danger"
                  onClick={() => {
                    void (async () => {
                      if (!(await confirmAction(
                        tr("Empty the trash?"),
                        tr("Permanently deletes {0} items. This can't be undone.", [trashList.length]),
                        tr("Empty"),
                        true,
                      ))) return;
                      const count = await call(
                        () => commands.emptyServerTrash(selected.id),
                        tr("Emptied the trash."),
                      );
                      if (count !== null) await reloadTrash();
                    })();
                  }}
                >
                  <Icon name="trash" />
                  {tr("Empty")}
                </button>
              </footer>
            )}
          </div>
        </div>
      )}
      {ask && <AskDialog request={ask} onClose={() => setAsk(null)} />}
      {shotView && (() => {
        const shot = shotView.list[shotView.at];
        const go = (step: number) =>
          setShotView((now) =>
            now ? { ...now, at: (now.at + step + now.list.length) % now.list.length } : now,
          );
        return (
          <div
            className="modal-backdrop shot-back"
            onClick={() => setShotView(null)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") go(-1);
              if (event.key === "ArrowRight") go(1);
            }}
            role="presentation"
          >
            <div className="shot-view" onClick={(event) => event.stopPropagation()}>
              <img src={shot.url} alt={shot.title ?? ""} />
              {(shot.title || shot.description) && (
                <figcaption className="shot-words">
                  {shot.title && <strong>{shot.title}</strong>}
                  {shot.description && <span>{shot.description}</span>}
                </figcaption>
              )}
              {shotView.list.length > 1 && (
                <>
                  <IconButton
                    className="shot-step before"
                    icon="arrow"
                    label={tr("Previous image")}
                    onClick={() => go(-1)}
                  />
                  <IconButton
                    className="shot-step after"
                    icon="arrow"
                    label={tr("Next image")}
                    onClick={() => go(1)}
                  />
                  <span className="shot-count">{shotView.at + 1} / {shotView.list.length}</span>
                </>
              )}
              <IconButton
                className="close"
                icon="close"
                label={tr("Close")}
                onClick={() => setShotView(null)}
              />
            </div>
          </div>
        );
      })()}
      {invitePops.length > 0 && (
        <div className="invite-pops" role="region" aria-live="polite" aria-label={tr("Team invites")}>
          {invitePops.map((pop) => (
            <section key={pop.team} className="invite-pop" aria-label={tr("Invite to {0}", [pop.name])}>
              <span className="invite-pop-mark" aria-hidden>
                <Icon name="users" />
              </span>
              <div className="invite-pop-text">
                <strong>{pop.name}</strong>
                <small>{tr("@{0} invited you to this Monolink team.", [pop.by || "?"])}</small>
                <div className="invite-pop-actions">
                  <button type="button" className="button secondary small" disabled={pop.busy} data-tip={(pop.busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void answerInvite(pop.team, false)}>
                    {tr("Decline")}
                  </button>
                  <button type="button" className="button primary small" disabled={pop.busy} data-tip={(pop.busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void answerInvite(pop.team, true)}>
                    {tr("Accept")}
                  </button>
                </div>
              </div>
              <button
                type="button"
                className="wb-icon ghost invite-pop-close"
                aria-label={tr("Later")}
                data-tip={tr("Later — it stays in Settings → Account")}
                onClick={() => setInvitePops((now) => now.filter((one) => one.team !== pop.team))}
              >
                <Icon name="close" />
              </button>
            </section>
          ))}
        </div>
      )}
      <div className="toast-stack">
        {jobs.map((job) => {
          const percent = job.total ? Math.min(100, Math.round(((job.sent ?? 0) / job.total) * 100)) : null;
          const amount = job.total
            ? job.unit === "items"
              ? `${(job.sent ?? 0).toLocaleString()} / ${job.total.toLocaleString()}`
              : `${fileSize(job.sent ?? 0)} / ${fileSize(job.total)}`
            : "";
          const line = [job.detail, job.note, amount].filter(Boolean).join(" · ");
          return (
            <div className="task-toast" key={job.id}>
              <div className="task-head">
                <span className="core-mark small neutral">
                  <Icon name={job.icon} />
                </span>
                <div>
                  <strong>{job.cancelling ? tr("Cancelling…") : job.title}</strong>
                  {line && <small>{line}</small>}
                </div>
                {job.cancellable && (
                  <button
                    type="button"
                    className="icon-button task-x"
                    disabled={job.cancelling}
                    aria-label={tr("Cancel {0}", [job.title])}
                    data-tip={tr("Cancel")}
                    onClick={() => cancelJob(job.id)}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
              <div className={`task-bar ${percent == null ? "waiting" : ""}`}>
                <i style={percent == null ? undefined : { width: `${percent}%` }} />
              </div>
              {percent != null && <span className="task-percent">{percent}%</span>}
            </div>
          );
        })}
        {creating && (
          <div className="task-toast">
            <div className="task-head">
              <span
                className="core-mark small"
              >
                <CoreIcon core={download?.core || form.core} />
              </span>
              <div>
                <strong>{packCreating ?? shownServerName(suggestedName)} {tr("Creating")}</strong>
                <small>
                  {packCreating
                    ? download?.core
                      ? `${download.core} ${download.version} · `
                      : ""
                    : `${form.core} ${isProxy(form.core) ? tr("Latest stable") : form.version} · `}
                  {download?.stage === "pack"
                    ? tr("Downloading modpack")
                    : download?.stage === "mods"
                      ? tr("Downloading mods {0} / {1}", [download.received ?? 0, download.total ?? 0])
                      : download?.stage === "resolving"
                        ? tr("Checking official downloads")
                        : download?.stage === "cancelled"
                          ? tr("Cancelling")
                          : download?.stage === "installing"
                            ? tr("Running the installer (takes a few minutes)")
                            : tr("Downloading server files")}
                </small>
              </div>
              <button
                className="task-cancel"
                onClick={() => void cancelCreate()}
              >
                {tr("Cancel")}</button>
            </div>
            <div className={`task-bar ${percent == null ? "waiting" : ""} ${percent === 100 ? "full" : ""}`}>
              <i style={percent == null ? undefined : { width: `${percent}%` }} />
            </div>
            <span className="task-percent">
              {download?.stage === "installing"
                ? tr("Installing")
                : percent == null
                  ? tr("Preparing")
                  : `${percent}%`}
            </span>
          </div>
        )}
        {sshUpload && (
          <div className="task-toast">
            <div className="task-head">
              <span className="core-mark small neutral">
                <Icon name="plug" />
              </span>
              <div>
                <strong>
                  {sshUpload.kind === "download"
                    ? tr("Downloading {0}", [sshUpload.name])
                    : sshUpload.kind === "backup"
                      ? tr("Backing up {0}", [sshUpload.name])
                      : sshUpload.kind === "upgrade"
                        ? tr("Changing the core for {0}", [sshUpload.name])
                        : sshUpload.stage === "files"
                          ? tr("Adding folder {0}", [sshUpload.name])
                          : tr("Uploading {0} to the SSH server", [sshUpload.name])}
                </strong>
                <small>
                  {sshUpload.stage === "packing"
                    ? tr("Compressing on this computer")
                    : sshUpload.stage === "reading"
                      ? tr("Reading the archive")
                      : sshUpload.stage === "unpacking"
                        ? tr("Extracting on the SSH server")
                        : sshUpload.stage === "taring"
                          ? tr("Compressing on the SSH server")
                          : sshUpload.stage === "fetching"
                            ? tr("Downloading from the provider")
                            : sshUpload.stage === "swapping"
                              ? tr("Replacing the core file")
                              : sshUpload.stage === "files"
                                ?
                                  tr("{0} / {1} files", [sshUpload.sent, sshUpload.total])
                                : `${fileSize(sshUpload.sent)} / ${fileSize(sshUpload.total)}`}
                </small>
              </div>
            </div>
            <div
              className={`task-bar ${sshUpload.stage === "uploading" || sshUpload.stage === "downloading" || sshUpload.stage === "files" ? "" : "waiting"} ${sshUpload.stage === "unpacking" ? "full" : ""}`}
            >
              <i
                style={
                  (sshUpload.stage === "uploading" ||
                    sshUpload.stage === "downloading" ||
                    sshUpload.stage === "files") &&
                  sshUpload.total > 0
                    ? { width: `${Math.round((sshUpload.sent / sshUpload.total) * 100)}%` }
                    : undefined
                }
              />
            </div>
            {(sshUpload.stage === "uploading" || sshUpload.stage === "files") && sshUpload.total > 0 && (
              <span className="task-percent">
                {Math.round((sshUpload.sent / sshUpload.total) * 100)}%
              </span>
            )}
          </div>
        )}
        {importing && (
          <div className="task-toast">
            <div className="task-head">
              <span className="core-mark small neutral">
                <Icon name="archive" />
              </span>
              <div>
                <strong>
                  {archive?.stage === "copying"
                    ? tr("Copying the server to the app folder")
                    : tr("Importing from archive")}
                </strong>
                <small>
                  {archive?.total
                    ? tr("{0} / {1, plural, one {# file} other {# files}}", [archive.done ?? 0, archive.total])
                    : archive?.stage === "copying"
                      ? tr("Counting files")
                      : tr("Extracting archive")}
                </small>
              </div>
            </div>
            <div
              className={`task-bar ${archive?.total ? "" : "waiting"} ${archive?.total && (archive.done ?? 0) >= archive.total ? "full" : ""}`}
            >
              <i
                style={
                  archive?.total
                    ? {
                        width: `${Math.round(((archive.done ?? 0) / archive.total) * 100)}%`,
                      }
                    : undefined
                }
              />
            </div>
          </div>
        )}
        {((updateState.stage === "found" && updateSnoozed !== updateState.version) ||
          updateState.stage === "downloading" ||
          updateState.stage === "stopping" ||
          updateState.stage === "ready") && (
          <div className="task-toast update-toast">
            <div className="task-head">
              <span className="core-mark small">
                <Icon name="refresh" />
              </span>
              <div>
                <strong>{tr("New version")}{" "}{updateState.version} {tr("is available")}</strong>
                <small>
                  {updateState.stage === "downloading"
                    ? tr("Downloading… {0}%", [updateState.percent ?? 0])
                    : updateState.stage === "stopping"
                      ? tr("Stopping running servers…")
                      : updateState.stage === "ready"
                        ? tr("Download complete. Restarting the app.")
                        : tr("Click to update now.")}
                </small>
              </div>
              {updateState.stage === "found" && (
                <button
                  className="task-cancel"
                  data-tip={tr("Later")}
                  onClick={() => setUpdateSnoozed(updateState.version ?? null)}
                >
                  {tr("Later")}</button>
              )}
            </div>
            {updateState.stage === "found" ? (
              <div className="update-actions">
                <button className="button secondary" onClick={() => void openExternal(CHANGELOG_URL)}>
                  {tr("What's new")}
                </button>
                <button
                  className="button primary update-now"
                  onClick={() => void installUpdate()}
                >
                  {tr("Update now")}</button>
              </div>
            ) : (
              <div
                className={`task-bar ${updateState.stage === "ready" ? "" : "waiting"} ${updateState.percent === 100 ? "full" : ""}`}
              >
                <i
                  style={
                    updateState.percent != null
                      ? { width: `${updateState.percent}%` }
                      : undefined
                  }
                />
              </div>
            )}
          </div>
        )}
        {notice && (
          <button
            key={noticeKey}
            className={`toast ${noticeLeaving ? "leaving" : ""} ${noticePending ? "pending" : ""}`}
            onClick={() => dismissNotice()}
          >
            {noticePending ? (
              <span className="toast-spin"><Icon name="refresh" /></span>
            ) : (
              <Icon name="check" />
            )}
            <span className="toast-text">{trBack(noticeMorph ?? notice)}</span>
          </button>
        )}
        {error && (
          <div className={`toast error ${errorLeaving ? "leaving" : ""}`} role="alert" onClick={() => dismissError()}>
            <Icon name="alert" />
            <span>{trBack(error)}</span>
          </div>
        )}
      </div>
</>
  );
}
