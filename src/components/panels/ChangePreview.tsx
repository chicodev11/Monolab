import { useMemo } from "react";
import { foldDiff, lineDiff } from "../../lib/lineDiff";
import { tr } from "../../lib/i18n";

/** A file change an agent asks to make: what is there now (null: not known) and what it would be. */
export type AgentChange = { path: string; before: string | null; after: string };

const str = (value: unknown) => (typeof value === "string" ? value : null);

/**
 * The change behind an agent's permission request, when it is one: Claude Code's Edit, MultiEdit and Write,
 * Monolab's own edit_file and write_file (any MCP prefix), and an ACP tool call's `diff` content.
 */
export function changeOf(tool: string, input: Record<string, unknown>, content?: unknown): AgentChange | null {
  if (Array.isArray(content)) {
    for (const one of content as Record<string, unknown>[]) {
      if (one?.type === "diff" && str(one.path) !== null && str(one.newText) !== null) {
        return { path: str(one.path)!, before: str(one.oldText), after: str(one.newText)! };
      }
    }
  }
  const name = tool.split("__").pop() ?? tool;
  const path = str(input.file_path) ?? str(input.path) ?? "";
  switch (name) {
    case "Edit":
      return str(input.old_string) !== null && str(input.new_string) !== null ? { path, before: str(input.old_string), after: str(input.new_string)! } : null;
    case "MultiEdit": {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
      if (!edits.length) return null;
      return {
        path,
        before: edits.map((one) => str(one.old_string) ?? "").join("\n⋯\n"),
        after: edits.map((one) => str(one.new_string) ?? "").join("\n⋯\n"),
      };
    }
    case "edit_file":
      return str(input.oldText) !== null && str(input.newText) !== null ? { path, before: str(input.oldText), after: str(input.newText)! } : null;
    case "Write":
    case "write_file":
      return str(input.content) !== null ? { path, before: null, after: str(input.content)! } : null;
    default:
      return null;
  }
}

/** The exact lines a change takes out and puts in, for the approval card. */
export function ChangePreview({ change }: { change: AgentChange }) {
  const rows = useMemo(() => {
    const diff = lineDiff(change.before ?? "", change.after, 400_000);
    return diff ? foldDiff(diff, 2) : null;
  }, [change]);
  return (
    <div className="bk-diff chat-change">
      <div className="bk-diff-legend">
        <code className="chat-change-path">{change.path}</code>
        {change.before === null && <span className="muted">{tr("Whole new content")}</span>}
      </div>
      {rows ? (
        <pre>
          {rows.slice(0, 400).map((row, at) =>
            row.kind === "gap" ? (
              <span key={at} className="bk-line gap">
                {tr("{0, plural, one {# unchanged line} other {# unchanged lines}}", [row.count])}
              </span>
            ) : (
              <span key={at} className={`bk-line ${row.kind}`}>
                {row.kind === "add" ? "+ " : row.kind === "remove" ? "− " : "  "}
                {row.text}
              </span>
            ),
          )}
        </pre>
      ) : (
        <p className="muted">{tr("Too many changed lines to compare.")}</p>
      )}
    </div>
  );
}
