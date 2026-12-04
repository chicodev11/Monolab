import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "../../lib/ipc";
import { onWeb } from "../../lib/bridge";
import type { AddonEntry, InstanceView, PropertyInfo } from "../../lib/bindings";
import { tr, trBack } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { Dropdown } from "../ui/Dropdown";
import { CoreIcon } from "../ui/CoreIcon";
import { FilterTabs, SearchField } from "../primitives";
import { foldDiff, lineDiff, type DiffRow } from "../../lib/lineDiff";

type Side = {
  id: string;
  name: string;
  core: string;
  version: string;
  status?: string;
  javaPath: string;
  maxMemoryMib: number;
  minMemoryMib?: number;
  jvmArgs: string;
  remoteHost?: string;
  panelHost?: string;
};

/** A server that is off or out of reach shouldn't keep the dialog on "Loading…" forever. */
const WAIT_MS = 15_000;
function inTime<T>(work: Promise<T>, name: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, fail) => window.setTimeout(() => fail(new Error(tr("{0} didn't answer in time.", [name]))), WAIT_MS)),
  ]);
}
const far = (side: Side) => Boolean(side.remoteHost || side.panelHost);

type Loaded = { props: PropertyInfo[] | null; addons: AddonEntry[] | null };
const NOTHING: Loaded = { props: null, addons: null };

/** Same on both sides, different, only here (can't be brought), or only there. */
type RowState = "same" | "differ" | "left" | "right";
type Row = { key: string; label: string; left: string; right: string; state: RowState };
const MISSING = "—";
function row(key: string, label: string, left: string, right: string): Row {
  return { key, label, left, right, state: left === right ? "same" : left === MISSING ? "right" : right === MISSING ? "left" : "differ" };
}
const bringable = (one: Row) => one.state === "differ" || one.state === "right";

type Tab = "start" | "props" | "addons" | "files";

const COMMON_FILES = [
  "bukkit.yml",
  "spigot.yml",
  "config/paper-global.yml",
  "config/paper-world-defaults.yml",
  "purpur.yml",
  "ops.json",
  "whitelist.json",
  "banned-players.json",
  "permissions.yml",
  "commands.yml",
  "help.yml",
];

function gb(mib: number) {
  return `${Math.round((mib / 1024) * 10) / 10} GB`;
}
function memory(side: Side) {
  const low = side.minMemoryMib || side.maxMemoryMib;
  return low === side.maxMemoryMib ? gb(side.maxMemoryMib) : `${gb(low)} ~ ${gb(side.maxMemoryMib)}`;
}
const addonPath = (one: AddonEntry) => `${one.kind === "mod" ? "mods" : "plugins"}/${one.fileName}`;

function load(side: Side, put: (change: Partial<Loaded>) => void): () => void {
  let gone = false;
  void inTime(commands.readServerProperties(side.id), side.name)
    .catch(() => [] as PropertyInfo[])
    .then((props) => !gone && put({ props }));
  void inTime(commands.scanAddons(side.id), side.name)
    .catch(() => [] as AddonEntry[])
    .then((addons) => !gone && put({ addons }));
  return () => {
    gone = true;
  };
}

function readText(side: Side, path: string): Promise<string | null> {
  return inTime(commands.readEditableFile(side.id, path), side.name).catch((error: unknown) => {
    const text = String(error);
    if (/not found|no such|cannot find|does not exist/i.test(text)) return null;
    return Promise.reject(new Error(`${side.name}: ${trBack(text)}`));
  });
}

export type BringResult = { message: string; launch?: InstanceView; props?: boolean; addons?: boolean };

/**
 * Bring from another server (was Compare): pick a server, tick what to take from it — start settings,
 * server.properties values, plugins and mods, config files — and bring them into this one. What differs is
 * shown side by side; a config file shows its changed lines when picked.
 */
export function BringDialog({
  current,
  others: given,
  start: firstTab = "props",
  onClose,
  onDone,
}: {
  current: Side;
  others: Side[];
  start?: Tab;
  onClose: () => void;
  onDone: (result: BringResult) => void;
}) {
  // Servers on this PC first (they answer at once), SSH and panel servers after them.
  const others = useMemo(() => [...given].sort((a, b) => Number(far(a)) - Number(far(b))), [given]);
  const [otherId, setOtherId] = useState(others[0]?.id ?? "");
  const other = others.find((one) => one.id === otherId) ?? null;
  const [mine, setMine] = useState<Loaded>(NOTHING);
  const [theirs, setTheirs] = useState<Loaded>(NOTHING);
  const [tab, setTab] = useState<Tab>(onWeb && firstTab === "files" ? "props" : firstTab);
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<Record<Tab, Set<string>>>({ start: new Set(), props: new Set(), addons: new Set(), files: new Set() });
  const [files, setFiles] = useState<Row[] | null>(null);
  const [extraPath, setExtraPath] = useState("");
  const [peek, setPeek] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    setMine(NOTHING);
    return load(current, (change) => setMine((now) => ({ ...now, ...change })));
    // The id says which server this is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.id]);
  useEffect(() => {
    setTheirs(NOTHING);
    setPicked({ start: new Set(), props: new Set(), addons: new Set(), files: new Set() });
    setPeek(null);
    setFailed("");
    if (!other) return;
    return load(other, (change) => setTheirs((now) => ({ ...now, ...change })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherId]);

  // Config files: the usual ones and any added by hand, compared by their text.
  const [fileList, setFileList] = useState<string[]>(COMMON_FILES);
  useEffect(() => {
    if (!other || onWeb) return;
    let gone = false;
    setFiles(null);
    void Promise.all(
      fileList.map(async (path) => {
        const [one, two] = await Promise.all([readText(current, path).catch(() => null), readText(other, path).catch(() => null)]);
        if (one === null && two === null) return null;
        const left = one === null ? MISSING : tr("Here");
        const right = two === null ? MISSING : one === two ? tr("Here") : tr("Different");
        const state: RowState = one === null ? "right" : two === null ? "left" : one === two ? "same" : "differ";
        return { key: path, label: path, left, right, state } satisfies Row;
      }),
    ).then((rows) => !gone && setFiles(rows.filter((one): one is Row => one !== null)));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherId, fileList]);

  const startRows = useMemo<Row[]>(() => {
    if (!other) return [];
    return [
      row("memory", tr("Memory"), memory(current), memory(other)),
      row("jvm", tr("JVM options"), current.jvmArgs || MISSING, other.jvmArgs || MISSING),
      ...(far(current) || far(other) ? [] : [row("java", tr("Java"), current.javaPath || "java", other.javaPath || "java")]),
    ].map((one) => (one.state === "left" || one.state === "right" ? { ...one, state: "differ" as const } : one));
  }, [current, other]);

  const propRows = useMemo<Row[] | null>(() => {
    if (!mine.props || !theirs.props) return null;
    const left = new Map(mine.props.map((one) => [one.key, one.value]));
    const right = new Map(theirs.props.map((one) => [one.key, one.value]));
    const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
    return keys.map((key) => row(key, key, left.get(key) ?? MISSING, right.get(key) ?? MISSING));
  }, [mine, theirs]);

  const addonRows = useMemo<Row[] | null>(() => {
    if (!mine.addons || !theirs.addons) return null;
    const keyOf = (one: AddonEntry) => `${one.kind}:${one.name.toLowerCase()}`;
    const show = (one: AddonEntry | undefined) => (one ? `${one.version || one.fileName}${one.enabled ? "" : ` · ${tr("Disabled")}`}` : MISSING);
    const left = new Map(mine.addons.map((one) => [keyOf(one), one]));
    const right = new Map(theirs.addons.map((one) => [keyOf(one), one]));
    const keys = [...new Set([...left.keys(), ...right.keys()])];
    return keys
      .map((key) => {
        const mineOne = left.get(key);
        const theirOne = right.get(key);
        const made = row(key, (mineOne ?? theirOne)!.name, show(mineOne), show(theirOne));
        // The same version but another file (a re-download) still counts as the same.
        return made.state === "differ" && mineOne && theirOne && mineOne.fileName === theirOne.fileName ? { ...made, state: "same" as const } : made;
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [mine, theirs]);

  const rowsOf: Record<Tab, Row[] | null> = { start: startRows, props: propRows, addons: addonRows, files };
  const countOf = (which: Tab) => rowsOf[which]?.filter(bringable).length ?? null;
  const chosen = (Object.keys(picked) as Tab[]).reduce((sum, which) => sum + picked[which].size, 0);

  const toggle = (which: Tab, key: string, on: boolean) =>
    setPicked((now) => {
      const next = new Set(now[which]);
      if (on) next.add(key);
      else next.delete(key);
      return { ...now, [which]: next };
    });
  const toggleAll = (which: Tab, keys: string[], on: boolean) =>
    setPicked((now) => ({ ...now, [which]: on ? new Set([...now[which], ...keys]) : new Set([...now[which]].filter((key) => !keys.includes(key))) }));

  const running = current.status === "running" || current.status === "starting";

  async function bring() {
    if (!other || chosen === 0) return;
    setBusy(true);
    setFailed("");
    const done: string[] = [];
    const result: BringResult = { message: "" };
    try {
      if (picked.start.size) {
        const take = (key: string) => picked.start.has(key);
        result.launch = await commands.updateLaunchSettings({
          id: current.id,
          maxMemoryMib: take("memory") ? other.maxMemoryMib : current.maxMemoryMib,
          minMemoryMib: take("memory") ? other.minMemoryMib || other.maxMemoryMib : current.minMemoryMib || current.maxMemoryMib,
          jvmArgs: take("jvm") ? other.jvmArgs : current.jvmArgs,
          javaPath: take("java") ? other.javaPath || "java" : current.javaPath || "java",
        });
        done.push(tr("{0, plural, one {# start setting} other {# start settings}}", [picked.start.size]));
      }
      if (picked.props.size && mine.props && theirs.props) {
        const theirValue = new Map(theirs.props.map((one) => [one.key, one.value]));
        const merged = mine.props.map((one) => ({ key: one.key, value: picked.props.has(one.key) ? theirValue.get(one.key) ?? one.value : one.value }));
        for (const key of picked.props) if (!mine.props.some((one) => one.key === key)) merged.push({ key, value: theirValue.get(key) ?? "" });
        await commands.saveServerProperties(current.id, merged);
        result.props = true;
        done.push(tr("{0, plural, one {# setting} other {# settings}}", [picked.props.size]));
      }
      if (picked.addons.size && mine.addons && theirs.addons) {
        const keyOf = (one: AddonEntry) => `${one.kind}:${one.name.toLowerCase()}`;
        const wanted = theirs.addons.filter((one) => picked.addons.has(keyOf(one)));
        await commands.copyBetweenServers(other.id, current.id, wanted.map(addonPath));
        // A different version under another file name: the old file goes, so the server doesn't load both.
        for (const one of wanted) {
          const old = mine.addons.find((mineOne) => keyOf(mineOne) === keyOf(one));
          if (old && old.fileName !== one.fileName) await commands.deleteAddon(current.id, old.fileName, old.kind);
        }
        result.addons = true;
        done.push(tr("{0, plural, one {# plugin or mod} other {# plugins and mods}}", [wanted.length]));
      }
      if (picked.files.size) {
        await commands.copyBetweenServers(other.id, current.id, [...picked.files]);
        if (picked.files.has("server.properties")) result.props = true;
        done.push(tr("{0, plural, one {# file} other {# files}}", [picked.files.size]));
      }
      result.message = tr("Brought {0} from {1}.", [done.join(", "), other.name]);
      onDone(result);
    } catch (error) {
      setFailed(trBack(error instanceof Error ? error.message : String(error)));
      if (done.length) onDone({ ...result, message: tr("Brought {0} from {1}.", [done.join(", "), other.name]) });
    } finally {
      setBusy(false);
    }
  }

  const table = (which: Tab) => {
    const rows = rowsOf[which];
    if (!rows) return <p className="cmp-empty muted">{tr("Loading…")}</p>;
    const needle = query.trim().toLowerCase();
    const shown = rows.filter((one) => (all || bringable(one)) && (!needle || `${one.label} ${one.left} ${one.right}`.toLowerCase().includes(needle)));
    const keys = shown.filter(bringable).map((one) => one.key);
    const allOn = keys.length > 0 && keys.every((key) => picked[which].has(key));
    if (shown.length === 0)
      return <p className="cmp-empty muted">{needle ? tr("Nothing matches your search.") : tr("Nothing to bring. {0} has the same here.", [other?.name ?? ""])}</p>;
    return (
      <div className="cmp-table bring-table" role="table" aria-label={other?.name ?? ""}>
        <div className="cmp-row cmp-head" role="row">
          <span role="columnheader" className="bring-check-cell">
            <input
              type="checkbox"
              className="role-check"
              aria-label={tr("Pick all")}
              checked={allOn}
              disabled={keys.length === 0}
              onChange={(event) => toggleAll(which, keys, event.target.checked)}
            />
          </span>
          <span role="columnheader">{which === "addons" ? tr("Name") : which === "files" ? tr("File") : tr("Setting")}</span>
          <span role="columnheader">{current.name}</span>
          <span role="columnheader">{other?.name}</span>
        </div>
        {shown.map((one) => {
          const can = bringable(one);
          const on = picked[which].has(one.key);
          return (
            <label key={one.key} className={`cmp-row ${one.state}${on ? " picked" : ""}${can ? "" : " fixed"}`} role="row">
              <span role="cell" className="bring-check-cell">
                <input type="checkbox" className="role-check" checked={on} disabled={!can} onChange={(event) => toggle(which, one.key, event.target.checked)} />
              </span>
              <span className="cmp-key" role="cell" title={one.label}>
                {one.label}
                {one.state === "right" && <small className="bring-new">{tr("new")}</small>}
              </span>
              <code role="cell" className={one.left === MISSING ? "none" : ""} title={one.left}>
                {one.left}
              </code>
              <code role="cell" className={one.right === MISSING ? "none" : ""} title={one.right}>
                {one.right}
              </code>
              {which === "files" && one.state === "differ" && (
                <button
                  type="button"
                  className="button ghost small bring-peek"
                  aria-expanded={peek === one.key}
                  onClick={(event) => {
                    event.preventDefault();
                    setPeek(peek === one.key ? null : one.key);
                  }}
                >
                  {peek === one.key ? tr("Hide") : tr("Changes")}
                </button>
              )}
            </label>
          );
        })}
      </div>
    );
  };

  const tabs: { value: Tab; label: string }[] = [
    { value: "props", label: "server.properties" },
    { value: "addons", label: tr("Plugins and mods") },
    { value: "start", label: tr("Start settings") },
    ...(onWeb ? [] : [{ value: "files" as const, label: tr("Config files") }]),
  ];

  return createPortal(
    <div className="modal-backdrop roomy" onClick={onClose}>
      <div className={`add-modal compare-dialog bring-dialog${others.length === 0 ? " empty" : ""}`} role="dialog" aria-modal="true" aria-label={tr("Bring from another server")} onClick={(event) => event.stopPropagation()}>
        <div className="cmp-top">
          <h2>{tr("Bring from another server")}</h2>
          <button className="close in-flow" data-tip={tr("Close")} aria-label={tr("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {others.length === 0 ? (
          <p className="muted tool-empty">{tr("There is no other server to bring things from.")}</p>
        ) : (
          <>
            <div className="cmp-sides">
              <div className="cmp-side pick">
                <Dropdown
                  className="cmp-pick"
                  value={otherId}
                  search={others.length > 8 ? tr("Search") : undefined}
                  options={others.map((one) => ({ value: one.id, label: one.name, hint: one.panelHost ? tr("Panel") : one.remoteHost ? "SSH" : `${one.core} ${one.version}` }))}
                  onChange={setOtherId}
                />
              </div>
              <span className="cmp-versus" aria-hidden>
                <Icon name="arrow" />
              </span>
              <div className="cmp-side">
                <span className="cmp-side-icon">
                  <CoreIcon core={current.core} />
                </span>
                <span className="cmp-side-text">
                  <strong>{current.name}</strong>
                  <small>{tr("This server")} · {`${current.core} ${current.version}`}</small>
                </span>
              </div>
            </div>
            <div className="cmp-bar">
              <FilterTabs
                value={tab}
                onChange={setTab}
                label={tr("Bring from another server")}
                options={tabs.map((one) => ({ value: one.value, label: one.label, count: countOf(one.value) ?? undefined }))}
              />
              <span className="live-spacer" />
              <SearchField className="cmp-search" value={query} onChange={setQuery} placeholder={tr("Filter")} />
              <label className="cmp-same">
                <span className="switch">
                  <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
                  <span />
                </span>
                {tr("Show the same too")}
              </label>
            </div>
            <div className={`cmp-body bring-body ${tab}`}>
              {tab === "files" && (
                <form
                  className="bring-add-file"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const path = extraPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
                    if (path && !fileList.includes(path)) setFileList([...fileList, path]);
                    setExtraPath("");
                  }}
                >
                  <input value={extraPath} onChange={(event) => setExtraPath(event.target.value)} placeholder="plugins/Essentials/config.yml" spellCheck={false} aria-label={tr("Another file in the server folder")} />
                  <button type="submit" className="button secondary small" disabled={!extraPath.trim()} data-tip={(!extraPath.trim()) ? tr("Fill this in first.") : undefined}>
                    <Icon name="plus" />
                    {tr("Add file")}
                  </button>
                </form>
              )}
              {table(tab)}
              {tab === "files" && peek && other && <FileChanges key={`${otherId}:${peek}`} path={peek} left={current} right={other} />}
            </div>
            <div className="bring-foot">
              <span className="muted">
                {failed ? (
                  <span className="bring-failed">{failed}</span>
                ) : chosen ? (
                  tr("{0, plural, one {# thing picked} other {# things picked}}", [chosen])
                ) : (
                  tr("Tick what to take from {0}. It replaces the same thing here.", [other?.name ?? ""])
                )}
                {running && (picked.addons.size > 0 || picked.start.size > 0 || picked.props.size > 0) ? ` · ${tr("Applies on the next start.")}` : ""}
              </span>
              <button type="button" className="button secondary" onClick={onClose}>
                {tr("Cancel")}
              </button>
              <button type="button" className="button primary" disabled={busy || chosen === 0} data-tip={(busy || chosen === 0) ? (busy ? tr("Wait until it finishes.") : chosen === 0 ? tr("Pick at least one first.") : undefined) : undefined} onClick={() => void bring()}>
                <Icon name="import" />
                {busy ? tr("Importing…") : chosen ? tr("Import {0}", [chosen]) : tr("Import")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** One config file's changed lines: what's here (−) and what would come (+). */
function FileChanges({ path, left, right }: { path: string; left: Side; right: Side }) {
  const [rows, setRows] = useState<DiffRow[] | "big" | "same" | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let gone = false;
    void Promise.all([readText(left, path), readText(right, path)]).then(
      ([before, after]) => {
        if (gone) return;
        const diff = lineDiff(before ?? "", after ?? "");
        setRows(!diff ? "big" : diff.every((one) => one.kind === "same") ? "same" : foldDiff(diff));
      },
      (error: unknown) => !gone && setFailed(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      gone = true;
    };
  }, [path, left, right]);
  return (
    <section className="cmp-file-view bring-changes" aria-live="polite">
      <div className="cmp-file-head">
        <code>{path}</code>
        <span className="cmp-legend">
          <span className="bk-line remove">− {left.name}</span>
          <span className="bk-line add">+ {right.name}</span>
        </span>
      </div>
      {!rows && !failed && <p className="cmp-empty muted">{tr("Comparing…")}</p>}
      {failed && <p className="cmp-empty muted">{failed}</p>}
      {rows === "same" && <p className="cmp-empty muted">{tr("No differences.")}</p>}
      {rows === "big" && <p className="cmp-empty muted">{tr("Too many changed lines to compare.")}</p>}
      {Array.isArray(rows) && (
        <pre className="cmp-diff">
          {rows.map((one, at) =>
            one.kind === "gap" ? (
              <span key={at} className="bk-line gap">
                {tr("{0, plural, one {# unchanged line} other {# unchanged lines}}", [one.count])}
              </span>
            ) : (
              <span key={at} className={`bk-line ${one.kind}`}>
                {one.kind === "add" ? "+ " : one.kind === "remove" ? "− " : "  "}
                {one.text}
              </span>
            ),
          )}
        </pre>
      )}
    </section>
  );
}
