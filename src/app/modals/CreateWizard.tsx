import type { ReactNode } from "react";
import { commands } from "../../lib/ipc";
import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { CoreIcon } from "../../components/ui/CoreIcon";
import { Dropdown } from "../../components/ui/Dropdown";
import { has, PUMPKIN_FORK, versionLabel, kindOf } from "../../lib/kinds";
import { tr } from "../../lib/i18n";
import { Skeleton, List, ListRow, SegmentedControl } from "../../components/primitives";
import { isProxy, roughSize, fileSize } from "../../lib/format";
import { compactCount, cores } from "../shared";
import { ImportChoices } from "./Import";
import type { AppController } from "../useAppController";

function Shell({ app, children, note, action }: { app: AppController; children: ReactNode; note?: ReactNode; action?: ReactNode }) {
  const { createStep, setCreateStep } = app;
  return (
    <div className="create-dialog">
      <h2 className="create-title">{tr("Create a new server")}</h2>
      <div className="create-body">{children}</div>
      {createStep !== "pick" && (
        <div className="create-foot">
          <span className="consent-note">{note}</span>
          <button type="button" className="button secondary step-back" onClick={() => setCreateStep("pick")}>
            <Icon name="arrow" />
            {tr("Back")}
          </button>
          {action}
        </div>
      )}
    </div>
  );
}

function PickStep({ app }: { app: AppController }) {
  const { createFromModpackFile, packHits, searchPacks, setCreateStep } = app;
  const ways = [
    { icon: "blocks", title: tr("Custom setup"), hint: tr("Start from scratch by picking a server type and version."), go: () => setCreateStep("core") },
    {
      icon: "compass",
      title: tr("Start from a modpack"),
      hint: tr("Pick a Modrinth modpack and use its latest version."),
      go: () => {
        setCreateStep("modpack");
        if (!packHits.length) void searchPacks("");
      },
    },
    { icon: "upload", title: tr("Upload a modpack"), hint: tr("Make a server from a .mrpack file."), go: () => void createFromModpackFile() },
    { icon: "import", title: tr("Import a server"), hint: tr("Bring in a server folder, zip, server jar or SSH server."), go: () => setCreateStep("import") },
  ];
  return (
    <div className="create-ways">
      {ways.map((way) => (
        <button key={way.title} type="button" className="create-way" onClick={way.go}>
          <span className="create-way-mark"><Icon name={way.icon} /></span>
          <span className="create-way-text">
            <strong>{way.title}</strong>
            <small>{way.hint}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

function CoreStep({ app }: { app: AppController }) {
  const { buildsBusy, chooseCore, coreBuilds, createFree, createSnapshots, createWhere, form, loadCoreBuilds, setCreateSnapshots, setCreateWhere, setForm, setVersions, setVersionsBusy, sshHostViews, suggestedName, versions, versionsBusy } = app;
  const hasVersionStep = !!form.core && has(form.core, "versions") && form.version !== PUMPKIN_FORK;
  const pickVersion = (version: string) => {
    if (version === form.version) return;
    setForm({ ...form, version, coreBuild: "" });
    void loadCoreBuilds(form.core, version);
  };
  const kinds = cores.flatMap((core) => {
    const plain = { key: core, core, pinned: undefined as string | undefined, name: core };
    return core === "Pumpkin" ? [plain, { key: "pumpkin-fork", core, pinned: PUMPKIN_FORK, name: tr("PumpkinMC fork") }] : [plain];
  });
  return (
    <div className="create-fields">
      <label className="create-field">
        <span>{tr("Name")}</span>
        <input className="input" value={form.name} placeholder={suggestedName} maxLength={60} onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </label>
      <div className="create-field">
        <span>{tr("Type")}</span>
        <div className="create-chips" role="radiogroup" aria-label={tr("Type")}>
          {kinds.map((one) => {
            const on = form.core === one.core && (one.pinned ? form.version === one.pinned : form.version !== PUMPKIN_FORK);
            return (
              <button type="button" role="radio" aria-checked={on} key={one.key} className={`create-chip ${on ? "on" : ""}`} onClick={() => !on && void chooseCore(one.core, one.pinned)}>
                {on ? <Icon name="check" /> : <CoreIcon core={one.core} />}
                {one.name}
              </button>
            );
          })}
        </div>
      </div>
      {hasVersionStep && (
        <div className="create-field">
          <span className="create-field-head">
            {form.core === "Pumpkin" ? tr("Release") : tr("Minecraft version")}
            {form.core !== "Pumpkin" && (
              <label className="create-toggle">
                {tr("Show versions in development")}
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
          </span>
          <Dropdown
            value={form.version}
            disabled={versionsBusy} why={tr("Loading…")}
            placeholder={versionsBusy ? tr("Loading…") : tr("Choose")}
            search={versions.length > 12 ? tr("Search versions") : undefined}
            options={versions.map((version, index) => ({ value: version, label: versionLabel(version), hint: index === 0 ? tr("Latest") : undefined }))}
            onChange={pickVersion}
          />
        </div>
      )}
      {(buildsBusy || coreBuilds.length > 0) && (
        <div className="create-field">
          <span>{form.core === "Fabric" ? tr("Loader version") : tr("Core build")}</span>
          <Dropdown
            value={form.coreBuild}
            disabled={buildsBusy} why={tr("Loading…")}
            placeholder={buildsBusy ? tr("Loading…") : tr("Choose")}
            search={coreBuilds.length > 12 ? tr("Search builds") : undefined}
            options={coreBuilds.map((build) => ({ value: build.id, label: build.label, hint: build.channel || undefined }))}
            onChange={(coreBuild) => setForm({ ...form, coreBuild })}
          />
        </div>
      )}
      {!onWeb && sshHostViews.length > 0 && (
        <div className="create-field">
          <span>{tr("Create on")}</span>
          <SegmentedControl
            value={createWhere}
            onChange={setCreateWhere}
            options={[{ value: "local", label: tr("Local") }, ...sshHostViews.map((one) => ({ value: one.id, label: one.name }))]}
          />
        </div>
      )}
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
  );
}

function PackStep({ app }: { app: AppController }) {
  const { createFromModpack, creating, packBusy, packHits, packQuery, packSearched, searchPacks, setPackQuery } = app;
  return (
    <div className="create-pack">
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
    </div>
  );
}

export function CreateWizard({ app }: { app: AppController }) {
  const { create, createStep, creating, form, modal, versionsBusy } = app;
  if (modal !== "create") return null;
  const ready = !!form.core && !versionsBusy && (isProxy(form.core) || !!form.version);
  if (createStep === "pick") return <Shell app={app}><PickStep app={app} /></Shell>;
  if (createStep === "modpack")
    return (
      <Shell app={app} note={tr("Pick a pack to create the server right away. Creating it means you accept the Minecraft EULA.")}>
        <PackStep app={app} />
      </Shell>
    );
  if (createStep === "import")
    return (
      <Shell app={app}>
        <ImportChoices app={app} />
      </Shell>
    );
  return (
    <Shell
      app={app}
      note={isProxy(form.core) ? tr("Creating a server means you accept its terms.") : tr("Creating a server means you accept the Minecraft EULA.")}
      action={
          <button className="button primary create-go" disabled={creating || !ready} data-tip={creating ? tr("Wait until it finishes.") : !ready ? tr("Choose a kind and a version first.") : undefined} onClick={() => void create()}>
            <Icon name="plus" />
            {tr("Create")}
          </button>
      }
    >
      <CoreStep app={app} />
    </Shell>
  );
}
