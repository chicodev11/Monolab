import { Suspense } from "react";
import { commands } from "../../lib/ipc";
import { panelsName } from "../../lib/panelKind";
import { tr } from "../../lib/i18n";
import { Button } from "../../components/primitives";
import { PanelAdmin } from "../shared";
import type { AppController } from "../useAppController";

export function HydroModal({ app }: { app: AppController }) {
  const { askText, confirmAction, modal, panelHostViews, refresh, reloadPanelHosts, setError, setModal, setNotice, setSessionOpen } = app;
  return (
<>
{modal === "hydro" && (
              <>
                <div className="panel-head">
                  <div>
                    <h2>{panelsName(panelHostViews)}</h2>
                  </div>
                  <Button
                    variant="ghost"
                    icon="refresh"
                    onClick={() =>
                      void commands
                        .syncPanelServers()
                        .then((got) => {
                          void refresh();
                          setNotice(tr("Synced the server list · added {0} · removed {1}", [got.added, got.removed]));
                          if (got.failed.length) setError(got.failed.join("\n"));
                        })
                        .catch((cause) => setError(String(cause)))
                    }
                  >
                    {tr("Sync server list")}
                  </Button>
                </div>
                <Suspense fallback={null}>
                <PanelAdmin
                  hosts={panelHostViews}
                  onError={setError}
                  onNotice={setNotice}
                  onSynced={() => {
                    reloadPanelHosts();
                    void refresh();
                  }}
                  confirm={confirmAction}
                  ask={askText}
                  openSessions={() => {
                    setModal("none");
                    setSessionOpen({ tab: "panel", adding: true });
                  }}
                />
                </Suspense>
              </>
            )}
</>
  );
}
