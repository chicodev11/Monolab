import { useEffect, useMemo, useState } from "react";
import type { BrowseEntry } from "../../lib/bindings";
import { useChatEntry } from "../../lib/claudeChatStore";
import { tr } from "../../lib/i18n";
import { NO_SERVER } from "../../lib/teamServers";
import { commands } from "../../lib/ipc";
import { Icon } from "../ui/Icon";
import { countChange } from "../../lib/turnChanges";
import { ChangePreview, type AgentChange } from "./ChangePreview";
import { changeOfItem, ChangeStat } from "./TurnChanges";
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
  const changes = useMemo(() => {
    const out: (AgentChange & { key: string; failed?: boolean; added: number; removed: number; exact: boolean })[] = [];
    for (const one of model.items) {
      if (one.kind !== "tool") continue;
      const change = changeOfItem(one);
      if (change) out.push({ ...change, ...countChange(change), key: one.key, failed: one.failed });
    }
    return out;
  }, [model.items]);
  const [open, setOpen] = useState<string | null>(null);
  if (!changes.length)
    return (
      <p className="agent-panel-empty muted">
        {tr("No file changes in this chat yet.")}
      </p>
    );
  return (
    <div className="agent-panel-body">
      {changes.map((one) => (
        <div
          key={one.key}
          className={`agent-change ${one.failed ? "failed" : ""}`}
          data-agent-path={one.path}
          data-agent-server={server}
        >
          <button
            type="button"
            className="agent-change-row"
            onClick={() => setOpen(open === one.key ? null : one.key)}
          >
            <span
              className={`agent-change-fold ${open === one.key ? "open" : ""}`}
            >
              <Icon name="chevron" />
            </span>
            <span className="agent-change-name">
              {one.path.split(/[\\/]/).pop() || one.path}
            </span>
            <ChangeStat added={one.added} removed={one.removed} exact={one.exact} />
          </button>
          {open === one.key && <ChangePreview change={one} />}
        </div>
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
