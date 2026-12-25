import { useEffect, useRef, useState, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import type { LauncherContents, LauncherInstance } from "../../lib/bindings";
import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { CoreIcon } from "../../components/ui/CoreIcon";
import { Dropdown } from "../../components/ui/Dropdown";
import { has, PUMPKIN_FORK, versionLabel, kindOf } from "../../lib/kinds";
import { tr, trBack } from "../../lib/i18n";
import { Checkbox, EmptyState, Skeleton, List, ListRow, SegmentedControl } from "../../components/primitives";
import { isProxy, roughSize, fileSize } from "../../lib/format";
import { compactCount, cores } from "../shared";
import { ImportChoices } from "./Import";
import type { AppController } from "../useAppController";

function Shell({ app, children, note, action, onBack }: { app: AppController; children: ReactNode; note?: ReactNode; action?: ReactNode; onBack?: () => void }) {
  const { createStep, setCreateStep } = app;
  return (
    <div className="create-dialog">
      <h2 className="create-title">{tr("Create a new server")}</h2>
      <div className="create-body">{children}</div>
      {createStep !== "pick" && (
        <div className="create-foot">
          <span className="consent-note">{note}</span>
          <button type="button" className="button secondary step-back" onClick={() => (onBack ? onBack() : setCreateStep("pick"))}>
            <Icon name="arrow" />
            {tr("Back")}
          </button>
          {action}
        </div>
      )}
    </div>
  );
}

function WhereField({ app }: { app: AppController }) {
  const { createWhere, setCreateWhere, setSessionOpen, sshHostViews } = app;
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    const added = known.current && sshHostViews.find((one) => !known.current?.has(one.id));
    if (!added) return;
    known.current = null;
    setCreateWhere(added.id);
    setSessionOpen(null);
  }, [sshHostViews, setCreateWhere, setSessionOpen]);
  if (onWeb) return null;
  return (
    <div className="create-field">
      <span>{tr("Create on")}</span>
      <div className="create-where">
        <SegmentedControl
          value={createWhere}
          onChange={setCreateWhere}
          options={[{ value: "local", label: tr("This computer") }, ...sshHostViews.map((one) => ({ value: one.id, label: one.name }))]}
        />
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            known.current = new Set(sshHostViews.map((one) => one.id));
            setSessionOpen({ tab: "ssh", adding: true });
          }}
        >
          <Icon name="plus" />
          {tr("Add SSH server")}
        </button>
      </div>
    </div>
  );
}

function PickStep({ app }: { app: AppController }) {
  const { createFromModpackFile, packHits, searchPacks, setCreateStep } = app;
  const ways = [
    { icon: "blocks", title: tr("Custom setup"), hint: tr("Pick a type and version."), go: () => setCreateStep("core") },
    {
      icon: "compass",
      title: tr("Start from a modpack"),
      hint: tr("Use a Modrinth pack."),
      go: () => {
        setCreateStep("modpack");
        if (!packHits.length) void searchPacks("");
      },
    },
    { icon: "upload", title: tr("Upload a modpack"), hint: tr("From a .mrpack file."), go: () => void createFromModpackFile() },
    ...(onWeb ? [] : [{ icon: "package", title: tr("Modrinth App instance"), hint: tr("Use the mods and world of an instance on this computer."), go: () => setCreateStep("instance") }]),
    { icon: "import", title: tr("Import a server"), hint: tr("Folder, zip, jar or SSH."), go: () => setCreateStep("import") },
  ];
  return (
    <div className="create-fields">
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
      <WhereField app={app} />
    </div>
  );
}

function CoreStep({ app }: { app: AppController }) {
  const { buildsBusy, chooseCore, coreBuilds, createFree, createSnapshots, createWhere, form, loadCoreBuilds, setCreateSnapshots, setForm, setVersions, setVersionsBusy, suggestedName, versions, versionsBusy } = app;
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
      {(hasVersionStep || !form.core) && (
      <div className="create-field">
          <span className="create-field-head">
            {form.core === "Pumpkin" ? tr("Release") : tr("Minecraft version")}
            {hasVersionStep && form.core !== "Pumpkin" && (
              <label className="create-toggle">
                {tr("Dev versions")}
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
          {hasVersionStep ? (
            <Dropdown
              value={form.version}
              disabled={versionsBusy} why={tr("Loading…")}
              placeholder={versionsBusy ? tr("Loading…") : tr("Choose")}
              search={versions.length > 12 ? tr("Search versions") : undefined}
              options={versions.map((version, index) => ({ value: version, label: versionLabel(version), hint: index === 0 ? tr("Latest") : undefined }))}
              onChange={pickVersion}
            />
          ) : (
            <Dropdown value="" disabled why={form.core ? undefined : tr("Choose a type first.")} placeholder="-" options={[]} onChange={() => undefined} />
          )}
        </div>
      )}
      {(!form.core || buildsBusy || coreBuilds.length > 0) && (
        <div className="create-field">
          <span>{form.core === "Fabric" ? tr("Loader version") : tr("Core build")}</span>
          <Dropdown
            value={form.coreBuild}
            disabled={buildsBusy || coreBuilds.length === 0} why={buildsBusy ? tr("Loading…") : undefined}
            placeholder={buildsBusy ? tr("Loading…") : coreBuilds.length ? tr("Choose") : "-"}
            search={coreBuilds.length > 12 ? tr("Search builds") : undefined}
            options={coreBuilds.map((build) => ({ value: build.id, label: build.label, hint: build.channel || undefined }))}
            onChange={(coreBuild) => setForm({ ...form, coreBuild })}
          />
        </div>
      )}
      <WhereField app={app} />
      <div className="game-facts">
        <div>
          <span>{tr("Install size")}</span>
          <strong>{form.core && kindOf(form.core).sizeBytes > 0 ? tr("About {0}", [roughSize(kindOf(form.core).sizeBytes)]) : "-"}</strong>
        </div>
        {createWhere === "local" && createFree !== null && (
          <div className={form.core && createFree < kindOf(form.core).sizeBytes * 1.2 ? "warn" : ""}>
            <span>{tr("Free space")}</span>
            <strong>{fileSize(createFree)}</strong>
          </div>
        )}
        {form.core === "Pumpkin" && (
          <div className="warn">
            <span>{tr("Still in development. Back up your worlds.")}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function PackStep({ app }: { app: AppController }) {
  const { createFromModpack, creating, packBusy, packHits, packQuery, packSearched, searchPacks, setPackQuery } = app;
  return (
    <div className="create-pack">
      <WhereField app={app} />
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

const NEW_WORLD = "";

function InstanceMark({ icon }: { icon: string | null }) {
  return icon ? <img className="pack-icon" src={icon} alt="" /> : <span className="pack-icon"><Icon name="package" /></span>;
}

function InstanceStep({ app }: { app: AppController }) {
  const { createFromLauncher, creating } = app;
  const [all, setAll] = useState<LauncherInstance[] | null>(null);
  const [picked, setPicked] = useState<LauncherInstance | null>(null);
  const [inside, setInside] = useState<LauncherContents | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [world, setWorld] = useState(NEW_WORLD);
  const [trouble, setTrouble] = useState("");

  useEffect(() => {
    let gone = false;
    commands.listLauncherInstances().then(
      (found) => !gone && setAll(found),
      (cause) => !gone && setTrouble(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (!picked) return;
    let gone = false;
    commands.readLauncherInstance(picked.id).then(
      (found) => {
        if (gone) return;
        setInside(found);
        setChosen(new Set(found.mods.filter((one) => one.server).map((one) => one.file)));
      },
      (cause) => !gone && setTrouble(trBack(String(cause))),
    );
    return () => {
      gone = true;
    };
  }, [picked]);

  const leave = () => {
    setPicked(null);
    setInside(null);
    setWorld(NEW_WORLD);
    setTrouble("");
  };
  const toggle = (file: string) =>
    setChosen((was) => {
      const next = new Set(was);
      if (!next.delete(file)) next.add(file);
      return next;
    });

  if (!picked)
    return (
      <Shell app={app}>
        {trouble ? (
          <EmptyState icon="alert" title={tr("The Modrinth App's instances could not be read.")} hint={trouble} />
        ) : !all ? (
          <div className="pack-skeletons">{[1, 2, 3, 4].map((k) => <Skeleton height={56} key={k} />)}</div>
        ) : all.length ? (
          <List className="pack-list">
            {all.map((one) => (
              <ListRow
                key={one.id}
                disabled={!one.core}
                onClick={() => setPicked(one)}
                leading={<InstanceMark icon={one.icon} />}
                title={one.name}
                subtitle={one.core ? `${one.core} ${one.version}` : tr("Only Fabric, NeoForge, Forge and vanilla instances can become a server.")}
              />
            ))}
          </List>
        ) : (
          <EmptyState icon="package" title={tr("No instances found")} hint={tr("Install an instance in the Modrinth App and it shows up here.")} />
        )}
      </Shell>
    );

  const groups = inside
    ? [
        { key: "server", title: tr("Works on a server"), mods: inside.mods.filter((one) => one.server) },
        { key: "game", title: tr("Only for the game"), mods: inside.mods.filter((one) => !one.server) },
      ].filter((one) => one.mods.length)
    : [];
  return (
    <Shell
      app={app}
      onBack={leave}
      note={tr("Creating accepts the Minecraft EULA.")}
      action={
        <button
          type="button"
          className="button primary create-go"
          disabled={creating || !inside}
          data-tip={creating ? tr("Wait until it finishes.") : !inside ? tr("Loading…") : undefined}
          onClick={() => void createFromLauncher(picked, [...chosen], world)}
        >
          <Icon name="plus" />
          {tr("Create")}
        </button>
      }
    >
      <div className="create-fields">
        <div className="create-instance">
          <InstanceMark icon={picked.icon} />
          <div>
            <strong>{picked.name}</strong>
            <small>{picked.core} {picked.version}</small>
          </div>
        </div>
        {trouble ? (
          <EmptyState icon="alert" title={tr("This instance could not be read.")} hint={trouble} />
        ) : !inside ? (
          <div className="pack-skeletons">{[1, 2, 3, 4].map((k) => <Skeleton height={44} key={k} />)}</div>
        ) : (
          <>
            {inside.worlds.length > 0 && (
              <div className="create-field">
                <span>{tr("World")}</span>
                <Dropdown
                  value={world}
                  options={[{ value: NEW_WORLD, label: tr("New world") }, ...inside.worlds.map((name) => ({ value: name, label: name }))]}
                  onChange={setWorld}
                />
              </div>
            )}
            <WhereField app={app} />
            {inside.guessed && <p className="muted create-guess">{tr("Modrinth could not be reached, so some mods may be sorted wrongly.")}</p>}
            {groups.map((group) => (
              <div className="create-field" key={group.key} role="group" aria-label={group.title}>
                <span>{group.title}</span>
                <div className="create-mods">
                  {group.mods.map((one) => (
                    <Checkbox
                      key={one.file}
                      checked={chosen.has(one.file)}
                      onChange={() => toggle(one.file)}
                      label={<span className="create-mod"><strong>{one.name}</strong><small>{one.version || one.file}</small></span>}
                    />
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </Shell>
  );
}

export function CreateWizard({ app }: { app: AppController }) {
  const { create, createStep, creating, form, modal, versionsBusy } = app;
  if (modal !== "create") return null;
  const ready = !!form.core && !versionsBusy && (isProxy(form.core) || !!form.version);
  if (createStep === "pick") return <Shell app={app}><PickStep app={app} /></Shell>;
  if (createStep === "modpack")
    return (
      <Shell app={app} note={tr("Picking a pack creates the server and accepts the Minecraft EULA.")}>
        <PackStep app={app} />
      </Shell>
    );
  if (createStep === "instance") return <InstanceStep app={app} />;
  if (createStep === "import")
    return (
      <Shell app={app}>
        <ImportChoices app={app} />
      </Shell>
    );
  return (
    <Shell
      app={app}
      note={isProxy(form.core) ? tr("Creating accepts its terms.") : tr("Creating accepts the Minecraft EULA.")}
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
