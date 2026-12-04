import { Suspense } from "react";
import { tr } from "../../lib/i18n";
import { LongText } from "../../components/primitives";
import { SftpPage } from "../shared";
import type { AppController } from "../useAppController";

export function SftpModal({ app }: { app: AppController }) {
  const { adoptRemoteServers, askText, confirmAction, instances, modal, setError, setNotice, sshHostViews } = app;
  return (
<>
{modal === "sftp" && (
              <>
                <div className="panel-head">
                  <div>
                    <h2>SFTP</h2>
                    <p className="modal-copy"><LongText>{tr("Choose local or a server at the top of each pane. Select files and use the button below to send them across, or drag and drop them.")}</LongText></p>
                  </div>
                </div>
                <Suspense fallback={null}>
                <SftpPage
                  sshHosts={sshHostViews}
                  panelServers={instances.filter((one) => one.panelHost).map((one) => ({ id: one.id, name: one.name }))}
                  onError={setError}
                  onNotice={setNotice}
                  onSshChanged={(host) => void adoptRemoteServers(host)}
                  confirm={confirmAction}
                  ask={askText}
                />
                </Suspense>
              </>
            )}
</>
  );
}
