import { useState } from "react";
import type { ChatItem } from "../../lib/claudeChat";
import { tr } from "../../lib/i18n";
import type { FileChange } from "../../lib/turnChanges";
import { Icon } from "../ui/Icon";
import { changeOf, ChangePreview, type AgentChange } from "./ChangePreview";
import "./AgentSidePanel.css";
import "./ChatExtras.css";

export function changeOfItem(item: ChatItem): AgentChange | null {
  if (item.kind !== "tool") return null;
  const change = changeOf(item.name, item.input);
  return change && change.before === null && item.original !== undefined ? { ...change, before: item.original } : change;
}

export function ChangeStat({ added, removed, exact }: { added: number; removed: number; exact: boolean }) {
  if (!exact) return <span className="agent-change-stat muted">{tr("Edit")}</span>;
  return (
    <span className="agent-change-stat chat-edit-stat" aria-label={tr("{0} lines added, {1} lines removed", [added, removed])}>
      {added > 0 && <span className="plus">+{added}</span>}
      {removed > 0 && <span className="minus">−{removed}</span>}
    </span>
  );
}

const FIRST = 3;

export function TurnChanges({ files, server }: { files: FileChange[]; server: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const long = files.length > FIRST + 1;
  const shown = long && !all ? files.slice(0, FIRST) : files;
  return (
    <div className="chat-edits" role="group" aria-label={tr("Changed files")}>
      <span className="chat-edits-title">{tr("Changed files")}</span>
      {shown.map((file) => (
        <div key={file.path} className="agent-change" data-agent-path={file.path} data-agent-server={server}>
          <button type="button" className="agent-change-row" aria-expanded={open === file.path} data-tip={file.path} onClick={() => setOpen(open === file.path ? null : file.path)}>
            <span className={`agent-change-fold ${open === file.path ? "open" : ""}`}>
              <Icon name="chevron" />
            </span>
            <span className="agent-change-name">{file.path.split("/").pop() || file.path}</span>
            <ChangeStat added={file.added} removed={file.removed} exact={file.exact} />
          </button>
          {open === file.path && file.changes.map((change, at) => <ChangePreview key={at} change={change} />)}
        </div>
      ))}
      {long && (
        <button type="button" className="agent-change-row chat-edits-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? tr("Show fewer") : tr("More")}
        </button>
      )}
    </div>
  );
}
