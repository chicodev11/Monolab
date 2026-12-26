import { tellProblem } from "./problem";
import { useSyncExternalStore } from "react";

export type TaskRecord = {
  id: string;
  title: string;
  line: string;
  icon?: string;
  core?: string;
  error?: string;
  retry?: () => Promise<unknown>;
  at: number;
};

const LIMIT = 30;
let records: TaskRecord[] = [];
let serial = 0;
const listeners = new Set<() => void>();

function set(next: TaskRecord[]) {
  records = next;
  listeners.forEach((one) => one());
}

export function logTask(one: Omit<TaskRecord, "id" | "at">) {
  set([{ ...one, id: `done-${++serial}`, at: Date.now() }, ...records].slice(0, LIMIT));
}

export function retryTask(one: TaskRecord) {
  if (!one.retry) return;
  forgetTask(one.id);
  void one.retry().catch(tellProblem);
}

export function forgetTask(id: string) {
  set(records.filter((one) => one.id !== id));
}

export function clearTaskLog(failed: boolean) {
  set(records.filter((one) => !!one.error !== failed));
}

export function resetTaskLog() {
  set([]);
}

export function useTaskLog() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => records,
  );
}
