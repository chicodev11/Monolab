import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import type { AcpAgent } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import "./NewChatDialog.css";

/** `claude-chat`, `claude-terminal`, `codex` or `acp:<agent id>`. */
export type NewChatAgent = string;
type Server = { id: string; name: string; detail: string };

const LAST_AGENT_KEY = "monolab-new-chat-agent";
function lastAgent(): NewChatAgent {
  try {
    return localStorage.getItem(LAST_AGENT_KEY) || "claude-chat";
  } catch {
    return "claude-chat";
  }
}

/** Starting a conversation: which server it works in and which agent runs it, like making a workspace in Orca. */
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
  onCreate: (server: string, agent: NewChatAgent) => void;
  onClose: () => void;
}) {
  const [server, setServer] = useState(wanted);
  const [agent, setAgent] = useState(lastAgent);
  const [acp, setAcp] = useState<AcpAgent[] | null>(null);
  useEffect(() => {
    if (!open) return;
    setServer(wanted || servers[0]?.id || "");
    setAgent(lastAgent());
    void commands.acpAgents(false).then(setAcp, () => setAcp([]));
  }, [open, wanted, servers]);

  const agents = [
    { value: "claude-chat", label: tr("Claude (chat)"), hint: tr("Talks to Claude Code directly") },
    { value: "claude-terminal", label: tr("Claude (terminal)"), hint: tr("Claude Code's own screen runs behind the chat") },
    { value: "codex", label: "Codex" },
    ...(acp ?? [])
      .filter((one) => one.ready || one.download)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((one) => ({ value: `acp:${one.id}`, label: one.name, hint: one.ready ? tr("Other agent (ACP)") : tr("Download") })),
  ];
  const create = () => {
    if (!server) return;
    try {
      localStorage.setItem(LAST_AGENT_KEY, agent);
    } catch {
      /* picked again next time */
    }
    onCreate(server, agent);
  };

  return (
    // Not modal to Radix: the pickers open in a layer of their own outside the dialog, which a modal dialog blocks.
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
            <RadixDialog.Close className="wb-icon ghost" aria-label={tr("Close")}>
              <Icon name="close" />
            </RadixDialog.Close>
          </div>
          <div className="new-chat-field">
            <span>{tr("Server")}</span>
            <Dropdown
              className="new-chat-pick"
              value={server}
              icon="server"
              search={servers.length > 6 ? tr("Find a server") : undefined}
              options={servers.map((one) => ({ value: one.id, label: one.name, hint: one.detail || undefined }))}
              onChange={setServer}
            />
          </div>
          <div className="new-chat-field">
            <span>{tr("Agent")}</span>
            <Dropdown className="new-chat-pick" value={agent} icon="sparkles" options={agents} onChange={setAgent} />
          </div>
          <div className="new-chat-foot">
            <button type="button" className="button primary" disabled={!server} data-tip={(!server) ? tr("Choose a server first.") : undefined} onClick={create}>
              {tr("Create")}
              <kbd>Ctrl ↵</kbd>
            </button>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
