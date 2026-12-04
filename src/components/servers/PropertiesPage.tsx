import { useEffect, useState , type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { AutomationHistoryEntry, PropertyInfo } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { date } from "../../lib/format";
import { has } from "../../lib/kinds";
import { pickFiles } from "../../lib/pickFile";
import { useServices } from "../../lib/services";
import { CATEGORIES, propertyMatches, propertyMeta, propertyOrder, type Category } from "../../lib/properties";
import { Button, EmptyState, FilterTabs, SearchField } from "../primitives";
import { Icon } from "../ui/Icon";
import { CoreIcon } from "../ui/CoreIcon";
import { Dropdown } from "../ui/Dropdown";

type Property = Sent<PropertyInfo>;
type AutomationHistory = Sent<AutomationHistoryEntry>;
export type PropertiesServer = { id: string; core: string; status: string; unreachable?: boolean | null; remoteHost?: string | null };

const isNative = (core: string) => !has(core, "java");

/** A server's server.properties (or pumpkin.toml) editor, with its icon and the app's recent changes. */
export function PropertiesPage({
  server,
  tab: propsTab,
  onTab: setPropsTab,
  icon,
  onIcon,
  onImport,
  areas,
  onRetry,
  reload = 0,
}: {
  server: PropertiesServer;
  tab: Category;
  onTab: (tab: Category) => void;
  icon?: string;
  onIcon: (icon: string) => void;
  /** Opens the bring-from-another-server dialog; no button without it. */
  onImport?: () => void;
  /** Tabs for the other parts of Server settings (live settings, change history, sync), beside the title. */
  areas?: ReactNode;
  onRetry?: (host: string) => void;
  /** Bumped when something else rewrote the file, so it's read again. */
  reload?: number;
}) {
  const { onError, onNotice, call, onWeb } = useServices();
  const [properties, setProperties] = useState<Property[]>([]);
  const [savedProperties, setSavedProperties] = useState<Property[]>([]);
  const [propertyQuery, setPropertyQuery] = useState("");
  const [automationHistory, setAutomationHistory] = useState<AutomationHistory[]>([]);
  const [loaded, setLoaded] = useState(false);
  const away = !!server.unreachable && !!server.remoteHost;

  useEffect(() => {
    // Reading over SSH would only wait out the timeout; the page says the server can't be reached.
    if (away) return;
    let live = true;
    void (async () => {
      try {
        const read = await commands.readServerProperties(server.id);
        if (!live) return;
        setProperties(read);
        setSavedProperties(read);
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

  async function saveProperties() {
    const ok = await call(() => commands.saveServerProperties(server.id, properties), tr("Settings saved!"));
    if (ok) setSavedProperties(properties);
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
        const running = server.status !== "stopped";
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
        for (const entry of properties) {
          const meta = propertyMeta(entry.key);
          if (!propertyMatches(meta, propertyQuery)) continue;
          const list = grouped.get(meta.category) ?? [];
          list.push(entry);
          grouped.set(meta.category, list);
        }
        for (const list of grouped.values())
          list.sort((x, y) => propertyOrder(x.key) - propertyOrder(y.key) || x.key.localeCompare(y.key));
        const update = (key: string, value: string) =>
          setProperties(properties.map((item) => (item.key === key ? { ...item, value } : item)));
        const iconCard = (
          <div className="setting-card props-icon">
            <span className="setting-title">{tr("Server icon")}</span>
            <p>
              {tr("The image shown in the Minecraft server list. Any image is resized to 64×64.")}</p>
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
            </div>
          </div>
        );
        return (
        <div className="tool-content props-page">
          {properties.length > 0 && searching && grouped.size === 0 && (
            <p className="muted tool-empty">{tr("No matching settings.")}</p>
          )}
          {(() => {
            const tabs = CATEGORIES.filter((category) => (grouped.get(category) ?? []).length > 0 || (category === "General" && !searching && properties.length > 0));
            const tab = tabs.includes(propsTab) ? propsTab : tabs[0];
            const shown = searching ? tabs : tabs.filter((category) => category === tab);
            return (
              <>
              <div className="wb-head props-bar">
              <h1>{tr("Server settings")}</h1>
              {areas}
              {properties.length > 0 && !searching && (
                <FilterTabs
                  value={tab}
                  onChange={setPropsTab}
                  label={tr("Settings categories")}
                  options={tabs.map((category) => ({
                    value: category,
                    label: tr(category),
                    dot: [...changed].some((key) => propertyMeta(key).category === category),
                  }))}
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
          <fieldset className="props-lock page-body" disabled={locked}>
            {shown.map((category) => {
              const rows = grouped.get(category) ?? [];
              const showIcon = category === "General" && !searching && properties.length > 0;
              if (!rows.length && !showIcon) return null;
              return (
                <section className="props-section wb-props" id={`props-${category}`} key={category}>
                  {searching && <h2 className="wb-sec">{tr(category)} <b>{rows.length}</b></h2>}
                  <div className="property-list">
                    {showIcon && iconCard}
                    {rows.map((entry) => {
                      const meta = propertyMeta(entry.key);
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
                              {!meta.known && (
                                <span className="chip subtle" data-tip={tr("This setting isn't recognized, so its original name is shown.")}>
                                  {tr("Unnamed")}
                                </span>
                              )}
                              {changed.has(entry.key) && <span className="chip changed-chip">{tr("Changed")}</span>}
                            </strong>
                            {meta.description && <small>{meta.description}</small>}
                            {meta.known && <code>{entry.key}</code>}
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
                </section>
              );
            })}
          </fieldset>
              </>
            );
          })()}
          {changed.size > 0 && !locked && (
            <div className="save-bar">
              <span>{tr("{0} changed", [changed.size])}</span>
              <button className="icon-button" aria-label={tr("Roll back")} data-tip={tr("Roll back")} onClick={() => setProperties(savedProperties)}>
                <Icon name="undo" />
              </button>
              <button className="button primary" onClick={() => void saveProperties()}>
                {tr("Save")}
              </button>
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


/** The properties editor in a pane: the category tab stays with the pane. */
export function PropertiesPane(props: Omit<Parameters<typeof PropertiesPage>[0], "tab" | "onTab">) {
  const [tab, setTab] = useState<Category>("General");
  return <PropertiesPage {...props} tab={tab} onTab={setTab} />;
}
