
import { safeHtml } from "../lib/safeHtml";
import { onWeb, onMonolink } from "../lib/bridge";
import { Icon } from "../components/ui/Icon";
import { addonKind } from "../lib/kinds";
import { DatapackPanel } from "../components/panels/DatapackPanel";
import { tr } from "../lib/i18n";
import { EmptyState, SegmentedControl, List, ListRow } from "../components/primitives";
import { date, relativeTime } from "../lib/format";
import { CATALOG_CATEGORIES, GEYSER_CORES, MARKET, compactCount, compareVersions, hasWorlds, isLoaderName, loaderChip, releaseVersions, sideLabel, sortLoaders, versionSpan } from "./shared";
import type { AppController } from "./useAppController";

export function BrowsePage({ app }: { app: AppController }) {
  const { addonCards, addons, browseKind, browseVersionList, browseVersionsOpen, catalogBusy, catalogCategories, catalogEnvironment, catalogHits, catalogLoader, catalogMore, catalogPage, catalogQuery, catalogVersions, cfKeyDraft, cfKeySet, closeProject, getPack, geyserBusy, geyserInstalled, installGeyser, installProgressLabel, installVersion, installWithDependencies, installedProjectIds, installing, marketUpdates, marketUpdating, openBodyLink, openExternal, openProject, packBusy, packGetting, packHits, packSource, projectShown, projectView, saveCfKey, searchCatalog, searchPacks, selected, setBrowseKind, setBrowseOpen, setBrowseVersionsOpen, setCatalogCategories, setCatalogQuery, setCatalogVersions, setCfKeyDraft, setModal, setNotice, setPackHits, setPackSource, setProjectShown, setProjectView, setShotView, updateMarketPlugins } = app;
  return selected ? (
        <div className="tool-content browse-page">
            {projectView ? (
            <div className="project-page">
              <button className="rail-back page-back" onClick={() => closeProject()}>
                <Icon name="arrow" />
                {tr("Back to list")}</button>
              {(() => {
                const { hit, detail, versions, tab } = projectView;
                const title = detail?.title ?? hit.title;
                const icon = detail?.iconUrl ?? hit.iconUrl;
                const gameVersions = detail?.gameVersions ?? hit.versions;
                const supported = gameVersions.includes(selected.version);
                const newest = gameVersions.length ? [...releaseVersions(gameVersions)].sort(compareVersions).at(-1) : null;
                const isMarket = hit.source === MARKET;
                const marketUpdate = isMarket ? marketUpdates.find((one) => one.projectId === hit.projectId) : undefined;
                const installButton = marketUpdate && !installing.has(hit.projectId) ? (
                  <button className="button primary" disabled={marketUpdating} data-tip={(marketUpdating) ? tr("Wait until it finishes.") : undefined} onClick={() => void updateMarketPlugins([marketUpdate])}>
                    <Icon name="import" />
                    {tr("Update to {0}", [marketUpdate.latest])}</button>
                ) : installedProjectIds.has(hit.projectId) ? (
                  <span className="catalog-done">
                    {tr("Installed")}
                  </span>
                ) : installing.has(hit.projectId) ? (
                  <button className="button secondary installing" disabled>
                    {installProgressLabel(hit.projectId)
                      ? tr("Downloading {0}", [installProgressLabel(hit.projectId)])
                      : tr("Installing…")}</button>
                ) : isMarket && !hit.installable ? (
                  <button className="button secondary" onClick={() => void openExternal(hit.pageUrl)}>
                    <Icon name="external" />
                    {tr("Open its page")}</button>
                ) : (
                  <button className="button primary" onClick={() => void installWithDependencies(hit)}>
                    <Icon name="import" />
                    {tr("Install")}</button>
                );
                const links = detail
                  ? [
                      detail.sourceUrl && { label: tr("Source"), url: detail.sourceUrl, icon: "console" },
                      detail.issuesUrl && { label: tr("Issues"), url: detail.issuesUrl, icon: "alert" },
                      detail.wikiUrl && { label: tr("Wiki"), url: detail.wikiUrl, icon: "file" },
                      detail.discordUrl && { label: "Discord", url: detail.discordUrl, icon: "message" },
                      { label: isMarket ? tr("View on Pumpkin Market") : tr("View on Modrinth"), url: detail.pageUrl, icon: "arrow" },
                    ].filter((one): one is { label: string; url: string; icon: string } => !!one)
                  : [];
                return (
                  <>
                    <header className="pj-head" data-catalog-id={hit.projectId}>
                      {icon ? (
                        <img className="pj-icon" src={icon} alt="" />
                      ) : (
                        <span className="pj-icon empty"><Icon name="archive" /></span>
                      )}
                      <div className="pj-title">
                        <h2>{title}</h2>
                        <p>{detail?.description ?? hit.description}</p>
                      </div>
                      <div className="pj-actions">
                        {supported ? (
                          <span className="catalog-fit ok"><Icon name="check" />{tr("Supports {0}", [selected.version])}</span>
                        ) : newest ? (
                          <span className="catalog-fit warn"><Icon name="alert" />{tr("Up to {0}", [newest])}</span>
                        ) : null}
                        {installButton}
                      </div>
                    </header>
                    <div className="pj-layout">
                    <div className="pj-main">
                    <SegmentedControl
                      className="project-tabs"
                      value={tab}
                      onChange={(next) => setProjectView((now) => (now ? { ...now, tab: next } : now))}
                      options={
                        isMarket
                          ? [
                              { value: "overview", label: tr("Overview") },
                              { value: "gallery", label: `${tr("Gallery")}${detail ? ` ${detail.gallery.length}` : ""}` },
                            ]
                          : [
                              { value: "overview", label: tr("Overview") },
                              { value: "gallery", label: `${tr("Gallery")}${detail ? ` ${detail.gallery.length}` : ""}` },
                              { value: "versions", label: `${tr("Version")}${versions ? ` ${versions.length}` : ""}` },
                              { value: "changelog", label: tr("Changelog") },
                            ]
                      }
                    />
                    <div className={`pj-body pj-${tab}`}>
                      {!detail ? (
                        <div className="catalog-card skeleton project-skeleton" />
                      ) : tab === "overview" ? (
                        detail.bodyHtml ? (
                          <article className="md-body" onClick={openBodyLink} dangerouslySetInnerHTML={{ __html: safeHtml(detail.bodyHtml) }} />
                        ) : (
                          <p className="muted">{tr("No description.")}</p>
                        )
                      ) : tab === "gallery" ? (
                        detail.gallery.length ? (
                          <div className="project-gallery">
                            {detail.gallery.map((shot, index) => (
                              <figure key={shot.url} onClick={() => setShotView({ list: detail.gallery, at: index })}>
                                <img src={shot.url} alt={shot.title ?? ""} loading="lazy" />
                                {(shot.title || shot.description) && (
                                  <figcaption>
                                    {shot.title && <strong>{shot.title}</strong>}
                                    {shot.description && <span>{shot.description}</span>}
                                  </figcaption>
                                )}
                              </figure>
                            ))}
                          </div>
                        ) : (
                          <EmptyState icon="map" title={tr("The gallery is empty.")} />
                        )
                      ) : tab === "versions" ? (
                        versions?.length ? (
                          <>
                          <List className="project-versions" columns="88px 72px" actionsWidth="150px">
                            {versions.slice(0, projectShown).map((one) => (
                              <ListRow
                                className={one.fits ? "" : "dim"}
                                key={one.id}
                                title={
                                  <>
                                    {one.name}
                                    <span className={`chip subtle pv-${one.channel}`}>{one.channel}</span>
                                    {one.fits && addons.some((have) => addonCards[have.fileName]?.projectId === hit.projectId && have.version === one.name) && <span className="chip subtle">{tr("Now")}</span>}
                                  </>
                                }
                                subtitle={
                                  <>
                                    <span className="pv-games">{versionSpan(one.gameVersions)}</span>
                                    <span className="catalog-loaders">{one.loaders.map(loaderChip)}</span>
                                  </>
                                }
                                meta={[
                                  <span key="when" className="pv-meta" data-tip={date(Math.floor(Date.parse(one.published) / 1000))}>{relativeTime(Math.floor(Date.parse(one.published) / 1000))}</span>,
                                  <span key="dl" className="pv-meta"><Icon name="import" />{compactCount(one.downloads)}</span>,
                                ]}
                                actions={
                                <button
                                  className="button secondary small"
                                  disabled={!one.fits || installing.has(hit.projectId)}
                                  data-tip={one.fits ? undefined : tr("Not compatible with this server ({0} · {1}).", [selected.core, selected.version])}
                                  onClick={() => void installVersion(hit, one)}
                                >
                                  {installedProjectIds.has(hit.projectId) ? tr("Use this version") : tr("Install")}</button>
                                }
                              />
                            ))}
                          </List>
                            {versions.length > projectShown && (
                              <button className="button ghost small project-more" onClick={() => setProjectShown((n) => n + 40)}>
                                {tr("More ({0})", [versions.length - projectShown])}
                              </button>
                            )}
                          </>
                        ) : (
                          <EmptyState icon="tag" title={versions ? tr("No versions listed.") : tr("Searching…")} />
                        )
                      ) : versions?.some((one) => one.changelogHtml) ? (
                        <div className="project-changelog">
                          {versions.filter((one) => one.changelogHtml).slice(0, projectShown).map((one) => (
                            <section key={one.id}>
                              <h3>
                                {one.name}
                                <span className={`chip subtle pv-${one.channel}`}>{one.channel}</span>
                                <small>{relativeTime(Math.floor(Date.parse(one.published) / 1000))}</small>
                              </h3>
                              <article className="md-body" onClick={openBodyLink} dangerouslySetInnerHTML={{ __html: safeHtml(one.changelogHtml) }} />
                            </section>
                          ))}
                          {versions.filter((one) => one.changelogHtml).length > projectShown && (
                            <button className="button ghost small project-more" onClick={() => setProjectShown((n) => n + 40)}>
                              {tr("More ({0})", [versions.filter((one) => one.changelogHtml).length - projectShown])}
                            </button>
                          )}
                        </div>
                      ) : (
                        <EmptyState icon="file" title={tr("No changelog provided.")} />
                      )}
                    </div>
                    </div>
                    <aside className="pj-side" aria-label={tr("About this project")}>
                      <section>
                        <h4>{tr("Compatibility")}</h4>
                        <div className="pj-chips catalog-loaders">
                          {sortLoaders(detail?.loaders ?? hit.loaders, selected.core).map(loaderChip)}
                        </div>
                        {gameVersions.length > 0 && <p className="pj-line"><Icon name="tag" />{versionSpan(gameVersions)}</p>}
                        {detail && sideLabel(detail) && (
                          <p className="pj-line">
                            <Icon name={sideLabel(detail)!.icon} />
                            {sideLabel(detail)!.text}
                          </p>
                        )}
                      </section>
                      <section>
                        <h4>{tr("Details")}</h4>
                        <dl className="pj-facts">
                          {((detail?.team.length ?? 0) > 0 || hit.author) && (
                            <div><dt>{tr("By")}</dt><dd>{(detail?.team.length ?? 0) > 0 ? detail!.team.join(", ") : hit.author}</dd></div>
                          )}
                          {(detail?.downloads ?? hit.downloads) != null && <div><dt>{tr("Downloads")}</dt><dd>{compactCount(detail?.downloads ?? hit.downloads ?? 0)}</dd></div>}
                          {(detail?.followers ?? hit.follows) != null && <div><dt>{tr("Followers")}</dt><dd>{compactCount(detail?.followers ?? hit.follows ?? 0)}</dd></div>}
                          {detail?.updated && (
                            <div><dt>{tr("Updated")}</dt><dd data-tip={date(Math.floor(Date.parse(detail.updated) / 1000))}>{relativeTime(Math.floor(Date.parse(detail.updated) / 1000))}</dd></div>
                          )}
                          {detail?.license && <div><dt>{tr("License")}</dt><dd>{detail.license}</dd></div>}
                        </dl>
                      </section>
                      {(detail?.categories ?? []).some((one) => !isLoaderName(one)) && (
                        <section>
                          <h4>{tr("Categories")}</h4>
                          <div className="pj-chips">
                            {(detail?.categories ?? []).filter((one) => !isLoaderName(one)).map((one) => {
                              const known = CATALOG_CATEGORIES.find((row) => row.id === one);
                              return <span className="chip subtle" key={one}>{known ? tr(known.label) : one}</span>;
                            })}
                          </div>
                        </section>
                      )}
                      {links.length > 0 && (
                        <section>
                          <h4>{tr("Links")}</h4>
                          <div className="pj-links">
                            {links.map((one) => (
                              <button type="button" className="pj-link" key={one.url} onClick={() => void openExternal(one.url)}>
                                <Icon name={one.icon} />
                                <span>{one.label}</span>
                                <Icon name="external" />
                              </button>
                            ))}
                          </div>
                        </section>
                      )}
                    </aside>
                    </div>
                  </>
                );
              })()}
            </div>
            ) : (
            <>
            <div className="browse-head">
              <button
                type="button"
                className="browse-back"
                aria-label={tr("Back")}
                data-tip={tr("Back")}
                onClick={() => setBrowseOpen(false)}
              >
                <Icon name="arrow-left" />
              </button>
              <h2>
                {browseKind === "modpack"
                  ? tr("Browse modpacks")
                  : browseKind === "datapack"
                    ? tr("Browse datapacks")
                  : selected.core === "Pumpkin"
                    ? tr("Pumpkin Market")
                  : addonKind(selected.core) === "plugin"
                    ? tr("Browse plugins")
                    : tr("Browse mods")}
              </h2>
              <form
                className="search browse-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (browseKind === "modpack") {
                    void searchPacks(catalogQuery);
                    return;
                  }
                  if (browseKind === "datapack") return;
                  void searchCatalog(catalogQuery, 0);
                }}
              >
                <Icon name="search" />
                <input
                  autoFocus
                  value={catalogQuery}
                  placeholder={browseKind === "modpack" ? tr("Search modpacks by name") : browseKind === "datapack" ? tr("Search datapacks by name") : tr("Search by name or function · leave empty for popular results")}
                  onChange={(event) => setCatalogQuery(event.target.value)}
                />
              </form>
            </div>
            {hasWorlds(selected.core) && selected.core !== "Pumpkin" && (
            <div className="extras-tabs browse-kinds">
              {[
                { id: "addon" as const, label: addonKind(selected.core) === "plugin" ? tr("Plugins") : tr("Mods") },
                ...(addonKind(selected.core) === "plugin" ? [] : [{ id: "modpack" as const, label: tr("Modpack") }]),
                { id: "datapack" as const, label: tr("Datapacks") },
              ].map((one) => (
                <button
                  key={one.id}
                  className={browseKind === one.id ? "chosen" : ""}
                  onClick={() => {
                    setBrowseKind(one.id);
                    if (one.id === "modpack" && !packHits.length) {
                      void searchPacks("");
                    }
                  }}
                >
                  {one.label}
                </button>
              ))}
            </div>
            )}
            {browseKind === "addon" && GEYSER_CORES.includes(selected.core) && (
              <div className="browse-bedrock">
                <span>
                  <strong>{tr("Bedrock players")}</strong>
                  {geyserInstalled
                    ? tr("Geyser and Floodgate are installed. Bedrock players join on this server's address, port 19132 (UDP). Open that port too if friends join from outside.")
                    : tr("Geyser lets phones, consoles and Windows Bedrock join this server; Floodgate lets them in without a Java account. Older server versions get ViaVersion too.")}
                </span>
                {geyserInstalled ? (
                  <span className="browse-bedrock-done"><Icon name="check" />{tr("Installed")}</span>
                ) : (
                  <button type="button" className="button small secondary" disabled={geyserBusy} data-tip={(geyserBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void installGeyser()}>
                    <Icon name={geyserBusy ? "clock" : "import"} />
                    {geyserBusy ? tr("Installing…") : tr("Add Geyser + Floodgate")}
                  </button>
                )}
              </div>
            )}
            {browseKind === "datapack" ? (
              <DatapackPanel serverId={selected.id} query={catalogQuery} onNotice={setNotice} />
            ) : browseKind === "modpack" ? (
              <div className="browse-main packs">
                {!onWeb && !onMonolink && (
                  <div className="pack-source">
                    <SegmentedControl
                      value={packSource}
                      onChange={(next) => {
                        setPackSource(next);
                        setPackHits([]);
                        if (next === "ftb" && !cfKeySet) return;
                        void searchPacks(catalogQuery, next);
                      }}
                      options={[
                        { value: "modrinth", label: "Modrinth" },
                        { value: "ftb", label: tr("FTB (CurseForge)") },
                      ]}
                    />
                    {packSource === "ftb" && cfKeySet && (
                      <button type="button" className="button ghost small" onClick={() => void saveCfKey("")}>
                        {tr("Remove CurseForge key")}
                      </button>
                    )}
                  </div>
                )}
                {packSource === "ftb" && !cfKeySet ? (
                  <div className="cf-key">
                    <strong>{tr("FTB packs need a CurseForge API key")}</strong>
                    <p>
                      {tr("CurseForge only lets apps search and download with a key of your own. It's free:")}
                    </p>
                    <ol>
                      <li>{tr("Sign in at console.curseforge.com with a CurseForge account.")}</li>
                      <li>{tr("Open API keys, and copy your key.")}</li>
                      <li>{tr("Paste it here. It's sealed on this PC and only sent to CurseForge.")}</li>
                    </ol>
                    <form
                      className="cf-key-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (cfKeyDraft.trim()) void saveCfKey(cfKeyDraft);
                      }}
                    >
                      <input
                        type="password"
                        autoComplete="off"
                        value={cfKeyDraft}
                        aria-label={tr("CurseForge API key")}
                        placeholder={tr("CurseForge API key")}
                        onChange={(event) => setCfKeyDraft(event.target.value)}
                      />
                      <button type="submit" className="button primary small" disabled={!cfKeyDraft.trim()} data-tip={(!cfKeyDraft.trim()) ? tr("Fill this in first.") : undefined}>
                        {tr("Save key")}
                      </button>
                      <button type="button" className="button ghost small" onClick={() => void openExternal("https://console.curseforge.com/")}>
                        <Icon name="external" />{tr("Open CurseForge console")}
                      </button>
                    </form>
                  </div>
                ) : packBusy ? (
                  <div className="catalog-grid">
                    {[1, 2, 3, 4].map((k) => <div className="catalog-card skeleton" key={k} />)}
                  </div>
                ) : packHits.length ? (
                  <div className="catalog-grid">
                    {packHits.map((hit) => (
                      <article className="catalog-card" key={hit.projectId}>
                        {hit.iconUrl ? (
                          <img className="catalog-icon" src={hit.iconUrl} alt="" loading="lazy" />
                        ) : (
                          <span className="catalog-icon empty"><Icon name="archive" /></span>
                        )}
                        <div className="catalog-main">
                          <div className="catalog-title">
                            <strong>{hit.title}</strong>
                            {hit.author && <span>{tr("by {0}", [hit.author])}</span>}
                          </div>
                          <p>{hit.description}</p>
                          <div className="catalog-facts">
                            {hit.downloads != null && <span><Icon name="import" />{compactCount(hit.downloads)}</span>}
                            {hit.follows != null && <span><Icon name="heart" />{compactCount(hit.follows)}</span>}
                          </div>
                        </div>
                        <div className="catalog-side">
                          <span />
                          <button
                            className="button primary small"
                            disabled={!!packGetting} data-tip={(packGetting) ? tr("Wait until it finishes.") : undefined}
                            onClick={() => {
                              setBrowseOpen(false);
                              setModal("mrpack");
                              void getPack(hit);
                            }}
                          >
                            {packGetting === hit.projectId ? tr("Downloading…") : tr("Download")}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <EmptyState icon="search" title={tr("No matching modpack found.")} />
                )}
              </div>
            ) : (
            <div className={`browse-body ${selected.core === "Pumpkin" ? "solo" : ""}`}>
              {selected.core !== "Pumpkin" && (
              <aside className="browse-rail">
                <div className="rail-group">
                  <h4>{tr("Category")}</h4>
                  <button
                    className={`rail-pill ${catalogCategories.length === 0 ? "on" : ""}`}
                    onClick={() => { setCatalogCategories([]); void searchCatalog(catalogQuery, 0, []); }}
                  >
                    <Icon name="grid" />{tr("All")}
                  </button>
                  {CATALOG_CATEGORIES.map((one) => (
                    <button
                      key={one.id}
                      className={`rail-pill ${catalogCategories[0] === one.id ? "on" : ""}`}
                      onClick={() => { setCatalogCategories([one.id]); void searchCatalog(catalogQuery, 0, [one.id]); }}
                    >
                      <Icon name={one.icon} />{tr(one.label)}
                    </button>
                  ))}
                </div>
                <div className="rail-group">
                  <h4>{tr("Version")}</h4>
                  <div className={`rail-versions ${browseVersionsOpen ? "open" : ""}`}>
                    {(browseVersionsOpen ? browseVersionList : browseVersionList.slice(0, 8)).map((version) => {
                      const on = catalogVersions.includes(version);
                      return (
                        <label key={version} className={on ? "on" : ""}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => {
                              const next = on ? catalogVersions.filter((one) => one !== version) : [...catalogVersions, version];
                              setCatalogVersions(next);
                              void searchCatalog(catalogQuery, 0, catalogCategories, catalogEnvironment, next, catalogLoader);
                            }}
                          />
                          <span>{version}</span>
                          {version === selected.version && <small>{tr("this server")}</small>}
                        </label>
                      );
                    })}
                  </div>
                  {browseVersionList.length > 8 && (
                    <button className="button ghost small rail-more" onClick={() => setBrowseVersionsOpen((open) => !open)}>
                      {browseVersionsOpen ? tr("Collapse") : tr("More ({0})", [browseVersionList.length - 8])}
                    </button>
                  )}
                </div>
              </aside>
              )}
              <div className="browse-main">
                {catalogBusy ? (
                  <div className="catalog-grid">
                    {[1, 2, 3, 4].map((n) => <div className="catalog-card skeleton" key={n} />)}
                  </div>
                ) : catalogHits.length ? (
                  <div className="catalog-grid">
                    {catalogHits.map((item) => {
                      const supported = item.versions.includes(selected.version);
                      const newest = item.versions.length ? [...releaseVersions(item.versions)].sort(compareVersions).at(-1) : null;
                      return (
                        <article
                          className="catalog-card opens"
                          key={`${item.source}-${item.projectId}`}
                          data-catalog-id={item.projectId}
                          onClick={(event) => {
                            if ((event.target as HTMLElement).closest("button, a")) return;
                            void openProject(item);
                          }}
                        >
                          {item.iconUrl ? (
                            <img className="catalog-icon" src={item.iconUrl} alt="" loading="lazy" />
                          ) : (
                            <span className="catalog-icon empty"><Icon name="archive" /></span>
                          )}
                          <div className="catalog-main">
                            <div className="catalog-title">
                              <strong>{item.title}</strong>
                              {item.author && <span>{tr("by {0}", [item.author])}</span>}
                            </div>
                            <p>{item.description}</p>
                            <div className="catalog-facts">
                              {item.downloads != null && <span data-tip={tr("Downloads")}><Icon name="import" />{compactCount(item.downloads)}</span>}
                              {item.follows != null && <span data-tip={tr("Followers")}><Icon name="heart" />{compactCount(item.follows)}</span>}
                              {item.updatedAt != null && <span data-tip={date(item.updatedAt)}><Icon name="clock" />{relativeTime(item.updatedAt)}</span>}
                              {item.versions.length > 0 && <span data-tip={tr("Minecraft versions")}><Icon name="layers" />{versionSpan(item.versions)}</span>}
                            </div>
                            {item.loaders.length > 0 && (
                              <div className="catalog-loaders">
                                {sortLoaders(item.loaders, selected.core).slice(0, 5).map(loaderChip)}
                                {item.loaders.length > 5 && <b>+{item.loaders.length - 5}</b>}
                              </div>
                            )}
                          </div>
                          <div className="catalog-side">
                            {supported ? (
                              <span className="catalog-fit ok"><Icon name="check" />{tr("Supports {0}", [selected.version])}</span>
                            ) : newest ? (
                              <span className="catalog-fit warn"><Icon name="alert" />{tr("Up to {0}", [newest])}</span>
                            ) : (
                              <span />
                            )}
                            {installedProjectIds.has(item.projectId) ? (
                              <span className="catalog-done">
                                <Icon name="check" />
                                {tr("Installed")}
                              </span>
                            ) : installing.has(item.projectId) ? (
                              <button className="button secondary small installing" disabled>
                                {installProgressLabel(item.projectId)
                                  ? tr("Downloading {0}", [installProgressLabel(item.projectId)])
                                  : tr("Installing…")}</button>
                            ) : item.installable ? (
                              <button
                                className="button primary small"
                                onClick={() => void installWithDependencies(item)}
                              >
                                {tr("Install")}</button>
                            ) : (
                              <button
                                className="button ghost small"
                                onClick={() => void openExternal(item.pageUrl)}
                              >
                                {tr("Open page")}</button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <EmptyState
                    icon="search"
                    title={tr("No matching items found.")}
                    hint={tr("Try a shorter search or broaden the version and category filters on the left.")}
                  />
                )}
                <div className="browse-pager">
                  <button
                    className="button ghost small"
                    disabled={catalogPage === 0 || catalogBusy} data-tip={(catalogPage === 0 || catalogBusy) ? (catalogBusy ? tr("Wait until it finishes.") : catalogPage === 0 ? tr("This is the first page.") : undefined) : undefined}
                    onClick={() => void searchCatalog(catalogQuery, catalogPage - 1)}
                  >
                    {tr("Previous")}</button>
                  <span>{catalogPage + 1}{tr("suffix.page")}</span>
                  <button
                    className="button ghost small"
                    disabled={!catalogMore || catalogBusy} data-tip={(!catalogMore || catalogBusy) ? (catalogBusy ? tr("Wait until it finishes.") : !catalogMore ? tr("This is the last page.") : undefined) : undefined}
                    onClick={() => void searchCatalog(catalogQuery, catalogPage + 1)}
                  >
                    {tr("Next")}</button>
                </div>
              </div>
            </div>
            )}
            </>
            )}
        </div>
  ) : null;
}
