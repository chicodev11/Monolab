import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import type { TrialState } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { isOff } from "../../lib/format";
import type { Instance } from "../../app/shared";
import { Button, Checkbox } from "../primitives";
import "./TestServerCard.css";

export function pausedReason(reason: string) {
  return reason === "discord" ? tr("uses a Discord bot or webhook") : tr("uses a database outside this server");
}

function changeWord(what: string) {
  if (what === "added") return tr("Added");
  if (what === "removed") return tr("Removed");
  if (what === "off") return tr("Turned off");
  if (what === "on") return tr("Turned on");
  return tr("Changed");
}

export function TestServerCard({ server, onError, onNotice }: { server: Instance; onError: (message: string) => void; onNotice: (message: string) => void }) {
  const [state, setState] = useState<TrialState | null>(null);
  const [failed, setFailed] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [version, setVersion] = useState(true);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const off = isOff(server.status);
  useEffect(() => {
    let gone = false;
    commands.testServerState(server.id).then(
      (next) => {
        if (gone) return;
        setFailed("");
        setState(next);
        setPicked(next.changes.filter((one) => one.picked).map((one) => one.path));
      },
      (error) => !gone && setFailed(String(error)),
    );
    return () => {
      gone = true;
    };
  }, [server.id, server.status, round]);
  const count = picked.length + (state?.version && version ? 1 : 0);
  const apply = () => {
    if (!state) return;
    setBusy(true);
    commands.applyTestServer(server.id, picked, !!state.version && version)
      .then((done) => onNotice(tr("Applied {0} changes to {1}.", [done, state.sourceName])), (error) => onError(String(error)))
      .finally(() => {
        setBusy(false);
        setRound((now) => now + 1);
      });
  };
  const wait = !off ? tr("Stop the test server first") : state?.sourceRunning ? tr("Stop {0} first", [state.sourceName]) : "";
  return (
    <section className="test-card">
      <div className="test-card-head">
        <div>
          <strong>{state ? tr("Test copy of {0}", [state.sourceName]) : tr("Test server")}</strong>
          <p>{tr("Try updates and settings here. Worlds and player data are never copied back.")}</p>
        </div>
        <Button size="sm" onClick={() => setRound((now) => now + 1)}>{tr("Check again")}</Button>
      </div>
      {failed && <p className="test-card-note">{failed}</p>}
      {!!state?.paused.length && (
        <div className="test-card-note">
          <p>{tr("These are turned off here so the copy doesn't touch the real thing. Turn them on in add-ons only if that's fine.")}</p>
          <ul>{state.paused.map((one) => <li key={one.file}>{one.file} · {pausedReason(one.reason)}</li>)}</ul>
        </div>
      )}
      {state && !state.changes.length && !state.version && <p className="test-card-note">{tr("Nothing has changed since the copy was made.")}</p>}
      {state && (state.changes.length > 0 || state.version) && (
        <>
          <div className="test-card-list">
            {state.version && <Checkbox checked={version} onChange={(event) => setVersion(event.target.checked)} label={<>{tr("Server version")} <small>{state.version}</small></>} />}
            {state.changes.map((one) => (
              <Checkbox
                key={one.path}
                checked={picked.includes(one.path)}
                onChange={(event) => setPicked((now) => (event.target.checked ? [...now, one.path] : now.filter((path) => path !== one.path)))}
                label={<>{one.path} <small>{changeWord(one.what)}{one.both && <> · {tr("also changed on the original")}</>}</small></>}
              />
            ))}
          </div>
          <div className="test-card-foot">
            <small>{wait || tr("{0} is backed up first.", [state.sourceName])}</small>
            <Button variant="primary" size="sm" disabled={busy || !count || !!wait} onClick={apply}>{busy ? tr("Applying…") : tr("Apply to {0}", [state.sourceName])}</Button>
          </div>
        </>
      )}
    </section>
  );
}
