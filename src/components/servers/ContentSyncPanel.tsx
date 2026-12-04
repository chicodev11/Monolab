import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type { SyncLink } from "../../lib/bindings";
import { relativeTime } from "../../lib/format";
import { tr, trBack } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { Switch, LongText } from "../primitives";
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
    commands.contentSyncLinks(serverId).then(setLinks, (cause) => onError(trBack(String(cause))));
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
      onError(trBack(String(cause)));
      return false;
    }
  }

  async function now(link: SyncLink) {
    setBusy(link.id);
    try {
      onNotice(trBack(await commands.contentSyncNow(serverId, link.id)));
    } catch (cause) {
      onError(trBack(String(cause)));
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
    <>
      <p className="muted config-note"><LongText>{tr("Keep a folder on this PC copied into this server, like a plugin's build folder or a datapack. Only changed files are sent.")}</LongText></p>
      <section className="settings-group">
        <div className="settings-group-rows">
          {(links ?? []).map((link) => (
            <div key={link.id} className="setting-row sync-link">
              <div className="sync-link-info">
                <strong className="sync-link-path">
                  <code data-tip={link.source}>{link.source}</code>
                  <span className="muted">→</span>
                  <code>{link.target}</code>
                </strong>
                <small>{link.lastAt > 0 ? `${relativeTime(link.lastAt)} · ${trBack(link.lastNote)}` : tr("Not copied yet.")}</small>
                <div className="sync-link-options">
                  <label>
                    <Switch checked={link.auto} onChange={(event) => change(link, { auto: event.target.checked })} />
                    <span>{tr("Copy by itself when files change")}</span>
                  </label>
                  <label>
                    <Switch checked={link.mirrorDeletes} onChange={(event) => change(link, { mirrorDeletes: event.target.checked })} />
                    <span>{tr("Remove files deleted here")}</span>
                  </label>
                  {link.afterCommand && <code className="muted">/{link.afterCommand}</code>}
                </div>
              </div>
              <div className="setting-buttons">
                <button type="button" className="button secondary small" disabled={busy === link.id} data-tip={(busy === link.id) ? tr("Wait until it finishes.") : undefined} onClick={() => void now(link)}>
                  {busy === link.id ? tr("Copying…") : tr("Sync now")}
                </button>
                <button type="button" className="icon-button" aria-label={tr("Remove")} data-tip={tr("Remove")} onClick={() => void save((links ?? []).filter((one) => one.id !== link.id))}>
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))}
          {draft ? (
            <div className="setting-row sync-draft">
              <div className="sync-draft-fields">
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
              </div>
              <div className="setting-buttons">
                <button type="button" className="button ghost small" onClick={() => setDraft(null)}>
                  {tr("Cancel")}
                </button>
                <button
                  type="button"
                  className="button primary small"
                  disabled={!draft.source.trim() || !draft.target.trim()} data-tip={(!draft.source.trim() || !draft.target.trim()) ? tr("Fill this in first.") : undefined}
                  onClick={() => void save([...(links ?? []), draft]).then((ok) => ok && setDraft(null))}
                >
                  {tr("Add")}
                </button>
              </div>
            </div>
          ) : (
            <div className="setting-row">
              <div>
                <strong>{links && !links.length ? tr("No folders are synced yet.") : tr("Add a folder")}</strong>
                <small>{tr("Pick a folder on this PC and the folder in the server it goes into, like plugins or mods.")}</small>
              </div>
              <div className="setting-buttons">
                <button type="button" className="button secondary small" onClick={() => setDraft(blank())}>
                  {tr("Add a folder")}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
