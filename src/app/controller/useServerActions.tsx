import type { Dispatch, SetStateAction, RefObject } from "react";
import { useState } from "react";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { logStore } from "../../lib/console/logStore";
import { CONSOLE_WAIT_MS, Finding, Instance, Modal, Tool, TrashEntry } from "../shared";

type ServerActionsNeeds = {
  askText: (title: string, label: string, value: string, confirmLabel: string, danger?: boolean) => Promise<string | null>;
  call: (work: () => Promise<unknown>, success?: string, pending?: string) => Promise<boolean>;
  confirmAction: (title: string, body: string, confirmLabel: string, danger?: boolean, lines?: string[]) => Promise<boolean>;
  draggedJustNow: RefObject<boolean>;
  filter: string;
  grabRef: RefObject<{ id: string; y: number; moved: boolean; offsetY: number; offsetX: number; left: number; width: number; html: string; className: string; } | null>;
  instancesRef: RefObject<Instance[]>;
  loadTool: (next: Tool, instance?: Instance | null, keepBrowse?: boolean) => Promise<false | undefined>;
  page: "home" | "instance";
  refresh: () => Promise<void>;
  selected: Instance | null;
  setArrivingServerId: Dispatch<SetStateAction<string | null>>;
  setConsoleWatch: Dispatch<SetStateAction<{ id: string; until: number; } | null>>;
  setDraggedInstanceId: Dispatch<SetStateAction<string | null>>;
  setDragX: Dispatch<SetStateAction<number | null>>;
  setDragY: Dispatch<SetStateAction<number | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setFindings: Dispatch<SetStateAction<Finding[] | null>>;
  setInstances: Dispatch<SetStateAction<Instance[]>>;
  setModal: (next: Modal) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setPage: Dispatch<SetStateAction<"home" | "instance">>;
  setPrecheckFor: Dispatch<SetStateAction<Instance | null>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setStartingServer: Dispatch<SetStateAction<{ id: string; name: string; at: number; done?: boolean; } | null>>;
  tool: Tool;
};

export function useServerActions({ askText, call, confirmAction, draggedJustNow, filter, grabRef, instancesRef, loadTool, page, refresh, selected, setArrivingServerId, setConsoleWatch, setDraggedInstanceId, setDragX, setDragY, setError, setFindings, setInstances, setModal, setNotice, setPage, setPrecheckFor, setSelectedId, setStartingServer, tool }: ServerActionsNeeds) {
  const [restartingId, setRestartingId] = useState<string | null>(null);
  async function restartInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Restart {0}?", [instance.name]),
        tr("Saves the world, then restarts the server. Players are briefly disconnected."),
        tr("Restart"),
      ))
    )
      return;
    setRestartingId(instance.id);
    await call(() => commands.restartInstance(instance.id));
    setRestartingId((now) => (now === instance.id ? null : now));
  }
  async function forceStop(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Force quit {0}?", [instance.name]),
        tr("Stops the process immediately without saving. Recent progress may be lost. Only use this if a normal stop fails."),
        tr("End task"),
        true,
      ))
    )
      return;
    await call(() => commands.forceStopInstance(instance.id));
  }
  async function toggle(instance: Instance, skipCheck = false) {
    if (instance.checking) {
      setNotice(tr("Still checking whether {0} is running — try again in a moment.", [instance.name]));
      return;
    }
    if (instance.missing && instance.status !== "running") {
      setError(tr("The folder of {0} is missing. Put it back, or remove the server from the list.", [instance.name]));
      return;
    }
    const starting = instance.status !== "running";
    if (starting && !skipCheck) {
      const found = await commands.precheckInstance(instance.id).catch(() => [] as Finding[]);
      if (found.length) {
        setFindings(found);
        setPrecheckFor(instance);
        setModal("precheck");
        return;
      }
    }
    if (starting) {
      setStartingServer({ id: instance.id, name: instance.name, at: Date.now() });
      logStore.clear(instance.id);
      const elsewhere = page === "instance" && selected?.id === instance.id && tool !== "console" && tool !== "overview";
      if (!elsewhere) {
        void loadTool("console", instance);
        if (instance.remoteHost) setConsoleWatch({ id: instance.id, until: Date.now() + CONSOLE_WAIT_MS });
      }
    }
    if (!starting) setConsoleWatch(null);
    const ok = await call(() =>
      instance.status === "running"
        ? commands.stopInstance(instance.id)
        : commands.startInstance(instance.id),
    );
    if (!ok) {
      setStartingServer(null);
      if (starting) {
        setConsoleWatch(null);
      }
    }
  }
  async function renameInstance(instance: Instance) {
    const name = (
      await askText(tr("Rename server"), tr("New name"), instance.name, tr("Rename"))
    )?.trim();
    if (!name || name === instance.name) return;
    await call(
      () => commands.renameInstance({ id: instance.id, name }),
      tr("Renamed the server to {0}.", [name]),
    );
  }
  async function makeTestServer(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Make a test server from {0}?", [instance.name]),
        tr("Copies the whole server to a free port so you can try updates safely. It works while the server is running. Add-ons that use Discord or an outside database are turned off in the copy."),
        tr("Make a test server"),
      ))
    )
      return;
    let left = 0;
    const ok = await call(async () => {
      const made = await commands.makeTestServer(instance.id);
      setArrivingServerId(made.server.id);
      left = made.leftOut;
    }, tr("Test server created. Open it to see what changed and apply it."));
    if (ok && left) setNotice(tr("Test server created, but {0} files were in use and weren't copied.", [left]));
  }
  async function duplicateInstance(instance: Instance) {
    if (
      !(await confirmAction(
        tr("Duplicate {0}?", [instance.name]),
        tr("Copies the entire server folder except backups. The copy keeps the same port, so change it before running both at once."),
        tr("Duplicate"),
      ))
    )
      return;
    await call(
      () => commands.duplicateInstance(instance.id).then((copy) => setArrivingServerId(copy.id)),
      tr("Duplicate created!"),
      tr("Duplicating…"),
    );
  }
  async function trashInstance(instance: Instance) {
    if (instance.linked || instance.remoteHost) {
      if (!(await confirmAction(
        tr("Remove {0} from the list?", [instance.name]),
        tr("Only the entry is removed. The server folder and files stay where they are: {0}", [instance.path]),
        tr("Remove from list"),
      ))) return;
      const ok = await call(
        () => commands.trashInstance(instance.id),
        tr("Removed {0} from the list. The folder is untouched.", [instance.name]),
      );
      if (ok && selected?.id === instance.id) {
        setSelectedId(null);
        setPage("home");
      }
      return;
    }
    if (!(await confirmAction(
      tr("Move {0} to the trash?", [instance.name]),
      tr("Moves the server folder and settings to the trash. Restore them later in Settings, Trash."),
      tr("Move to trash"),
    ))) return;
    const ok = await call(
      () => commands.trashInstance(instance.id),
      tr("Server moved to the app's trash."),
    );
    if (ok && selected?.id === instance.id) {
      setSelectedId(null);
      setPage("home");
    }
  }
  async function restoreTrashInstance(entry: TrashEntry) {
    if (
      !(await confirmAction(
        tr("Restore {0}?", [entry.name]),
        tr("Restores the folder and registers the server again with its previous memory, JVM flags and backup schedule."),
        tr("Restore"),
      ))
    )
      return;
    let restored: Instance | null = null;
    const ok = await call(
      async () => {
        restored = await commands.restoreTrashInstance(entry.id);
      },
      tr("Restored {0}.", [entry.name]),
    );
    if (!ok || !restored) return;
    const view = restored as Instance;
    setPage("home");
    setArrivingServerId(view.id);
  }
  function grabInstance(event: React.PointerEvent, id: string) {
    if (event.button !== 0 || filter) return;
    if ((event.target as HTMLElement).closest("button:not(.list-main), a, input, label")) return;
    const row = event.currentTarget as HTMLElement;
    const rect = row.getBoundingClientRect();
    grabRef.current = {
      id,
      y: event.clientY,
      moved: false,
      offsetY: event.clientY - rect.top,
      offsetX: event.clientX - rect.left,
      left: rect.left,
      width: rect.width,
      html: row.innerHTML,
      className: row.className,
    };
  }
  function dragInstance(event: PointerEvent) {
    const grab = grabRef.current;
    if (!grab) return;
    if (!grab.moved) {
      if (Math.abs(event.clientY - grab.y) < 5 && Math.abs(event.clientX - (grab.left + grab.offsetX)) < 5) return;
      grab.moved = true;
      window.getSelection()?.removeAllRanges();
      document.body.classList.add("dragging-card");
      setDraggedInstanceId(grab.id);
    }
    setDragY(event.clientY);
    setDragX(event.clientX);
    const row = (
      document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
    )?.closest<HTMLElement>("[data-server-id]");
    const overId = row?.dataset.serverId;
    if (!overId || overId === grab.id) return;
    setInstances((current) => {
      const from = current.findIndex((one) => one.id === grab.id);
      const to = current.findIndex((one) => one.id === overId);
      if (from < 0 || to < 0 || from === to) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }
  function dropInstance() {
    const grab = grabRef.current;
    grabRef.current = null;
    if (!grab?.moved) return;
    document.body.classList.remove("dragging-card");
    setDraggedInstanceId(null);
    setDragY(null);
    setDragX(null);
    draggedJustNow.current = true;
    window.setTimeout(() => {
      draggedJustNow.current = false;
    }, 0);
    void saveInstanceOrder();
  }
  async function saveInstanceOrder() {
    try {
      await commands.reorderInstances(instancesRef.current.map((one) => one.id));
    } catch (cause) {
      setError(String(cause));
      void refresh();
    }
  }
  return { dragInstance, dropInstance, duplicateInstance, forceStop, grabInstance, makeTestServer, renameInstance, restartingId, restartInstance, restoreTrashInstance, saveInstanceOrder, toggle, trashInstance };
}
