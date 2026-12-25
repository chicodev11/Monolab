import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { listenTo } from "../../lib/bridge";
import type { CulpritState } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { Button } from "../primitives";

export function culpritText(state: CulpritState): string {
  if (state.phase === "copying") return tr("Making a copy to test on. The real server isn't touched.");
  if (state.phase === "running") return tr("Starting the copy to narrow it down. Try {0}, {1} of {2} left.", [state.runs, state.left, state.total]);
  if (state.phase === "stopped") return tr("Stopped looking.");
  if (state.phase === "failed") return trBack(state.note);
  if (state.note === "none") return tr("There are no add-ons turned on, so the cause is somewhere else.");
  if (state.note === "fine") return tr("The copy started fine, so an add-on isn't stopping the server from starting. Try starting it again.");
  if (state.note === "server") return tr("It crashes even with every add-on turned off. Check the world, settings and server version.");
  return state.culprits.length > 1 ? tr("These crash when they are used together. Turning off one should be enough.") : tr("The server starts without this one.");
}

export function FindCulprit({ serverId }: { serverId: string }) {
  const [state, setState] = useState<CulpritState | null>(null);
  const [problem, setProblem] = useState("");
  const [off, setOff] = useState<string[]>([]);
  useEffect(() => {
    let gone = false;
    commands.culpritState(serverId).then((now) => !gone && setState(now), () => undefined);
    const heard = listenTo<{ id: string; state: CulpritState }>("culprit", (one) => one.id === serverId && setState(one.state));
    return () => {
      gone = true;
      void heard.then((stop) => stop());
    };
  }, [serverId]);
  const busy = state?.phase === "copying" || state?.phase === "running";
  const find = () => {
    setProblem("");
    setOff([]);
    commands.findCulprit(serverId).then(() => setState({ phase: "copying", runs: 0, left: 0, total: 0, culprits: [], note: "" }), (error) => setProblem(trBack(String(error))));
  };
  const turnOff = async (file: string) => {
    try {
      const found = (await commands.scanAddons(serverId)).find((one) => one.fileName === file);
      if (found?.enabled) await commands.toggleAddon(serverId, found.fileName, found.kind);
      setOff((now) => [...now, file]);
    } catch (error) {
      setProblem(trBack(String(error)));
    }
  };
  return (
    <div className="crash-find">
      {state && <p role="status">{culpritText(state)}</p>}
      {problem && <p role="alert">{problem}</p>}
      {state?.phase === "done" && state.culprits.map((file) => (
        <div className="crash-find-row" key={file}>
          <code>{file}</code>
          <Button size="sm" disabled={off.includes(file)} onClick={() => void turnOff(file)}>{off.includes(file) ? tr("Turned off") : tr("Turn off")}</Button>
        </div>
      ))}
      {busy
        ? <Button size="sm" onClick={() => void commands.stopCulprit(serverId)}>{tr("Stop looking")}</Button>
        : <Button size="sm" icon="search" onClick={find}>{state ? tr("Look again") : tr("Find the cause")}</Button>}
      {!state && <small>{tr("For crashes while starting. Starts a copy several times with some add-ons off, which can take a while.")}</small>}
    </div>
  );
}
