import { useCallback, useState } from "react";
import { commands } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { PtyTerminal } from "../ui/PtyTerminal";
import "./ShellTab.css";

/**
 * Shell tab: this PC's shell in the server's folder (PowerShell on Windows), or a login shell on the server's SSH
 * machine. Each open is a new shell; "New shell" starts again after it ends.
 */
export function ShellTab({ serverId, remote, onError }: { serverId: string; remote: boolean; onError: (message: string) => void }) {
  const [round, setRound] = useState(0);
  const [ended, setEnded] = useState<string | null>(null);
  const start = useCallback((cols: number, rows: number) => commands.shellOpen(serverId, cols, rows), [serverId]);

  return (
    <section className="shell-tab">
      <div className="shell-tab-head">
        <Icon name="terminal" />
        <strong>{remote ? tr("Shell on the SSH server") : tr("Shell on this PC")}</strong>
        <span className="muted">{tr("Starts in the server's folder. Commands run with your account, like any terminal.")}</span>
        <button type="button" className="button ghost small" onClick={() => setRound((one) => one + 1)}>
          <Icon name="refresh" />
          {tr("New shell")}
        </button>
      </div>
      {ended && (
        <p className="shell-tab-ended" role="status">
          {ended}
        </p>
      )}
      <PtyTerminal key={serverId} className="shell-tab-term" start={start} round={round} onEnded={setEnded} onError={onError} />
    </section>
  );
}
