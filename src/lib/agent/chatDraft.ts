import { useCallback, useEffect, useState } from "react";

const KEY = "monolab-claude-draft:";
export type Draft = { text: string; attached: string[] };

export const draftPlace = (server: string, chat: string) => `${server}|${chat || "new"}`;

function read(key: string): Draft | null {
  try {
    const one = JSON.parse(localStorage.getItem(KEY + key) || "null");
    if (one && typeof one.text === "string" && Array.isArray(one.attached)) return { text: one.text, attached: one.attached.filter((x: unknown) => typeof x === "string") };
  } catch {}
  return null;
}

export function savedDraft(place: string): Draft {
  const own = read(place);
  if (own) return own;
  const server = place.slice(0, place.lastIndexOf("|"));
  const old = read(server);
  if (!old) return { text: "", attached: [] };
  try {
    localStorage.removeItem(KEY + server);
  } catch {}
  saveDraft(place, old);
  return old;
}

export function saveDraft(place: string, draft: Draft) {
  try {
    if (!draft.text && !draft.attached.length) localStorage.removeItem(KEY + place);
    else localStorage.setItem(KEY + place, JSON.stringify({ text: draft.text, attached: draft.attached }));
  } catch {}
}

export function addToDraft(place: string, text: string) {
  const was = savedDraft(place);
  if (was.text.includes(text)) return;
  saveDraft(place, { ...was, text: [was.text.trim(), text].filter(Boolean).join("\n\n") });
}

const pictures = new Map<string, unknown[]>();
type Kept<P> = Draft & { from: string; here: string; pictures: P[] };
type Change<T> = T | ((was: T) => T);
const next = <T>(change: Change<T>, was: T) => (typeof change === "function" ? (change as (was: T) => T)(was) : change);

export function useChatDraft<P>(server: string, picked: string, live: string) {
  const from = draftPlace(server, picked);
  const here = draftPlace(server, live || picked);
  const load = (): Kept<P> => ({ from, here, ...savedDraft(here), pictures: (pictures.get(here) ?? []) as P[] });
  const [kept, setKept] = useState(load);
  useEffect(() => {
    if (kept.from === from && kept.here === here) return;
    const typed = kept.text || kept.attached.length || kept.pictures.length;
    if (kept.from === from && typed) {
      saveDraft(kept.here, { text: "", attached: [] });
      pictures.delete(kept.here);
      setKept({ ...kept, here });
    } else setKept(load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, here]);
  useEffect(() => {
    saveDraft(kept.here, kept);
    if (kept.pictures.length) pictures.set(kept.here, kept.pictures);
    else pictures.delete(kept.here);
  }, [kept]);
  return {
    draft: kept.text,
    attached: kept.attached,
    pictures: kept.pictures,
    setDraft: useCallback((change: Change<string>) => setKept((was) => ({ ...was, text: next(change, was.text) })), []),
    setAttached: useCallback((change: Change<string[]>) => setKept((was) => ({ ...was, attached: next(change, was.attached) })), []),
    setPictures: useCallback((change: Change<P[]>) => setKept((was) => ({ ...was, pictures: next(change, was.pictures) })), []),
  };
}
