import { useEffect, useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { logStore } from "../../lib/logStore";
import { Icon } from "../ui/Icon";
import { ConsoleLevels, ConsoleOutput, type ConsoleLevel } from "./ConsoleOutput";

/** A server's console in a window pane: its log and a command line, drawn in the main window (no second app). */
export function PaneConsole({ serverId, running, onError }: { serverId: string; running: boolean; onError: (message: string) => void }) {
  const [level, setLevel] = useState<ConsoleLevel>("all");
  const [filter, setFilter] = useState("");
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    // The main window only loads the log of the server it shows; new lines reach every server's log anyway.
    if (logStore.get(serverId).length) return;
    commands.getConsoleLogs(serverId).then((stored) => logStore.replace(serverId, stored), (cause) => onError(String(cause)));
  }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps
  async function send() {
    const sent = command.trim().replace(/^\//, "");
    if (!sent) return;
    try {
      await commands.sendConsoleCommand(serverId, sent);
      setCommand("");
      setAt(-1);
      setHistory((old) => [sent, ...old.filter((one) => one !== sent)].slice(0, 50));
    } catch (cause) {
      onError(String(cause));
    }
  }
  return (
    <div className="tool-content overview-console">
      <div className="console-main">
        <div className="wb-head live-head">
          <h1>{tr("Console")}</h1>
          <ConsoleLevels serverId={serverId} value={level} onChange={setLevel} />
          <span className="live-spacer" />
          <label className="search console-search wb-search-field">
            <Icon name="search" />
            <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={tr("Search logs")} />
          </label>
        </div>
        <div className="wb-console-box">
          <ConsoleOutput serverId={serverId} filter={filter} level={level} />
          <form
            className="console-input wb-console-input"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <div className="console-command-field">
              <input
                value={command}
                disabled={!running} data-tip={(!running) ? tr("Start the server first.") : undefined}
                placeholder={tr("Type a command · Tab to autocomplete")}
                onChange={(event) => {
                  setCommand(event.target.value);
                  setAt(-1);
                }}
                onKeyDown={(event) => {
                  if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || !history.length) return;
                  event.preventDefault();
                  const next = event.key === "ArrowUp" ? Math.min(at + 1, history.length - 1) : at - 1;
                  setAt(next);
                  setCommand(next < 0 ? "" : history[next]);
                }}
              />
            </div>
            <button className="wb-send" aria-label={tr("Send")} data-tip={tr("Send")} disabled={!running}>
              <Icon name="arrow-up" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
