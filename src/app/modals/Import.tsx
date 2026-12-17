import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { RemoteImport } from "../../components/remote/RemoteImport";
import { tr } from "../../lib/i18n";
import { SegmentedControl } from "../../components/primitives";
import type { AppController } from "../useAppController";

export function ImportModal({ app }: { app: AppController }) {
  const { createFromJar, importWhere, instances, modal, pickArchiveToImport, pickFolderToImport, refresh, remotePick, setError, setImportWhere, setModal, setNotice, setRemotePick } = app;
  if (modal !== "import") return null;
  return (
    <div className="import-flow">
      <section className="ov-list" aria-label={tr("Add an existing server folder")}>
        <div className="ov-row">
          <span className="ov-mark" aria-hidden><Icon name="folder" /></span>
          <div className="ov-name">
            <strong>{tr("Folder")}</strong>
            <small>{tr("A server folder with server.jar or server.properties")}</small>
          </div>
          <div className="ov-control">
            <button type="button" className="button secondary" onClick={() => void pickFolderToImport()}>{tr("Choose folder")}</button>
          </div>
        </div>
        <div className="ov-row">
          <span className="ov-mark" aria-hidden><Icon name="archive" /></span>
          <div className="ov-name">
            <strong>{tr("Zip file")}</strong>
            <small>{tr("A zip of the whole server folder")}</small>
          </div>
          <div className="ov-control">
            <button type="button" className="button secondary" onClick={() => void pickArchiveToImport()}>{tr("Choose zip")}</button>
          </div>
        </div>
        <div className="ov-row">
          <span className="ov-mark" aria-hidden><Icon name="copy" /></span>
          <div className="ov-name">
            <strong>{tr("Where the files go")}</strong>
            <small>{tr("For a folder or zip. Its files stay as they are unless you copy them.")}</small>
          </div>
          <div className="ov-control">
            <SegmentedControl
              value={importWhere}
              onChange={setImportWhere}
              options={[
                { value: "keep", label: tr("Keep the original location") },
                { value: "managed", label: tr("Copy into the app folder") },
              ]}
            />
          </div>
        </div>
        {!onWeb && (
          <div className="ov-row">
            <span className="ov-mark" aria-hidden><Icon name="package" /></span>
            <div className="ov-name">
              <strong>{tr("Server jar")}</strong>
              <small>{tr("Make a new server from a core file you already have")}</small>
            </div>
            <div className="ov-control">
              <button type="button" className="button secondary" onClick={() => void createFromJar()}>{tr("Choose jar")}</button>
            </div>
          </div>
        )}
        {!onWeb && (
          <div className="ov-row">
            <span className="ov-mark" aria-hidden><Icon name="plug" /></span>
            <div className="ov-name">
              <strong>{tr("SSH server")}</strong>
              <small>{tr("Manage a server on another computer where it is")}</small>
            </div>
            <div className="ov-control">
              <button type="button" className="button secondary" aria-expanded={remotePick} onClick={() => setRemotePick((now) => !now)}>
                {remotePick ? tr("Close") : tr("Connect")}
              </button>
            </div>
            {remotePick && (
              <div className="import-remote">
                <RemoteImport
                  locals={instances.filter((one) => !one.remoteHost && !one.panelHost).map((one) => ({ id: one.id, name: one.name }))}
                  onError={(message) => setError(message)}
                  onDone={(name) => {
                    setRemotePick(false);
                    setModal("none");
                    void refresh();
                    setNotice(tr("Imported {0}.", [name]));
                  }}
                />
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
