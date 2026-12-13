import { panelsName } from "../lib/panelKind";
import { onWeb } from "../lib/bridge";
import { Icon } from "../components/ui/Icon";
import { dragOut } from "../components/ui/SplitRow";
import { CoreIcon } from "../components/ui/CoreIcon";
import { tr, t } from "../lib/i18n";
import { statusInfo, shownStatus } from "../lib/format";
import type { AppController } from "./useAppController";
import { CLIENT_ON } from "./shared";

export function HomeRail({ app }: { app: AppController }) {
  const { accountOpen, goAgent, goClient, goHome, homeView, modal, openCreate, openManage, page, panelHostViews, recentServers, refreshJavaList, refreshWebAccounts, refreshWebPanel, reloadPanelHosts, reloadSshHosts, selected, serverIcons, setAccountDraft, setAccountOpen, setModal, split, sshHostViews, webAdmin, webPanel } = app;
  const inServer = page === "instance" && !!selected;
  return (
          <nav className="wb-homerail" aria-label={tr("Menu")}>
            {CLIENT_ON && webAdmin && (
            <button
              data-tip={tr("Home")}
              data-tip-side="right"
              type="button"
              className={!inServer && modal === "none" && homeView === "client" ? "on" : ""}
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
              className={!inServer && (modal === "none" || modal === "create" || modal === "import") && homeView === "servers" ? "on" : ""}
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
                className={!inServer && modal === "none" && homeView === "agent" ? "on" : ""}
                onPointerDown={(event) => dragOut(event, split, { kind: "agent" }, tr("Agent"))}
                onClick={goAgent}
              >
                <Icon name="sparkles" />
                <span>{tr("Agent")}</span>
              </button>
            )}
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
  );
}
