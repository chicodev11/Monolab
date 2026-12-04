import { open as openFile, save as saveFile } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { StorageItem, StorageView } from "../../lib/bindings";
import { call, webSession } from "../../lib/bridge";
import { downloadFromHost } from "../../lib/download";
import { tr, trBack } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { pickRawFiles, uploadRaw } from "../../lib/pickFile";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { SearchField } from "../primitives";
import "./TeamStorage.css";

type Server = { id: string; name: string };
type Sort = "new" | "name" | "size";

function size(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return bytes <= 0 ? "0 KB" : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function who(name: string) {
  return name === "host" ? tr("the host") : name;
}

function when(at: number) {
  return new Date(at * 1000).toLocaleString();
}

/** A file's kind from its name: the icon and a short word for it. */
function kindOf(name: string): { icon: string; label: string; folder: string } {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "jar") return { icon: "package", label: tr("Plugin or mod"), folder: "plugins" };
  if (["zip", "mrpack", "tar", "gz", "7z"].includes(ext)) return { icon: "archive", label: tr("Archive"), folder: "" };
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return { icon: "image", label: tr("Picture"), folder: "plugins/Monolab/studio/assets/textures" };
  if (["bbmodel", "obj", "gltf", "glb"].includes(ext)) return { icon: "box", label: tr("Model"), folder: "plugins/Monolab/studio/assets/models" };
  if (["ogg", "wav", "mp3"].includes(ext)) return { icon: "disc", label: tr("Sound"), folder: "plugins/Monolab/studio/assets/sounds" };
  if (["yml", "yaml", "json", "toml", "properties", "conf", "txt"].includes(ext)) return { icon: "file-cog", label: tr("Settings file"), folder: "plugins" };
  if (["schem", "schematic", "nbt", "litematic"].includes(ext)) return { icon: "blocks", label: tr("Structure"), folder: "plugins/WorldEdit/schematics" };
  return { icon: "file", label: tr("File"), folder: "" };
}

const last = (item: StorageItem) => item.versions[item.versions.length - 1];
const itemSize = (item: StorageItem) => item.versions.reduce((sum, one) => sum + Number(one.size ?? 0), 0);

/**
 * F6: the team's Storage. The host's window (`team`) works on its own folder; a teammate's server window
 * (`serverId`) asks the host over Monolink, and downloads and uploads in pieces. Files on the left (search,
 * tags, sort); the picked file on the right with its note, tags and every version.
 */
export function TeamStorage({
  team,
  serverId,
  servers,
  canTrash,
  canPut = true,
  onNotice,
  onError,
  confirm,
}: {
  /** The host's window: this team's storage on this PC. */
  team?: string;
  /** A teammate's window: the server it shows (the storage is its host's). */
  serverId?: string;
  /** Servers a file can be put into. */
  servers: Server[];
  /** Admin or Owner: trash, restore, empty the trash, delete old versions, change the space. */
  canTrash: boolean;
  /** Developer and up: add files, edit them, put them into servers. */
  canPut?: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
}) {
  const host = !!team;
  const [view, setView] = useState<StorageView | null>(null);
  const [busy, setBusy] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<Sort>("new");
  const [openId, setOpenId] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ name: string; note: string; tags: string } | null>(null);
  const [into, setInto] = useState<{ server: string; folder: string; version: number } | null>(null);
  const [from, setFrom] = useState<{ server: string; path: string } | null>(null);
  const [limit, setLimit] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(host ? await commands.storageView(team!) : await call<StorageView>("__storage_view", { id: serverId }));
    } catch (cause) {
      onError(trBack(String(cause)));
    }
  }, [host, team, serverId, onError]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) onNotice(done);
      await load();
      return true;
    } catch (cause) {
      onError(trBack(String(cause)));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    run(async () => {
      if (host) {
        const chosen = await openFile({ title: tr("Add to Storage"), multiple: true, directory: false });
        const list = Array.isArray(chosen) ? chosen : typeof chosen === "string" ? [chosen] : [];
        for (const path of list) await commands.storagePutFile(team!, path, path.split(/[\\/]/).pop() ?? path, "", []);
        return;
      }
      for (const file of await pickRawFiles("", true)) await uploadOne(file);
    }, tr("Added to Storage."));

  const uploadOne = async (file: File) => {
    const upload = await uploadRaw(file, webSession());
    await call("__storage_put", { id: serverId, upload, name: file.name, note: "", tags: [] });
  };

  /** Files dropped on the list: a teammate's window sends them up in pieces. (The host adds files with Add files.) */
  const canDrop = canPut && !host;
  const drop = (files: File[]) => {
    if (!files.length || !canDrop) return;
    void run(async () => {
      for (const file of files) await uploadOne(file);
    }, tr("Added to Storage."));
  };

  const download = (item: StorageItem, version: number) =>
    run(async () => {
      if (host) {
        const target = await saveFile({ title: tr("Save a copy"), defaultPath: item.name });
        if (typeof target === "string") await commands.storageSaveCopy(team!, item.id, version, target);
        return;
      }
      await downloadFromHost({ id: serverId, kind: "storage", item: item.id, version });
    });

  const trash = (item: StorageItem, trashed: boolean) =>
    run(
      () => (host ? commands.storageTrash(team!, item.id, trashed) : call("__storage_trash", { id: serverId, item: item.id, trashed })),
      trashed ? tr("Moved {0} to the trash.", [item.name]) : tr("Restored {0}.", [item.name]),
    ).then((ok) => ok && setOpenId(null));

  const emptyTrash = async () => {
    if (!(await confirm(tr("Empty the Storage trash?"), tr("Files in the trash are deleted for good."), tr("Empty trash"), true))) return;
    await run(() => (host ? commands.storageEmptyTrash(team!) : call("__storage_empty_trash", { id: serverId })), tr("The trash is empty."));
  };

  const saveEdit = (item: StorageItem) => {
    if (!edit) return;
    const tags = edit.tags
      .split(",")
      .map((one) => one.trim())
      .filter(Boolean);
    void run(
      () =>
        host
          ? commands.storageEdit(team!, item.id, edit.name, edit.note, tags)
          : call("__storage_edit", { id: serverId, item: item.id, name: edit.name, note: edit.note, tags }),
      tr("Saved."),
    ).then((ok) => ok && setEdit(null));
  };

  const dropVersion = async (item: StorageItem, version: number) => {
    if (!(await confirm(tr("Delete version {0} of {1}?", [version, item.name]), tr("This version is deleted for good. The others stay."), tr("Delete"), true))) return;
    await run(() => (host ? commands.storageDropVersion(team!, item.id, version) : call("__storage_drop_version", { id: serverId, item: item.id, version })));
  };

  const putInto = (item: StorageItem) => {
    if (!into) return;
    const { server, folder, version } = into;
    void run(async () => {
      const path = host
        ? await commands.storageToServer(team!, item.id, version, server, folder)
        : await call<string>("__storage_to_server", { id: server, item: item.id, version, folder });
      onNotice(tr("Put {0} in {1}.", [item.name, path]));
      setInto(null);
    });
  };

  const fromServer = () => {
    if (!from) return;
    const path = from.path.trim();
    if (!path || !from.server) return;
    void run(async () => {
      if (host) await commands.storagePutFromServer(team!, from.server, path);
      else await call("__storage_from_server", { id: from.server, path });
      setFrom(null);
    }, tr("Added to Storage."));
  };

  const saveLimit = () => {
    const gb = Math.round(Number(limit));
    if (!gb) return;
    void run(() => (host ? commands.storageSetLimit(team!, gb) : call("__storage_set_limit", { id: serverId, gb })), tr("Storage space set to {0} GB.", [gb])).then(
      (ok) => ok && setLimit(null),
    );
  };

  const items = useMemo(() => view?.items ?? [], [view]);
  const tags = useMemo(() => [...new Set(items.filter((one) => !one.trashed).flatMap((one) => one.tags ?? []))].sort((a, b) => a.localeCompare(b)), [items]);
  const trashed = items.filter((one) => one.trashed);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = items.filter(
      (one) =>
        !!one.trashed === showTrash &&
        (!tag || (one.tags ?? []).includes(tag)) &&
        (!needle || `${one.name} ${one.note ?? ""} ${(one.tags ?? []).join(" ")}`.toLowerCase().includes(needle)),
    );
    return list.sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : sort === "size" ? itemSize(b) - itemSize(a) : Number(last(b)?.at ?? 0) - Number(last(a)?.at ?? 0),
    );
  }, [items, showTrash, tag, query, sort]);

  if (!view) return <p className="muted team-storage-empty">{tr("Loading…")}</p>;
  const used = Number(view.used ?? 0);
  const space = Number(view.limit ?? 0);
  const share = Math.min(1, space ? used / space : 0);
  const picked = items.find((one) => one.id === openId) ?? null;
  const live = items.filter((one) => !one.trashed);

  return (
    <section className="team-storage ts2">
      <header className="ts2-head">
        <div className="ts2-space" aria-label={tr("Space used")}>
          <div className="ts2-space-line">
            <strong>{size(used)}</strong>
            <span className="muted">{tr("of {0}", [size(space)])}</span>
            <span className="muted ts2-dot">·</span>
            <span className="muted">{tr("{0, plural, one {# file} other {# files}}", [live.length])}</span>
            {canTrash && limit === null && (
              <button type="button" className="button ghost small" onClick={() => setLimit(String(Math.round(space / 1024 ** 3)))}>
                {tr("Change space")}
              </button>
            )}
          </div>
          <span className={`ts2-bar${share > 0.9 ? " full" : ""}`} aria-hidden>
            <i style={{ width: `${Math.round(share * 100)}%` }} />
          </span>
          {limit !== null && (
            <form
              className="ts2-limit"
              onSubmit={(event) => {
                event.preventDefault();
                saveLimit();
              }}
            >
              <input type="number" min={1} max={1024} value={limit} aria-label={tr("Space in GB")} onChange={(event) => setLimit(event.target.value)} />
              <span className="muted">GB</span>
              <button type="submit" className="button primary small" disabled={busy || !Number(limit)} data-tip={(busy || !Number(limit)) ? (busy ? tr("Wait until it finishes.") : tr("Fill this in first.")) : undefined}>
                {tr("Save")}
              </button>
              <button type="button" className="button ghost small" onClick={() => setLimit(null)}>
                {tr("Cancel")}
              </button>
            </form>
          )}
        </div>
        <div className="ts2-actions">
          {canPut && servers.length > 0 && (
            <button type="button" className="button secondary small" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => setFrom(from ? null : { server: serverId ?? servers[0].id, path: "" })}>
              <Icon name="server" />
              {tr("From a server")}
            </button>
          )}
          {canPut && (
            <button type="button" className="button primary small" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void add()}>
              <Icon name="plus" />
              {tr("Add files")}
            </button>
          )}
        </div>
      </header>

      {from && (
        <form
          className="ts2-from"
          onSubmit={(event) => {
            event.preventDefault();
            fromServer();
          }}
        >
          <strong>{tr("Keep a server file in Storage")}</strong>
          {servers.length > 1 && <Dropdown value={from.server} onChange={(server) => setFrom({ ...from, server })} options={servers.map((one) => ({ value: one.id, label: one.name }))} />}
          <input autoFocus value={from.path} placeholder={tr("A file in the server, e.g. plugins/MyPlugin/config.yml")} aria-label={tr("Keep a server file in Storage")} onChange={(event) => setFrom({ ...from, path: event.target.value })} />
          <button type="submit" className="button primary small" disabled={busy || !from.path.trim()} data-tip={busy ? tr("Wait until it finishes.") : !from.path.trim() ? tr("Fill this in first.") : undefined}>
            {tr("Keep in Storage")}
          </button>
          <button type="button" className="button ghost small" onClick={() => setFrom(null)}>
            {tr("Cancel")}
          </button>
        </form>
      )}

      <div className="ts2-bar-row">
        <div className="ui-tabs" role="tablist" aria-label={tr("Storage")}>
          <button type="button" role="tab" aria-selected={!showTrash} className={`ui-tab ${!showTrash ? "on" : ""}`} onClick={() => { setShowTrash(false); setOpenId(null); }}>
            {tr("Files")}
            <b>{live.length}</b>
          </button>
          <button type="button" role="tab" aria-selected={showTrash} className={`ui-tab ${showTrash ? "on" : ""}`} onClick={() => { setShowTrash(true); setOpenId(null); }}>
            {tr("Trash")}
            {trashed.length > 0 && <b>{trashed.length}</b>}
          </button>
        </div>
        <SearchField className="ts2-search" value={query} onChange={setQuery} placeholder={tr("Find a file, note or tag")} />
        <Dropdown
          className="ts2-sort"
          value={sort}
          align="end"
          onChange={(next) => setSort(next as Sort)}
          options={[
            { value: "new", label: tr("Newest first") },
            { value: "name", label: tr("By name") },
            { value: "size", label: tr("Biggest first") },
          ]}
        />
        {showTrash && canTrash && trashed.length > 0 && (
          <button type="button" className="button ghost small danger" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => void emptyTrash()}>
            {tr("Empty trash")}
          </button>
        )}
      </div>

      {!showTrash && tags.length > 0 && (
        <div className="ts2-tags" role="group" aria-label={tr("Tags")}>
          <button type="button" className={`ts2-tag${tag === "" ? " on" : ""}`} aria-pressed={tag === ""} onClick={() => setTag("")}>
            {tr("All")}
          </button>
          {tags.map((one) => (
            <button key={one} type="button" className={`ts2-tag${tag === one ? " on" : ""}`} aria-pressed={tag === one} onClick={() => setTag(tag === one ? "" : one)}>
              <Icon name="tag" />
              {one}
            </button>
          ))}
        </div>
      )}

      <div className={`ts2-main${picked ? " with-side" : ""}`}>
        <div
          className={`ts2-list${dragging ? " dragging" : ""}`}
          onDragOver={(event) => {
            if (!canDrop || showTrash || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            if (!canDrop || showTrash) return;
            event.preventDefault();
            setDragging(false);
            drop([...event.dataTransfer.files]);
          }}
        >
          {shown.length === 0 ? (
            <div className="ts2-empty">
              <span className="ts2-empty-icon" aria-hidden>
                <Icon name={showTrash ? "trash" : query || tag ? "search" : "archive"} />
              </span>
              <strong>
                {showTrash ? tr("The trash is empty.") : query || tag ? tr("Nothing matches your search.") : tr("Nothing here yet.")}
              </strong>
              {!showTrash && !query && !tag && (
                <small className="muted">{canDrop ? tr("Keep models, packs and plugin files for later. Drop files here or use Add files.") : tr("Keep models, packs and plugin files for later.")}</small>
              )}
            </div>
          ) : (
            <ul className="ts2-rows" aria-label={showTrash ? tr("Trash") : tr("Files")}>
              {shown.map((item) => {
                const kind = kindOf(item.name);
                const newest = last(item);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`ts2-row${openId === item.id ? " on" : ""}`}
                      aria-expanded={openId === item.id}
                      onClick={() => {
                        setOpenId(openId === item.id ? null : item.id);
                        setEdit(null);
                        setInto(null);
                      }}
                    >
                      <span className="ts2-icon" aria-hidden>
                        <Icon name={kind.icon} />
                      </span>
                      <span className="ts2-row-text">
                        <strong>{item.name}</strong>
                        <small className="muted">
                          {newest ? `${size(Number(newest.size ?? 0))} · ${who(newest.by)} · ${when(Number(newest.at ?? 0))}` : ""}
                        </small>
                        {(item.note || (item.tags ?? []).length > 0) && (
                          <span className="ts2-row-extra">
                            {(item.tags ?? []).map((one) => (
                              <span key={one} className="chip subtle">
                                {one}
                              </span>
                            ))}
                            {item.note && <span className="ts2-row-note">{item.note}</span>}
                          </span>
                        )}
                      </span>
                      {item.versions.length > 1 && <span className="chip subtle ts2-ver">{tr("v{0}", [newest?.n ?? item.versions.length])}</span>}
                    </button>
                    <span className="ts2-row-actions">
                      {!showTrash && (
                        <button type="button" className="icon-button" aria-label={tr("Download {0}", [item.name])} data-tip={tr("Download")} disabled={busy} onClick={() => void download(item, 0)}>
                          <Icon name="import" />
                        </button>
                      )}
                      {canTrash && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={showTrash ? tr("Restore") : tr("Move to trash")}
                          data-tip={showTrash ? tr("Restore") : tr("Move to trash")}
                          disabled={busy}
                          onClick={() => void trash(item, !showTrash)}
                        >
                          <Icon name={showTrash ? "history" : "trash"} />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {dragging && (
            <div className="ts2-drop" aria-hidden>
              <Icon name="upload" />
              {tr("Drop to add to Storage")}
            </div>
          )}
        </div>

        {picked && (
          <aside className="ts2-side" aria-label={picked.name}>
            <header className="ts2-side-head">
              <span className="ts2-icon big" aria-hidden>
                <Icon name={kindOf(picked.name).icon} />
              </span>
              <div>
                <strong title={picked.name}>{picked.name}</strong>
                <small className="muted">
                  {kindOf(picked.name).label} · {size(itemSize(picked))}
                </small>
              </div>
              <button type="button" className="icon-button" aria-label={tr("Close")} data-tip={tr("Close")} onClick={() => setOpenId(null)}>
                <Icon name="close" />
              </button>
            </header>

            {edit ? (
              <form
                className="ts2-edit"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveEdit(picked);
                }}
              >
                <label className="field">
                  <span>{tr("Name")}</span>
                  <input value={edit.name} maxLength={120} onChange={(event) => setEdit({ ...edit, name: event.target.value })} />
                </label>
                <label className="field">
                  <span>{tr("Note")}</span>
                  <textarea rows={3} value={edit.note} maxLength={500} placeholder={tr("What it is, where it goes")} onChange={(event) => setEdit({ ...edit, note: event.target.value })} />
                </label>
                <label className="field">
                  <span>{tr("Tags")}</span>
                  <input value={edit.tags} placeholder={tr("mob, shop, lobby")} onChange={(event) => setEdit({ ...edit, tags: event.target.value })} />
                  <small className="muted">{tr("Separate with commas. Up to 8.")}</small>
                </label>
                <div className="ts2-edit-actions">
                  <button type="button" className="button ghost small" onClick={() => setEdit(null)}>
                    {tr("Cancel")}
                  </button>
                  <button type="submit" className="button primary small" disabled={busy || !edit.name.trim()} data-tip={busy ? tr("Wait until it finishes.") : !edit.name.trim() ? tr("Fill this in first.") : undefined}>
                    {tr("Save")}
                  </button>
                </div>
              </form>
            ) : (
              <div className="ts2-about">
                {picked.note ? <p>{picked.note}</p> : <p className="muted">{tr("No note.")}</p>}
                {(picked.tags ?? []).length > 0 && (
                  <span className="ts2-row-extra">
                    {(picked.tags ?? []).map((one) => (
                      <span key={one} className="chip subtle">
                        {one}
                      </span>
                    ))}
                  </span>
                )}
                {canPut && !picked.trashed && (
                  <button type="button" className="button ghost small" onClick={() => setEdit({ name: picked.name, note: picked.note ?? "", tags: (picked.tags ?? []).join(", ") })}>
                    <Icon name="pencil" />
                    {tr("Edit name, note and tags")}
                  </button>
                )}
              </div>
            )}

            {!picked.trashed && canPut && servers.length > 0 && (
              <div className="ts2-put">
                {into ? (
                  <form
                    className="ts2-put-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      putInto(picked);
                    }}
                  >
                    {servers.length > 1 && <Dropdown value={into.server} onChange={(server) => setInto({ ...into, server })} options={servers.map((one) => ({ value: one.id, label: one.name }))} />}
                    <label className="field">
                      <span>{tr("Folder in the server")}</span>
                      <input autoFocus value={into.folder} placeholder={tr("Folder in the server, e.g. plugins")} onChange={(event) => setInto({ ...into, folder: event.target.value })} />
                    </label>
                    <div className="ts2-edit-actions">
                      <button type="button" className="button ghost small" onClick={() => setInto(null)}>
                        {tr("Cancel")}
                      </button>
                      <button type="submit" className="button primary small" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined}>
                        {into.version ? tr("Put version {0} there", [into.version]) : tr("Put it there")}
                      </button>
                    </div>
                  </form>
                ) : (
                  <button type="button" className="button secondary small ts2-put-go" disabled={busy} data-tip={(busy) ? tr("Wait until it finishes.") : undefined} onClick={() => setInto({ server: serverId ?? servers[0].id, folder: kindOf(picked.name).folder, version: 0 })}>
                    <Icon name="server" />
                    {tr("Put in a server")}
                  </button>
                )}
              </div>
            )}

            <section className="ts2-versions">
              <h4>
                {tr("Versions")} <span className="muted">{picked.versions.length}</span>
              </h4>
              <ol>
                {[...picked.versions].reverse().map((version, at) => (
                  <li key={version.n}>
                    <span className="ts2-ver-n">v{version.n}</span>
                    <span className="ts2-ver-text">
                      <span>
                        {size(Number(version.size ?? 0))} · {who(version.by)}
                        {at === 0 && <span className="chip subtle">{tr("Newest")}</span>}
                      </span>
                      <small className="muted">{when(Number(version.at ?? 0))}</small>
                    </span>
                    <span className="ts2-ver-actions">
                      <button type="button" className="icon-button" aria-label={tr("Download version {0}", [version.n])} data-tip={tr("Download")} disabled={busy} onClick={() => void download(picked, version.n)}>
                        <Icon name="import" />
                      </button>
                      {at > 0 && canPut && servers.length > 0 && !picked.trashed && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={tr("Put version {0} in a server", [version.n])}
                          data-tip={tr("Put this version in a server")}
                          disabled={busy}
                          onClick={() => setInto({ server: serverId ?? servers[0].id, folder: kindOf(picked.name).folder, version: version.n })}
                        >
                          <Icon name="server" />
                        </button>
                      )}
                      {at > 0 && canTrash && (
                        <button type="button" className="icon-button" aria-label={tr("Delete version {0}", [version.n])} data-tip={tr("Delete this version")} disabled={busy} onClick={() => void dropVersion(picked, version.n)}>
                          <Icon name="trash" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </aside>
        )}
      </div>
    </section>
  );
}
