import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, monolinkWhoAmI, onMonolink, onWeb } from "../../lib/bridge";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

type OpenFile = { path: string; people: string[] };
type Changed = { serverId: string; path: string; people: string[] };

/** How often an open file is said to be still open (the host forgets it after a minute). */
const EVERY_MS = 30_000;

/** How a name reads in the chip: the host's own window is "the host". */
export function personLabel(name: string): string {
  return name === "host" ? tr("the host") : name;
}

/** Everyone but me, in a short line: "@amy is editing", "@amy and 1 more are editing". */
export function editingLine(people: string[], me: string): string | null {
  const others = people.filter((one) => one !== me);
  if (!others.length) return null;
  if (others.length === 1) return tr("{0} is editing", [personLabel(others[0])]);
  return tr("{0} and {1, plural, one {# more} other {# more}} are editing", [personLabel(others[0]), others.length - 1]);
}

/** A path as the host keeps it: forward slashes, no leading slash. */
export function cleanPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Everyone else's open files on a server, by clean path, for the file tree. Asks the host now and every
 * 30 seconds (the host forgets an editor a minute after its last word) and follows `file-editing` in between.
 * Only reads: it never says this window has a file open. `serverId` null turns it off.
 */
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
    void listen<Changed>("file-editing", (event) => {
      if (gone || event.payload.serverId !== serverId) return;
      setOpen((now) => {
        const next = new Map(now);
        if (event.payload.people.length) next.set(cleanPath(event.payload.path), event.payload.people);
        else next.delete(cleanPath(event.payload.path));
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

  // Drop me, and any file only I have open.
  const others = new Map<string, string[]>();
  for (const [path, people] of open) {
    const rest = people.filter((one) => one !== me);
    if (rest.length) others.set(path, rest);
  }
  return others;
}

/** Who else has `path` open (a file), or a file inside it (a folder), from {@link useOpenFiles}. */
export function editorsOf(open: ReadonlyMap<string, string[]>, path: string, isDir: boolean): string[] {
  const here = cleanPath(path);
  if (!isDir) return open.get(here) ?? [];
  const inside = new Set<string>();
  for (const [one, people] of open) if (one.startsWith(here + "/")) people.forEach((name) => inside.add(name));
  return [...inside].sort();
}

/**
 * F2: says this window has `path` open on the host (every 30 seconds, and "closed" when it goes), and shows who
 * else has it open. In the host's window and teammates' windows; the web panel doesn't take part.
 */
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
      (onMonolink ? call<OpenFile[]>("__editing", { id: serverId, path, closed }) : call<OpenFile[]>("file_editing", { id: serverId, path, closed })).then(
        (open) => {
          if (!gone && !closed) setPeople(open.find((one) => one.path === cleanPath(path))?.people ?? []);
        },
        () => {},
      );
    void tell(false);
    const timer = window.setInterval(() => void tell(false), EVERY_MS);
    let stop: (() => void) | undefined;
    void listen<Changed>("file-editing", (event) => {
      if (event.payload.serverId === serverId && event.payload.path === cleanPath(path)) setPeople(event.payload.people);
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

  const line = editingLine(people, me);
  if (!line) return null;
  return (
    <span className="chip subtle editing-chip" role="status" data-tip={people.filter((one) => one !== me).map(personLabel).join(", ")}>
      <Icon name="users" />
      {line}
    </span>
  );
}
