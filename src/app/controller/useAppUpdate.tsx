import type { AppSettings, Instance } from "../shared";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { downloadPercent } from "../../lib/updateProgress";
import { useState, useEffect } from "react";
import { commands } from "../../lib/ipc";
import type { AppRelease } from "../../lib/bindings";
import { onWeb, listenTo } from "../../lib/bridge";
import { tr } from "../../lib/i18n";
import { Modal, compareVersions } from "../shared";

type AppUpdateNeeds = {
  appVersion: string;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  instancesRef: RefObject<Instance[]>;
  modal: Modal;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  settingsRef: RefObject<AppSettings>;
  setUpdateState: Dispatch<SetStateAction<{ stage: "idle" | "checking" | "found" | "none" | "downloading" | "stopping" | "ready"; version?: string; percent?: number; }>>;
  updateState: { stage: "idle" | "checking" | "found" | "none" | "downloading" | "stopping" | "ready"; version?: string; percent?: number; };
};

export function useAppUpdate({ appVersion, confirmAction, instancesRef, modal, setError, setNotice, settingsRef, setUpdateState, updateState }: AppUpdateNeeds) {
  const [updateSnoozed, setUpdateSnoozed] = useState<string | null>(null);
  const [appReleases, setAppReleases] = useState<AppRelease[] | null>(null);
  const [pickedRelease, setPickedRelease] = useState("");
  useEffect(() => {
    if (onWeb || modal !== "settings" || appReleases) return;
    commands.appReleases().then(setAppReleases).catch(() => setAppReleases([]));
  }, [modal, appReleases]);
  async function stoppedByUpdate(version: string) {
    const ids = await commands.serversStoppedByUpdate(version).catch(() => [] as string[]);
    return ids.map((id) => instancesRef.current.find((one) => one.id === id)?.name ?? id);
  }
  async function installAppVersion(version: string) {
    const running = await stoppedByUpdate(version);
    const older = compareVersions(version, appVersion) < 0;
    const ok = await confirmAction(
      tr("Install version {0}?", [version]),
      [
        older ? tr("Older versions may not read settings or data saved by a newer version. Back up important servers first.") : "",
        running.length ? tr("{0} will be stopped before installing.", [running.join(", ")]) : "",
        tr("The update notice keeps showing. Choose Later to hide it until the app restarts."),
      ].filter(Boolean).join(" "),
      tr("Install"),
    );
    if (!ok) return;
    setError(null);
    setUpdateState({ stage: "downloading", version });
    const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) =>
      showDownloaded(payload.received, payload.total),
    );
    try {
      await commands.installAppVersion(version);
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    } finally {
      stop();
    }
  }
  function showDownloaded(received: number, total: number | null) {
    const percent = downloadPercent(received, total);
    setUpdateState((current) =>
      current.stage === "downloading" && current.percent === percent ? current : { ...current, stage: "downloading", percent },
    );
  }
  async function checkForUpdate(quiet = false) {
    setUpdateState({ stage: "checking" });
    try {
      if (settingsRef.current.updateChannel === "beta") {
        const version = await commands.checkBetaUpdate();
        if (!version) {
          setUpdateState({ stage: "none" });
          if (!quiet) setNotice(tr("You're on the latest version."));
          return;
        }
        setUpdateState({ stage: "found", version });
        return;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      const found = await check();
      if (!found) {
        setUpdateState({ stage: "none" });
        if (!quiet) setNotice(tr("You're on the latest version."));
        return;
      }
      setUpdateState({
        stage: "found",
        version: found.version,
      });
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      if (!quiet) setError(String(cause));
    }
  }
  async function installUpdate() {
    const wanted = updateState.version ?? "";
    const running = await stoppedByUpdate(wanted);
    if (running.length) {
      const ok = await confirmAction(
        tr("Updating now will stop the server"),
        tr("{0} is running. Before updating, the app sends a stop command and waits up to 25 s for the server to shut down. Players will be disconnected. Continue?", [running.join(", ")]),
        tr("Update anyway"),
      );
      if (!ok) return;
    }
    try {
      setError(null);
      if (settingsRef.current.updateChannel === "beta") {
        setUpdateState((current) => ({ ...current, stage: "downloading", percent: undefined }));
        const stop = await listenTo<{ received: number; total: number | null }>("app-version-download", (payload) =>
          showDownloaded(payload.received, payload.total),
        );
        try {
          await commands.installBetaUpdate();
        } finally {
          stop();
        }
        return;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      const found = await check();
      if (!found) {
        setUpdateState({ stage: "none" });
        return;
      }
      let total = 0;
      let done = 0;
      setUpdateState((current) => ({ ...current, stage: "downloading", percent: undefined }));
      await found.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength;
          showDownloaded(done, total);
        }
      });
      if (running.length) setUpdateState((current) => ({ ...current, stage: "stopping", percent: undefined }));
      await commands.stopServersForUpdate(found.version);
      setUpdateState((current) => ({ ...current, stage: "ready", percent: 100 }));
      await found.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (cause) {
      setUpdateState({ stage: "idle" });
      setError(String(cause));
    }
  }
  return { appReleases, checkForUpdate, installAppVersion, installUpdate, pickedRelease, setAppReleases, setPickedRelease, setUpdateSnoozed, updateSnoozed };
}
