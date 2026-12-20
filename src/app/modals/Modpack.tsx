import { Icon } from "../../components/ui/Icon";
import { tr, trBack } from "../../lib/i18n";
import { isOff } from "../../lib/format";
import { packFitsServer } from "../shared";
import type { AppController } from "../useAppController";

export function ModpackModal({ app }: { app: AppController }) {
  const { cfPack, exportMrpack, importCfPack, importMrpack, includeClientOnlyMods, modal, mrpackEntries, mrpackPath, openExternal, pickMrpackFile, selected, setCfPack, setIncludeClientOnlyMods, setMrpackEntries } = app;
  return (
<>
{modal === "mrpack" && (
              <>
                <h2>{tr("Modpack")}</h2>
                <p className="modal-copy">
                  <b>Modrinth(.mrpack)</b>{tr(": downloads mods too,")}<b> CurseForge(.zip)</b>{tr(": extracts settings only.")}</p>
                <div className="mrpack-page">
            <section className="mrpack-panel">
              <div>
                <strong>{tr("From a local file")}</strong>
                <p>{tr("Choose a file you already downloaded.")}</p>
              </div>
              <div className="mrpack-input">
                <button
                  className="path-picker"
                  onClick={() => {
                    setMrpackEntries([]);
                    setCfPack(null);
                    void pickMrpackFile();
                  }}
                >
                  <Icon name="archive" />
                  <span>{mrpackPath || tr("Choose a modpack file (.mrpack · .zip)")}</span>
                </button>
              </div>
              {cfPack && (
                <>
                  <div className="cf-head">
                    <strong>
                      {cfPack.name} {cfPack.version}
                    </strong>
                    <span className="muted">
                      {tr("Minecraft")}{" "}{cfPack.gameVersion}
                      {cfPack.loader ? ` · ${cfPack.loader} ${cfPack.loaderVersion}` : ""}
                      {cfPack.author ? ` · ${cfPack.author}` : ""}
                    </span>
                  </div>
                  {selected && !packFitsServer(cfPack, selected) && (
                    <p className="cf-warn">
                      {tr("This pack is for")}{" "}<b>{cfPack.gameVersion}</b>
                      {cfPack.loader ? ` ${cfPack.loader}` : ""}{tr(" but this server is")}{" "}
                      <b>
                        {selected.version} {selected.core}
                      </b>
                      {tr(". Installing it as is may keep the server from starting.")}</p>
                  )}
                  <div className="mrpack-summary">
                    <span>{tr("Config files")}{" "}{cfPack.overrideCount}{tr("suffix.count")}</span>
                    <span>{tr("Mods in the pack")}{" "}{cfPack.bundledMods}{tr("suffix.count")}</span>
                    <span>{tr("Mods to download manually")}{" "}{cfPack.mods.length}{tr("suffix.count")}</span>
                  </div>
                  <p className="cf-note">
                    {tr("CurseForge lets authors block third-party downloads, so the app doesn't download those mods for you.")}{" "}<b>{tr("Config files and bundled mods are added")}</b>{tr(", the rest are listed so you can download them yourself.")}</p>
                  {cfPack.mods.length > 0 && (
                    <div className="cf-mods">
                      {cfPack.mods.slice(0, 40).map((one) => (
                        <button
                          key={`${one.project}-${one.file}`}
                          className="cf-mod"
                          onClick={() => void openExternal(one.url)}
                        >
                          <Icon name="arrow" />
                          <span>{one.project}</span>
                          {!one.required && <em>{tr("Select")}</em>}
                        </button>
                      ))}
                      {cfPack.mods.length > 40 && (
                        <span className="muted">
                          {tr("and")}{" "}{cfPack.mods.length - 40}{tr(" — all listed in the text file")}</span>
                      )}
                    </div>
                  )}
                  <button
                    className="button primary"
                    onClick={() => void importCfPack()}
                  >
                    {tr("Import settings")}</button>
                </>
              )}
              {mrpackEntries.length > 0 && (
                <>
                  <div className="mrpack-summary">
                    <span>{tr("Total")}{" "}{mrpackEntries.length}{tr(" files")}</span>
                    <span>
                      {tr("Server")}{" "}
                      {
                        mrpackEntries.filter((entry) =>
                          ["Server", "Server only"].includes(entry.compatibility),
                        ).length
                      }
                      {tr("suffix.count")}</span>
                    <span>
                      {tr("Client only")}{" "}
                      {
                        mrpackEntries.filter(
                          (entry) => entry.compatibility === "Client only",
                        ).length
                      }
                      {tr("suffix.count")}</span>
                    <span>
                      {tr("Needs review")}{" "}
                      {
                        mrpackEntries.filter(
                          (entry) => entry.compatibility === "Needs review",
                        ).length
                      }
                      {tr("suffix.count")}</span>
                    <span>
                      {tr("No download URL")}{" "}
                      {
                        mrpackEntries.filter((entry) => entry.downloadCount === 0)
                          .length
                      }
                      {tr("suffix.count")}</span>
                  </div>
                  <label className="mrpack-option">
                    <input
                      type="checkbox"
                      checked={includeClientOnlyMods}
                      onChange={(event) =>
                        setIncludeClientOnlyMods(event.target.checked)
                      }
                    />
                    {tr("Also install client-only mods on the server")}</label>
                  <div className="mrpack-preview">
                    {mrpackEntries.slice(0, 30).map((entry) => (
                      <p
                        key={entry.path}
                        className={
                          entry.compatibility === "Client only"
                            ? "client-only"
                            : ""
                        }
                      >
                        <code>{entry.path}</code>
                        <span>{trBack(entry.compatibility)}</span>
                      </p>
                    ))}
                    {mrpackEntries.length > 30 && (
                      <p className="muted">
                        {tr("…more")}{" "}{mrpackEntries.length - 30}{tr(" files")}</p>
                    )}
                  </div>
                  <button
                    className="button primary"
                    disabled={
                      !isOff(selected?.status) ||
                      mrpackEntries.some((entry) => entry.downloadCount === 0)
                    } data-tip={(!isOff(selected?.status) || mrpackEntries.some((entry) => entry.downloadCount === 0)) ? (!isOff(selected?.status) ? tr("Stop the server first.") : mrpackEntries.some((entry) => entry.downloadCount === 0) ? tr("Some files have no download link yet.") : undefined) : undefined}
                    onClick={() => void importMrpack()}
                  >
                    {tr("Add modpack")}</button>
                </>
              )}
            </section>
            <section className="addon-panel">
              <div>
                <strong>{tr("Export as .mrpack")}</strong>
                <p>{tr("Bundles installed mods into a single modpack file.")}</p>
              </div>
              <div className="addon-actions">
                <button
                  className="button secondary"
                  onClick={() => void exportMrpack()}
                >
                  <Icon name="archive" />
                  {tr("Export")}</button>
              </div>
            </section>
                </div>
              </>
            )}
</>
  );
}
