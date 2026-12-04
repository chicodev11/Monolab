import { useEffect, useState } from "react";
import { commands } from "../lib/ipc";
import { tr } from "../lib/i18n";
import { DropdownMenu } from "./primitives";
import { Icon } from "./ui/Icon";

type Server = { id: string; name: string; local: boolean };
type Todo = { key: string; label: string; action: string; run: () => void };

const DAY = 24 * 60 * 60;

/** "What to do next" (F3): old or missing backups and automatic backup being off, per server, each with the fix one click away. */
export function TodoBell({ servers, onBackup, onSchedule }: { servers: Server[]; onBackup: (id: string) => void; onSchedule: () => void }) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const ids = servers.filter((one) => one.local).map((one) => one.id).join(",");
  useEffect(() => {
    let gone = false;
    const load = async () => {
      const local = servers.filter((one) => one.local).slice(0, 20);
      const tasks = await commands.listTasks().catch(() => []);
      const out: Todo[] = [];
      const now = Date.now() / 1000;
      for (const server of local) {
        const backups = await commands.listBackups(server.id).catch(() => null);
        if (!backups) continue;
        const last = backups.reduce((max, one) => Math.max(max, one.createdAt), 0);
        const auto = tasks.some((one) => one.kind === "backup" && one.enabled !== false && (!one.serverId || one.serverId === server.id));
        if (!last) out.push({ key: `none-${server.id}`, label: tr("{0}: no backup yet", [server.name]), action: tr("Back up now"), run: () => onBackup(server.id) });
        else if (now - last > 3 * DAY) out.push({ key: `old-${server.id}`, label: tr("{0}: the last backup was {1} days ago", [server.name, Math.floor((now - last) / DAY)]), action: tr("Back up now"), run: () => onBackup(server.id) });
        if (!auto) out.push({ key: `auto-${server.id}`, label: tr("{0}: automatic backup is off", [server.name]), action: tr("Set it up"), run: onSchedule });
      }
      if (!gone) setTodos(out);
    };
    void load();
    const timer = window.setInterval(() => void load(), 10 * 60 * 1000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
    // Reloads when the set of servers changes, not on every status tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="icon-button todo-bell" aria-label={tr("To do")} data-tip={todos.length ? tr("To do ({0})", [todos.length]) : tr("Nothing to do")}>
          <Icon name="bell" />
          {todos.length > 0 && <b className="todo-count">{todos.length}</b>}
        </button>
      }
      items={
        todos.length
          ? todos.map((one, index) => ({ heading: index === 0 ? tr("To do") : undefined, label: one.label, hint: one.action, onSelect: one.run }))
          : [{ heading: tr("To do"), label: tr("All good. Nothing needs you right now."), disabled: true, onSelect: () => undefined }]
      }
    />
  );
}
