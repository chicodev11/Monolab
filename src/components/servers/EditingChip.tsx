import { useEffect, useState } from "react";
import { call, listenTo, monolinkWhoAmI, onMonolink, onWeb } from "../../lib/bridge";
import { tr } from "../../lib/i18n";
import { labelOf, useFaces } from "../../lib/files/people";
import { FacePile } from "../team/PersonFace";

type OpenFile = { path: string; people: string[] };
type Changed = { serverId: string; path: string; people: string[] };

const EVERY_MS = 30_000;
let lastTold: Promise<unknown> = Promise.resolve();

function tellEditing(serverId: string, path: string, closed: boolean): Promise<OpenFile[]> {
  const told = lastTold.then(() => call<OpenFile[]>(onMonolink ? "__editing" : "file_editing", { id: serverId, path, closed }));
  lastTold = told.catch(() => {});
  return told;
}

export function editingLine(people: string[], me: string, label: (who: string) => string = labelOf): string | null {
  const others = people.filter((one) => one !== me);
  if (!others.length) return null;
  if (others.length === 1) return tr("{0} is editing", [label(others[0])]);
  return tr("{0} and {1, plural, one {# more} other {# more}} are editing", [label(others[0]), others.length - 1]);
}

export function cleanPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function useOpenFiles(serverId: string | null): ReadonlyMap<string, string[]> {
  const [open, setOpen] = useState<ReadonlyMap<string, string[]>>(new Map());
  const [me, setMe] = useState(onMonolink ? "" : "host");

  useEffect(() => {
    if (!onMonolink) return;
    void monolinkWhoAmI().then((who) => setMe(who.name), () => {});
  }, []);

  useEffect(() => {
    setOpen(new Map());
    if (!serverId || (onWeb && !onMonolink)) return;
    let gone = false;
    const ask = () =>
      (onMonolink ? call<OpenFile[]>("__editing", { id: serverId, path: "" }) : call<OpenFile[]>("file_editing", { id: serverId, path: "", closed: false })).then(
        (list) => {
          if (!gone) setOpen(new Map(list.map((one) => [cleanPath(one.path), one.people])));
        },
        () => {},
      );
    void ask();
    const timer = window.setInterval(() => void ask(), EVERY_MS);
    let stop: (() => void) | undefined;
    void listenTo<Changed>("file-editing", (payload) => {
      if (gone || payload.serverId !== serverId) return;
      setOpen((now) => {
        const next = new Map(now);
        if (payload.people.length) next.set(cleanPath(payload.path), payload.people);
        else next.delete(cleanPath(payload.path));
        return next;
      });
    }).then((off) => {
      if (gone) off();
      else stop = off;
    }, () => {});
    return () => {
      gone = true;
      window.clearInterval(timer);
      stop?.();
    };
  }, [serverId]);

  const others = new Map<string, string[]>();
  for (const [path, people] of open) {
    const rest = people.filter((one) => one !== me);
    if (rest.length) others.set(path, rest);
  }
  return others;
}

export function editorsOf(open: ReadonlyMap<string, string[]>, path: string, isDir: boolean): string[] {
  const here = cleanPath(path);
  if (!isDir) return open.get(here) ?? [];
  const inside = new Set<string>();
  for (const [one, people] of open) if (one.startsWith(here + "/")) people.forEach((name) => inside.add(name));
  return [...inside].sort();
}

export function EditingChip({ serverId, path }: { serverId: string; path: string }) {
  const [people, setPeople] = useState<string[]>([]);
  const [me, setMe] = useState(onMonolink ? "" : "host");

  useEffect(() => {
    if (!onMonolink) return;
    void monolinkWhoAmI().then((who) => setMe(who.name), () => {});
  }, []);

  useEffect(() => {
    if ((onWeb && !onMonolink) || !path) return;
    let gone = false;
    const tell = (closed: boolean) =>
      tellEditing(serverId, path, closed).then(
        (open) => {
          if (!gone && !closed) setPeople(open.find((one) => one.path === cleanPath(path))?.people ?? []);
        },
        () => {},
      );
    void tell(false);
    const timer = window.setInterval(() => void tell(false), EVERY_MS);
    let stop: (() => void) | undefined;
    void listenTo<Changed>("file-editing", (payload) => {
      if (payload.serverId === serverId && payload.path === cleanPath(path)) setPeople(payload.people);
    }).then((off) => {
      if (gone) off();
      else stop = off;
    }, () => {});
    return () => {
      gone = true;
      window.clearInterval(timer);
      stop?.();
      void tell(true);
      setPeople([]);
    };
  }, [serverId, path]);

  const faces = useFaces(serverId, people.length);
  const label = (who: string) => labelOf(who, faces.get(who));
  const line = editingLine(people, me, label);
  if (!line) return null;
  const others = people.filter((one) => one !== me);
  return (
    <span className="chip subtle editing-chip" role="status" data-tip={others.map(label).join(", ")}>
      <FacePile serverId={serverId} people={others} />
      {line}
    </span>
  );
}
