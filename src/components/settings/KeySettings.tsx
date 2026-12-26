import { useEffect, useState } from "react";
import { tr } from "../../lib/i18n";
import { keysFor, keysOf, SHORTCUTS, shortcuts, shownKeys, usableKeys, type ShortcutId } from "../../lib/settings/shortcuts";
import { IconButton } from "../primitives";
import { Icon } from "../ui/Icon";

export function KeySettings({ onError }: { onError: (message: string) => void }) {
  const own = shortcuts.use();
  const [asking, setAsking] = useState<ShortcutId | null>(null);
  useEffect(() => {
    if (!asking) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setAsking(null);
        return;
      }
      const keys = keysOf(event);
      if (!keys) return;
      const taken = SHORTCUTS.find((one) => one.id !== asking && keysFor(one.id) === keys);
      if (!usableKeys(keys)) onError(tr("Use Ctrl, Alt or a function key, so typing still works."));
      else if (taken) onError(tr("{0} already uses these keys.", [tr(taken.label)]));
      else shortcuts.save({ ...shortcuts.read(), [asking]: keys });
      setAsking(null);
    };
    const away = () => setAsking(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", away);
    };
  }, [asking, onError]);
  const reset = (id: ShortcutId) => {
    const next = { ...own };
    delete next[id];
    shortcuts.save(next);
  };
  return (
    <section className="settings-group">
      <h3 className="settings-group-title"><Icon name="keyboard" />{tr("Shortcuts")}</h3>
      <div className="settings-group-rows">
        {SHORTCUTS.map((one) => (
          <div className="setting-row" key={one.id}>
            <div>
              <strong>{tr(one.label)}</strong>
            </div>
            <div className="key-pick">
              {own[one.id] && own[one.id] !== one.usual && <IconButton icon="undo" label={tr("Use the usual keys")} onClick={() => reset(one.id)} />}
              <button type="button" className="button secondary small" aria-label={tr("Change the keys for {0}", [tr(one.label)])} onClick={() => setAsking(one.id)}>
                {asking === one.id ? tr("Press the keys") : shownKeys(own[one.id] ?? one.usual)}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
