import type { SparkReport } from "../../lib/bindings";
import type { AddonStatus } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { copyText } from "../../lib/ui/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import type { LagDiagnosis } from "../../lib/bindings";
import { lagLine, type LagAction } from "../../lib/lag";
import { onWeb, onMonolink } from "../../lib/bridge";
import { type ContextItem } from "../../components/ui/ContextMenu";
import { Icon } from "../../components/ui/Icon";
import { tr, t } from "../../lib/i18n";
import { Banner, List, ListRow, Card, Badge } from "../../components/primitives";
import { relativeTime, isOff } from "../../lib/format";
import { Instance, Tool, isHomeTool, canTest } from "../shared";

type ServerCardsNeeds = {
  addon: AddonStatus | null;
  copiedKey: string | null;
  forceStop: (instance: Instance) => Promise<void>;
  groupItem: (instance: Instance) => ContextItem;
  installAddon: (target?: Instance) => Promise<boolean>;
  installSpark: () => Promise<void>;
  lagReport: LagDiagnosis | null;
  loadTool: (next: Tool, instance?: Instance | null, keepBrowse?: boolean) => Promise<false | undefined>;
  makeTestServer: (instance: Instance) => Promise<void>;
  onNode: boolean;
  openExternal: (url: string) => Promise<void>;
  openServerFolder: (instance: Instance) => Promise<void>;
  openVersionDialog: () => Promise<void>;
  removeAddon: () => Promise<void>;
  renameInstance: (instance: Instance) => Promise<void>;
  restartInstance: (instance: Instance) => Promise<void>;
  retrySsh: (host: string) => Promise<void>;
  runLagAction: (action: LagAction, key: string) => Promise<void>;
  selected: Instance | null;
  setContextMenu: Dispatch<SetStateAction<{ x: number; y: number; from?: { x: number; y: number; }; items: ContextItem[]; } | null>>;
  sparkBusy: boolean;
  sparkOpen: boolean;
  sparkReport: SparkReport | null;
  startSpark: (timed?: boolean) => Promise<void>;
  stopSpark: () => Promise<void>;
  teamHere: string[];
  toggle: (instance: Instance, skipCheck?: boolean) => Promise<void>;
  tool: Tool;
  serverAdmin: boolean;
  webAdmin: boolean;
};

export function useServerCards({ addon, copiedKey, forceStop, groupItem, installAddon, installSpark, lagReport, loadTool, makeTestServer, onNode, openExternal, openServerFolder, openVersionDialog, removeAddon, renameInstance, restartInstance, retrySsh, runLagAction, selected, serverAdmin, setContextMenu, sparkBusy, sparkOpen, sparkReport, startSpark, stopSpark, teamHere, toggle, tool, webAdmin }: ServerCardsNeeds) {

  const lagCardView = () => selected && (
    <Card
      className="lag-card"
      title={tr("Lag diagnosis")}
      aside={
        lagReport ? (
          !lagReport.hasLive ? (
            <Badge tone="subtle">{addon?.installed ? tr("Waiting for data") : tr("No add-on")}</Badge>
          ) : lagReport.lagging ? (
            <Badge tone="danger">{tr("Lagging")}{lagReport.tps != null ? ` · ${lagReport.tps.toFixed(1)} TPS` : ""}</Badge>
          ) : (
            <Badge tone="ok">{tr("Smooth")}{lagReport.tps != null ? ` · ${lagReport.tps.toFixed(1)} TPS` : ""}</Badge>
          )
        ) : (
          <Badge tone="subtle">{tr("Checking")}</Badge>
        )
      }
    >
      {!lagReport ? (
        <p className="muted lag-note">{tr("Collecting server and system metrics.")}</p>
      ) : (
        <>
          {!lagReport.hasLive && (
            <p className="muted lag-note">
              {addon?.installed ? tr("No data from the add-on yet. An empty server pauses, so this fills in once someone joins.") : tr("Monolab {0} is required to view server details (entities, chunks and heap). Only memory settings and CPU have been checked.", [addon?.kind ?? tr("add-on")])}
            </p>
          )}
          {lagReport.findings.length === 0 ? (
            <p className="muted lag-note">
              {lagReport.lagging
                ? tr("No cause found inside the server. A plugin or mod may be responsible. Try disabling recent additions one at a time, or use the spark profiler to find what's slowing down ticks.")
                : tr("If TPS drops, the cause appears here.")}
            </p>
          ) : (
            <List variant="box" className="lag-list">
              {lagReport.findings.map((one, index) => {
                const line = lagLine(one);
                const action = line.action;
                const key = `lag-${index}`;
                return (
                  <ListRow
                    key={key}
                    className={`lag-row ${one.level}`}
                    leading={<span className="lag-mark" aria-hidden="true" />}
                    title={line.title}
                    subtitle={line.detail || undefined}
                    actions={action && action.kind !== "overview" && (
                      <button
                        type="button"
                        className={`button small ${action.kind === "console" ? "danger" : "ghost"} ${action.kind === "copy" ? "copy-mark" : ""} ${copiedKey === key ? "done" : ""}`}
                        onClick={() => void runLagAction(action, key)}
                      >
                        {action.kind === "copy" && <CopyIcon done={copiedKey === key} />}
                        {action.kind === "properties"
                          ? tr("Open server settings")
                          : action.kind === "copy"
                            ? tr("Copy command")
                            : tr("Remove")}
                      </button>
                    )}
                  />
                );
              })}
            </List>
          )}
          {lagReport.spark && (lagReport.spark.available || lagReport.spark.installable || selected.core === "Paper" || selected.core === "Purpur" || selected.core === "Folia" || selected.core === "Leaf") && (
            <div className="spark-row">
              <div className="lag-body">
                <strong>{tr("spark profiler")}</strong>
                <small>
                  {lagReport.spark.available
                    ? sparkOpen
                      ? tr("Profiling until you press Stop.")
                      : sparkBusy
                      ? tr("Profiling… The results link will appear here in 30 seconds.")
                      : tr("Profiles for 30 seconds to find plugins or mods slowing down ticks. View the results on the spark website.")
                    : lagReport.spark.installable
                      ? tr("Not installed yet. Install it to see which mods are slowing down ticks. Applies on the next start.")
                      : tr("Included with Paper 1.21 and later. For this version, add spark to the plugins folder manually.")}
                  {sparkReport && !sparkBusy && (
                    <> · {tr("Last result")} {relativeTime(Math.floor(sparkReport.at / 1000))}</>
                  )}
                </small>
              </div>
              {lagReport.spark.available ? (
                <div className="spark-actions">
                  {sparkReport && (
                    <button type="button" className="button small ghost" onClick={() => void openExternal(sparkReport.url)}>
                      <Icon name="arrow" />{tr("View results")}
                    </button>
                  )}
                  {sparkOpen ? (
                    <button type="button" className="button small secondary" onClick={() => void stopSpark()}>
                      <Icon name="stop" />{tr("Stop and get results")}
                    </button>
                  ) : (
                    <>
                      <button type="button" className="button small ghost" disabled={sparkBusy} data-tip={tr("Profile until you press Stop")} onClick={() => void startSpark(false)}>
                        <Icon name="play" />{tr("Start")}
                      </button>
                      <button type="button" className="button small secondary" disabled={sparkBusy} data-tip={(sparkBusy) ? tr("Wait until it finishes.") : undefined} onClick={() => void startSpark()}>
                        <Icon name={sparkBusy ? "clock" : "gauge"} />{sparkBusy ? tr("Profiling") : tr("Profile for 30 s")}
                      </button>
                    </>
                  )}
                </div>
              ) : lagReport.spark.installable ? (
                <button type="button" className="button small secondary" onClick={() => void installSpark()}>
                  <Icon name="import" />{tr("Install spark")}
                </button>
              ) : (
                <button type="button" className="button small ghost" onClick={() => void openExternal("https://spark.lucko.me/download")}>
                  {tr("Download")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );

  const addonStrip = (benefit: string) =>
    addon?.supported && (!addon.installed || addon.needsUpdate) && (
      <Banner
        icon="package"
        action={
          <>
            <button
              className="button primary small"
              data-tip={addon.running ? tr("Goes in when the server starts next.") : undefined}
              onClick={() => void installAddon()}
            >
              <Icon name={addon.installed ? "refresh" : "plus"} />
              {addon.installed ? tr("Update to v{0}", [addon.latestVersion ?? ""]) : tr("Install")}
            </button>
            {addon.installed && (
              <button aria-label={tr("Remove")} className="icon-button" disabled={addon.running} data-tip={tr("Remove")} onClick={() => void removeAddon()}>
                <Icon name="trash" />
              </button>
            )}
          </>
        }
      >
        <strong>{addon.installed ? tr("A new Monolab add-on is out.") : tr("This needs the Monolab add-on.")}</strong>{" "}
        {addon.installed ? tr("Installed: v{0}", [addon.installedVersion ?? ""]) : benefit}
      </Banner>
    );
  const openRunMenu = (event: React.MouseEvent<HTMLElement>, items: ContextItem[]) => {
    const box = event.currentTarget.getBoundingClientRect();
    setContextMenu({ x: box.left, y: box.bottom + 8, from: { x: box.left + box.width / 2, y: box.top + box.height / 2 }, items });
  };
  const railOn = (id: Tool) => tool === id || (isHomeTool(id) && (isHomeTool(tool) || tool === "shell"));
  const runControls = selected ? (
  <div className="wb-run">
    {onMonolink && teamHere.length > 0 && (
      <span className="wb-icon ghost share-button live team-here" role="status" data-tip={tr("On this server now: {0}", [teamHere.map((one) => (one === "host" ? tr("the host") : one)).join(", ")])}>
        <Icon name="users" />
        <b>{teamHere.length}</b>
      </span>
    )}
    {isOff(selected.status) && selected.unreachable && selected.remoteHost ? (
      <button type="button" className="button secondary wb-pill" onClick={() => void retrySsh(selected.remoteHost)}>
        <Icon name="refresh" />
        {tr("Retry connection")}
      </button>
    ) : isOff(selected.status) ? (
      <button
        type="button"
        className="button primary wb-pill"
        disabled={!!selected.checking || !!selected.unreachable || !!selected.missing || !!selected.applying}
        data-tip={
          selected.applying
            ? tr("Applying the waiting changes, then it starts.")
            : selected.missing
            ? tr("The server folder is missing.")
            : selected.unreachable
              ? tr("The server can't be reached right now.")
              : selected.checking
                ? tr("Checking the server…")
                : undefined
        }
        onClick={() => void toggle(selected)}
      >
        <Icon name="play" />
        {t("card.start")}
      </button>
    ) : (
      <>
        <button
          type="button"
          className="button secondary wb-pill wb-restart"
          aria-label={tr("Restart")}
          disabled={selected.status === "stopping"}
          data-tip={selected.status === "stopping" ? tr("It's stopping already.") : tr("Stops the server, then starts it again.")}
          onClick={() => void restartInstance(selected)}
        >
          <Icon name="restart" />
          <span>{tr("Restart")}</span>
        </button>
        <span className="wb-split">
          <button
            type="button"
            className="button secondary wb-pill"
            disabled={selected.status === "stopping"}
            data-tip={selected.status === "stopping" ? tr("It's stopping already.") : undefined}
            onClick={() => void toggle(selected)}
          >
            <Icon name="stop" />
            {selected.status === "stopping" ? t("status.stopping") : t("card.stop")}
          </button>
          <button
            type="button"
            className="button secondary wb-pill wb-split-more"
            aria-label={tr("More ways to stop")}
            data-tip={tr("More ways to stop")}
            onClick={(event) =>
              openRunMenu(event, [
                {
                  label: tr("Force stop"),
                  icon: "force-stop",
                  danger: true,
                  onSelect: () => void forceStop(selected),
                },
              ])
            }
          >
            <Icon name="chevron" />
          </button>
        </span>
      </>
    )}
    {((!onWeb && !selected.remoteHost && !selected.panelHost) || !onNode) && (
      <button
        type="button"
        className="wb-icon ghost"
        aria-label={tr("More")}
        data-tip={tr("More")}
        onClick={(event) =>
          openRunMenu(event, [
            ...(!onWeb && !selected.remoteHost && !selected.panelHost ? [{ label: t("card.folder"), icon: "folder", shift: { label: tr("Copy folder path"), icon: "copy", onSelect: () => void copyText(selected.path) }, onSelect: () => void openServerFolder(selected) }] : []),
            ...(!onWeb && !selected.panelHost ? [{ label: tr("Open terminal"), icon: "terminal", onSelect: () => void loadTool("shell") }] : []),
            ...(!onNode ? [{ label: t("card.rename"), icon: "pencil", onSelect: () => void renameInstance(selected) }, groupItem(selected)] : []),
            ...(serverAdmin && !onNode && !selected.panelHost ? [{ label: tr("Change version"), icon: "tag", onSelect: () => void openVersionDialog() }] : []),
            ...(webAdmin && canTest(selected) ? [{ label: tr("Make a test server"), icon: "copy", onSelect: () => void makeTestServer(selected) }] : []),
          ])
        }
      >
        <Icon name="more" />
      </button>
    )}
  </div>
  ) : null;
  return { addonStrip, lagCardView, openRunMenu, railOn, runControls };
}
