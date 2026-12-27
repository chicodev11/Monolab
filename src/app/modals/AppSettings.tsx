import { AccountSettings, TrashBrowser, StaffSettings } from "../lazyPages";
import { useEffect, useRef, useState } from "react";
import { AgentSettings } from "../../components/settings/AgentSettings";
import { AlertSettings } from "../../components/settings/AlertSettings";
import { KeySettings } from "../../components/settings/KeySettings";
import { StorageSettings } from "../../components/settings/StorageSettings";
import { MAP_REACHES, mapReach, tabOrder, TEXT_SIZES, textSize } from "../../lib/settings/prefs";
import { filterSettings } from "../../lib/settings/settingRows";
import "../../components/settings/settings.css";
import { commands } from "../../lib/ipc";
import { onWeb } from "../../lib/bridge";
import { Icon } from "../../components/ui/Icon";
import { CoreIcon } from "../../components/ui/CoreIcon";
import { Dropdown } from "../../components/ui/Dropdown";
import { coreLabel } from "../../lib/kinds";
import { tr, languageCodes, language, t } from "../../lib/i18n";
import { List, ListRow, EmptyState, IconButton, FilterTabs } from "../../components/primitives";
import { DiscordAlerts } from "../../components/settings/DiscordAlerts";
import { DiscordBot } from "../../components/settings/DiscordBot";
import { DriveSettings } from "../../components/servers/DriveSettings";
import { TeamNoticeSettings } from "../../components/team/TeamNoticeSettings";
import { NamesSettings } from "../../components/servers/NamesCard";
import { BackupSettings } from "../../components/servers/ConfigPage";
import { relativeTime } from "../../lib/format";
import { MEMORY_CAPS, setMemoryCap, useMemoryCap } from "../../lib/settings/memoryCap";
import { LOOK_SPEED, setLookSpeed, useLookSpeed } from "../../lib/map/lookSpeed";
import { setFlag, useFlag } from "../../lib/settings/alpha";
import { setAuto3d, useAuto3d } from "../../lib/map/auto3d";
import { setJoinGlass, useJoinGlass } from "../../lib/team/joinGlass";
import { useStaff } from "../../lib/team/service";
import type { AppController } from "../useAppController";

export function AppSettingsModal({ app }: { app: AppController }) {
  const { confirmAction, appReleases, appVersion, autostart, call, changeAutostart, checkForUpdate, compact, desktopAlertsEnabled, disableDesktopAlerts, discordAvailable, emptyTrash, enableDesktopAlerts, exportSettings, importSettings, installAppVersion, installUpdate, instances, languageLabels, modal, openExternal, ownedJavas, pickServersRoot, pickedRelease, playerAlertsEnabled, purgeTrash, refreshJavaList, removeJava, resetServersRoot, restoreTrashInstance, serversRoot, setCompact, setError, setNotice, setPickedRelease, setPlayerAlerts, setSettingsQuery, setSettingsTab, settingsQuery, setTrashLook, setUpdateState, settings, settingsTab, switchLanguage, trashEntries, trashLook, updateSettings, updateState } = app;
  const memoryCap = useMemoryCap();
  const studioOn = useFlag("studio");
  const auto3d = useAuto3d();
  const joinGlass = useJoinGlass();
  const lookSpeed = useLookSpeed();
  const staff = useStaff() && !onWeb;
  const letters = textSize.use();
  const reach = mapReach.use();
  const order = tabOrder.use();
  const searching = settingsQuery.trim() !== "";
  const on = (tab: string) => (searching ? tab !== "about" : settingsTab === tab);
  const body = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState(true);
  useEffect(() => {
    const box = body.current;
    if (modal !== "settings" || !box) return;
    const look = () => setFound(filterSettings(box, settingsQuery));
    look();
    if (!settingsQuery.trim()) return;
    const watch = new MutationObserver(look);
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [modal, settingsQuery, settingsTab]);
  useEffect(() => {
    if (modal !== "settings") setSettingsQuery("");
  }, [modal, setSettingsQuery]);
  return (
<>
{modal === "settings" && (
              <>
                <h2 className="tabbed-title">{tr("App settings")}</h2>
                <div className="settings-side">
                <label className="search settings-search">
                  <Icon name="search" />
                  <input value={settingsQuery} placeholder={tr("Find a setting")} aria-label={tr("Find a setting")} onChange={(event) => setSettingsQuery(event.target.value)} />
                </label>
                <FilterTabs
                  className="settings-tabs"
                  label={tr("App settings")}
                  value={settingsTab}
                  onChange={(next) => {
                    setSettingsQuery("");
                    setSettingsTab(next);
                  }}
                  options={[
                    { value: "general", icon: "sparkles", label: tr("General") },
                    { value: "server", icon: "server", label: tr("Servers") },
                    ...(onWeb ? [] : [{ value: "agent" as const, icon: "agent", label: tr("Agent") }]),
                    { value: "notify", icon: "bell", label: tr("Notifications") },
                    ...(onWeb ? [] : [{ value: "keys" as const, icon: "keyboard", label: tr("Shortcuts") }, { value: "storage" as const, icon: "disk", label: tr("Storage space") }]),
                    ...(onWeb ? [] : [{ value: "account" as const, icon: "user", label: tr("Account") }]),
                    { value: "trash", icon: "trash", label: tr("Trash") },
                    { value: "about", icon: "info", label: tr("About") },
                    ...(staff ? [{ value: "staff" as const, icon: "shield", label: tr("Staff") }] : []),
                  ]}
                />
                </div>
                <div className="settings-dialog-body app-settings" ref={body}>
                {!found && <EmptyState icon="search" title={tr("Nothing matches.")} />}
                {!searching && settingsTab === "staff" && staff && <StaffSettings onError={setError} onNotice={setNotice} confirm={confirmAction} />}
                {(searching || (settingsTab !== "trash" && settingsTab !== "staff")) && (
                <div className="settings-list">
                  {!searching && settingsTab === "account" && !onWeb && <AccountSettings onError={setError} onNotice={setNotice} confirm={confirmAction} />}
                  {on("general") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="sparkles" />{tr("Display")}</h3>
                    <div className="settings-group-rows">
                  {languageCodes().length > 1 && (
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Language")}</strong>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown
                        value={language()}
                        onChange={(next) => switchLanguage(next)}
                        options={languageCodes().map((code) => ({
                          value: code,
                          label: languageLabels[code] ?? code,
                        }))}
                      />
                    </div>
                  </div>
                  )}
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Text size")}</strong>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown value={String(letters)} onChange={(next) => textSize.save(Number(next))} options={TEXT_SIZES.map((one) => ({ value: String(one), label: `${one}%` }))} />
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Server tab order")}</strong>
                      <small>{tr("Drag a tab on a server's screen to move it, or right-click it.")}</small>
                    </div>
                    <button type="button" className="button secondary small" disabled={!order.length} data-tip={!order.length ? tr("The tabs are in their usual order.") : undefined} onClick={() => tabOrder.save([])}>
                      {tr("Usual tab order")}
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Compact lists")}</strong>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Compact lists")}
                        checked={compact}
                        onChange={(event) => setCompact(event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                    </div>
                  </section>
                  )}
                  {!onWeb && on("general") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="power" />{tr("App")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("When you close the window")}</strong>
                      <small>
                        {settings.closeToTray
                          ? tr("Monolab hides in the tray. Servers, backups, schedules, the web panel and Monolink keep running. Quit from the tray icon.")
                          : tr("Monolab quits, after the same checks as Quit (running servers, the web panel).")}
                      </small>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown
                        value={settings.closeToTray ? "tray" : "quit"}
                        onChange={(next) => void updateSettings({ closeToTray: next === "tray" })}
                        options={[
                          { value: "tray", label: tr("Hide to the tray") },
                          { value: "quit", label: tr("Quit") },
                        ]}
                      />
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Keep this PC awake")}</strong>
                      <small>
                        {settings.keepAwake === "players"
                          ? tr("The PC may sleep 10 minutes after the last player leaves. Nobody can join while it sleeps.")
                          : tr("Stops this PC from going to sleep on its own while a server runs. The screen still turns off as usual.")}
                      </small>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown
                        value={settings.keepAwake ?? "off"}
                        onChange={(keepAwake) => void updateSettings({ keepAwake })}
                        options={[
                          { value: "off", label: tr("Off") },
                          { value: "players", label: tr("While players are on") },
                          { value: "running", label: tr("While a server runs") },
                        ]}
                      />
                    </div>
                  </div>
                  {discordAvailable && (
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Discord status")}</strong>
                      <small>
                        {tr("Shows on your Discord profile that you host servers with Monolab, with their core and version. Never server names, addresses or ports.")}
                      </small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Discord status")}
                        checked={!!settings.discordPresence}
                        onChange={(event) => void updateSettings({ discordPresence: event.target.checked })}
                      />
                      <span />
                    </label>
                  </div>
                  )}
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Start with Windows")}</strong>
                      <small>{tr("Monolab starts hidden in the tray when you sign in to Windows.")}</small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Start with Windows")}
                        checked={autostart}
                        onChange={(event) => void changeAutostart(event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                    </div>
                  </section>
                  )}
                  {!onWeb && on("general") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="shield" />{tr("Privacy")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Send anonymous usage counts")}</strong>
                      <small>{tr("A random install ID, the app, add-on and fork versions and your OS. No server names, IPs or account details.")}</small>
                    </div>
                    <div className="setting-buttons">
                      <button className="button secondary small" onClick={() => void openExternal("https://mnlab.cc/privacy")}>
                        {tr("What's sent")}
                      </button>
                      <label className="switch">
                        <input
                          type="checkbox"
                          aria-label={tr("Send anonymous usage counts")}
                          checked={settings.anonymousStats !== false}
                          onChange={(event) => void updateSettings({ anonymousStats: event.target.checked })}
                        />
                        <span />
                      </label>
                    </div>
                  </div>
                    </div>
                  </section>
                  )}
                  {on("general") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="box" />{tr("Experimental features")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Studio")}</strong>
                      <small>{tr("Beta. The Studio tab on Paper and Pumpkin servers: scoreboards, menus, items, rules and more. Mostly works, but some parts can still change.")}</small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Studio")}
                        checked={studioOn}
                        onChange={(event) => setFlag("studio", event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                    </div>
                  </section>
                  )}
                  {on("general") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="map" />{tr("World map")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("3D when zoomed in")}</strong>
                      <small>{tr("The world map turns into 3D once 32 chunks or less fit across the screen. Zoom out to go back.")}</small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("3D when zoomed in")}
                        checked={auto3d}
                        onChange={(event) => setAuto3d(event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("How far the 3D map shows")}</strong>
                      <small>{tr("Farther needs more memory and a stronger graphics card.")}</small>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown value={String(reach)} onChange={(next) => mapReach.save(Number(next))} options={MAP_REACHES.map((one) => ({ value: String(one), label: tr("{0} blocks", [one]) }))} />
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Connected glass in the 3D map")}</strong>
                      <small>{tr("Glass blocks and panes of the same kind that touch look like one sheet, with a frame only around the outside.")}</small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Connected glass in the 3D map")}
                        checked={joinGlass}
                        onChange={(event) => setJoinGlass(event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Mouse sensitivity in the 3D map")}</strong>
                      <small>{tr("How fast the view turns when you fly freely or control a player.")}</small>
                    </div>
                    <div className="setting-slider">
                      <input
                        className="memory-slider"
                        type="range"
                        min={LOOK_SPEED.low}
                        max={LOOK_SPEED.high}
                        step={LOOK_SPEED.step}
                        aria-label={tr("Mouse sensitivity in the 3D map")}
                        aria-valuetext={`${lookSpeed}%`}
                        value={lookSpeed}
                        onChange={(event) => setLookSpeed(Number(event.target.value))}
                      />
                      <span>{lookSpeed}%</span>
                    </div>
                  </div>
                    </div>
                  </section>
                  )}
                  {on("general") && !onWeb && <DriveSettings servers={instances} onError={setError} />}
                  {on("server") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="server" />{tr("Server")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Console history size")}</strong>
                      <small>{tr("How many console lines each server keeps on screen.")}</small>
                    </div>
                    <div className="setting-input">
                      <input
                        type="number"
                        min={200}
                        max={20000}
                        step={100}
                        value={settings.consoleLineLimit}
                        onChange={(event) =>
                          void updateSettings({
                            consoleLineLimit: Number(event.target.value) || 2000,
                          })
                        }
                      />
                      <span>{tr(" lines")}</span>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Server location")}</strong>
                      <small className="setting-path">
                        {serversRoot || tr("Loading…")}
                      </small>
                    </div>
                    <div className="setting-buttons">
                      <button
                        className="icon-button setting-reset"
                        aria-label={tr("Back to the default folder")}
                        data-tip={tr("Back to the default folder")}
                        onClick={() => void resetServersRoot()}
                      >
                        <Icon name="refresh" />
                      </button>
                      <button
                        className="button secondary small"
                        onClick={() => void pickServersRoot()}
                      >
                        {tr("Choose folder")}</button>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Default memory")}</strong>
                      <small>{tr("New servers start with this. Servers set to the app default follow it.")}</small>
                    </div>
                    <div className="setting-input">
                      <input
                        type="number"
                        min={512}
                        max={65536}
                        step={512}
                        key={settings.defaultMemoryMib}
                        defaultValue={settings.defaultMemoryMib}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                        onBlur={(event) => {
                          const next = Number(event.target.value) || 4096;
                          if (next !== settings.defaultMemoryMib) void updateSettings({ defaultMemoryMib: next });
                        }}
                      />
                      <span>MB</span>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Default JVM options")}</strong>
                      <small>{tr("Servers set to the app default start with these.")}</small>
                    </div>
                    <div className="setting-input setting-jvm">
                      <input
                        type="text"
                        spellCheck={false}
                        aria-label={tr("Default JVM options")}
                        placeholder="-XX:+UseG1GC"
                        key={settings.defaultJvmArgs}
                        defaultValue={settings.defaultJvmArgs}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                        onBlur={(event) => {
                          const next = event.target.value.trim();
                          if (next !== (settings.defaultJvmArgs ?? "")) void updateSettings({ defaultJvmArgs: next });
                        }}
                      />
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Memory slider max")}</strong>
                      <small>{tr("The highest memory a server's memory slider goes to.")}</small>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown
                        value={String(memoryCap)}
                        onChange={(next) => setMemoryCap(Number(next))}
                        options={MEMORY_CAPS.map((mib) => ({ value: String(mib), label: `${mib / 1024} GB` }))}
                      />
                    </div>
                  </div>
                  <div className="setting-row java-owned">
                    <div>
                      <strong>{tr("Downloaded Java")}</strong>
                      <small>
                        {ownedJavas.length
                          ? tr("Items downloaded by Monolab. You can remove anything you no longer use.")
                          : tr("No Java downloaded yet. Use \"Install Java\" on a server screen.")}
                      </small>
                      {ownedJavas.length > 0 && (
                        <List variant="box" density="compact" className="java-owned-list">
                          {ownedJavas.map((one) => (
                            <ListRow
                              key={one.path}
                              title={`Java ${one.major}`}
                              subtitle={<code>{one.path}</code>}
                              actions={
                              <button
                                className="button ghost small"
                                onClick={() => void removeJava(one)}
                              >
                                {tr("Remove")}</button>
                              }
                            />
                          ))}
                        </List>
                      )}
                    </div>
                    <button
                      className="button secondary small"
                      data-tip={tr("Scans this computer for installed Java versions again.")}
                      onClick={() => void refreshJavaList()}
                    >
                      <Icon name="refresh" />
                      {tr("Scan again")}</button>
                  </div>
                    </div>
                  </section>
                  )}
                  {on("notify") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="bell" />{tr("Notifications")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Windows notifications")}</strong>
                      <small>
                        {desktopAlertsEnabled
                          ? tr("Enabled. You'll get Windows notifications when a server crashes or lags, a task sends an alert, or the agent finishes or needs your approval.")
                          : tr("Get Windows notifications when a server crashes or lags, a task sends an alert, or the agent finishes or needs your approval. Windows asks for permission the first time.")}
                      </small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        aria-label={tr("Windows notifications")}
                        checked={desktopAlertsEnabled}
                        onChange={(event) => (event.target.checked ? void enableDesktopAlerts() : disableDesktopAlerts())}
                      />
                      <span />
                    </label>
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Players join and leave")}</strong>
                      <small>
                        {desktopAlertsEnabled
                          ? tr("A Windows notification when someone joins or leaves a server running in this app.")
                          : tr("Turn on Windows notifications first.")}
                      </small>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={desktopAlertsEnabled && playerAlertsEnabled}
                        disabled={!desktopAlertsEnabled} data-tip={(!desktopAlertsEnabled) ? tr("Turn on desktop alerts first.") : undefined}
                        onChange={(event) => setPlayerAlerts(event.target.checked)}
                      />
                      <span />
                    </label>
                  </div>
                  {!onWeb && <AlertSettings settings={settings} servers={instances.map((one) => ({ id: one.id, name: one.name }))} update={(next) => void updateSettings(next)} />}
                  <DiscordAlerts servers={instances.map((one) => ({ id: one.id, name: one.name }))} onNotice={setNotice} onError={setError} />
                  <DiscordBot servers={instances.map((one) => ({ id: one.id, name: one.name }))} onNotice={setNotice} onError={setError} />
                    </div>
                  </section>
                  )}
                  {on("notify") && <TeamNoticeSettings />}
                  {on("notify") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="refresh" />{tr("Updates")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Update")}</strong>
                      <small>
                        {updateState.stage === "found"
                          ? tr("Version {0} is available.", [updateState.version])
                          : updateState.stage === "downloading"
                            ? updateState.percent === undefined ? tr("Downloading…") : tr("Downloading… {0}%", [updateState.percent])
                            : updateState.stage === "ready"
                              ? tr("Download complete. Restarting the app.")
                              : updateState.stage === "checking"
                                ? tr("Checking…")
                                : tr("You're on the latest version.")}
                      </small>
                    </div>
                    <div className="setting-buttons">
                      {updateState.stage === "found" ? (
                        <button
                          className="button primary small"
                          onClick={() => void installUpdate()}
                        >
                          {tr("Download and install")}</button>
                      ) : (
                        <button
                          className="button secondary small"
                          disabled={
                            updateState.stage === "checking" ||
                            updateState.stage === "downloading"
                          } data-tip={(updateState.stage === "checking" || updateState.stage === "downloading") ? tr("Wait until it finishes.") : undefined}
                          onClick={() => void checkForUpdate()}
                        >
                          {tr("Check now")}</button>
                      )}
                    </div>
                  </div>
                  {!onWeb && (
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Update channel")}</strong>
                      <small>
                        {settings.updateChannel === "beta"
                          ? tr("Beta: new features a little earlier, and sometimes new bugs. Stable releases still arrive when they're newer.")
                          : tr("Stable: tested releases only.")}
                      </small>
                    </div>
                    <div className="setting-input theme-pick">
                      <Dropdown
                        value={settings.updateChannel === "beta" ? "beta" : "stable"}
                        onChange={(next) => {
                          void updateSettings({ updateChannel: next });
                          setUpdateState({ stage: "idle" });
                        }}
                        options={[
                          { value: "stable", label: tr("Stable") },
                          { value: "beta", label: tr("Beta") },
                        ]}
                      />
                    </div>
                  </div>
                  )}
                  {!onWeb && (
                  <details className="settings-advanced">
                    <summary>{tr("Advanced")}</summary>
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Install another version")}</strong>
                      <small>{appReleases === null ? tr("Loading…") : appReleases.length ? tr("Older versions too") : tr("Could not load the version list.")}</small>
                    </div>
                    <div className="setting-buttons">
                      <Dropdown
                        value={pickedRelease}
                        disabled={!appReleases?.length || updateState.stage === "downloading"} why={updateState.stage === "downloading" ? tr("Wait until it finishes.") : !appReleases?.length ? tr("Loading…") : undefined}
                        placeholder={tr("Version")}
                        align="end"
                        options={(appReleases ?? [])
                          .filter((release) => release.version !== appVersion)
                          .map((release) => ({ value: release.version, label: release.version, hint: release.published }))}
                        onChange={setPickedRelease}
                      />
                      <button
                        className="button secondary small"
                        disabled={!pickedRelease || updateState.stage === "downloading"} data-tip={(!pickedRelease || updateState.stage === "downloading") ? (updateState.stage === "downloading" ? tr("Wait until it finishes.") : !pickedRelease ? tr("Choose a version first.") : undefined) : undefined}
                        onClick={() => void installAppVersion(pickedRelease)}
                      >
                        {tr("Install")}</button>
                    </div>
                  </div>
                  </details>
                  )}
                    </div>
                  </section>
                  )}
                  {on("agent") && !onWeb && <AgentSettings settings={settings} update={(next) => void updateSettings(next)} />}
                  {on("keys") && !onWeb && <KeySettings onError={setError} />}
                  {on("storage") && !onWeb && (searching ? (
                    <section className="settings-group">
                      <h3 className="settings-group-title"><Icon name="disk" />{tr("Storage space")}</h3>
                      <div className="settings-group-rows">
                        {[tr("Storage space"), tr("Empty the trash by itself"), tr("Saved 3D map limit")].map((label) => (
                          <div className="setting-row" key={label}>
                            <div><strong>{label}</strong></div>
                            <button type="button" className="button secondary small" onClick={() => { setSettingsQuery(""); setSettingsTab("storage"); }}>{tr("Open")}</button>
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : (
                    <StorageSettings settings={settings} update={(next) => void updateSettings(next)} onNotice={setNotice} onError={setError} openTrash={() => setSettingsTab("trash")} />
                  ))}
                  {on("server") && !onWeb && <BackupSettings />}
                  {on("server") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="import" />{tr("Data")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row">
                    <div>
                      <strong>{tr("Move settings")}</strong>
                      <small>
                        {tr("Transfer your server list, bookmarks and app settings to another computer using a file. Passwords, web panel accounts and Monolink teams are left out. Importing shows what changes first.")}</small>
                    </div>
                    <div className="setting-buttons">
                      <button
                        className="button secondary small"
                        onClick={() => void exportSettings()}
                      >
                        {tr("Export")}</button>
                      <button
                        className="button ghost small"
                        onClick={() => void importSettings()}
                      >
                        {tr("Import")}</button>
                    </div>
                  </div>
                    </div>
                  </section>
                  )}
                  {on("about") && (
                  <section className="settings-group">
                    <h3 className="settings-group-title"><Icon name="info" />{tr("About")}</h3>
                    <div className="settings-group-rows">
                  <div className="setting-row about-row">
                    <div>
                      <strong>Monolab</strong>
                      {appVersion && <small>v{appVersion}</small>}
                      <small className="about-notice">
                        {tr("This app is a personal project and is not affiliated with Mojang or Microsoft.")}
                      </small>
                      <small className="about-notice">
                        {tr("Server files (Vanilla, Paper, Purpur, Leaf, Folia, Fabric, Forge, NeoForge, Pumpkin) are not bundled; they are downloaded from each project's official source and are subject to that project's terms.")}
                      </small>
                      <small className="about-notice">
                        {tr("The Paper and Velocity logos are PaperMC brand assets. The Purpur, Fabric, Forge and NeoForge logos belong to their respective projects. All logos use their original colors and proportions.")}
                      </small>
                      <small className="about-notice">
                        {tr("See the open-source notices for the full licenses of Inter, Noto Sans KR (SIL OFL 1.1) and all open-source components used.")}
                      </small>
                      <small className="about-notice">
                        {tr("Provided as is. This is a personal project, and the developer isn't liable for issues. Keep your own backups of the server folder, especially worlds.")}
                      </small>
                      <small className="about-notice">
                        {tr("Anonymous usage counts (a random install ID, versions, your OS and how often each tab is opened) are sent unless you turn them off in Settings > General. Otherwise the internet is used only to download server files, plugins and mods from their distributors and to check for updates. The web panel and the relay connection open only when you turn them on.")}
                      </small>
                      <small className="about-notice about-legal">NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.</small>
                    </div>
                    {!onWeb && (
                      <div className="setting-buttons">
                        <button
                          className="button secondary small"
                          onClick={() => void call(() => commands.openNotices(), tr("Opened the open-source notices."))}
                        >
                          {tr("Open-source notices")}</button>
                      </div>
                    )}
                  </div>
                    </div>
                  </section>
                  )}
                </div>
                )}
                {!searching && settingsTab === "account" && !onWeb && <NamesSettings />}
                <div className="settings-trash">
                {!searching && settingsTab === "trash" && trashLook && (
                  <TrashBrowser entry={trashLook} onBack={() => setTrashLook(null)} />
                )}
                {!searching && settingsTab === "trash" && !trashLook && (
                  <>
                    <div className="panel-head">
                      <div>
                        <h2>{tr("Trash")}</h2>
                        <p className="modal-copy">{tr("Servers removed from the list. Restore them with their previous settings.")}</p>
                      </div>
                      {trashEntries.length > 0 && (
                        <button className="button danger" type="button" onClick={() => void emptyTrash()}>
                          <Icon name="trash" />
                          {tr("Empty trash")}
                        </button>
                      )}
                    </div>
                    {trashEntries.length === 0 ? (
                      <EmptyState icon="trash" title={tr("Trash is empty")} />
                    ) : (
                      <List className="trash-list">
                        {trashEntries.map((entry) => (
                          <ListRow
                            key={entry.id}
                            data-trash-id={entry.id}
                            leading={
                              <span className="rail-tile big">
                                {entry.instance ? <CoreIcon core={entry.instance.core} /> : <Icon name="server" />}
                              </span>
                            }
                            title={entry.name}
                            subtitle={
                              <>
                                {entry.instance ? `${coreLabel(entry.instance.core, entry.instance.version)} · ` : ""}
                                {tr("Deleted {0}", [relativeTime(entry.deletedAt)])}
                              </>
                            }
                            actions={
                            <>
                            <IconButton icon="folder" label={tr("Browse files")} onClick={() => setTrashLook(entry)} />
                            <button className="button secondary small" type="button" onClick={() => void restoreTrashInstance(entry)}>
                              <Icon name="undo" />
                              {t("nav.restore")}
                            </button>
                            <IconButton
                              icon="trash"
                              label={tr("Delete permanently")}
                              className="danger"
                              onClick={() => void purgeTrash(entry)}
                            />
                            </>
                            }
                          />
                        ))}
                      </List>
                    )}
                  </>
                )}
                </div>
                </div>
              </>
            )}
</>
  );
}
