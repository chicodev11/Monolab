import { useEffect, useMemo, useState } from "react";
import type { BrowseEntry } from "../../lib/bindings";
import { useChatEntry } from "../../lib/claudeChatStore";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { Icon } from "../ui/Icon";
import { changeOf, ChangePreview, type AgentChange } from "./ChangePreview";
import "./AgentSidePanel.css";

type Tab = "changes" | "files";

/** Beside a conversation, like Orca's right panel: the edits the agent made in it, and the server's files. */
export function AgentSidePanel({
  server,
  onClose,
}: {
  server: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("changes");
  return (
    <aside className="agent-panel">
      <div className="agent-panel-head">
        <div className="segmented small">
          <button
            type="button"
            className={tab === "changes" ? "active" : ""}
            onClick={() => setTab("changes")}
          >
            {tr("Changes")}
          </button>
          <button
            type="button"
            className={tab === "files" ? "active" : ""}
            onClick={() => setTab("files")}
          >
            {tr("Files")}
          </button>
        </div>
        <button
          type="button"
          className="wb-icon ghost"
          aria-label={tr("Close")}
          data-tip={tr("Close")}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      {tab === "changes" ? (
        <Changes server={server} />
      ) : (
        <Files server={server} />
      )}
    </aside>
  );
}

function Changes({ server }: { server: string }) {
  const { model } = useChatEntry(server);
  const changes = useMemo(() => {
    const out: (AgentChange & { key: string; failed?: boolean })[] = [];
    for (const one of model.items) {
      if (one.kind !== "tool") continue;
      const change = changeOf(one.name, one.input);
      if (change) out.push({ ...change, key: one.key, failed: one.failed });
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
            <span className="agent-change-stat muted">
              {one.before === null ? tr("New") : tr("Edit")}
            </span>
          </button>
          {open === one.key && <ChangePreview change={one} />}
        </div>
      ))}
    </div>
  );
}

function Files({ server }: { server: string }) {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<BrowseEntry[] | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<{ path: string; text: string } | null>(null);
  useEffect(() => {
    let live = true;
    setEntries(null);
    setError("");
    commands.browseServerFiles(server, path, 0, 500).then(
      (page) =>
        live &&
        setEntries(
          [...page.entries].sort(
            (a, b) =>
              Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
          ),
        ),
      (failure) => live && setError(String(failure)),
    );
    return () => {
      live = false;
    };
  }, [server, path]);
  const openFile = (entry: BrowseEntry) => {
    const read = entry.editable
      ? commands.readEditableFile(server, entry.path)
      : commands.viewServerFile(server, entry.path).then((one) => one.text);
    read.then(
      (text) => setView({ path: entry.path, text }),
      (failure) => setView({ path: entry.path, text: String(failure) }),
    );
  };
  if (view) {
    return (
      <div className="agent-panel-body file">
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
    <div className="agent-panel-body">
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
      {entries?.map((one) => (
        <button
          key={one.path}
          type="button"
          className="agent-file-row"
          onClick={() => (one.isDir ? setPath(one.path) : openFile(one))}
        >
          <Icon name={one.isDir ? "folder" : "file"} />
          <span>{one.name}</span>
        </button>
      ))}
    </div>
  );
}
