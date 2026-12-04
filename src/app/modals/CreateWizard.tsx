import { shownServerName } from "../../lib/serverName";
import { commands } from "../../lib/ipc";
import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { coreInfo, CoreIcon } from "../../components/ui/CoreIcon";
import { Dropdown } from "../../components/ui/Dropdown";
import { has, PUMPKIN_FORK, versionLabel, kindOf } from "../../lib/kinds";
import { tr } from "../../lib/i18n";
import { Skeleton, List, ListRow, SegmentedControl } from "../../components/primitives";
import { isProxy, bytes, roughSize, fileSize } from "../../lib/format";
import { compactCount, cores } from "../shared";
import type { AppController } from "../useAppController";

/** New server wizard: the modpack step. */
export function CreateModpackStep({ app }: { app: AppController }) {
  const { createFromModpack, createFromModpackFile, createStep, creating, modal, packBusy, packHits, packQuery, packSearched, searchPacks, setCreateStep, setPackQuery } = app;
  return (
<>
{modal === "create" && createStep === "modpack" && (
              <div className="create-flow">
                <div className="create-flow-head">
                  <button className="button ghost small step-back" onClick={() => setCreateStep("core")}>
                    <Icon name="arrow" />
                    {tr("Back")}
                  </button>
                  <h2>{tr("Create from a modpack")}</h2>
                </div>
                <div className="create-pack-actions">
                  <form
                    className="search inline-search"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void searchPacks();
                    }}
                  >
                    <Icon name="search" />
                    <input autoFocus value={packQuery} placeholder={tr("Search Modrinth modpacks")} onChange={(event) => setPackQuery(event.target.value)} />
                  </form>
                  <button className="button secondary" onClick={() => void createFromModpackFile()}>
                    <Icon name="import" />
                    {tr("From file")}
                  </button>
                </div>
                {packBusy ? (
                  <div className="pack-skeletons">{[1, 2, 3, 4].map((k) => <Skeleton height={56} key={k} />)}</div>
                ) : packHits.length ? (
                  <List className="pack-list">
                    {packHits.map((hit) => (
                      <ListRow
                        key={hit.projectId}
                        disabled={creating}
                        onClick={() => void createFromModpack(hit)}
                        leading={hit.iconUrl ? <img className="pack-icon" src={hit.iconUrl} alt="" loading="lazy" /> : <span className="pack-icon"><Icon name="archive" /></span>}
                        title={hit.title}
                        subtitle={hit.description}
                        meta={hit.downloads != null ? <span className="pack-count"><Icon name="import" />{compactCount(hit.downloads)}</span> : undefined}
                      />
                    ))}
                  </List>
                ) : (
                  <p className="muted tool-empty">{packSearched ? tr("No matching modpack found.") : tr("Type a pack name and press Enter.")}</p>
                )}
                <p className="consent-note">{tr("Pick a pack to create the server right away. Creating it means you accept the Minecraft EULA.")}</p>
              </div>
            )}
</>
  );
}

/** New server wizard: kind, version and the last checks. */
export function CreateWizard({ app }: { app: AppController }) {
  const { allCores, buildsBusy, chooseCore, coreBuilds, create, createFree, createFromJar, createPage, createSnapshots, createStep, createVersionMore, createVersionQuery, createWhere, creating, form, loadCoreBuilds, modal, packHits, searchPacks, setAllCores, setCreatePage, setCreateSnapshots, setCreateStep, setCreateVersionMore, setCreateVersionQuery, setCreateWhere, setForm, setModal, setVersions, setVersionsBusy, sshHostViews, suggestedName, versions, versionsBusy } = app;
  return (
<>
{modal === "create" && createStep !== "modpack" && (() => {
              const hasVersionStep = !!form.core && has(form.core, "versions") && form.version !== PUMPKIN_FORK;
              const pages: { id: "core" | "finish" | "confirm"; label: string }[] = [
                { id: "core", label: tr("Type") },
                ...(!form.core || hasVersionStep ? [{ id: "finish" as const, label: tr("Version") }] : []),
                { id: "confirm", label: tr("Confirm") },
              ];
              const page = createPage === "finish" && !hasVersionStep && !!form.core ? "confirm" : createPage;
              const at = Math.max(0, pages.findIndex((one) => one.id === page));
              const back = () => setCreatePage(pages[Math.max(0, at - 1)].id);
              const where = createWhere === "local" ? tr("Local") : sshHostViews.find((one) => one.id === createWhere)?.name ?? createWhere;
              const ready = !!form.core && !versionsBusy && (isProxy(form.core) || !!form.version);
              return (
              <div className="create-flow create-wizard wb-create">
                <div className="wb-create-top">
                  {at > 0 && (
                    <button type="button" className="button ghost small wizard-back" onClick={back}>
                      <Icon name="arrow-left" />
                      {tr("Back")}
                    </button>
                  )}
                  <ol className="wizard-steps">
                    {pages.map((one, index) => (
                      <li key={one.id} className={index === at ? "now" : index < at ? "done" : ""}>
                        <button type="button" disabled={index >= at} data-tip={(index >= at) ? tr("Finish the steps before it first.") : undefined} aria-current={index === at ? "step" : undefined} onClick={() => setCreatePage(one.id)}>
                          <b>{index < at ? <Icon name="check" /> : index + 1}</b>
                          {one.label}
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="wizard-body" key={page}>
                  <h1 className="wb-create-title">
                    {page === "core"
                      ? tr("Which server should we make?")
                      : page === "finish"
                        ? tr("Which version?")
                        : tr("Create it like this?")}
                  </h1>
                  {page === "core" && (
                    <>
                      {!onWeb && sshHostViews.length > 0 && (
                        <div className="wizard-where">
                          <span>{tr("Create on")}</span>
                          <SegmentedControl
                            value={createWhere}
                            onChange={setCreateWhere}
                            options={[{ value: "local", label: tr("Local") }, ...sshHostViews.map((one) => ({ value: one.id, label: one.name }))]}
                          />
                        </div>
                      )}
                      {/* What it's for first (L7, L8); every core stays one click away. */}
                      <div className="create-purposes">
                        {[
                          ...(cores.includes("Paper") ? [{ key: "paper", icon: "users", title: tr("Survival with friends"), hint: tr("Paper: fast, and takes plugins."), go: () => { void chooseCore("Paper"); setCreatePage("finish"); } }] : []),
                          ...(cores.includes("Fabric") ? [{ key: "fabric", icon: "puzzle", title: tr("A server with mods"), hint: tr("Fabric, or NeoForge under other types."), go: () => { void chooseCore("Fabric"); setCreatePage("finish"); } }] : []),
                          { key: "modpack", icon: "package", title: tr("Make it from a modpack"), hint: tr("Pick a Modrinth pack; the server is set up from it."), go: () => { setCreateStep("modpack"); if (!packHits.length) void searchPacks(""); } },
                          ...(cores.includes("Velocity") ? [{ key: "proxy", icon: "network", title: tr("Link several servers"), hint: tr("Velocity: one address, players move between servers."), go: () => { void chooseCore("Velocity"); setCreatePage("finish"); } }] : []),
                          ...(createWhere === "local" && !onWeb ? [{ key: "folder", icon: "folder", title: tr("Use a server folder I already have"), hint: tr("Adds it to the list as it is."), go: () => setModal("import") }] : []),
                        ].map((one) => (
                          <button type="button" key={one.key} className="create-purpose" onClick={one.go}>
                            <span className="core-row-mark"><Icon name={one.icon} /></span>
                            <span>
                              <strong>{one.title}</strong>
                              <small>{one.hint}</small>
                            </span>
                          </button>
                        ))}
                      </div>
                      <button type="button" className="button ghost small create-more-cores" aria-expanded={allCores} onClick={() => setAllCores((was) => !was)}>
                        <Icon name="chevron" />
                        {allCores ? tr("Hide other types") : tr("See other types")}
                      </button>
                      {allCores && (
                      <>
                      <div className="core-rows">
                        {cores
                          .flatMap((core) => {
                            const plain = { key: core, core, pinned: undefined as string | undefined, name: core, kind: coreInfo[core]?.kind };
                            // The PumpkinMC fork bundled with Monolab is its own choice, right after Pumpkin.
                            return core === "Pumpkin" ? [plain, { key: "pumpkin-fork", core, pinned: PUMPKIN_FORK, name: tr("PumpkinMC fork"), kind: tr("Fork") }] : [plain];
                          })
                          .map((one) => {
                            const on = form.core === one.core && (one.pinned ? form.version === one.pinned : form.version !== PUMPKIN_FORK);
                            return (
                              <button
                                type="button"
                                key={one.key}
                                className={`core-row ${on ? "on" : ""}`}
                                aria-pressed={on}
                                onClick={() => {
                                  void chooseCore(one.core, one.pinned);
                                  setCreatePage("finish");
                                }}
                              >
                                <span className="core-row-mark"><CoreIcon core={one.core} /></span>
                                <strong className="core-row-name">{one.name}</strong>
                                {one.kind && <em>{one.kind}</em>}
                              </button>
                            );
                          })}
                      </div>
                      <div className="core-more">
                        {createWhere === "local" && (
                          <button type="button" className="button ghost small" onClick={() => void createFromJar()}>
                            <Icon name="folder" />
                            {tr("Make it from a server jar")}
                          </button>
                        )}
                      </div>
                      </>
                      )}
                    </>
                  )}
                  {page === "finish" && (() => {
                    const needle = createVersionQuery.trim().toLowerCase();
                    const found = versions.filter((one) => !needle || one.toLowerCase().includes(needle));
                    const shown = createVersionMore || needle ? found : found.slice(0, 12);
                    return (
                      <div className="wb-version-step">
                        <div className="wb-version-tools">
                        <label className="search wb-search-field wb-version-search">
                          <Icon name="search" />
                          <input
                            value={createVersionQuery}
                            onChange={(event) => setCreateVersionQuery(event.target.value)}
                            placeholder={tr("Search versions")}
                          />
                        </label>
                        {form.core !== "Pumpkin" && (
                          <label className="wb-toggle">
                            <span>{tr("Show versions in development")}</span>
                            <span className="switch">
                              <input
                                type="checkbox"
                                checked={createSnapshots}
                                onChange={(event) => {
                                  const on = event.target.checked;
                                  setCreateSnapshots(on);
                                  setVersionsBusy(true);
                                  void commands
                                    .listCoreVersions(form.core, on)
                                    .then((list) => setVersions(list.length ? list : versions))
                                    .catch(() => {})
                                    .finally(() => setVersionsBusy(false));
                                }}
                              />
                              <span />
                            </span>
                          </label>
                        )}
                        </div>
                        <div className="wb-version-list">
                          {versionsBusy && <p className="muted">{tr("Loading…")}</p>}
                          {!versionsBusy && shown.length > 0 && (
                          <List role="radiogroup" label={tr("Version")}>
                          {shown.map((version) => (
                            <ListRow
                              key={version}
                              selected={form.version === version}
                              mainProps={{ role: "radio", "aria-checked": form.version === version }}
                              onClick={() => {
                                if (version !== form.version) {
                                  setForm({ ...form, version, coreBuild: "" });
                                  void loadCoreBuilds(form.core, version);
                                }
                                setCreatePage("confirm");
                              }}
                              leading={<span className={form.version === version ? "wb-radio on" : "wb-radio"} aria-hidden />}
                              title={versionLabel(version)}
                              meta={version === versions[0] && version !== PUMPKIN_FORK ? <span className="chip subtle">{tr("Latest")}</span> : undefined}
                            />
                          ))}
                          </List>
                          )}
                          {!versionsBusy && found.length === 0 && <p className="muted">{tr("No matching versions.")}</p>}
                          {!versionsBusy && !needle && !createVersionMore && found.length > 12 && (
                            <button type="button" className="wb-version-more" onClick={() => setCreateVersionMore(true)}>
                              {tr("Show more")} · {found.length - 12}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  {page === "confirm" && (
                    <div className="wizard-finish">
                      <div className="wizard-pick">
                        <span className="wizard-pick-mark"><CoreIcon core={form.core} /></span>
                        <span>
                          <strong>{form.version === PUMPKIN_FORK ? tr("PumpkinMC fork") : form.core}</strong>
                          <small>{`Minecraft · ${where}`}</small>
                        </span>
                        <button type="button" className="button ghost small" onClick={back}>
                          {tr("Change")}
                        </button>
                      </div>
                      <dl className="wb-summary">
                        <div><dt>{tr("Name")}</dt><dd>{shownServerName(suggestedName)}</dd></div>
                        {form.version && (
                          <div>
                            <dt>{form.core === "Pumpkin" ? tr("Release") : tr("Minecraft version")}</dt>
                            <dd>{versionLabel(form.version)}{hasVersionStep && <button type="button" className="button ghost small" onClick={() => setCreatePage("finish")}>{tr("Change")}</button>}</dd>
                          </div>
                        )}
                        {(buildsBusy || coreBuilds.length > 0) && (
                          <div>
                            <dt>{form.core === "Fabric" ? tr("Loader version") : tr("Core build")}</dt>
                            <dd className="wb-summary-pick">
                              <Dropdown
                                value={form.coreBuild}
                                disabled={buildsBusy} why={tr("Loading…")}
                                placeholder={buildsBusy ? tr("Loading…") : tr("Choose")}
                                search={coreBuilds.length > 12 ? tr("Search builds") : undefined}
                                options={coreBuilds.map((build) => ({ value: build.id, label: build.label, hint: build.channel || undefined }))}
                                onChange={(coreBuild) => setForm({ ...form, coreBuild })}
                              />
                            </dd>
                          </div>
                        )}
                        <div><dt>{tr("Create on")}</dt><dd>{where}</dd></div>
                        <div><dt>{tr("Memory")}</dt><dd>{bytes(form.maxMemoryMib)}</dd></div>
                      </dl>
                      {form.core && (kindOf(form.core).sizeBytes > 0 || (createWhere === "local" && createFree !== null)) && (
                        <div className="game-facts">
                          {kindOf(form.core).sizeBytes > 0 && (
                            <div>
                              <span>{tr("Install size")}</span>
                              <strong>{tr("About {0}", [roughSize(kindOf(form.core).sizeBytes)])}</strong>
                            </div>
                          )}
                          {createWhere === "local" && createFree !== null && (
                            <div className={createFree < kindOf(form.core).sizeBytes * 1.2 ? "warn" : ""}>
                              <span>{tr("Free space")}</span>
                              <strong>{fileSize(createFree)}</strong>
                            </div>
                          )}
                        </div>
                      )}
                      {form.core === "Pumpkin" && (
                        <p className="create-warn">
                          <Icon name="alert" />
                          <span>{tr("This server is still in development. Don't use it with a world you care about.")}</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <div className="wizard-foot">
                  <span />
                  {page === "confirm" && (
                    <div className="wizard-go">
                      <span className="consent-note">{isProxy(form.core) ? tr("Creating a server means you accept its terms.") : tr("Creating a server means you accept the Minecraft EULA.")}</span>
                      <button className="button primary wb-pill" disabled={creating || !ready} data-tip={(creating || !ready) ? (creating ? tr("Wait until it finishes.") : !ready ? tr("Choose a kind and a version first.") : undefined) : undefined} onClick={() => void create()}>
                        <Icon name="plus" />
                        {tr("Create")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
              );
            })()}
</>
  );
}
