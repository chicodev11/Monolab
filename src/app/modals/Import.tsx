import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { RemoteImport } from "../../components/panels/RemoteImport";
import { tr } from "../../lib/i18n";
import { SegmentedControl } from "../../components/primitives";
import type { AppController } from "../useAppController";

export function ImportModal({ app }: { app: AppController }) {
  const { importWhere, instances, modal, pickArchiveToImport, pickFolderToImport, refresh, remotePick, setError, setImportWhere, setModal, setNotice, setRemotePick } = app;
  return (
<>
{modal === "import" && (
              <div className="import-flow">
                <h2>{tr("Add an existing server folder")}</h2>
                <p className="modal-copy">{tr("Add a server you already have. Its files stay as they are.")}</p>
                <div className="import-choices">
                  <button type="button" className="import-choice" onClick={() => void pickFolderToImport()}>
                    <span className="choice-mark">
                      <Icon name="folder" />
                    </span>
                    <span>
                      <strong>{tr("Folder")}</strong>
                      <small>{tr("A server folder with server.jar or server.properties")}</small>
                    </span>
                    <Icon name="arrow" />
                  </button>
                  <button type="button" className="import-choice" onClick={() => void pickArchiveToImport()}>
                    <span className="choice-mark">
                      <Icon name="archive" />
                    </span>
                    <span>
                      <strong>{tr("Zip file")}</strong>
                      <small>{tr("A zip of the whole server folder")}</small>
                    </span>
                    <Icon name="arrow" />
                  </button>
                  {!onWeb && (
                    <button type="button" className={`import-choice ${remotePick ? "on" : ""}`} onClick={() => setRemotePick((now) => !now)}>
                      <span className="choice-mark">
                        <Icon name="plug" />
                      </span>
                      <span>
                        <strong>{tr("SSH server")}</strong>
                        <small>{tr("Manage a server on another computer where it is")}</small>
                      </span>
                      <Icon name={remotePick ? "chevron" : "arrow"} />
                    </button>
                  )}
                </div>
                {remotePick && !onWeb ? (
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
                ) : (
                  <div className="import-where">
                    <span>{tr("Folder or zip:")}</span>
                    <SegmentedControl
                      value={importWhere}
                      onChange={setImportWhere}
                      options={[
                        { value: "keep", label: tr("Keep the original location") },
                        { value: "managed", label: tr("Copy into the app folder") },
                      ]}
                    />
                  </div>
                )}
              </div>
            )}
</>
  );
}
