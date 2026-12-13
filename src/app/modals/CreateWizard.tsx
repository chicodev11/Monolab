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

export function CreateWizard({ app }: { app: AppController }) {
  const { buildsBusy, chooseCore, coreBuilds, create, createFree, createFromJar, createSnapshots, createStep, createWhere, creating, form, loadCoreBuilds, modal, packHits, searchPacks, setCreateSnapshots, setCreateStep, setCreateWhere, setForm, setVersions, setVersionsBusy, sshHostViews, suggestedName, versions, versionsBusy } = app;
  if (modal !== "create" || createStep === "modpack") return null;
  const hasVersionStep = !!form.core && has(form.core, "versions") && form.version !== PUMPKIN_FORK;
  const where = createWhere === "local" ? tr("Local") : sshHostViews.find((one) => one.id === createWhere)?.name ?? createWhere;
  const ready = !!form.core && !versionsBusy && (isProxy(form.core) || !!form.version);
  const pickVersion = (version: string) => {
    if (version === form.version) return;
    setForm({ ...form, version, coreBuild: "" });
    void loadCoreBuilds(form.core, version);
  };
  return (
    <div className="create-flow create-wizard wb-create">
      <div className="wizard-body">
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
        <section className="wb-create-part">
          <h3>{tr("Type")}</h3>
          <div className="core-rows">
            {cores
              .flatMap((core) => {
                const plain = { key: core, core, pinned: undefined as string | undefined, name: core, kind: coreInfo[core]?.kind };
                return core === "Pumpkin" ? [plain, { key: "pumpkin-fork", core, pinned: PUMPKIN_FORK, name: tr("PumpkinMC fork"), kind: tr("Fork") }] : [plain];
              })
              .map((one) => {
                const on = form.core === one.core && (one.pinned ? form.version === one.pinned : form.version !== PUMPKIN_FORK);
                return (
                  <button type="button" key={one.key} className={`core-row ${on ? "on" : ""}`} aria-pressed={on} onClick={() => !on && void chooseCore(one.core, one.pinned)}>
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
            <button
              type="button"
              className="button ghost small"
              onClick={() => {
                setCreateStep("modpack");
                if (!packHits.length) void searchPacks("");
              }}
            >
              <Icon name="package" />
              {tr("From a modpack")}
            </button>
          </div>
        </section>
        {form.core && (
          <section className="wb-create-part">
            <h3>{tr("Details")}</h3>
            <dl className="wb-summary">
              <div><dt>{tr("Name")}</dt><dd>{shownServerName(suggestedName)}</dd></div>
              {hasVersionStep && (
                <div>
                  <dt>{form.core === "Pumpkin" ? tr("Release") : tr("Minecraft version")}</dt>
                  <dd className="wb-summary-pick">
                    {form.core !== "Pumpkin" && (
                      <label className="wb-toggle small">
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
                    <Dropdown
                      value={form.version}
                      disabled={versionsBusy} why={tr("Loading…")}
                      placeholder={versionsBusy ? tr("Loading…") : tr("Choose")}
                      search={versions.length > 12 ? tr("Search versions") : undefined}
                      options={versions.map((version, index) => ({ value: version, label: versionLabel(version), hint: index === 0 ? tr("Latest") : undefined }))}
                      onChange={pickVersion}
                    />
                  </dd>
                </div>
              )}
              {!hasVersionStep && form.version && form.version !== "latest" && (
                <div><dt>{tr("Release")}</dt><dd>{versionLabel(form.version)}</dd></div>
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
            {(kindOf(form.core).sizeBytes > 0 || (createWhere === "local" && createFree !== null)) && (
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
          </section>
        )}
      </div>
      <div className="wizard-foot">
        <span className="consent-note">{isProxy(form.core) ? tr("Creating a server means you accept its terms.") : tr("Creating a server means you accept the Minecraft EULA.")}</span>
        <button className="button primary wb-pill" disabled={creating || !ready} data-tip={creating ? tr("Wait until it finishes.") : !ready ? tr("Choose a kind and a version first.") : undefined} onClick={() => void create()}>
          <Icon name="plus" />
          {tr("Create")}
        </button>
      </div>
    </div>
  );
}
