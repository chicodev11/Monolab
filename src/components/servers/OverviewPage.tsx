import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { CoreBuildNews, InstanceView, JavaRuntime } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { useServices } from "../../lib/services";
import { Banner, SegmentedControl, LongText } from "../primitives";
import { Icon } from "../ui/Icon";
import { PanelStartupCard } from "../remote/PanelStartupCard";
import { Dropdown } from "../ui/Dropdown";
import { onWeb } from "../../lib/bridge";
import { coreLabel, has } from "../../lib/kinds";

const isNative = (core: string) => !has(core, "java");

type Instance = Sent<InstanceView>;

const aikarJvmArgs =
  "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1";

export function OverviewPage({ server, panelName, onVersion }: { server: Instance; panelName?: string; onVersion?: () => void }) {
  const { onError, onNotice, confirm, askText, askChoice, call, refresh } = useServices();
  const [systemMemoryMib, setSystemMemoryMib] = useState<number | null>(null);
  const [javaNeed, setJavaNeed] = useState<number | null>(null);
  const [buildNews, setBuildNews] = useState<CoreBuildNews | null>(null);
  const [memoryMib, setMemoryMib] = useState(server.maxMemoryMib);
  const [minMemoryMib, setMinMemoryMib] = useState(server.minMemoryMib || server.maxMemoryMib);
  const [memoryHandlesSwapped, setMemoryHandlesSwapped] = useState(false);
  const [lowOnTop, setLowOnTop] = useState(false);
  const [javaList, setJavaList] = useState<JavaRuntime[]>([]);
  const [remoteJavas, setRemoteJavas] = useState<JavaRuntime[] | null>(null);
  const [jvmArgs, setJvmArgs] = useState(server.jvmArgs);
  const [customCommand, setCustomCommand] = useState(server.customCommand ?? "");
  const [customMode, setCustomMode] = useState(!!server.customCommand?.trim());
  const [scriptMode, setScriptMode] = useState(!!server.startScript?.trim());
  const [scriptPick, setScriptPick] = useState(server.startScript ?? "");
  const [scriptChoices, setScriptChoices] = useState<string[] | null>(null);
  const [javaPath, setJavaPath] = useState(server.javaPath || "java");
  const [javaBusy, setJavaBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<number | null>(null);
  const javaChoices = server.remoteHost ? (remoteJavas ?? []) : javaList;

  useEffect(() => {
    void commands.systemMemoryMib().then(setSystemMemoryMib).catch(() => {});
    void commands.requiredJava(server.id).then(setJavaNeed).catch(() => {});
    void commands.checkCoreBuild(server.id).then(setBuildNews).catch(() => setBuildNews(null));
    void refreshJavaList();
    if (server.remoteHost) void refreshRemoteJavas(server.id);
    if (server.startScript?.trim()) void commands.listStartScripts(server.id).then(setScriptChoices, () => setScriptChoices([]));
    return () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (server.status !== "stopped" || isNative(server.core)) return;
    const same =
      Number(memoryMib) === server.maxMemoryMib &&
      Number(minMemoryMib) === (server.minMemoryMib || server.maxMemoryMib) &&
      jvmArgs.trim() === (server.jvmArgs ?? "").trim() &&
      (javaPath.trim() || "java") === (server.javaPath || "java");
    if (same) return;
    const timer = window.setTimeout(() => void saveLaunchSettings(true), 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryMib, minMemoryMib, jvmArgs, javaPath]);

  async function getJava() {
    const suggested = await commands.requiredJava(server.id);
    const picked = await askChoice(
      tr("Choose the Java version to install"),
      tr("Downloaded from Adoptium to the Monolab folder, without a system-wide installation."),
      [8, 11, 17, 21, 25].map((major) => ({
        value: String(major),
        label: `Java ${major}`,
      })),
      String(suggested),
    );
    if (!picked) return;
    const major = Number(picked);
    setJavaBusy(true);
    try {
      const runtime = await commands.downloadJava(major);
      setJavaPath(runtime.path);
      await refreshJavaList();
      onNotice(tr("Downloaded Java {0} and assigned it to this server.", [runtime.major]));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setJavaBusy(false);
    }
  }
  async function refreshJavaList() {
    try {
      setJavaList(await commands.listJavaRuntimes());
    } catch {
      setJavaList([]);
    }
  }
  async function refreshRemoteJavas(id: string) {
    setRemoteJavas(null);
    try {
      setRemoteJavas(await commands.listRemoteJavas(id));
    } catch (cause) {
      setRemoteJavas([]);
      onError(String(cause));
    }
  }
  async function typeRemoteJava() {
    const typed = await askText(
      tr("Java path on the SSH server"),
      tr("Enter the full path ending in /bin/java (e.g. /opt/jdk-25/bin/java)"),
      javaPath !== "java" ? javaPath : "",
      tr("Use"),
    );
    if (typed?.trim()) setJavaPath(typed.trim());
  }
  async function pickJavaPath() {
    try {
      const picked = await open({
        multiple: false,
        title: tr("Choose java executable"),
        filters: [{ name: tr("Java executable"), extensions: ["exe"] }],
      });
      if (typeof picked === "string") setJavaPath(picked);
    } catch (cause) {
      onError(String(cause));
    }
  }
  async function setStartWithApp(on: boolean) {
    await call(
      () => commands.setStartWithApp(server.id, on),
      on ? tr("Starts with the app.") : tr("Doesn't start with the app."),
    );
  }
  async function setCrashRestart(on: boolean) {
    await call(
      () => commands.setCrashRestart(server.id, on),
      on ? tr("Restarts after a crash.") : tr("Doesn't restart after a crash."),
    );
  }
  async function applyAikarPreset() {
    if (
      jvmArgs.trim() &&
      jvmArgs.trim() !== aikarJvmArgs &&
      !(await confirm(
        tr("Replace the JVM flags with Aikar's preset?"),
        tr("Replaces all current flags with the preset. Copy any custom flags first. Changes won't apply until you select Save."),
        tr("Use preset"),
      ))
    )
      return;
    setJvmArgs(aikarJvmArgs);
  }
  async function saveLaunchSettings(quiet = false) {
    const save = () =>
      commands.updateLaunchSettings({
          id: server.id,
          maxMemoryMib: Number(memoryMib),
          minMemoryMib: Number(minMemoryMib),
          jvmArgs: jvmArgs.trim(),
          javaPath: javaPath.trim() || "java",
        });
    if (quiet) {
      try {
        await save();
        await refresh();
      } catch {
      }
      return;
    }
    await call(save, tr("Launch settings saved!"));
  }
  function flashCopied(key: string) {
    setCopied(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1400);
  }

  return (
        <div className="tool-content overview">
          <div className="overview-scroll">
          {server.crashReason && (
            <Banner tone="warn">{tr("Exit reason")}: {trBack(server.crashReason)}</Banner>
          )}
          {server.status !== "stopped" && (
            <p className="locked-note">
              <Icon name="alert" />
              {tr("Stop the server before changing these settings.")}</p>
          )}
          {server.panelHost ? (
            <PanelStartupCard
              id={server.id}
              panelName={panelName ?? tr("Panel")}
              onError={(message) => onError(message)}
              onNotice={(message) => onNotice(message)}
            />
          ) : (
          <>
          <div className={`overview-grid ${isNative(server.core) ? "overview-one" : "overview-pair"}`}>
          {!isNative(server.core) && (
          <fieldset className="overview-lock overview-lock-cell" disabled={server.status !== "stopped"}>
            <div className="setting-card java-card">
              <span className="setting-title">{tr("Java executable")}</span>
              <div className="java-row">
                <Dropdown
                  value={javaPath || "java"}
                  onChange={setJavaPath}
                  options={[
                    {
                      value: "java",
                      label: tr("Auto"),
                      hint: server.remoteHost ? tr("java on the Ubuntu PATH") : tr("Recommended"),
                    },
                    ...javaChoices.map((item) => ({
                      value: item.path,
                      label: `Java ${item.major}`,
                      hint: item.source,
                    })),
                    ...(javaPath &&
                    javaPath !== "java" &&
                    !javaChoices.some((item) => item.path === javaPath)
                      ? [{ value: javaPath, label: javaPath, hint: tr("Browse") }]
                      : []),
                  ]}
                />
              </div>
              {server.remoteHost ? (
              <span className="title-actions java-actions">
                <button className="icon-button" aria-label={tr("Scan again")} data-tip={tr("Scans the SSH server for installed Java versions again.")} disabled={remoteJavas === null} onClick={() => void refreshRemoteJavas(server.id)}>
                  <Icon name="refresh" />
                </button>
                <button className="icon-button" aria-label={tr("Enter path")} data-tip={tr("Enter the path to a Java executable that isn't listed.")} onClick={() => void typeRemoteJava()}>
                  <Icon name="pencil" />
                </button>
              </span>
              ) : (
              <span className="title-actions java-actions">
                <button className="icon-button" aria-label={tr("Scan again")} data-tip={tr("Scans this computer for installed Java versions again.")} onClick={() => void refreshJavaList()}>
                  <Icon name="refresh" />
                </button>
                <button className="icon-button" aria-label={tr("Install Java")} disabled={javaBusy} data-tip={javaBusy ? tr("Downloading…") : tr("Downloads and installs the right Java for this server from Adoptium.")} onClick={() => void getJava()}>
                  <Icon name="import" />
                </button>
                {!onWeb && (
                  <button className="icon-button" aria-label={tr("Browse")} data-tip={tr("Browse")} onClick={() => void pickJavaPath()}>
                    <Icon name="folder" />
                  </button>
                )}
              </span>
              )}
              {(() => {
                const picked = javaPath && javaPath !== "java" ? javaChoices.find((one) => one.path === javaPath) : null;
                const auto = server.remoteHost
                  ? javaChoices.find((one) => one.source === "PATH default") ?? null
                  : javaNeed != null ? javaList.filter((one) => one.major >= javaNeed).sort((a, b) => a.major - b.major)[0] ?? null : null;
                const fits = picked
                  ? (javaNeed == null || picked.major >= javaNeed)
                  : server.remoteHost && auto && javaNeed != null
                    ? auto.major >= javaNeed
                    : true;
                if (fits) return null;
                return (
                  <p className="memory-note java-note warn">
                    <Icon name="alert" />
                    {javaNeed != null ? tr("This server needs Java {0}+", [javaNeed]) : tr("Checking Java requirements…")}
                    {server.remoteHost && remoteJavas === null
                      ? ` · ${tr("Looking for Java on the SSH server…")}`
                      : picked
                      ? ` · ${tr("Selected")}: Java ${picked.major} (${picked.source})`
                      : javaPath && javaPath !== "java"
                        ? ` · ${tr("Selected")}: ${javaPath}`
                      : auto
                        ? ` · ${tr("Automatic")}: Java ${auto.major} (${auto.source})`
                        : server.remoteHost
                          ? ` · ${tr("No Java on the Ubuntu PATH")}`
                        : javaNeed != null && javaList.length
                          ? ` · ${tr("No compatible Java — downloads on start")}`
                          : ""}
                    {<em>{picked ? tr("The selected Java version is too old.") : tr("This Java version is too old. Choose a newer one from the list.")}</em>}
                  </p>
                );
              })()}
            </div>

          </fieldset>
          )}
          <div className="setting-card core-card">
            <span className="setting-title">{tr("Core")}</span>
            <strong className="strip-core core-value">
              {`${coreLabel(server.core, server.version)}${server.coreBuild ? ` · ${server.coreBuild}` : ""}`}
            </strong>
            {(
            <>
            <span className="title-actions">
              <button
                type="button"
                className="button secondary small"
                data-tip={tr("Change or roll back the Minecraft version.")}
                onClick={onVersion}
              >
                <Icon name="tag" />
                {tr("Change version")}
                {buildNews?.behind && <span className="new-dot" aria-label={tr("A new build is available")} />}
              </button>
            </span>
            <p className={`memory-note core-note ${buildNews?.behind ? "warn" : ""}`}>
              <Icon name={buildNews?.behind ? "alert" : buildNews && !buildNews.unknown ? "check" : "tag"} />
              {buildNews == null
                ? tr("Checking for a newer build…")
                : buildNews.behind
                  ? `${tr("A new build is available")} · ${buildNews.current || "?"} → ${buildNews.newest}`
                  : buildNews.unknown
                    ? tr("Can't check for updates without the build number")
                    : tr("Latest build")}
            </p>
            </>
            )}
          </div>
          </div>
          <fieldset
            className="overview-lock"
            disabled={server.status !== "stopped"}
          >
          {isNative(server.core) ? (
            <div className="setting-card">
              <span className="setting-title">{tr("Launch settings")}</span>
              <p>
                {tr("This server doesn't run on Java, so memory and launch options aren't available. Change the port, game mode, whitelist and other options in Server settings (pumpkin.toml).")}
              </p>
            </div>
          ) : (
          <>
          <div className="overview-grid overview-one">
            <div className="setting-card memory-card">
              <span className="setting-title">
                {tr("Memory")}<strong className={`memory-value ${systemMemoryMib != null && memoryMib / systemMemoryMib > 0.6 ? "warn" : ""}`}>
                  {minMemoryMib === memoryMib
                    ? `${(memoryMib / 1024).toFixed(1)} GB`
                    : `${(minMemoryMib / 1024).toFixed(1)} ~ ${(memoryMib / 1024).toFixed(1)} GB`}
                </strong>
              </span>
              <div
                className="range-pair"
                onPointerDown={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  const ratio = (event.clientX - box.left) / box.width;
                  const at = 512 + ratio * (16384 - 512);
                  setLowOnTop(
                    minMemoryMib !== memoryMib &&
                      Math.abs(at - minMemoryMib) <= Math.abs(at - memoryMib),
                  );
                }}
              >
                {(() => {
                  const pct = (mib: number) => ((mib - 512) / (16384 - 512)) * 100;
                  const same = memoryMib === minMemoryMib;
                  return (
                    <>
                      {!same && <div className="range-base" style={{ right: `${100 - pct(minMemoryMib)}%` }} aria-hidden />}
                      <div
                        className="range-fill"
                        style={{
                          left: same ? 0 : `${pct(minMemoryMib)}%`,
                          right: `${100 - pct(memoryMib)}%`,
                        }}
                        aria-hidden
                      />
                      <span className="range-knob low" style={{ left: `calc(${pct(minMemoryMib) / 100} * (100% - var(--knob)))` }} aria-hidden />
                      <span className="range-knob high" style={{ left: `calc(${pct(memoryMib) / 100} * (100% - var(--knob)))` }} aria-hidden />
                    </>
                  );
                })()}
                <input
                  className={`memory-slider ${memoryHandlesSwapped ? "high" : "low"} ${!memoryHandlesSwapped && lowOnTop ? "on-top" : ""}`}
                  type="range"
                  min="512"
                  max="16384"
                  step="512"
                  aria-label={memoryHandlesSwapped ? tr("Max memory") : tr("Initial memory")}
                  value={memoryHandlesSwapped ? memoryMib : minMemoryMib}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (memoryHandlesSwapped) {
                      if (next < minMemoryMib) {
                        setMemoryMib(minMemoryMib);
                        setMinMemoryMib(next);
                        setMemoryHandlesSwapped(false);
                        setLowOnTop(true);
                      } else {
                        setMemoryMib(next);
                      }
                    } else if (next > memoryMib) {
                      setMinMemoryMib(memoryMib);
                      setMemoryMib(next);
                      setMemoryHandlesSwapped(true);
                      setLowOnTop(false);
                    } else {
                      setMinMemoryMib(next);
                    }
                  }}
                />
                <input
                  className={`memory-slider ${memoryHandlesSwapped ? "low" : "high"} ${memoryHandlesSwapped && lowOnTop ? "on-top" : ""}`}
                  type="range"
                  min="512"
                  max="16384"
                  step="512"
                  aria-label={memoryHandlesSwapped ? tr("Initial memory") : tr("Max memory")}
                  value={memoryHandlesSwapped ? minMemoryMib : memoryMib}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (memoryHandlesSwapped) {
                      if (next > memoryMib) {
                        setMinMemoryMib(memoryMib);
                        setMemoryMib(next);
                        setMemoryHandlesSwapped(false);
                        setLowOnTop(false);
                      } else {
                        setMinMemoryMib(next);
                      }
                    } else if (next < minMemoryMib) {
                      setMemoryMib(minMemoryMib);
                      setMinMemoryMib(next);
                      setMemoryHandlesSwapped(true);
                      setLowOnTop(true);
                    } else {
                      setMemoryMib(next);
                    }
                  }}
                />
              </div>
              <div className="memory-ticks" aria-hidden>
                {[0.5, ...Array.from({ length: 16 }, (_, at) => at + 1)].map((gb) => (
                  <span key={gb} className={Math.round(gb * 1024) === memoryMib || Math.round(gb * 1024) === minMemoryMib ? "on" : ""} style={{ left: `calc(${(gb * 1024 - 512) / (16384 - 512)} * (100% - var(--knob)) + var(--knob) / 2)` }}>
                    {gb === 16 ? "16 GB" : gb}
                  </span>
                ))}
              </div>
              {systemMemoryMib != null && memoryMib / systemMemoryMib > 0.6 && (
                <p className="memory-note warn">
                  <Icon name="alert" />
                  <em>{tr("Allocating too much memory slows down your computer.")}</em>
                </p>
              )}
            </div>
          </div>

          </>
          )}

          </fieldset>
          {!isNative(server.core) && (
          <fieldset className="overview-lock" disabled={server.status !== "stopped"}>
          {(() => {
            const command = `${javaPath && javaPath !== "java" ? javaPath : "java"} -Xms${minMemoryMib}M -Xmx${memoryMib}M ${jvmArgs.trim()} -jar server.jar nogui`.replace(
              /\s+/g,
              " ",
            );
            const savedCustom = (server.customCommand ?? "").trim();
            const savedScript = (server.startScript ?? "").trim();
            const scriptExt = server.remoteHost ? ".sh" : ".bat·.cmd";
            const pickScript = (name: string) => {
              setScriptPick(name);
              if (name && name !== savedScript) {
                void call(() => commands.setStartScript(server.id, name), tr("Set to start with {0}!", [name]));
              }
            };
            const loadScripts = () => {
              setScriptChoices(null);
              void commands.listStartScripts(server.id).then(
                (found) => {
                  setScriptChoices(found);
                  const keep = savedScript && found.includes(savedScript) ? savedScript : found[0] ?? "";
                  pickScript(keep);
                },
                (cause) => {
                  setScriptChoices([]);
                  onError(String(cause));
                },
              );
            };
            return (
          <div className="setting-card command-card compact">
            <span className="setting-title">
              {tr("Start command")}
              {!onWeb && (
              <SegmentedControl
                value={scriptMode ? "script" : customMode ? "custom" : "auto"}
                options={[
                  { value: "auto", label: tr("Auto") },
                  { value: "custom", label: tr("Custom") },
                  { value: "script", label: tr("Startup file") },
                ]}
                onChange={(next) => {
                  if (next === "script") {
                    setScriptMode(true);
                    setCustomMode(false);
                    loadScripts();
                    return;
                  }
                  setScriptMode(false);
                  if (next === "custom") {
                    setCustomMode(true);
                    if (!customCommand.trim()) setCustomCommand(command);
                    return;
                  }
                  setCustomMode(false);
                  if (savedCustom) {
                    void call(() => commands.setCustomCommand(server.id, ""), tr("Switched back to the automatic command."));
                  }
                  if (savedScript) {
                    void call(() => commands.setStartScript(server.id, ""), tr("Switched back to the automatic command."));
                  }
                }}
              />
              )}
              {onWeb && savedCustom && <span className="chip subtle">{tr("Custom command — editable in the app only")}</span>}
              {onWeb && savedScript && <span className="chip subtle">{tr("Startup file {0} — editable in the app only", [savedScript])}</span>}
              {!customMode && !scriptMode && (
                <button
                  className="button secondary small"
                  data-tip={tr("Fills the input with Aikar's G1GC flags.")}
                  onClick={() => void applyAikarPreset()}
                >
                  {tr("Aikar's flags")}</button>
              )}
            </span>
            {scriptMode ? (
              <>
                <p>
                  {server.remoteHost
                    ? tr("Runs the .sh file in the server folder using bash, with its java and memory settings.")
                    : tr("Runs the .bat/.cmd file in the server folder as written, using its java and memory settings. The app handles a trailing pause when the server stops.")}
                </p>
                <div className="overview-actions script-pick">
                  {scriptChoices === null ? (
                    <span className="muted">{tr("Searching…")}</span>
                  ) : scriptChoices.length === 0 ? (
                    <span className="muted">{tr("No {0} file found directly inside the server folder.", [scriptExt])}</span>
                  ) : (
                    <Dropdown value={scriptPick} options={scriptChoices.map((one) => ({ value: one, label: one }))} onChange={(value: string) => pickScript(value)} />
                  )}
                  <button className="icon-button" aria-label={tr("Scan again")} data-tip={tr("Scan again")} onClick={loadScripts}>
                    <Icon name="refresh" />
                  </button>
                </div>
                <small className="muted"><LongText>{tr("The web panel and Claude can start it only if the file hasn't changed since you last started it in the app (for safety).")}</LongText></small>
              </>
            ) : customMode ? (
              <>
                <p><LongText>{tr("Runs this command as entered. The first word must be java; the rest runs without validation. You can only change it in the app.")}</LongText></p>
                <textarea
                  className="command-custom"
                  value={customCommand}
                  onChange={(event) => setCustomCommand(event.target.value)}
                  spellCheck={false}
                  rows={3}
                />
                <div className="overview-actions">
                  <button
                    className="button ghost small"
                    onClick={() => setCustomCommand(command)}
                  >
                    {tr("Use automatic command")}
                  </button>
                  <button
                    className="button primary small"
                    disabled={customCommand.trim() === savedCustom || !customCommand.trim()} data-tip={(customCommand.trim() === savedCustom || !customCommand.trim()) ? (!customCommand.trim() ? tr("Fill this in first.") : tr("Nothing has changed yet.")) : undefined}
                    onClick={() =>
                      void call(
                        () => commands.setCustomCommand(server.id, customCommand.trim()),
                        tr("Start command saved!"),
                      )
                    }
                  >
                    {tr("Save")}
                  </button>
                  {savedCustom && customCommand.trim() === savedCustom && (
                    <span>{tr("Saved")}</span>
                  )}
                </div>
              </>
            ) : (
              <>
            <label className="jvm-field">
              <span>{tr("JVM options")}</span>
              <textarea
                value={jvmArgs}
                onChange={(event) => setJvmArgs(event.target.value)}
                placeholder={tr("Leave empty to use the default (-XX:+UseG1GC). Example: -XX:+UseG1GC -XX:MaxGCPauseMillis=200")}
                spellCheck={false}
                rows={1}
              />
            </label>
            {(() => {
              return (
                <div className="command-preview one-line" aria-label={tr("Command that will run")} data-tip={command}>
                  <code>{command}</code>
                  <button
                    type="button"
                    className={`icon-button copy-mark ${copied === "command" ? "done" : ""}`}
                    aria-label={tr("Copy command")}
                    data-tip={tr("Copy command")}
                    onClick={() => {
                      void navigator.clipboard.writeText(command);
                      flashCopied("command");
                      onNotice(tr("Command copied!"));
                    }}
                  >
                    <Icon name={copied === "command" ? "check" : "copy"} />
                  </button>
                </div>
              );
            })()}
              </>
            )}
          </div>
            );
          })()}
          </fieldset>
          )}
          <div className="overview-grid overview-one">
          <div className="setting-card">
            <div className="setting-row">
              <div>
                <strong>{tr("Start automatically")}</strong>
                <small>{tr("The server starts automatically when the app opens.")}</small>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={!!server.startWithApp}
                  onChange={(event) => void setStartWithApp(event.target.checked)}
                />
                <span />
              </label>
            </div>
            {!server.panelHost && (
              <div className="setting-row">
                <div>
                  <strong>{tr("Restart on crash")}</strong>
                  <small>
                    {server.remoteHost
                      ? tr("The SSH server restarts it by itself, even while the app is closed. Up to 3 times in 10 minutes. Applies from the next start.")
                      : tr("Restarts after an unexpected shutdown, excluding the Stop button or stop command. Up to 3 times in 10 minutes.")}
                  </small>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={!!server.crashRestart}
                    onChange={(event) => void setCrashRestart(event.target.checked)}
                  />
                  <span />
                </label>
              </div>
            )}
          </div>
          </div>
          </>
          )}
          </div>
        </div>
  );
}
