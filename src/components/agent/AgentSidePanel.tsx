import { useEffect, useMemo, useState } from "react";
import type { BrowseEntry } from "../../lib/bindings";
import { useChatEntry } from "../../lib/agent/claudeChatStore";
import { tr } from "../../lib/i18n";
import { NO_SERVER } from "../../lib/team/teamServers";
import { commands } from "../../lib/ipc";
import { Icon } from "../ui/Icon";
import { turnChanges } from "../../lib/agent/turnChanges";
import { changeOfItem, FileChangeRow } from "./TurnChanges";
import "./AgentSidePanel.css";

type Tab = "changes" | "files" | "work";

export function AgentSidePanel({ server }: { server: string }) {
  const [tab, setTab] = useState<Tab>("changes");
  return (
    <aside className="agent-panel">
      <div className="agent-panel-head">
        <div className="segmented small">
          <button
            type="button"
            className={tab === "changes" ? "on" : ""}
            onClick={() => setTab("changes")}
          >
            {tr("Changes")}
          </button>
          {server !== NO_SERVER && (
          <button
            type="button"
            className={tab === "files" ? "on" : ""}
            onClick={() => setTab("files")}
          >
            {tr("Server folder")}
          </button>
          )}
          <button
            type="button"
            className={tab === "work" ? "on" : ""}
            onClick={() => setTab("work")}
          >
            {tr("Work folder")}
          </button>
        </div>
      </div>
      {tab === "changes" ? (
        <Changes server={server} />
      ) : (
        <Files key={tab} server={server} work={tab === "work"} />
      )}
    </aside>
  );
}

function Changes({ server }: { server: string }) {
  const { model } = useChatEntry(server);
  const files = useMemo(() => {
    const rows = model.items.map((item) => ({ starts: false, owner: item, change: () => (item.kind === "tool" && item.result !== undefined && !item.failed ? changeOfItem(item) : null) }));
    return turnChanges(rows, false).get(rows.length - 1) ?? [];
  }, [model.items]);
  const [open, setOpen] = useState<string | null>(null);
  if (!files.length)
    return (
      <p className="agent-panel-empty muted">
        {tr("No file changes in this chat yet.")}
      </p>
    );
  return (
    <div className="agent-panel-body">
      {files.map((file) => (
        <FileChangeRow key={file.path} file={file} server={server} open={open === file.path} onToggle={() => setOpen(open === file.path ? null : file.path)} />
      ))}
    </div>
  );
}

function Files({ server, work }: { server: string; work: boolean }) {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<BrowseEntry[] | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<{ path: string; text: string } | null>(null);
  useEffect(() => {
    let live = true;
    setEntries(null);
    setError("");
    const list = work
      ? commands.claudeWorkspaceList(server, path)
      : commands.browseServerFiles(server, path, 0, 500).then((page) => page.entries);
    list.then(
      (found) =>
        live &&
        setEntries(
          [...found].sort(
            (a, b) =>
              Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
          ),
        ),
      (failure) => live && setError(String(failure)),
    );
    return () => {
      live = false;
    };
  }, [server, path, work]);
  const openFile = (entry: BrowseEntry) => {
    const read = work
      ? commands.claudeWorkspaceRead(server, entry.path)
      : entry.editable
      ? commands.readEditableFile(server, entry.path)
      : commands.viewServerFile(server, entry.path).then((one) => one.text);
    read.then(
      (text) => setView({ path: entry.path, text }),
      (failure) => setView({ path: entry.path, text: String(failure) }),
    );
  };
  if (view) {
    return (
      <div className="agent-panel-body file" data-agent-path={view.path} data-agent-server={server} data-agent-work={work || undefined}>
        <button
          type="button"
          className="agent-files-up"
          onClick={() => setView(null)}
        >
          <Icon name="arrow-left" />
          <code>{view.path}</code>
        </button>
        <pre className="agent-file-text">{view.text}</pre>
      </div>
    );
  }
  const up = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return (
    <div className="agent-panel-body" data-agent-path={path} data-agent-server={server} data-agent-work={work || undefined}>
      {path && (
        <button
          type="button"
          className="agent-files-up"
          onClick={() => setPath(up)}
        >
          <Icon name="arrow-left" />
          <code>{path}</code>
        </button>
      )}
      {error && <p className="agent-panel-empty muted">{error}</p>}
      {entries === null && !error && (
        <p className="agent-panel-empty muted">{tr("Loading…")}</p>
      )}
      {entries?.length === 0 && (
        <p className="agent-panel-empty muted">{tr("This folder is empty.")}</p>
      )}
      {entries?.map((one) => (
        <button
          key={one.path}
          type="button"
          className="agent-file-row"
          data-agent-path={one.path}
          data-agent-server={server}
          data-agent-work={work || undefined}
          onClick={() => (one.isDir ? setPath(one.path) : openFile(one))}
        >
          <Icon name={one.isDir ? "folder" : "file"} />
          <span>{one.name}</span>
        </button>
      ))}
    </div>
  );
}
