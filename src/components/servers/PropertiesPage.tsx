import { IconMaker } from "../dialogs/IconMaker";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { AutomationHistoryEntry, PropertyInfo } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { date, isOff } from "../../lib/format";
import { has, isProxy } from "../../lib/kinds";
import { pickFiles } from "../../lib/files/pickFile";
import { useServices } from "../../lib/services";
import { holdPage } from "../../lib/ui/leaveGuard";
import { stillMotion } from "../../lib/ui/motion";
import { CATEGORIES, mergeProperties, propertyMatches, propertyMeta, propertyOrder, propertySections, propertyUnit, propertyUsed, starterProperties, type Category, type PropsTab } from "../../lib/files/properties";
import { Button, EmptyState, FilterTabs, SearchField } from "../primitives";
import { Icon } from "../ui/Icon";
import { CoreIcon } from "../ui/CoreIcon";
import { Dropdown } from "../ui/Dropdown";

type Property = Sent<PropertyInfo>;
type AutomationHistory = Sent<AutomationHistoryEntry>;
type PropertiesServer = { name: string; id: string; core: string; status: string; unreachable?: boolean | null; remoteHost?: string | null; panelHost?: string | null };

const isNative = (core: string) => !has(core, "java");

export function PropertiesPage({
  server,
  tab: propsTab,
  onTab: setPropsTab,
  icon,
  onIcon,
  onImport,
  onLaunch,
  startup,
  onRetry,
  reload = 0,
  onRestart,
  guarded = false,
}: {
  server: PropertiesServer;
  tab: PropsTab;
  onTab: (tab: PropsTab) => void;
  icon?: string;
  onIcon: (icon: string) => void;
  onImport?: () => void;
  onLaunch?: () => void;
  startup?: React.ReactNode;
  onRetry?: (host: string) => void;
  reload?: number;
  onRestart?: () => void;
  guarded?: boolean;
}) {
  const { onError, onNotice, call, onWeb } = useServices();
  const [properties, setProperties] = useState<Property[]>([]);
  const [savedProperties, setSavedProperties] = useState<Property[]>([]);
  const [propertyQuery, setPropertyQuery] = useState("");
  const [automationHistory, setAutomationHistory] = useState<AutomationHistory[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [fresh, setFresh] = useState(false);
  const away = !!server.unreachable && !!server.remoteHost;
  const bar = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const dirty = !away && loaded && properties.some((entry) => savedProperties.find((one) => one.key === entry.key)?.value !== entry.value);

  useEffect(() => {
    setHeld(false);
    if (!guarded || !dirty) return;
    return holdPage(() => {
      setHeld(true);
      if (!stillMotion())
        bar.current?.animate(
          [0, -8, 8, -6, 6, -3, 0].map((x) => ({ translate: `${x}px 0` })),
          { duration: 300, easing: "ease-in-out" },
        );
      return false;
    });
  }, [guarded, dirty]);

  useEffect(() => {
    if (away) return;
    let live = true;
    void (async () => {
      try {
        const read = await commands.readServerProperties(server.id);
        if (!live) return;
        const missing = read.length === 0 && !server.remoteHost && !server.panelHost && !isNative(server.core) && !isProxy(server.core);
        const shown = missing ? starterProperties() : read;
        setFresh(missing);
        setProperties(shown);
        setSavedProperties(shown);
        const history = await commands.listAutomationHistory(server.id);
        if (live) setAutomationHistory(history);
      } catch (cause) {
        if (live) onError(String(cause));
      } finally {
        if (live) setLoaded(true);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, away, reload]);

  const [making, setMaking] = useState(false);
  async function saveProperties() {
    let next = properties;
    const ok = await call(async () => {
      if (fresh) {
        const onDisk = await commands.readServerProperties(server.id);
        if (onDisk.length) next = mergeProperties(onDisk, properties, savedProperties);
      }
      await commands.saveServerProperties(server.id, next);
    }, tr("Settings saved!"));
    if (ok) {
      setFresh(false);
      setProperties(next);
      setSavedProperties(next);
    }
    return ok;
  }
  async function saveAndRestart() {
    if (await saveProperties()) onRestart?.();
  }

  async function pickIcon() {
    try {
      let next: string;
      if (onWeb) {
        const [file] = await pickFiles("image/*");
        if (!file) return;
        next = await commands.setServerIconUpload(server.id, file.name, file.data);
      } else {
        const picked = await open({
          multiple: false,
          title: tr("Choose an image for the server icon"),
          filters: [{ name: tr("Image"), extensions: ["png", "jpg", "jpeg", "webp"] }],
        });
        if (typeof picked !== "string") return;
        next = await commands.setServerIcon(server.id, picked);
      }
      onIcon(next);
      onNotice(tr("Server icon updated and saved at 64×64."));
    } catch (cause) {
      onError(String(cause));
    }
  }

  async function clearIcon() {
    try {
      await commands.clearServerIcon(server.id);
      onIcon("");
      onNotice(tr("Server icon removed."));
    } catch (cause) {
      onError(String(cause));
    }
  }

  if (away) {
    const host = server.remoteHost!;
    return (
      <div className="tool-content">
        <EmptyState
          icon="power-off"
          title={tr("Can't reach this server")}
          hint={tr("Monolab can't connect to the machine this server runs on. Check that it's on and online, then try again.")}
          action={onRetry && <Button icon="refresh" onClick={() => onRetry(host)}>{tr("Retry connection")}</Button>}
        />
      </div>
    );
  }
  if (!loaded) return null;
        const locked = false;
        const running = !isOff(server.status);
        const changed = new Set(
          properties
            .filter((entry) => {
              const before = savedProperties.find((one) => one.key === entry.key);
              return before ? before.value !== entry.value : true;
            })
            .map((entry) => entry.key),
        );
        const searching = propertyQuery.trim().length > 0;
        const grouped = new Map<Category, Property[]>();
        const valueOf = (key: string) => properties.find((one) => one.key === key)?.value;
        for (const entry of properties) {
          const meta = propertyMeta(entry.key);
          if (!propertyMatches(meta, propertyQuery)) continue;
          if (!searching && !changed.has(entry.key) && !propertyUsed(entry.key, valueOf)) continue;
          const list = grouped.get(meta.category) ?? [];
          list.push(entry);
          grouped.set(meta.category, list);
        }
        for (const list of grouped.values())
          list.sort((x, y) => propertyOrder(x.key) - propertyOrder(y.key) || x.key.localeCompare(y.key));
        const update = (key: string, value: string) =>
          setProperties(properties.map((item) => (item.key === key ? { ...item, value } : item)));
        const iconCard = (
          <div className="property-row">
            <div className="property-label">
              <strong>{tr("Server icon")}</strong>
              <small>{tr("The image shown in the Minecraft server list. Any image is resized to 64×64.")}</small>
            </div>
            <div className="icon-row">
              {icon ? (
                <img
                  className="server-icon"
                  src={icon}
                  alt=""
                />
              ) : (
                <span className="server-icon empty">
                  <CoreIcon core={server.core} />
                </span>
              )}
              <button type="button" className="button secondary small" onClick={() => setMaking(true)}>
                <Icon name="sparkles" />
                {tr("Make an icon")}
              </button>
              <button
                className="button secondary small"
                onClick={() => void pickIcon()}
              >
                {tr("Choose image")}</button>
              {icon && (
                <button
                  className="button ghost small"
                  onClick={() => void clearIcon()}
                >
                  {tr("Delete")}</button>
              )}
              {making && (
                <IconMaker
                  server={{ id: server.id, name: server.name, core: server.core }}
                  onClose={() => setMaking(false)}
                  onDone={(next) => {
                    onIcon(next);
                    onNotice(tr("Server icon updated and saved at 64×64."));
                  }}
                />
              )}
            </div>
          </div>
        );
        const launchWords = ["Memory", "Java executable", "Start command", "JVM options", "Start automatically", "Restart on crash", "Change version"];
        const launchFound = !!onLaunch && searching && launchWords.some((word) => `${word} ${tr(word)}`.toLowerCase().includes(propertyQuery.trim().toLowerCase()));
        return (
        <div className={`tool-content props-page ${searching ? "searching" : ""}`}>
          {properties.length > 0 && searching && grouped.size === 0 && !launchFound && (
            <p className="muted tool-empty">{tr("No matching settings.")}</p>
          )}
          {(() => {
            const tabs = CATEGORIES.filter((category) => (grouped.get(category) ?? []).length > 0 || (category === "General" && !searching && properties.length > 0));
            const starting = !!startup && !searching && propsTab === "Startup";
            const tab: PropsTab = starting ? "Startup" : (tabs.find((category) => category === propsTab) ?? tabs[0]);
            const shown = searching ? tabs : tabs.filter((category) => category === tab);
            return (
              <>
              <div className="wb-head props-bar">
              {properties.length > 0 && !searching && (
                <FilterTabs
                  value={tab}
                  onChange={setPropsTab}
                  label={tr("Settings categories")}
                  options={[
                    ...tabs.map((category) => ({
                      value: category as PropsTab,
                      label: tr(category),
                      dot: [...changed].some((key) => propertyMeta(key).category === category),
                    })),
                    ...(startup ? [{ value: "Startup" as PropsTab, label: tr("Startup"), dot: false }] : []),
                  ]}
                />
              )}
              <span className="live-spacer" />
              {running && (
                <span className="props-note" data-tip={tr("The server is running. Saved settings apply on the next start.")}>
                  <Icon name="info" />
                  {tr("Applies on the next start.")}
                </span>
              )}
              <SearchField className="props-search" value={propertyQuery} onChange={setPropertyQuery} placeholder={tr("Find a setting")} />
              {onImport && <button type="button" className="button secondary small props-compare" data-tip={tr("Copy these settings from another server or a backup")} onClick={onImport}>
                <Icon name="copy" />
                {tr("Copy from another server")}
              </button>}
              </div>
          {properties.length === 0 && (
            <p className="muted tool-empty">
              {isNative(server.core)
                ? tr("No pumpkin.toml yet. Start the server once to create it.")
                : tr("No server.properties yet. Start the server once to create it.")}</p>
          )}
          {starting && startup}
          <fieldset className="props-lock page-body" disabled={locked}>
            {launchFound && (
              <section className="props-section wb-props">
                <h2 className="wb-sec">{tr("Overview")}</h2>
                <div className="property-list">
                  <div className="property-row">
                    <div className="property-label">
                      <strong>{tr("Version, Java, memory and start command")}</strong>
                    </div>
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => {
                        setPropertyQuery("");
                        onLaunch?.();
                      }}
                    >
                      {tr("Open")}
                    </button>
                  </div>
                </div>
              </section>
            )}
            {shown.map((category) => {
              const rows = grouped.get(category) ?? [];
              const showIcon = category === "General" && !searching && properties.length > 0;
              if (!rows.length && !showIcon) return null;
              return (
                <section className="props-section wb-props" id={`props-${category}`} key={category}>
                  {searching && <h2 className="wb-sec">{tr(category)}</h2>}
                  {(searching ? [{ label: "", rows }] : propertySections(rows)).map((part, partAt) => (
                  <div className="props-part" key={part.label}>
                  {part.label && <h3 className="wb-sec">{part.label}</h3>}
                  <div className="property-list">
                    {showIcon && partAt === 0 && iconCard}
                    {part.rows.map((entry) => {
                      const meta = propertyMeta(entry.key);
                      const unit = propertyUnit(entry.key);
                      const step = (by: number) => {
                        let next = (Number(entry.value) || 0) + by;
                        if (entry.min != null) next = Math.max(entry.min, next);
                        if (entry.max != null) next = Math.min(entry.max, next);
                        update(entry.key, String(next));
                      };
                      return (
                        <div
                          className={`property-row ${changed.has(entry.key) ? "changed" : ""}`}
                          key={entry.key}
                        >
                          <div className="property-label">
                            <strong>
                              {meta.label}
                              {meta.known && <code>{entry.key}</code>}
                              {!meta.known && (
                                <span className="chip subtle" data-tip={tr("This setting isn't recognized, so its original name is shown.")}>
                                  {tr("Unnamed")}
                                </span>
                              )}
                              {changed.has(entry.key) && <span className="chip changed-chip">{tr("Changed")}</span>}
                            </strong>
                            {meta.description && <small>{meta.description}</small>}
                            {changed.has(entry.key) && (() => {
                              const before = savedProperties.find((one) => one.key === entry.key);
                              return (
                                <span className="property-was">
                                  <span>{tr("Saved value")}</span>
                                  <code>{before ? before.value || "—" : "—"}</code>
                                  {before && (
                                    <button type="button" className="property-undo" onClick={() => update(entry.key, before.value)}>
                                      <Icon name="undo" />
                                      {tr("Undo")}
                                    </button>
                                  )}
                                </span>
                              );
                            })()}
                          </div>
                          {entry.kind === "toggle" ? (
                            <label className="switch property-switch">
                              <input
                                type="checkbox"
                                checked={entry.value === "true"}
                                onChange={(event) =>
                                  update(entry.key, event.target.checked ? "true" : "false")
                                }
                              />
                              <span />
                            </label>
                          ) : entry.kind === "choice" ? (
                            <Dropdown
                              value={entry.value}
                              onChange={(value) => update(entry.key, value)}
                              options={entry.options.map((option) => ({
                                value: option,
                                label: option,
                              }))}
                            />
                          ) : entry.kind === "number" ? (
                            <div className="property-number">
                            <div className="wb-stepper">
                              <button type="button" aria-label={tr("Decrease")} onClick={() => step(-1)}>−</button>
                              <input
                                type="number"
                                value={entry.value}
                                aria-label={meta.label}
                                min={entry.min ?? undefined}
                                max={entry.max ?? undefined}
                                onChange={(event) => update(entry.key, event.target.value)}
                              />
                              <button type="button" aria-label={tr("Increase")} onClick={() => step(1)}>+</button>
                            </div>
                            {unit && <span className="property-unit">{unit}</span>}
                            </div>
                          ) : (
                            <input
                              value={entry.value}
                              onChange={(event) => update(entry.key, event.target.value)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                  </div>
                  ))}
                </section>
              );
            })}
          </fieldset>
              </>
            );
          })()}
          {changed.size > 0 && !locked && (
            <div ref={bar} className={`save-bar ${held ? "held" : ""}`} role="toolbar" aria-label={tr("Unsaved changes")}>
              <span role="status">{held ? tr("Save or undo your changes first.") : tr("{0} changed", [changed.size])}</span>
              <button type="button" className="button ghost" onClick={() => setProperties(savedProperties)}>
                <Icon name="undo" />
                {tr("Undo")}
              </button>
              {server.status === "running" && onRestart ? (
                <>
                  <button type="button" className="button secondary" onClick={() => void saveProperties()}>
                    {tr("Save")}
                  </button>
                  <button type="button" className="button primary" onClick={() => void saveAndRestart()}>
                    <Icon name="restart" />
                    {tr("Save and restart")}
                  </button>
                </>
              ) : (
                <button type="button" className="button primary" onClick={() => void saveProperties()}>
                  {tr("Save")}
                </button>
              )}
            </div>
          )}
          {automationHistory.length > 0 && (
            <div className="automation-history">
              <span>{tr("Recent app activity")}</span>
              {automationHistory.slice(0, 5).map((entry, index) => (
                <p key={`${entry.createdAt}-${index}`}>
                  <strong>{trBack(entry.action)}</strong> {trBack(entry.detail)}
                  <time>{date(entry.createdAt)}</time>
                </p>
              ))}
            </div>
          )}
        </div>
        );
}

export function PropertiesPane(props: Omit<Parameters<typeof PropertiesPage>[0], "tab" | "onTab">) {
  const [tab, setTab] = useState<PropsTab>("General");
  return <PropertiesPage {...props} tab={tab} onTab={setTab} />;
}
