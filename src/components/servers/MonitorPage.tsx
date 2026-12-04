import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import type { AddonStatus as GenAddonStatus, GameEvent_Serialize, LiveState_Serialize, ResourceSample as GenResourceSample, ResourceSnapshot, TpsSnapshot } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { bytes, fileSize } from "../../lib/format";
import { has, kindOf } from "../../lib/kinds";
import { keepSame, keepSameLive } from "../../lib/same";
import { tpCommand } from "../../lib/lag";
import { period, useAttention } from "../../lib/polling";
import { useServices } from "../../lib/services";
import { Card, EmptyState, Term } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { Sparkline } from "../ui/Sparkline";
import { AdvancedMonitor } from "../monitor/AdvancedMonitor";
import { AddonSettings } from "../monitor/AddonSettings";

type AddonStatus = Sent<GenAddonStatus>;
type Resource = Sent<ResourceSnapshot>;
type Tps = Sent<TpsSnapshot>;
type ResourceSample = Sent<GenResourceSample>;
export type MonitorServer = { id: string; name: string; core: string; status: string; maxMemoryMib: number; remoteHost?: string | null; panelHost?: string | null };

function orDash(value: number | null | undefined, format: (value: number) => string) {
  return value == null ? "—" : format(value);
}

function readAdvanced() {
  try {
    return localStorage.getItem("monolab-monitor-advanced") === "1";
  } catch {
    return false;
  }
}

/** A server's Monitor tool: live CPU, memory and TPS while it runs, the add-on's minute records once it's stopped. */
export function MonitorPage({
  server,
  addon: given,
  top,
  lagCard,
  onDisk,
  settingsOpen = false,
  onSettings,
  onUpdateAddon,
}: {
  server: MonitorServer;
  /** The add-on's state when the caller already tracks it; read here otherwise. */
  addon?: AddonStatus | null;
  /** Shown above the head: the add-on install strip. */
  top?: ReactNode;
  lagCard?: ReactNode;
  onDisk?: () => void;
  settingsOpen?: boolean;
  onSettings?: (open: boolean) => void;
  onUpdateAddon?: Parameters<typeof AddonSettings>[0]["onUpdate"];
}) {
  const { onError, onNotice } = useServices();
  const attention = useAttention();
  const [own, setOwn] = useState<AddonStatus | null>(null);
  const addon = given === undefined ? own : given;
  const [resource, setResource] = useState<Resource | null>(null);
  const [tps, setTps] = useState<Tps | null>(null);
  const [history, setHistory] = useState<ResourceSample[]>([]);
  const [live, setLive] = useState<LiveState_Serialize | null>(null);
  const [perfHistory, setPerfHistory] = useState<GameEvent_Serialize[]>([]);
  const [perfDays, setPerfDays] = useState<string[]>([]);
  const [perfDay, setPerfDay] = useState("");
  const [advancedMonitor, setAdvancedMonitor] = useState(readAdvanced);
  const [copied, setCopied] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const running = server.status === "running";

  useEffect(() => {
    if (given !== undefined) return;
    void commands.addonStatus(server.id).then(setOwn).catch(() => setOwn(null));
  }, [server.id, given]);

  useEffect(() => {
    void loadPerfHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, running]);

  const monitorPeriod = period(server.remoteHost ? 3_000 : 1_000, attention);
  const busy = useRef(false);
  useEffect(() => {
    const id = server.id;
    const read = () => {
      if (busy.current) return;
      busy.current = true;
      void Promise.all([commands.getResourceSnapshot(id), commands.getTpsSnapshot(id), commands.getResourceHistory(id)])
        .then(([nextResource, nextTps, nextHistory]) => {
          setResource((old) => keepSame(old, nextResource));
          setTps((old) => keepSame(old, nextTps));
          setHistory((old) => keepSame(old, nextHistory));
        })
        .catch(() => undefined)
        .finally(() => {
          busy.current = false;
        });
    };
    read();
    if (!running || monitorPeriod === null) return;
    const timer = window.setInterval(read, monitorPeriod);
    return () => window.clearInterval(timer);
  }, [server.id, running, monitorPeriod]);

  const livePeriod = period(1_000, attention);
  useEffect(() => {
    const id = server.id;
    const read = () =>
      void commands
        .readLive(id)
        .then((next) => setLive((old) => keepSameLive(old, next)))
        .catch(() => setLive(null));
    read();
    if (livePeriod === null) return;
    const timer = window.setInterval(read, livePeriod);
    return () => window.clearInterval(timer);
  }, [server.id, livePeriod]);

  async function loadPerfHistory(day = "") {
    try {
      const [rows, days] = await Promise.all([commands.perfHistory(server.id, day), commands.listEventDays(server.id)]);
      setPerfHistory(rows);
      setPerfDays(days);
      setPerfDay(day || days[0] || "");
    } catch {
      setPerfHistory([]);
      setPerfDays([]);
    }
  }

  function toggleAdvancedMonitor(on: boolean) {
    if (on !== advancedMonitor && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // The page below the head fades and rises in after the switch, so the change of view reads as one.
      requestAnimationFrame(() => {
        pageRef.current?.querySelectorAll<HTMLElement>(":scope > :not(.wb-head)").forEach((one) => {
          one.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" });
        });
      });
    }
    setAdvancedMonitor(on);
    try {
      localStorage.setItem("monolab-monitor-advanced", on ? "1" : "0");
    } catch {
      // Kept for this session only.
    }
  }

  async function copyTp(command: string, key: string) {
    await navigator.clipboard.writeText(command).catch(() => {});
    setCopied(key);
    window.setTimeout(() => setCopied((now) => (now === key ? null : now)), 1400);
    onNotice(tr("Command copied! Paste it into the in-game chat."));
  }

  const recentHistory = history.slice(-100);
        // Live graphs while the server runs, the add-on's minute records once it's stopped.
        const chartView = server.status === "running" || perfHistory.length === 0 ? "now" : "past";
        return (
        <div className="tool-content monitor-page" ref={pageRef}>
          {top}
          <div className="wb-head">
            <h1>{tr("Monitor")}</h1>
            {/* Sub-tabs right after the title, on the left, like every other tab (C9). */}
            <div className="wb-seg slide mon-view" role="tablist" aria-label={tr("View")} style={{ "--at": advancedMonitor ? 1 : 0 } as CSSProperties}>
              {([[false, tr("Basic")], [true, tr("Advanced")]] as const).map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  role="tab"
                  aria-selected={advancedMonitor === value}
                  className={advancedMonitor === value ? "on" : ""}
                  onClick={() => toggleAdvancedMonitor(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="live-spacer" />
            {perfHistory.length > 0 && perfDays.length > 1 && server.status !== "running" && (
              <Dropdown
                value={perfDay}
                onChange={(day) => void loadPerfHistory(day)}
                options={perfDays.slice(0, 30).map((day) => ({ value: day, label: day }))}
              />
            )}
            {onSettings && addon?.installed && (
              <button
                className={`wb-icon ${settingsOpen ? "on" : ""}`}
                aria-label={tr("Add-on settings")}
                aria-pressed={settingsOpen}
                data-tip={tr("Add-on settings")}
                onClick={() => onSettings?.(!settingsOpen)}
              >
                <Icon name="puzzle" />
                {addon.needsUpdate && <i className="wb-icon-dot" aria-hidden />}
              </button>
            )}
            {onDisk && !server.panelHost && (
              <button className="wb-icon" aria-label={tr("Disk usage")} data-tip={tr("Disk usage")} onClick={onDisk}>
                <Icon name="disk" />
              </button>
            )}
          </div>
          <div className="tool-top wb-note">
            <p>
              {live && server.status === "running"
                ? server.remoteHost
                  ? tr("TPS and entities every second, CPU and memory every 3 seconds (SSH)")
                  : tr("Updates every second")
                : server.status !== "running"
                  ? tr("Updates every second while the server is running. Past records are below.")
                  : addon?.installed
                    ? tr("Data appears once the add-on sends it.")
                    : tr("TPS and player data require Monolab {0}.", [addon?.kind ?? tr("plugin")])}
            </p>
          </div>
          <div className="page-body">
          {server.status === "running" && (
          <div className="monitor-grid">
            <div>
              <span>CPU</span>
              <strong>
                {orDash(server.status === "running" && resource ? resource.cpuPercent ?? 0 : null, (v) => `${v.toFixed(1)}%`)}
              </strong>
            </div>
            <div>
              <span>{tr("Memory use")}</span>
              <strong>
                {orDash(server.status !== "running" ? null : live?.memoryMib != null ? live.memoryMib : resource ? resource.memoryMib : null, (v) => (v < 1024 ? fileSize(v * 1048576) : bytes(v)))}
              </strong>
            </div>
            {advancedMonitor && live?.chunks != null && (
              <div>
                <span><Term hint={tr("Chunks: the world is loaded in 16×16 block pieces around players. More loaded chunks use more memory.")}>{tr("Loaded chunks")}</Term></span>
                <strong>{orDash(live.chunks, (v) => Math.round(v).toLocaleString())}</strong>
              </div>
            )}
            {advancedMonitor && live?.entities != null && (
              <div>
                <span>{tr("Entities")}</span>
                <strong>{orDash(live.entities, (v) => Math.round(v).toLocaleString())}</strong>
              </div>
            )}
            {(
              <div className={(() => {
                const value = live?.tps ?? tps?.tps ?? null;
                return value == null || server.status !== "running" ? "" : value < 15 ? "danger" : value < 18 ? "warn" : "";
              })()}>
                <span><Term hint={tr("TPS: how many times a second the server updates the game. 20 is normal.")}>TPS</Term></span>
                <strong>
                  {orDash(live?.tps ?? tps?.tps ?? null, (v) => v.toFixed(2))}
                </strong>
              </div>
            )}
            {advancedMonitor && (
              <div>
                <span><Term hint={tr("MSPT: how long one game update takes. Under 50 ms keeps 20 TPS.")}>MSPT</Term></span>
                <strong>
                  {orDash(live?.mspt ?? tps?.mspt ?? null, (v) => `${v.toFixed(1)} ms`)}
                </strong>
              </div>
            )}
          </div>
          )}
          {settingsOpen && onUpdateAddon && addon?.installed && <AddonSettings serverId={server.id} serverName={server.name} status={addon} onUpdate={onUpdateAddon} onError={onError} onClose={() => onSettings?.(false)} />}
          {advancedMonitor && server.status !== "running" && (
            <EmptyState icon="cpu" title={tr("Start the server to see the advanced view.")} hint={tr("Tick times, JVM details, memory areas and this PC's load appear while it runs.")} />
          )}
          {advancedMonitor && server.status === "running" && (
            <AdvancedMonitor
              serverId={server.id}
              local={!server.remoteHost && !server.panelHost}
              jvm={live?.jvm}
              jvmCards={has(server.core, "java") && !!kindOf(server.core).addons}
              onUpdateAddon={onUpdateAddon ? () => void onUpdateAddon() : undefined}
            />
          )}
          {server.status === "running" && (
            <div className="monitor-insight">
              {lagCard}
              {advancedMonitor && (
              <Card
                className="entity-card"
                title={<Term hint={tr("Entities: mobs, dropped items, minecarts and other moving things. Too many slow the server down.")}>{tr("Entities")}</Term>}
                aside={
                  live?.entities != null ? (
                    <span className="muted">{orDash(live.entities, (v) => tr("{0} in total", [Math.round(v).toLocaleString()]))}</span>
                  ) : null
                }
              >
                {!live || live.entityKinds.length === 0 ? (
                  <p className="muted lag-note">
                    {!live
                      ? tr("Data is grouped by type once Monolab {0} starts reporting.", [addon?.kind ?? tr("add-on")])
                      : live.entities
                        ? tr("Counts by type require add-on 15 or later. Update it above.")
                        : tr("No living entities.")}
                  </p>
                ) : (
                  <>
                    <ul className="entity-kinds">
                      {live.entityKinds.map((one) => (
                        <li key={one.type} title={one.type}>
                          <span
                            className="entity-bar"
                            style={{ width: `${Math.max(2, (one.count / Math.max(1, live.entityKinds[0].count)) * 100)}%` }}
                            aria-hidden="true"
                          />
                          <code>{one.type}</code>
                          <strong>{one.count.toLocaleString()}</strong>
                        </li>
                      ))}
                    </ul>
                    {live.worlds.length > 1 && (
                      <p className="muted entity-worlds">
                        {live.worlds.map((world) => `${world.name} ${world.entities.toLocaleString()}`).join(" · ")}
                      </p>
                    )}
                    {live.hotspots.length > 0 && (
                      <div className="entity-hotspots">
                        <h4>{tr("Crowded chunks")}</h4>
                        <ul>
                          {live.hotspots.map((spot) => {
                            const x = spot.x * 16 + 8;
                            const z = spot.z * 16 + 8;
                            const key = `spot-${spot.world ?? ""}-${spot.x}-${spot.z}`;
                            return (
                              <li key={key}>
                                <span className="hotspot-where">
                                  {spot.world ?? "world"} <code>{x}, {z}</code>
                                </span>
                                <span className="hotspot-what">
                                  <strong>{spot.count.toLocaleString()}</strong>
                                  {spot.top && <code>{spot.top}</code>}
                                </span>
                                <button
                                  type="button"
                                  className={`icon-button copy-mark ${copied === key ? "done" : ""}`}
                                  aria-label={tr("Copy teleport command")}
                                  data-tip={tr("Copy teleport command")}
                                  onClick={() => void copyTp(tpCommand(spot.world, x, z), key)}
                                >
                                  <Icon name={copied === key ? "check" : "copy"} />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </Card>
              )}
            </div>
          )}
          {(chartView === "past" && perfHistory.length > 0) || (advancedMonitor && server.status !== "running") ? null : server.status !== "running" && history.length === 0 ? (
            <EmptyState
              icon="cpu"
              title={tr("Start the server to see CPU, memory and TPS graphs.")}
              hint={perfHistory.length > 0 ? tr("Past records from the add-on are below.") : tr("With the add-on installed, performance is recorded every minute, so you can look back at times the app was closed.")}
            />
          ) : (
          <div className="chart-stack">
            <Sparkline
              label="CPU"
              unit="%"
              max={100}
              format={(value) => value.toFixed(0)}
              samples={recentHistory.map((sample) => ({
                at: sample.at,
                value: sample.cpuPercent,
              }))}
            />
            <Sparkline
              label={tr("Memory")}
              unit=" GB"
              max={server.maxMemoryMib / 1024}
              format={(value) => value.toFixed(1)}
              samples={recentHistory.map((sample) => ({
                at: sample.at,
                value: sample.memoryMib == null ? null : sample.memoryMib / 1024,
              }))}
            />
            {(
            <Sparkline
              label="TPS"
              unit=""
              max={20}
              threshold={18}
              format={(value) => value.toFixed(1)}
              samples={recentHistory.map((sample) => ({
                at: sample.at,
                value: sample.tps,
              }))}
            />
            )}
          </div>
          )}
          {perfHistory.length > 0 && server.status !== "running" && (
            <div className="perf-past">
              <div className="chart-stack">
                <Sparkline
                  label="TPS"
                  unit=""
                  max={20}
                  threshold={18}
                  format={(value) => value.toFixed(1)}
                  samples={perfHistory.map((one) => ({
                    at: Math.round(one.at / 1000),
                    value: one.tps ?? 0,
                  }))}
                />
                <Sparkline
                  label={tr("Memory")}
                  unit=" GB"
                  max={server.maxMemoryMib / 1024}
                  format={(value) => value.toFixed(1)}
                  samples={perfHistory.map((one) => ({
                    at: Math.round(one.at / 1000),
                    value: (one.memoryMib ?? 0) / 1024,
                  }))}
                />
                <Sparkline
                  label={tr("Players")}
                  unit={tr("suffix.people")}
                  format={(value) => value.toFixed(0)}
                  samples={perfHistory.map((one) => ({
                    at: Math.round(one.at / 1000),
                    value: one.players ?? 0,
                  }))}
                />
              </div>
            </div>
          )}
          </div>
        </div>
        );
}
