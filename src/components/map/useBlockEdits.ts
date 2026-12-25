import { useCallback, useEffect, useRef, useState } from "react";
import type { BlockEdit, RollbackState } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { portionOf } from "./blockBuild";
import { followRollback } from "./rollback";

type Job = { key: number; ids: string[]; edits: BlockEdit[] };
type Queued = { edit: BlockEdit; job: number };
const OLD_ADDON = "The add-on doesn't know this request.";

export function editError(cause: unknown) {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text === OLD_ADDON ? tr("Placing blocks needs a newer Monolab add-on. Update it and restart the server.") : trBack(text);
}

export function useBlockEdits(serverId: string, world: string) {
  const [waiting, setWaiting] = useState<BlockEdit[]>([]);
  const [work, setWork] = useState<{ undo: boolean; state: RollbackState | null } | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<Job[]>([]);
  const [undone, setUndone] = useState<BlockEdit[][]>([]);
  const jobs = useRef(0);
  const queue = useRef<Queued[]>([]);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(
    async (undo: boolean, begin: () => Promise<number>) => {
      setWork({ undo, state: null });
      const nonce = await begin();
      return await followRollback(serverId, nonce, (state) => setWork({ undo, state }), () => alive.current);
    },
    [serverId],
  );

  const place = useCallback(
    async (edits: BlockEdit[], again = false) => {
      if (!edits.length) return;
      const job = ++jobs.current;
      if (!again) setUndone([]);
      for (const one of edits) queue.current.push({ edit: one, job });
      const show = () => setWaiting(queue.current.map((one) => one.edit));
      show();
      setError("");
      setNote("");
      if (busy.current) return;
      busy.current = true;
      while (queue.current.length && alive.current) {
        const all = queue.current.map((one) => one.edit);
        const now = all.slice(0, portionOf(all));
        const key = queue.current[0].job;
        try {
          const state = await run(false, () => commands.startBlockEdit(serverId, { world, edits: now }));
          const result = state?.result;
          if (result?.ready && result.id) {
            const id = result.id;
            setDone((was) => (was.at(-1)?.key === key ? [...was.slice(0, -1), { key, ids: [...was[was.length - 1].ids, id], edits: [...was[was.length - 1].edits, ...now] }] : [...was, { key, ids: [id], edits: now }]));
          } else if (result?.missing) setNote(tr("Nothing changed: that place was never generated or is outside the world's height."));
          else if (result) setNote(tr("Nothing to change: the blocks there are already like that."));
        } catch (cause) {
          queue.current = [];
          if (alive.current) setError(editError(cause));
        }
        queue.current = queue.current.slice(now.length);
        if (alive.current) show();
      }
      busy.current = false;
      if (alive.current) setWork(null);
    },
    [run, serverId, world],
  );

  const undo = useCallback(async () => {
    const last = done.at(-1);
    if (!last || busy.current) return;
    busy.current = true;
    setError("");
    setNote("");
    try {
      let changed = false;
      for (const id of [...last.ids].reverse()) {
        const state = await run(true, () => commands.undoBlockRollback(serverId, id));
        if (!state) return;
        changed ||= !!state.result?.changed;
        setDone((was) => was.map((one) => (one.key === last.key ? { ...one, ids: one.ids.filter((other) => other !== id) } : one)));
      }
      if (changed && alive.current) setNote(tr("Undone. Blocks someone changed afterwards were left alone."));
      if (alive.current) {
        setDone((was) => was.filter((one) => one.key !== last.key));
        setUndone((was) => [...was, last.edits]);
      }
    } catch (cause) {
      if (alive.current) setError(editError(cause));
    } finally {
      busy.current = false;
      if (alive.current) setWork(null);
    }
  }, [done, run, serverId]);

  const redo = useCallback(async () => {
    const last = undone.at(-1);
    if (!last || busy.current) return;
    setUndone((was) => was.slice(0, -1));
    await place(last, true);
  }, [place, undone]);

  return { waiting, work, error, note, canUndo: done.length > 0, canRedo: undone.length > 0, place, undo, redo };
}
