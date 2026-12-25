import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import type { Checkup as GenCheckup } from "../../lib/bindings";
import { listenTo } from "../../lib/bridge";
import { relativeTime } from "../../lib/format";
import { tr, trBack } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import type { Sent } from "../../lib/sent";
import { useServices } from "../../lib/services";
import { Icon } from "../ui/Icon";
import "./AgentCheck.css";

const Markdown = lazy(() => import("../agent/ClaudeChat").then((module) => ({ default: module.Markdown })));
type Checkup = Sent<GenCheckup>;

const NO_SERVER = "no-server";

function useCheckup(server: string, kind: Checkup["kind"], since: number) {
  const [found, setFound] = useState<Checkup | null>(null);
  const [running, setRunning] = useState(false);
  const load = useCallback(() => {
    void commands.checkups().then((all) => {
      setFound((all.checks as Checkup[]).find((one) => one.server === server && one.kind === kind && one.at >= since) ?? null);
      setRunning(all.running.includes(server));
    }, () => undefined);
  }, [server, kind, since]);
  useEffect(() => {
    load();
    const heard = listenTo<string>("checkup", load);
    return () => void heard.then((stop) => stop());
  }, [load]);
  return { found, running };
}

function CheckCard({ check, title }: { check: Checkup; title: string }) {
  const { askAgent, onError } = useServices();
  return (
    <section className="agent-check-card" aria-label={title}>
      <header>
        <Icon name="agent" />
        <strong>{title}</strong>
        <small>{relativeTime(check.at)}</small>
        <button
          type="button"
          className="icon-button"
          aria-label={tr("Close")}
          data-tip={tr("Close")}
          onClick={() => void commands.forgetCheckup(check.session).catch((error: unknown) => onError(trBack(String(error))))}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="agent-check-text">
        {check.ok ? (
          <Suspense fallback={null}>
            <Markdown text={check.text} />
          </Suspense>
        ) : (
          trBack(check.text)
        )}
      </div>
      {check.ok && askAgent && (
        <div className="agent-check-row">
          <button type="button" className="button secondary small" onClick={() => askAgent(check.server, { session: check.session, text: tr("Fix this for me, and ask me before each change.") })}>
            {tr("Fix it with the agent")}
          </button>
          <small>{tr("It only looked. Nothing changes until you allow it.")}</small>
        </div>
      )}
    </section>
  );
}

export function CrashCheck({ serverId, since }: { serverId: string; since: number }) {
  const { askAgent, onError } = useServices();
  const { found, running } = useCheckup(serverId, "crash", since);
  if (!askAgent) return null;
  return (
    <div className="agent-check">
      {found && <CheckCard check={found} title={tr("What the agent found")} />}
      {(!found || !found.ok || running) && (
        <div className="agent-check-row">
          <button
            type="button"
            className="button secondary small"
            disabled={running}
            data-tip={running ? tr("Wait until it finishes.") : tr("Uses your Claude plan. It can only read.")}
            onClick={() => void commands.checkCrashNow(serverId).catch((error: unknown) => onError(trBack(String(error))))}
          >
            <Icon name="agent" />
            {running ? tr("The agent is looking into it…") : tr("Ask the agent why")}
          </button>
        </div>
      )}
    </div>
  );
}

export function MorningCheck() {
  const { askAgent } = useServices();
  const [since] = useState(() => Math.floor(Date.now() / 1000) - 18 * 60 * 60);
  const { found } = useCheckup(NO_SERVER, "morning", since);
  if (!askAgent || !found) return null;
  return (
    <div className="agent-check home">
      <CheckCard check={found} title={tr("Morning check")} />
    </div>
  );
}
