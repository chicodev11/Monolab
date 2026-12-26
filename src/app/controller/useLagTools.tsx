import type { Instance } from "../shared";
import type { Dispatch, SetStateAction } from "react";
import { tellProblem } from "../../lib/problem";
import { copyText } from "../../lib/ui/copy";
import { useEffect } from "react";
import { commands } from "../../lib/ipc";
import type { LagDiagnosis } from "../../lib/bindings";
import { type LagAction } from "../../lib/lag";
import { tr } from "../../lib/i18n";
import { period } from "../../lib/polling";
import { SPARK_MODRINTH_ID, Tool } from "../shared";

type LagToolsNeeds = {
  attention: Parameters<typeof period>[1];
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  flashCopied: (key: string) => void;
  lagReport: LagDiagnosis | null;
  loadTool: (next: Tool, instance?: Instance | null, keepBrowse?: boolean) => Promise<false | undefined>;
  selected: Instance | null;
  sendConsoleCommand: (value?: string) => Promise<void>;
  setLagReport: Dispatch<SetStateAction<LagDiagnosis | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setSparkOpen: Dispatch<SetStateAction<boolean>>;
  setSparkStartedAt: Dispatch<SetStateAction<number | null>>;
  sparkOpen: boolean;
  sparkStartedAt: number | null;
  tool: Tool;
};

export function useLagTools({ attention, call, confirmAction, flashCopied, lagReport, loadTool, selected, sendConsoleCommand, setLagReport, setNotice, setSparkOpen, setSparkStartedAt, sparkOpen, sparkStartedAt, tool }: LagToolsNeeds) {
  const lagPeriod = period(15_000, attention);
  const selectedRunning = selected?.status === "running" ? selected.id : null;
  useEffect(() => {
    if (tool !== "monitor" || !selectedRunning) {
      setLagReport(null);
      return;
    }
    const read = () =>
      void commands.diagnoseLag(selectedRunning)
        .then(setLagReport)
        .catch(() => undefined);
    read();
    if (lagPeriod === null) return;
    const timer = window.setInterval(read, lagPeriod);
    return () => window.clearInterval(timer);
  }, [tool, selectedRunning, lagPeriod, setLagReport]);
  const sparkReport = lagReport?.spark?.report ?? null;
  const sparkBusy = sparkStartedAt !== null && !(sparkReport && sparkReport.at >= sparkStartedAt);
  useEffect(() => {
    setSparkOpen(false);
  }, [selectedRunning, setSparkOpen]);
  useEffect(() => {
    if (!sparkBusy || !selectedRunning || sparkOpen) return;
    const timer = window.setInterval(() => {
      if (sparkStartedAt !== null && Date.now() - sparkStartedAt > 90_000) {
        setSparkStartedAt(null);
        return;
      }
      void commands.diagnoseLag(selectedRunning).then(setLagReport).catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [sparkBusy, sparkStartedAt, selectedRunning, sparkOpen, setLagReport, setSparkStartedAt]);
  async function startSpark(timed = true) {
    if (!selectedRunning) return;
    setSparkStartedAt(Date.now());
    setSparkOpen(!timed);
    await sendConsoleCommand(timed ? "spark profiler start --timeout 30" : "spark profiler start");
    setNotice(
      timed
        ? tr("spark will profile for 30 seconds. A results button appears here when it finishes.")
        : tr("spark is profiling. Play as usual, then press Stop to get the results."),
    );
  }
  async function stopSpark() {
    if (!selectedRunning) return;
    setSparkOpen(false);
    setSparkStartedAt(Date.now());
    await sendConsoleCommand("spark profiler stop");
    setNotice(tr("spark is uploading the results. A results button appears here in a moment."));
  }
  async function installSpark() {
    if (!selected) return;
    const ok = await call(
      () => commands.installModrinth(selected.id, SPARK_MODRINTH_ID, "mod", null),
      tr("spark installed. It applies on the next start."),
      tr("Downloading spark."),
    );
    if (ok && selectedRunning)
      void commands.diagnoseLag(selectedRunning).then(setLagReport).catch(() => undefined);
  }
  async function runLagAction(action: LagAction, key: string) {
    if (action.kind === "overview") return;
    if (action.kind === "properties") {
      void loadTool("properties");
      return;
    }
    if (action.kind === "copy") {
      await copyText(action.command).catch(tellProblem);
      flashCopied(key);
      setNotice(tr("Command copied! Paste it into the in-game chat."));
      return;
    }
    const ok = await confirmAction(tr("Remove entities?"), action.ask, tr("Remove"), true);
    if (!ok) return;
    await sendConsoleCommand(action.command);
    const id = selectedRunning;
    if (id)
      window.setTimeout(() => {
        void commands.diagnoseLag(id).then(setLagReport).catch(() => undefined);
      }, 2500);
  }
  return { installSpark, lagPeriod, runLagAction, selectedRunning, sparkBusy, sparkReport, startSpark, stopSpark };
}
