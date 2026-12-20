import { Suspense } from "react";
import { FilterTabs } from "../components/primitives";
import { AddonPage } from "../components/servers/AddonPage";
import { NetworkPage } from "../components/servers/NetworkPage";
import { OverviewPage } from "../components/servers/OverviewPage";
import { PropertiesPage } from "../components/servers/PropertiesPage";
import { Icon } from "../components/ui/Icon";
import { onWeb } from "../lib/bridge";
import { commands } from "../lib/ipc";
import { tr } from "../lib/i18n";
import { PANEL_VIEWS, PanelServerTools, SETTINGS_TOOLS, type Tool } from "./shared";
import type { AppController } from "./useAppController";

type PanelView = Parameters<typeof PanelServerTools>[0]["view"];

export function ServerSettings({ app }: { app: AppController }) {
  const { addon, askText, closeServerPane, confirmAction, installAddon, launchGen, loadTool, openVersionDialog, panelHosts, propsReload, propsTab, railSlots, refresh, reloadSshHosts, removeAddon, retrySsh, selected, serverIcons, serverPane, setCompareOpen, setError, setModal, setNotice, setPropsTab, setServerIcons, setSettingsTab, sshHostViews } = app;
  if (!selected || !serverPane) return null;
  const slots = railSlots(selected)
    .filter(({ slot, locked }) => SETTINGS_TOOLS.includes(slot.id) && !locked)
    .sort((a, b) => SETTINGS_TOOLS.indexOf(a.slot.id) - SETTINGS_TOOLS.indexOf(b.slot.id));
  const title = tr("{0} settings", [selected.name]);
  return (
    <div className="modal-backdrop tabbed server-settings" onClick={closeServerPane}>
      <section className="add-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <button type="button" className="close" aria-label={tr("Close")} data-tip={tr("Close")} onClick={closeServerPane}>
          <Icon name="close" />
        </button>
        <h2 className="tabbed-title">{title}</h2>
        <FilterTabs
          className="settings-tabs"
          label={title}
          value={serverPane}
          onChange={(next: Tool) => void loadTool(next)}
          options={slots.map(({ slot, label }) => ({ value: slot.id, icon: slot.icon, label }))}
        />
        <div className="settings-dialog-body app-settings" key={serverPane}>
          {serverPane === "overview" && (
            <OverviewPage
              key={`${selected.id}:${launchGen}`}
              server={selected}
              panelName={selected.panelHost ? panelHosts[selected.panelHost] : undefined}
              onDefaults={onWeb ? undefined : () => { setSettingsTab("server"); setModal("settings"); }}
              onVersion={() => void openVersionDialog()}
            />
          )}
          {serverPane === "properties" && (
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
              guarded
            />
          )}
          {serverPane === "addon" && (
            <AddonPage key={selected.id} serverId={selected.id} status={addon} onInstall={() => installAddon()} onRemove={() => removeAddon()} onError={setError} />
          )}
          {serverPane === "reach" && <NetworkPage key={selected.id} server={selected} sshHosts={sshHostViews} onHostsChanged={reloadSshHosts} />}
          {PANEL_VIEWS.includes(serverPane) && selected.panelHost && (
            <Suspense fallback={null}>
              <PanelServerTools
                key={selected.id}
                view={serverPane as PanelView}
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
        </div>
      </section>
    </div>
  );
}
