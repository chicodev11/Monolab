import { useEffect, useState } from "react";
import { language, setWord, sourceOf, tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import "./LangEditor.css";

type Found = { where: string; key: string };
type Entry = Found & { keyed: boolean; en: string; ko: string; doneEn: string; doneKo: string };

const ATTRS: [string, () => string][] = [
  ["data-tip", () => tr("Tooltip")],
  ["aria-label", () => tr("Screen reader label")],
  ["placeholder", () => tr("Placeholder")],
  ["title", () => tr("Title")],
];

function pick(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((one) => !one.closest(".lang-edit, .lang-edit-catch, .lang-edit-box")) ?? null;
}

function textsAt(target: Element): Found[] {
  const out: Found[] = [];
  const seen = new Set<string>();
  const add = (text: string | null | undefined, where: string) => {
    const clean = (text ?? "").trim();
    if (!clean) return;
    const keys = [sourceOf(clean), ...(clean.includes(" · ") ? clean.split(" · ").map((part) => sourceOf(part.trim())) : [])];
    for (const key of keys) {
      if (key && !seen.has(key)) {
        seen.add(key);
        out.push({ where, key });
      }
    }
  };
  let node: Element | null = target;
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    if (node.closest(".lang-edit")) break;
    for (const child of node.childNodes) if (child.nodeType === Node.TEXT_NODE) add(child.textContent, tr("Text"));
    if ((node.textContent ?? "").length < 300) add(node.textContent, tr("Text"));
    for (const [name, label] of ATTRS) add(node.getAttribute(name), label());
  }
  return out;
}

export default function LangEditor({ onChanged }: { onChanged: () => void }) {
  const [on, setOn] = useState(false);
  const [box, setBox] = useState<DOMRect | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const [status, setStatus] = useState("");

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.code === "KeyE") {
        event.preventDefault();
        setOn((was) => !was);
        setEntries(null);
        setBox(null);
      } else if (event.key === "Escape" && on) {
        if (entries) setEntries(null);
        else setOn(false);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [on, entries]);

  useEffect(() => {
    if (!on) return;
    const inside = (event: Event) => !!(event.target as Element | null)?.closest?.(".lang-edit");
    const move = (event: MouseEvent) => {
      if (entries || inside(event)) return;
      const target = pick(event.clientX, event.clientY);
      setBox(target && textsAt(target).length ? target.getBoundingClientRect() : null);
    };
    const click = (event: MouseEvent) => {
      if (inside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const target = pick(event.clientX, event.clientY);
      const found = target ? textsAt(target) : [];
      if (!found.length) {
        setEntries(null);
        return;
      }
      setAt({ x: Math.min(event.clientX, window.innerWidth - 440), y: Math.min(event.clientY + 12, window.innerHeight - 360) });
      setStatus("");
      void Promise.all(
        found.map(async (one) => {
          const answer = (await (await fetch(`/__lang/get?key=${encodeURIComponent(one.key)}`)).json()) as { keyed: boolean; en: string; ko: string | null };
          return { ...one, keyed: answer.keyed, en: answer.en, ko: answer.ko ?? "", doneEn: answer.en, doneKo: answer.ko ?? "" };
        }),
      ).then(setEntries, () => setStatus(tr("Couldn't reach the dev server.")));
    };
    const stop = (event: Event) => {
      if (!inside(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("mousedown", stop, true);
    window.addEventListener("mouseup", stop, true);
    window.addEventListener("pointerdown", stop, true);
    return () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("mousedown", stop, true);
      window.removeEventListener("mouseup", stop, true);
      window.removeEventListener("pointerdown", stop, true);
    };
  }, [on, entries]);

  async function save(entry: Entry, index: number) {
    setStatus(tr("Saving…"));
    try {
      const response = await fetch("/__lang/set", { method: "POST", body: JSON.stringify({ key: entry.key, en: entry.en, ko: entry.ko }) });
      const answer = (await response.json()) as { key?: string; files?: number; message?: string };
      if (!response.ok || !answer.key) {
        setStatus(answer.message === "not found in code" ? tr("This text isn't written as is in the code, so only Korean can change.") : tr("Couldn't save: {0}", [answer.message ?? response.status]));
        return;
      }
      setWord(answer.key, language() === "ko" ? entry.ko : entry.en);
      setEntries((was) => was && was.map((one, at) => (at === index ? { ...one, key: answer.key ?? one.key, doneEn: one.en, doneKo: one.ko } : one)));
      setStatus(answer.files ? tr("Saved. Changed the English in {0} files.", [answer.files]) : tr("Saved."));
      onChanged();
    } catch (error) {
      setStatus(tr("Couldn't save: {0}", [String(error)]));
    }
  }

  if (!on) return null;
  return (
    <>
      <div className="lang-edit-catch" />
      {box && !entries && <div className="lang-edit-box" style={{ left: box.left - 2, top: box.top - 2, width: box.width + 4, height: box.height + 4 }} />}
      <div className="lang-edit lang-edit-badge">
        <Icon name="pencil" />
        {tr("Text editing · click a text or tooltip · Ctrl+Shift+E to leave")}
      </div>
      {entries && (
        <div className="lang-edit lang-edit-panel" style={{ left: Math.max(8, at.x), top: Math.max(8, at.y) }}>
          <div className="lang-edit-head">
            <strong>{tr("Edit text")}</strong>
            <button type="button" className="close" aria-label={tr("Close")} onClick={() => setEntries(null)}>
              <Icon name="close" />
            </button>
          </div>
          {entries.map((entry, index) => {
            const dirty = entry.en !== entry.doneEn || entry.ko !== entry.doneKo;
            const update = (patch: Partial<Entry>) => setEntries((was) => was && was.map((one, at) => (at === index ? { ...one, ...patch } : one)));
            return (
              <div className="lang-edit-entry" key={entry.key + index}>
                <small>
                  {entry.where}
                  {entry.keyed && <code>{entry.key}</code>}
                </small>
                <label>
                  <span>English</span>
                  <textarea rows={2} value={entry.en} onChange={(event) => update({ en: event.target.value })} />
                </label>
                <label>
                  <span>한국어</span>
                  <textarea rows={2} value={entry.ko} onChange={(event) => update({ ko: event.target.value })} />
                </label>
                <div className="lang-edit-foot">
                  <button type="button" className="button secondary small" disabled={!dirty || !entry.en.trim()} onClick={() => void save(entry, index)}>
                    {tr("Save")}
                  </button>
                </div>
              </div>
            );
          })}
          {status && <p className="lang-edit-status">{status}</p>}
        </div>
      )}
    </>
  );
}
