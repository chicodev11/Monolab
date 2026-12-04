import appIcon from "../assets/app-icon.png";
import { Icon } from "../components/ui/Icon";
import { CoreIcon } from "../components/ui/CoreIcon";
import { t, tr } from "../lib/i18n";
import { CommandPalette } from "../components/CommandPalette";
import { shownStatus, statusInfo } from "../lib/format";
import type { AppController } from "./useAppController";

/** The row above the page: the server's name and run buttons inside a server, the app menu outside. */
export function AppHeader({ app }: { app: AppController }) {
  const { advanced, closeServerTab, draggingTab, goHome, grabTab, instances, openManage, page, paletteItems, paletteOpen, runControls, selected, serverIcons, serverTabs, setNotice, setPaletteOpen, tabDragged } = app;
  return (
<header className="wb-top">
        <button type="button" className={`wb-brand ${selected && page === "instance" && !advanced ? "in-server" : ""}`} aria-label={t("nav.servers")} onClick={goHome}>
          <img className="brand-img" src={appIcon} alt="" draggable={false} />
          <span>Monolab</span>
        </button>
        {selected && page === "instance" && !advanced ? (
          // Basic mode: the server itself, not a tab strip (C3, C5); other servers are in the left menu.
          <div className="wb-server-id">
            <span className="wb-tab-core" aria-hidden>
              {serverIcons[selected.id] ? <img className="core-logo" src={serverIcons[selected.id]} alt="" /> : <CoreIcon core={selected.core} />}
            </span>
            <strong className="wb-server-name">{selected.name}</strong>
            <span className={`wb-server-state status-${shownStatus(selected)}`}>
              <span className={`status-dot status-${shownStatus(selected)}`} aria-hidden />
              {statusInfo(shownStatus(selected)).label}
            </span>
            {!selected.remoteHost && !selected.panelHost && (
              <button
                type="button"
                className="wb-server-address"
                data-tip={tr("Copy the address")}
                onClick={() => {
                  void navigator.clipboard.writeText(`localhost:${selected.port}`);
                  setNotice(tr("Address copied!"));
                }}
              >
                <code>localhost:{selected.port}</code>
                <Icon name="copy" />
              </button>
            )}
          </div>
        ) : selected && page === "instance" ? (
          <div className="wb-tabs" role="tablist" aria-label={tr("Open servers")}>
            {serverTabs.map((id) => {
              const one = instances.find((item) => item.id === id);
              if (!one) return null;
              const on = one.id === selected.id;
              return (
                <div key={id} data-tab-id={id} className={`wb-tab ${on ? "on" : ""} ${draggingTab === id ? "dragging" : ""}`} onPointerDown={(event) => grabTab(event, id)}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => !on && !tabDragged.current && openManage(one)}
                  >
                    <span className="wb-tab-core" aria-hidden>
                      {serverIcons[one.id] ? <img className="core-logo" src={serverIcons[one.id]} alt="" /> : <CoreIcon core={one.core} />}
                      <span className={`status-dot status-${shownStatus(one)}`} />
                    </span>
                    <span className="wb-tab-name">{one.name}</span>
                  </button>
                  <button
                    type="button"
                    className="wb-tab-close"
                    aria-label={tr("Close {0}", [one.name])}
                    onClick={() => closeServerTab(id)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="wb-tab-add"
              aria-label={tr("Open another server")}
              data-tip={tr("Open another server")}
              onClick={goHome}
            >
              <Icon name="plus" />
            </button>
          </div>
        ) : null}
        <div className="wb-top-end">
          {selected && page === "instance" && runControls}
        </div>
        {paletteOpen && <CommandPalette items={paletteItems()} onClose={() => setPaletteOpen(false)} />}
      </header>
  );
}
