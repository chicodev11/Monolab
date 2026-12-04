import { Fragment } from "react";
import { panelsName } from "../lib/panelKind";
import { onWeb } from "../lib/bridge";
import { Icon } from "../components/ui/Icon";
import { dragOut } from "../components/ui/SplitRow";
import { CoreIcon } from "../components/ui/CoreIcon";
import { tr, t } from "../lib/i18n";
import { statusInfo, shownStatus } from "../lib/format";
import type { AppController } from "./useAppController";

/** The app menu at the left edge: home, servers, agent, web panel, Monolink and each server. */
export function HomeRail({ app }: { app: AppController }) {
  const { accountOpen, advanced, goAgent, goClient, goHome, homeView, modal, openCreate, openManage, page, panelHostViews, recentServers, refreshJavaList, refreshWebAccounts, refreshWebPanel, reloadPanelHosts, reloadSshHosts, selected, serverIcons, setAccountDraft, setAccountOpen, setModal, split, sshHostViews, webAdmin, webPanel } = app;
  return (
<>
{(!(selected && page === "instance") || !advanced) && (
          <nav className="wb-homerail" aria-label={tr("Menu")}>
            {/* The game launcher is an advanced extra (R4): basic mode is "the easiest way to open a server with friends". */}
            {webAdmin && advanced && (
            <button
              data-tip={tr("Home")}
              data-tip-side="right"
              type="button"
              className={modal === "none" && homeView === "client" ? "on" : ""}
              onClick={goClient}
            >
              <Icon name="play" />
              <span>{tr("Home")}</span>
            </button>
            )}
            <button
              data-tip={t("nav.servers")}
              data-tip-side="right"
              type="button"
              className={(modal === "none" || modal === "create" || modal === "import") && homeView === "servers" ? "on" : ""}
              onClick={goHome}
            >
              <Icon name="server" />
              <span>{t("nav.servers")}</span>
            </button>
            {!onWeb && webAdmin && (
              <button
                data-tip={tr("Agent")}
                data-tip-side="right"
                type="button"
                className={modal === "none" && homeView === "agent" ? "on" : ""}
                onPointerDown={(event) => dragOut(event, split, { kind: "agent" }, tr("Agent"))}
                onClick={goAgent}
              >
                <Icon name="sparkles" />
                <span>{tr("Agent")}</span>
              </button>
            )}
            <i className="wb-homerail-line" aria-hidden />
            {!onWeb && (
              <button
                data-tip={tr("Web panel")}
                data-tip-side="right"
                type="button"
                className={modal === "web" ? "on" : ""}
                onClick={() => {
                  setModal("web");
                  setAccountDraft(null);
                  void refreshWebPanel();
                  void refreshWebAccounts();
                }}
              >
                <Icon name="globe" />
                <span>{tr("Web panel")}</span>
                {webPanel.on && <b className="wb-dot ok" aria-label={tr("On")} />}
              </button>
            )}
            {!onWeb && (
              <button
                data-tip="Monolink"
                data-tip-side="right"
                type="button"
                className={modal === "monolink" ? "on" : ""}
                onClick={() => setModal("monolink")}
              >
                <Icon name="users" />
                <span>Monolink</span>
              </button>
            )}
            {!onWeb && (sshHostViews.length > 0 || panelHostViews.length > 0) && (
              <button
                data-tip={"SFTP"}
                data-tip-side="right"
                type="button"
                className={modal === "sftp" ? "on" : ""}
                onClick={() => {
                  reloadSshHosts();
                  setModal("sftp");
                }}
              >
                <Icon name="sftp" />
                <span>SFTP</span>
              </button>
            )}
            {!onWeb && panelHostViews.length > 0 && (
              <button
                data-tip={panelsName(panelHostViews)}
                data-tip-side="right"
                type="button"
                className={modal === "hydro" ? "on" : ""}
                onClick={() => {
                  reloadPanelHosts();
                  setModal("hydro");
                }}
              >
                <Icon name="blocks" />
                <span>{panelsName(panelHostViews)}</span>
              </button>
            )}
            {recentServers.length > 0 && <i className="wb-homerail-line" aria-hidden />}
            {recentServers.length > 0 && (
              <div className="wb-homerail-servers" aria-label={tr("Recent servers")}>
                {recentServers.map((one) => (
                  <button
                    key={one.id}
                    type="button"
                    data-tip={`${one.name} · ${statusInfo(shownStatus(one)).label}`}
                    data-tip-side="right"
                    aria-label={one.name}
                    className={page === "instance" && selected?.id === one.id ? "on" : ""}
                    onClick={() => openManage(one)}
                  >
                    {serverIcons[one.id] ? <img className="rail-server-img" src={serverIcons[one.id]} alt="" /> : <CoreIcon core={one.core} />}
                    <span>{one.name}</span>
                    <b className={`status-dot wb-rail-status status-${shownStatus(one)}`} aria-hidden />
                  </button>
                ))}
              </div>
            )}
            <button
              data-tip={tr("Create a new server")}
              data-tip-side="right"
              type="button"
              className={`wb-homerail-add ${modal === "create" ? "on" : ""}`}
              onClick={() => void openCreate()}
            >
              <Icon name="plus" />
              <span>{tr("Create a new server")}</span>
            </button>
            <span className="wb-homerail-gap" />
            {!onWeb && (
              <button
                data-tip={tr("Account")}
                data-tip-side="right"
                type="button"
                className={`account-rail-button ${accountOpen ? "on" : ""}`}
                aria-expanded={accountOpen}
                aria-haspopup="dialog"
                onClick={() => setAccountOpen((open) => !open)}
              >
                <Icon name="user" />
                <span>{tr("Account")}</span>
              </button>
            )}
            {!onWeb && (
              <button
                data-tip={tr("App settings")}
                data-tip-side="right"
                type="button"
                className={modal === "settings" ? "on" : ""}
                onClick={() => {
                  setModal("settings");
                  void refreshJavaList();
                }}
              >
                <Icon name="settings" />
                <span>{tr("App settings")}</span>
              </button>
            )}
          </nav>
        )}
</>
  );
}

/** A server's own tabs, right of the app menu. */
export function ServerRail({ app }: { app: AppController }) {
  const { loadTool, navMark, navRef, page, railOn, railPinned, railSlots, selected, split, toggleRail } = app;
  return (
<>
{selected && page === "instance" && (
          <nav className={`wb-rail ${railPinned ? "pinned" : "unpinned"}`} ref={navRef} aria-label={tr("Server tools")}>
            <span
              className={`nav-mark ${navMark.ready ? "ready" : ""}`}
              style={{ top: `${navMark.top}px`, height: `${navMark.height}px` }}
              aria-hidden
            />
            {railSlots(selected).map(({ slot, label, group, line, locked }) => (
                <Fragment key={slot.id}>
                  {line && <span className="wb-homerail-line" role="separator" aria-label={line} />}
                  <button
                    type="button"
                    className={`${railOn(slot.id) ? "selected" : ""} ${locked ? "locked" : ""} ${group === "app" ? "rail-bottom" : ""}`}
                    data-tool={slot.id}
                    disabled={locked}
                    aria-current={railOn(slot.id) ? "page" : undefined}
                    data-tip={
                      locked
                        ? selected.panelHost
                          ? tr("This tab isn't available for panel servers yet.")
                          : tr("Not available for SSH servers yet.")
                        : undefined
                    }
                    data-tip-side="right"
                    aria-label={label}
                    onPointerDown={(event) => !locked && dragOut(event, split, { kind: "server", id: selected.id, tool: slot.id }, `${selected.name} · ${label}`)}
                    onClick={() => void loadTool(slot.id)}
                  >
                    <Icon name={slot.icon} />
                    <span>{label}</span>
                  </button>
                </Fragment>
              ))}
            <button type="button" className="rail-fold" aria-pressed={!railPinned} data-tip={railPinned ? tr("Fold the menu") : tr("Keep the menu open")} data-tip-side="right" onClick={toggleRail}>
              <Icon name={railPinned ? "chevron-left" : "chevron-right"} />
              <span>{railPinned ? tr("Fold") : tr("Keep open")}</span>
            </button>
          </nav>
        )}
</>
  );
}
