import { useState, type ReactNode } from "react";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

export type WorkState = "run" | "ok" | "bad" | "cut";

export function WorkMark({ state }: { state: WorkState }) {
  return <span className="chat-tool-mark">{state === "run" ? <span className="chat-spin" /> : <Icon name={state === "bad" ? "alert" : state === "cut" ? "stop" : "check"} />}</span>;
}

export function workLabel(parts: { said: string; name: string }[]) {
  const said = [...new Set(parts.map((one) => one.said).filter(Boolean))];
  return (said.length ? said : [...new Set(parts.map((one) => one.name))]).join(" · ");
}

export function ToolGroup({ label, state, children }: { label: string; state: WorkState; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`chat-group ${state}`}>
      <button type="button" className="chat-group-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <WorkMark state={state} />
        <span className="chat-group-what">{label}</span>
        <Icon name="chevron" />
      </button>
      {open && <div className="chat-group-body">{children()}</div>}
    </div>
  );
}

const SHORT_LINES = 14;
const SHORT_LETTERS = 1200;

export function LongText({ text, className, code = false }: { text: string; className?: string; code?: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > SHORT_LINES + 4 || text.length > SHORT_LETTERS * 1.5;
  const shown = long && !open ? lines.slice(0, SHORT_LINES).join("\n").slice(0, SHORT_LETTERS) + "\n…" : text;
  return (
    <div className="chat-long">
      <pre className={className}>{code ? <code>{shown}</code> : shown}</pre>
      {long && (
        <button type="button" className="chat-long-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? tr("Show less") : tr("More")}
        </button>
      )}
    </div>
  );
}

export function JumpDown({ shown, onClick }: { shown: boolean; onClick: () => void }) {
  if (!shown) return null;
  return (
    <div className="chat-down">
      <button type="button" className="icon-button" aria-label={tr("Newest message")} data-tip={tr("Newest message")} onClick={onClick}>
        <Icon name="arrow-down" />
      </button>
    </div>
  );
}

export const FAR_FROM_END = 240;
