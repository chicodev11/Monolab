import { Suspense } from "react";
import { SftpPage } from "../shared";
import type { AppController } from "../useAppController";

export function SftpModal({ app }: { app: AppController }) {
  const { adoptRemoteServers, askText, confirmAction, instances, modal, setError, setNotice, sshHostViews } = app;
  return (
<>
{modal === "sftp" && (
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
            )}
</>
  );
}
