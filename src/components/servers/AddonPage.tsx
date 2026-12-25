import { useEffect, useState } from "react";
import { commands, type AddonStatus } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Button, EmptyState, Switch } from "../primitives";
import { Icon } from "../ui/Icon";

type Module = Awaited<ReturnType<typeof commands.addonConfig>>[number];

const LABELS: Record<string, [() => string, () => string]> = {
  map: [() => tr("World map"), () => tr("Tiles drawn from saved region files")],
  "live-map": [() => tr("Live map"), () => tr("Updates around players every tick (up to 0.6 ms)")],
  "web-map": [() => tr("Web map"), () => tr("Map page for friends on its own port")],
  inventories: [() => tr("Live inventories"), () => tr("What online players carry, every 5 seconds")],
  "loaded-chunks": [() => tr("Loaded chunks"), () => tr("Shown on the map, every 5 seconds")],
  commands: [() => tr("Command list"), () => tr("Console autocomplete")],
  "performance-log": [() => tr("Performance history"), () => tr("TPS and memory once a minute")],
  "block-log": [() => tr("Block log"), () => tr("Who broke or placed blocks, kept 30 days")],
  "jvm-stats": [() => tr("JVM details"), () => tr("Garbage collection, memory areas and tick times")],
  reports: [() => tr("Player reports"), () => tr("Players can use /report in the game")],
  studio: [() => tr("Studio"), () => tr("Scoreboards, tab list, MOTD and more from the Studio tab")],
};

export function AddonPage({ serverId, status, running, onInstall, onRemove, onError }: {
  serverId: string;
  status: AddonStatus | null;
  running: boolean;
  onInstall: () => Promise<unknown>;
  onRemove: () => Promise<unknown>;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [modules, setModules] = useState<Module[] | null>(null);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const installed = !!status?.installed;
  const version = status?.installedVersion ?? null;

  useEffect(() => {
    if (!installed) return;
    let stale = false;
    commands.addonConfig(serverId).then((found) => !stale && setModules(found)).catch((cause) => !stale && onError(String(cause)));
    commands.pumpkinAddonAllowed(serverId).then((found) => !stale && setAllowed(found)).catch(() => !stale && setAllowed(null));
    return () => {
      stale = true;
    };
  }, [serverId, installed, version, onError]);

  async function allow(on: boolean) {
    setAllowed(on);
    try {
      await commands.setPumpkinAddonAllowed(serverId, on);
    } catch (cause) {
      setAllowed(!on);
      onError(String(cause));
    }
  }

  async function flip(key: string, on: boolean) {
    setModules((now) => now?.map((one) => (one.key === key ? { ...one, on } : one)) ?? now);
    try {
      await commands.setAddonConfig(serverId, key, on);
    } catch (cause) {
      setModules((now) => now?.map((one) => (one.key === key ? { ...one, on: !on } : one)) ?? now);
      onError(String(cause));
    }
  }

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  const body = (() => {
    if (!status) return <EmptyState icon="package" title={tr("Loading…")} />;
    if (!status.supported) return <EmptyState icon="package" title={tr("The Monolab add-on doesn't run on this server.")} hint={status.reason || undefined} />;
    if (!status.installed)
      return (
        <EmptyState
          icon="package"
          title={tr("The Monolab add-on isn't installed.")}
          hint={tr("It adds TPS, player data, the map, the block log and Studio.")}
          action={
            <Button variant="primary" icon="plus" disabled={busy} onClick={() => void run(onInstall)}>
              {busy ? tr("Installing…") : tr("Install")}
            </Button>
          }
        />
      );
    return (
      <>
        <section className="ov-list" aria-label={tr("Version")}>
          <div className="ov-row">
            <span className="ov-mark" aria-hidden><Icon name="package" /></span>
            <div className="ov-name">
              <strong>{tr("Monolab {0}", [status.kind])}</strong>
              <small>
                {status.needsUpdate && status.installedVersion === status.latestVersion
                  ? tr("A build made for this server is ready.")
                  : status.needsUpdate
                  ? running
                    ? tr("Version {0} is ready. It goes in when the server starts next.", [status.latestVersion])
                    : tr("Version {0} is ready.", [status.latestVersion])
                  : tr("Up to date")}
              </small>
            </div>
            <div className="ov-control">
              <span className="ov-value">{tr("Version {0}", [status.installedVersion ?? "—"])}</span>
              {status.needsUpdate && (
                <Button variant="primary" size="sm" icon="refresh" disabled={busy} onClick={() => void run(onInstall)}>
                  {busy ? tr("Updating…") : tr("Update")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                disabled={running || busy}
                data-tip={running ? tr("Stop the server first.") : undefined}
                onClick={() => void run(onRemove)}
              >
                {tr("Remove")}
              </Button>
            </div>
          </div>
          {allowed !== null && (
            <div className="ov-row">
              <span className="ov-mark" aria-hidden><Icon name="folder" /></span>
              <div className="ov-name">
                <strong>{tr("Use its data folder")}</strong>
                <small>{`${tr("Pumpkin loads the plugin only with this. Saved to pumpkin.toml")} · ${tr("applies after a restart")}`}</small>
              </div>
              <div className="ov-control">
                <Switch aria-label={tr("Use its data folder")} checked={allowed} onChange={(event) => void allow(event.target.checked)} />
              </div>
            </div>
          )}
        </section>
        <section className="ov-list" aria-label={tr("Features")}>
          {modules === null && (
            <div className="ov-row">
              <div className="ov-name">
                <small>{tr("Loading…")}</small>
              </div>
            </div>
          )}
          {modules?.map((one) => {
            const [label, hint] = LABELS[one.key] ?? [() => one.key, () => ""];
            return (
              <div className={`ov-row${one.on ? "" : " off"}`} key={one.key}>
                <div className="ov-name">
                  <strong>{label()}</strong>
                  <small>{one.restart ? `${hint()} · ${tr("applies after a restart")}` : hint()}</small>
                </div>
                <div className="ov-control">
                  <Switch aria-label={label()} checked={one.on} onChange={(event) => void flip(one.key, event.target.checked)} />
                </div>
              </div>
            );
          })}
        </section>
      </>
    );
  })();

  return (
    <div className="tool-content">
      <div className="page-body">{body}</div>
    </div>
  );
}
