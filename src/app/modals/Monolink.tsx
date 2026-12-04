import { onWeb } from "../../lib/bridge";
import { TeamLog } from "../../components/servers/TeamLog";
import { tr } from "../../lib/i18n";
import { RolesEditor } from "../../components/settings/RolesEditor";
import { MonolinkTeams } from "../../components/settings/MonolinkTeams";
import type { AppController } from "../useAppController";

export function MonolinkModal({ app }: { app: AppController }) {
  const { confirmAction, instances, modal, monolinkInvite, monolinkView, openAccount, seenMonolinkInvite, setError, setMonolinkView, setNotice } = app;
  return (
<>
{modal === "monolink" && (
              <div className="monolink-page">
                {!onWeb && (
                  <div className="wb-head monolink-head">
                    <h1>Monolink</h1>
                  </div>
                )}
                <MonolinkTeams
                  onAccount={openAccount}
                  invite={monolinkInvite}
                  onInviteSeen={seenMonolinkInvite}
                  onError={setError}
                  onNotice={setNotice}
                  confirm={confirmAction}
                  extra={
                    onWeb
                      ? undefined
                      : {
                          tabs: [
                            { value: "log", label: tr("Activity log") },
                            { value: "roles", label: tr("Roles") },
                          ],
                          on: monolinkView === "teams" ? null : monolinkView,
                          pick: (value) => setMonolinkView((value ?? "teams") as typeof monolinkView),
                          content:
                            monolinkView === "log" ? (
                              <TeamLog servers={instances.map((one) => ({ id: one.id, name: one.name }))} confirm={confirmAction} onError={setError} onDone={setNotice} />
                            ) : monolinkView === "roles" ? (
                              <div className="monolink-roles">
                                <RolesEditor onError={setError} onNotice={setNotice} confirm={confirmAction} />
                              </div>
                            ) : null,
                        }
                  }
                />
              </div>
            )}
</>
  );
}
