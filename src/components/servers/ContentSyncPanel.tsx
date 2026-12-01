import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type { SyncLink } from "../../lib/bindings";
import { relativeTime } from "../../lib/format";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { Switch } from "../primitives";
import { Icon } from "../ui/Icon";

const blank = (): SyncLink => ({ id: "", source: "", target: "plugins", auto: true, mirrorDeletes: false, afterCommand: "", lastAt: 0, lastNote: "" });

/**
 * Folders on this PC kept copied into this server: a plugin's build output, a datapack, a pack's mods and config.
 * Only changed files go over; with "remove" on, only files the sync put there are taken away again.
 */
export function ContentSyncPanel({ serverId, onError, onNotice }: { serverId: string; onError: (message: string) => void; onNotice: (message: string) => void }) {
  const [links, setLinks] = useState<SyncLink[] | null>(null);
  const [draft, setDraft] = useState<SyncLink | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    commands.contentSyncLinks(serverId).then(setLinks, (cause) => onError(String(cause)));
  }, [serverId, onError]);
  useEffect(() => {
    load();
    let stop: (() => void) | undefined;
    let gone = false;
    void listen<{ serverId: string }>("content-sync", (event) => {
      if (event.payload.serverId === serverId) load();
    }).then((off) => (gone ? off() : (stop = off)));
    return () => {
      gone = true;
      stop?.();
    };
  }, [serverId, load]);

  async function save(next: SyncLink[]) {
    try {
      setLinks(await commands.contentSyncSave(serverId, next));
      return true;
    } catch (cause) {
      onError(String(cause));
      return false;
    }
  }

  async function now(link: SyncLink) {
    setBusy(link.id);
    try {
      onNotice(await commands.contentSyncNow(serverId, link.id));
    } catch (cause) {
      onError(String(cause));
    } finally {
      setBusy(null);
      load();
    }
  }

  async function pickFolder() {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string" && draft) setDraft({ ...draft, source: picked });
  }

  const change = (link: SyncLink, patch: Partial<SyncLink>) => void save((links ?? []).map((one) => (one.id === link.id ? { ...one, ...patch } : one)));

  return (
    <section className="settings-group">
      <h3 className="settings-group-title">
        <Icon name="refresh" />
        {tr("Content sync")}
      </h3>
      <p className="muted config-note">{tr("Keep a folder on this PC copied into this server, like a plugin's build folder or a datapack. Only changed files are sent.")}</p>
      <div className="settings-group-rows">
        {(links ?? []).map((link) => (
          <div key={link.id} className="sync-link">
            <div className="sync-link-head">
              <div className="sync-link-path">
                <code data-tip={link.source}>{link.source}</code>
                <Icon name="chevron" />
                <code>{link.target}</code>
              </div>
              <button type="button" className="button secondary small" disabled={busy === link.id} onClick={() => void now(link)}>
                {busy === link.id ? tr("Copying…") : tr("Sync now")}
              </button>
              <button type="button" className="icon-button" aria-label={tr("Remove")} data-tip={tr("Remove")} onClick={() => void save((links ?? []).filter((one) => one.id !== link.id))}>
                <Icon name="trash" />
              </button>
            </div>
            <label className="setting-row">
              <span>{tr("Copy by itself when files change")}</span>
              <Switch checked={link.auto} onChange={(event) => change(link, { auto: event.target.checked })} />
            </label>
            <label className="setting-row">
              <span>{tr("Remove files deleted here")}</span>
              <Switch checked={link.mirrorDeletes} onChange={(event) => change(link, { mirrorDeletes: event.target.checked })} />
            </label>
            {link.lastAt > 0 && (
              <small className="muted">
                {relativeTime(link.lastAt)} · {link.lastNote}
              </small>
            )}
          </div>
        ))}
        {links && !links.length && !draft && <p className="muted">{tr("No folders are synced yet.")}</p>}
        {draft ? (
          <div className="sync-link">
            <label className="field">
              <span>{tr("Folder on this PC")}</span>
              <div className="sync-link-pick">
                <input value={draft.source} onChange={(event) => setDraft({ ...draft, source: event.target.value })} spellCheck={false} />
                <button type="button" className="button secondary small" onClick={() => void pickFolder()}>
                  {tr("Browse")}
                </button>
              </div>
            </label>
            <label className="field">
              <span>{tr("Folder in the server")}</span>
              <input value={draft.target} placeholder="plugins" onChange={(event) => setDraft({ ...draft, target: event.target.value })} spellCheck={false} />
            </label>
            <label className="field">
              <span>{tr("Console command after a copy")}</span>
              <input value={draft.afterCommand} placeholder={tr("None")} onChange={(event) => setDraft({ ...draft, afterCommand: event.target.value })} spellCheck={false} />
            </label>
            <div className="sync-link-actions">
              <button type="button" className="button ghost small" onClick={() => setDraft(null)}>
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className="button primary small"
                disabled={!draft.source.trim() || !draft.target.trim()}
                onClick={() => void save([...(links ?? []), draft]).then((ok) => ok && setDraft(null))}
              >
                {tr("Add")}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="button secondary small sync-add" onClick={() => setDraft(blank())}>
            <Icon name="plus" />
            {tr("Add a folder")}
          </button>
        )}
      </div>
    </section>
  );
}
