import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import type { AcpAgent } from "../../lib/bindings";
import { savedCodeMode } from "../../lib/agent/claudeChatStore";
import { tr } from "../../lib/i18n";
import { NO_SERVER } from "../../lib/team/teamServers";
import { commands } from "../../lib/ipc";
import { Switch } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { AgentMark } from "./AgentMark";
import "./NewChatDialog.css";

export type NewChatAgent = string;
type Server = { id: string; name: string; detail: string };

const LAST_AGENT_KEY = "monolab-new-chat-agent";
function lastAgent(): NewChatAgent {
  try {
    const value = localStorage.getItem(LAST_AGENT_KEY);
    return value === "codex" || value?.startsWith("acp:") ? value : "claude";
  } catch {
    return "claude";
  }
}

export function NewChatDialog({
  open,
  servers,
  server: wanted,
  onCreate,
  onClose,
}: {
  open: boolean;
  servers: Server[];
  server: string;
  onCreate: (server: string, agent: NewChatAgent, codeMode: boolean) => void;
  onClose: () => void;
}) {
  const [server, setServer] = useState(wanted);
  const [agent, setAgent] = useState(lastAgent);
  const [codeMode, setCodeMode] = useState(savedCodeMode);
  const [acp, setAcp] = useState<AcpAgent[] | null>(null);
  const [shown, setShown] = useState(false);
  if (open !== shown) {
    setShown(open);
    if (open) {
      setServer(wanted || servers[0]?.id || "");
      setAgent(lastAgent());
      setCodeMode(savedCodeMode());
    }
  }
  useEffect(() => {
    if (!open) return;
    void commands.acpAgents(false).then(setAcp, () => setAcp([]));
  }, [open]);

  const agents = [
    { value: "claude", label: "Claude", mark: <AgentMark agent="claude" /> },
    { value: "codex", label: "Codex", mark: <AgentMark agent="codex" /> },
    ...(acp ?? [])
      .filter((one) => one.ready || one.download)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((one) => ({ value: `acp:${one.id}`, label: one.name, hint: one.ready ? "ACP" : tr("Download"), mark: <AgentMark agent={`acp:${one.id}`} /> })),
  ];
  const create = () => {
    if (!server) return;
    try {
      localStorage.setItem(LAST_AGENT_KEY, agent);
    } catch {
    }
    onCreate(server, agent, codeMode);
  };

  return (
    <RadixDialog.Root open={open} modal={false} onOpenChange={(next) => !next && onClose()}>
      <RadixDialog.Portal>
        <div className="ask-backdrop modal-backdrop" onPointerDown={onClose} />
        <RadixDialog.Content
          className="ask-dialog dialog new-chat-dialog"
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              create();
            }
          }}
        >
          <div className="new-chat-head">
            <RadixDialog.Title asChild>
              <h2>{tr("New chat")}</h2>
            </RadixDialog.Title>
            <RadixDialog.Close className="close in-flow" aria-label={tr("Close")}>
              <Icon name="close" />
            </RadixDialog.Close>
          </div>
          <div className="new-chat-picks">
          <div className="new-chat-field">
            <span>{tr("Server")}</span>
            <Dropdown
              className="new-chat-pick"
              value={server}
              icon={server === NO_SERVER ? "agent" : "server"}
              search={servers.length > 6 ? tr("Find a server") : undefined}
              options={servers.map((one) => ({ value: one.id, label: one.name, hint: one.detail || undefined }))}
              onChange={setServer}
            />
          </div>
          <div className="new-chat-field">
            <span>{tr("Agent")}</span>
            <Dropdown className="new-chat-pick" value={agent} icon="agent" search={agents.length > 6 ? tr("Find an agent") : undefined} options={agents} onChange={setAgent} />
          </div>
          </div>
          {agent === "claude" && (
            <label className="new-chat-mode">
              <span>
                <strong>{tr("Code mode")}</strong>
                <small>{tr("Claude writes short scripts that call several tools at once. Experimental; you can only choose this when the chat starts.")}</small>
              </span>
              <Switch aria-label={tr("Code mode")} checked={codeMode} onChange={(event) => setCodeMode(event.target.checked)} />
            </label>
          )}
          {server === NO_SERVER && <p className="new-chat-note">{tr("This chat isn't tied to one server. The agent can look at any of your servers when you ask.")}</p>}
          {agent === "codex" && <p className="new-chat-note">{tr("Codex keeps one conversation per server. A new one deletes the last.")}</p>}
          <div className="new-chat-foot">
            <button type="button" className="button primary" disabled={!server} data-tip={(!server) ? tr("Choose a server first.") : undefined} onClick={create}>
              {tr("Create")}
            </button>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
