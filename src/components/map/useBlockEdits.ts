import { useCallback, useEffect, useRef, useState } from "react";
import type { BlockEdit, RollbackState } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { followRollback } from "./rollback";

const AT_ONCE = 500;
const OLD_ADDON = "The add-on doesn't know this request.";

export function editError(cause: unknown) {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text === OLD_ADDON ? tr("Placing blocks needs Monolab add-on 50 or later. Update it and restart the server.") : trBack(text);
}

export function useBlockEdits(serverId: string, world: string) {
  const [waiting, setWaiting] = useState<BlockEdit[]>([]);
  const [work, setWork] = useState<{ undo: boolean; state: RollbackState | null } | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string[]>([]);
  const queue = useRef<BlockEdit[]>([]);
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
    async (edits: BlockEdit[]) => {
      queue.current.push(...edits);
      setWaiting([...queue.current]);
      setError("");
      setNote("");
      if (busy.current) return;
      busy.current = true;
      while (queue.current.length && alive.current) {
        const now = queue.current.slice(0, AT_ONCE);
        try {
          const state = await run(false, () => commands.startBlockEdit(serverId, { world, edits: now }));
          const result = state?.result;
          if (result?.ready && result.id) {
            const id = result.id;
            setDone((was) => [...was, id]);
          } else if (result?.missing) setNote(tr("Nothing changed: that place was never generated or is outside the world's height."));
          else if (result) setNote(tr("Nothing to change: the blocks there are already like that."));
        } catch (cause) {
          queue.current = [];
          if (alive.current) setError(editError(cause));
        }
        queue.current = queue.current.slice(now.length);
        if (alive.current) setWaiting([...queue.current]);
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
      const state = await run(true, () => commands.undoBlockRollback(serverId, last));
      if (state?.result?.changed && alive.current) setNote(tr("Undone. Blocks someone changed afterwards were left alone."));
      if (alive.current) setDone((was) => was.filter((one) => one !== last));
    } catch (cause) {
      if (alive.current) setError(editError(cause));
    } finally {
      busy.current = false;
      if (alive.current) setWork(null);
    }
  }, [done, run, serverId]);

  return { waiting, work, error, note, canUndo: done.length > 0, place, undo };
}
