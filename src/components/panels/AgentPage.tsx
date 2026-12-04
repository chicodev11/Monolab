import { useCallback, useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { createPortal } from "react-dom";
import { commands } from "../../lib/ipc";
import type { AcpAgent, ChatSession, ClaudeAccounts, ClaudeInfo } from "../../lib/bindings";
import { markTerminalChat, setChatEntry, setNextChatTerminal, setServerAccount, useChatEntry } from "../../lib/claudeChatStore";
import { AskDialog, type AskRequest } from "../dialogs/AskDialog";
import { tr } from "../../lib/i18n";
import { DropdownMenu, EmptyState, List, ListRow, LongText } from "../primitives";
import { ClaudeChat, type Engine } from "./ClaudeChat";
import { SkillsPanel } from "./SkillsPanel";
import { ServerRules } from "../servers/ServerRules";
import { AGENT_KEY, AcpPanel } from "./AcpPanel";
import { Icon } from "../ui/Icon";
import { Splitter, usePaneWidth, widthVar } from "../ui/Splitter";

type Login = { engine: Engine; account: string; url: string };

const INSTALL: Record<Engine, string> = {
  claude: "irm https://claude.ai/install.ps1 | iex",
  codex: "npm install -g @openai/codex",
};
const ENGINE_KEY = "monolab-agent-engine:";

function savedEngine(server: string): Engine | null {
  try {
    const value = localStorage.getItem(ENGINE_KEY + server);
    return value === "claude" || value === "codex" ? value : null;
  } catch {
    return null;
  }
}

function dayGroup(at: number) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  if (at >= today) return tr("Today");
  if (at >= today - 86400000) return tr("Yesterday");
  if (at >= today - 7 * 86400000) return tr("Previous 7 days");
  if (at >= today - 30 * 86400000) return tr("Previous 30 days");
  return tr("Older");
}

function ChatList({
  server,
  list,
  current,
  onPick,
  onNew,
  onChanged,
  onError,
  folded,
  onFold,
}: {
  server: string;
  list: ChatSession[];
  current: string;
  folded: boolean;
  onFold: (folded: boolean) => void;
  onPick: (id: string) => void;
  onNew: (terminal: boolean) => void;
  onChanged: (deleted?: string) => void;
  onError: (message: string) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  // Like picking the agent when starting a workspace: a new conversation runs as a chat or in the terminal.
  const newItems = [
    { label: tr("Claude (chat)"), icon: "message", hint: tr("Talks to Claude Code directly"), onSelect: () => onNew(false) },
    { label: tr("Claude (terminal)"), icon: "terminal", hint: tr("Claude Code's own screen runs behind the chat"), onSelect: () => onNew(true) },
  ];
  const [name, setName] = useState("");
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const groups: { label: string; rows: ChatSession[] }[] = [];
  for (const one of list) {
    const label = dayGroup(one.updated ?? 0);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.rows.push(one);
    else groups.push({ label, rows: [one] });
  }
  const saveName = (id: string) => {
    setRenaming(null);
    void commands.claudeChatRename(id, name).then(() => onChanged(), (cause) => onError(String(cause)));
  };
  const remove = (one: ChatSession) => {
    setAsk({
      title: tr("Delete this conversation?"),
      body: tr("This deletes the conversation history of \"{0}\". The notes in AGENTS.md stay.", [one.title || tr("New chat")]),
      confirmLabel: tr("Delete"),
      danger: true,
      resolve: (value) => {
        if (value === null) return;
        void commands.claudeChatDelete(server, one.id).then(() => onChanged(one.id), (cause) => onError(String(cause)));
      },
    });
  };
  if (folded) {
    return (
      <nav className="chat-sessions folded" aria-label={tr("Conversations")}>
        <button className="wb-icon ghost" aria-label={tr("Show conversations")} data-tip={tr("Show conversations")} onClick={() => onFold(false)}>
          <Icon name="panel-open" />
        </button>
        <DropdownMenu
          align="start"
          trigger={
            <button className="wb-icon ghost" aria-label={tr("New chat")} data-tip={tr("New chat")}>
              <Icon name="plus" />
            </button>
          }
          items={newItems}
        />
      </nav>
    );
  }
  return (
    <nav className="chat-sessions" aria-label={tr("Conversations")}>
      <div className="chat-session-top">
        <DropdownMenu
          align="start"
          trigger={
            <button className="chat-session-new">
              <Icon name="plus" />
              {tr("New chat")}
              <Icon name="chevron" />
            </button>
          }
          items={newItems}
        />
        <button className="wb-icon ghost" aria-label={tr("Hide conversations")} data-tip={tr("Hide conversations")} onClick={() => onFold(true)}>
          <Icon name="panel-close" />
        </button>
      </div>
      <div className="chat-session-scroll">
        {list.length === 0 && <p className="chat-session-empty">{tr("Conversations show up here.")}</p>}
        {groups.map((group) => (
          <section key={group.label}>
            <h3>{group.label}</h3>
            {group.rows.map((one) => {
              const on = one.id === current;
              return (
                <div key={one.id} className={`chat-session ${on ? "on" : ""}`}>
                  {renaming === one.id ? (
                    <input
                      autoFocus
                      value={name}
                      aria-label={tr("Chat name")}
                      onChange={(event) => setName(event.target.value)}
                      onBlur={() => saveName(one.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") saveName(one.id);
                        if (event.key === "Escape") setRenaming(null);
                      }}
                    />
                  ) : (
                    <button className="chat-session-pick" aria-current={on || undefined} onClick={() => !on && onPick(one.id)} data-tip={one.title}>
                      {one.busy && <span className="chat-spin" aria-label={tr("Working")} />}
                      <span>{one.title || tr("New chat")}</span>
                    </button>
                  )}
                  {on && renaming !== one.id && (
                    <span className="chat-session-tools">
                      <button
                        className="wb-icon ghost"
                        aria-label={tr("Rename")}
                        data-tip={tr("Rename")}
                        onClick={() => {
                          setName(one.title);
                          setRenaming(one.id);
                        }}
                      >
                        <Icon name="pencil" />
                      </button>
                      <button className="wb-icon ghost danger" aria-label={tr("Delete")} data-tip={tr("Delete")} onClick={() => remove(one)}>
                        <Icon name="trash" />
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {ask && <AskDialog request={ask} onClose={() => setAsk(null)} />}
    </nav>
  );
}

function AccountManager({
  list,
  onChanged,
  onPick,
  onLogin,
  onError,
  onClose,
}: {
  list: ClaudeAccounts;
  onChanged: () => void;
  onPick: (id: string) => void;
  onLogin: (id: string) => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const [draft, setDraft] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      onChanged();
    } catch (cause) {
      onError(String(cause));
    }
  };
  return createPortal(
    <div
      className="modal-backdrop ask-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
    <div className="ask-dialog claude-accounts" role="dialog" aria-modal="true">
      <div className="claude-accounts-head">
        <h2>{tr("Claude accounts")}</h2>
        <button className="close in-flow" aria-label={tr("Close")} data-tip={tr("Close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <p className="modal-copy"><LongText>{tr("Choose an account for this server. Each account only needs to sign in once. Switching accounts on the same server keeps the conversation going.")}</LongText></p>
      <div className="claude-account-list">
      <List variant="plain" className="claude-account-rows" role="radiogroup" aria-label={tr("Claude accounts")}>
      {list.accounts.map((one) => {
        const current = one.id === list.current;
        const label = one.id === "default" ? tr("Default account") : names[one.id] ?? one.name;
        return (
        <ListRow
          className={`claude-account-row ${current ? "on" : ""}`}
          selected={current}
          key={one.id}
          role="radio"
          aria-checked={current}
          tabIndex={0}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("input, button")) return;
            if (!current) onPick(one.id);
          }}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget && !current) onPick(one.id);
          }}
          leading={
          <span className="claude-account-avatar" aria-hidden>
            {(one.email || label || "?").slice(0, 1).toUpperCase()}
          </span>
          }
          title={
            one.id === "default" ? (
              <span className="claude-account-name">{label}</span>
            ) : (
              <input
                className="claude-account-name"
                value={label}
                aria-label={tr("Account name")}
                onChange={(event) => setNames({ ...names, [one.id]: event.target.value })}
                onBlur={() => {
                  const next = (names[one.id] ?? one.name).trim();
                  if (next && next !== one.name) void run(() => commands.claudeAccountRename(one.id, next));
                }}
              />
            )
          }
          subtitle={
            <span className="claude-account-who" data-tip={[one.email, one.displayName, one.plan].filter(Boolean).join(" · ") || undefined}>
              {one.loggedIn ? [one.email || tr("Signed in"), one.plan].filter(Boolean).join(" · ") : tr("Not signed in")}
            </span>
          }
          actions={
          <>
          {!one.loggedIn ? (
            <button className="button secondary small" onClick={() => onLogin(one.id)}>
              {tr("Sign in")}
            </button>
          ) : current ? (
            <span className="claude-account-current">
              <Icon name="check" />
              {tr("In use")}
            </span>
          ) : (
            <button className="button ghost small" onClick={() => onPick(one.id)}>
              {tr("Use")}
            </button>
          )}
          {one.loggedIn && (
            <button
              className="wb-icon ghost"
              aria-label={tr("Sign out")}
              data-tip={tr("Sign out")}
              onClick={() => void run(() => commands.claudeAccountLogout(one.id))}
            >
              <Icon name="exit" />
            </button>
          )}
          {one.id !== "default" && (
            <button
              className="wb-icon ghost danger"
              aria-label={tr("Remove account")}
              data-tip={tr("Remove account — removes sign-in details, keeps chat history")}
              onClick={() => void run(() => commands.claudeAccountRemove(one.id))}
            >
              <Icon name="trash" />
            </button>
          )}
          </>
          }
        />
        );
      })}
      </List>
      <form
        className="claude-account-add"
        onSubmit={(event) => {
          event.preventDefault();
          const name = draft.trim();
          if (!name) return;
          void run(async () => {
            await commands.claudeAccountAdd(name);
            setDraft("");
          });
        }}
      >
        <span className="claude-account-avatar add" aria-hidden>
          <Icon name="plus" />
        </span>
        <input value={draft} placeholder={tr("New account name (e.g. Friend)")} onChange={(event) => setDraft(event.target.value)} />
        <button className="button secondary small" type="submit" disabled={!draft.trim()} data-tip={(!draft.trim()) ? tr("Fill this in first.") : undefined}>
          {tr("Add")}
        </button>
      </form>
      </div>
    </div>
    </div>,
    document.body,
  );
}

/**
 * What the open conversation shows (A1–A5): the chat, or Claude Code's own screen. Picking Terminal shows that screen
 * right away; the first time on a conversation it moves the conversation onto that screen (it carries on there). Always
 * in the same place, also for agents that only have a chat (then it's off, with why).
 */
function ViewSwitch({ server, available, confirm }: { server: string; available: boolean; confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean> }) {
  const { terminal, screen, chatId, model } = useChatEntry(server);
  const showing = terminal && screen;
  const why = !available ? tr("This agent only has a chat view.") : !chatId ? tr("You can switch after sending the first message.") : undefined;
  const showChat = () => setChatEntry(server, { screen: false });
  const showTerminal = async () => {
    if (!terminal) {
      const sure = await confirm(tr("Restart on Claude Code's own screen?"), tr("The conversation carries on there. Slash commands and shortcuts work on that screen."), tr("Restart"));
      if (!sure) return;
      if (model.session) markTerminalChat(model.session, true);
    }
    setChatEntry(server, { terminal: true, screen: true });
  };
  return (
    <span className="view-switch" role="group" aria-label={tr("What to show")}>
      <button type="button" aria-pressed={!showing} className={!showing ? "on" : ""} disabled={!available} onClick={showChat} data-tip={why ?? tr("Shows the conversation as a chat.")}>
        <Icon name="message" />
        {tr("Chat")}
      </button>
      <button type="button" aria-pressed={showing} className={showing ? "on" : ""} disabled={!!why} onClick={() => void showTerminal()} data-tip={why ?? tr("Claude Code's own screen. Slash commands and shortcuts work there.")}>
        <Icon name="terminal" />
        {tr("Terminal")}
      </button>
    </span>
  );
}

export function AgentPage({
  server,
  onError,
  confirm,
  startSession,
  listHidden = false,
  onSessionsChanged,
  head,
  tools,
  webAdmin = false,
}: {
  server: { id: string; name: string };
  /** A web panel admin: may edit the agent rules there too. */
  webAdmin?: boolean;
  onError: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
  /** Open this conversation first ("" = a new one). The main Agent page passes it; it keeps its own list. */
  startSession?: string;
  listHidden?: boolean;
  onSessionsChanged?: () => void;
  /** Shown at the start of the top bar (the Agent page puts the server's name there). */
  head?: ReactNode;
  /** Shown at the end of the top bar. */
  tools?: ReactNode;
}) {
  const listPane = usePaneWidth("chat-list", 240, 180, 480);
  const [skillsOpen, setSkillsOpen] = useState(false);
  // The server's AGENTS.md, moved here from Memo (T3): it's what the agents read.
  const [rulesOpen, setRulesOpen] = useState(false);
  // "More agents": any ACP agent instead of the built-in Claude and Codex chats.
  // A saved ACP conversation comes in as "acp:<id>".
  const acpChat = startSession?.startsWith("acp:") ? startSession.slice(4) : "";
  const [more, setMore] = useState(() => {
    if (acpChat) return true;
    try {
      return localStorage.getItem(ENGINE_KEY + server.id) === "acp";
    } catch {
      return false;
    }
  });
  // The ACP agent picked in the agent menu, and the registry list behind that menu.
  const [acpWanted, setAcpWanted] = useState(() => {
    try {
      return localStorage.getItem(AGENT_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [acpAgents, setAcpAgents] = useState<AcpAgent[] | null>(null);
  useEffect(() => {
    if (more && acpAgents === null) void commands.acpAgents(false).then(setAcpAgents, () => setAcpAgents([]));
  }, [more, acpAgents]);
  const [seed, setSeed] = useState<{ serial: number; text: string } | null>(null);
  const [info, setInfo] = useState<ClaudeInfo | null>(null);
  const [engine, setEngine] = useState<Engine>(() => savedEngine(server.id) ?? "claude");
  const [sessions, setSessions] = useState<ChatSession[] | null>(null);
  const [picked, setPicked] = useState<string | null>(startSession?.startsWith("acp:") ? null : (startSession ?? null));
  const [pickSerial, setPickSerial] = useState(0);
  const [listFolded, setListFolded] = useState(() => {
    try {
      return localStorage.getItem("monolab-chat-list-folded") === "1";
    } catch {
      return false;
    }
  });
  const foldList = (next: boolean) => {
    setListFolded(next);
    try {
      localStorage.setItem("monolab-chat-list-folded", next ? "1" : "0");
    } catch {
      /* keep it for this session only */
    }
  };
  const entry = useChatEntry(server.id);
  const [copied, setCopied] = useState(false);
  const [accounts, setAccounts] = useState<ClaudeAccounts | null>(null);
  const [managing, setManaging] = useState(false);
  const [login, setLogin] = useState<Login | null>(null);
  const [code, setCode] = useState("");
  const [signedIn, setSignedIn] = useState(0);

  const loadInfo = useCallback(() => {
    void commands.claudeInfo(server.id).then((got) => {
      setInfo(got);
      if (!savedEngine(server.id) && !got.path && got.codex) setEngine("codex");
    }, (cause) => onError(String(cause)));
  }, [onError, server.id]);
  useEffect(loadInfo, [loadInfo]);

  const loadAccounts = useCallback(() => {
    void commands.claudeAccounts(server.id).then((list) => {
      setServerAccount(server.id, list.current);
      setAccounts(list);
    }, (cause) => onError(String(cause)));
  }, [onError, server.id]);
  useEffect(loadAccounts, [loadAccounts]);

  const loadSessions = useCallback(() => {
    void commands.claudeChatSessions(server.id).then(setSessions, () => setSessions([]));
    onSessionsChanged?.();
  }, [server.id, onSessionsChanged]);
  useEffect(loadSessions, [loadSessions, entry.model.busy, entry.model.session]);
  const anyBusy = sessions?.some((one) => one.busy) ?? false;
  useEffect(() => {
    if (!anyBusy) return;
    const timer = window.setInterval(loadSessions, 5000);
    return () => window.clearInterval(timer);
  }, [anyBusy, loadSessions]);
  useEffect(() => {
    if (picked !== null) return;
    if (engine === "codex") setPicked("last");
    else if (sessions) setPicked((sessions.find((one) => one.chat) ?? sessions[0])?.id ?? "");
  }, [engine, picked, sessions]);
  const pick = (id: string) => {
    setPicked(id);
    setPickSerial((was) => was + 1);
  };
  const currentSession = entry.chatId ? entry.model.session || picked || "" : picked || "";

  const pickEngine = (next: Engine) => {
    setPicked(null);
    setEngine(next);
    setManaging(false);
    try {
      localStorage.setItem(ENGINE_KEY + server.id, next);
    } catch {}
  };

  const waiting = login !== null;
  useEffect(() => {
    if (!waiting) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void listen<string>("claude-login", (event) => {
      const found = event.payload.match(/https:\/\/\S+/);
      if (found) setLogin((was) => (was ? { ...was, url: found[0] } : was));
    }).then((off) => {
      if (gone) off();
      else stop = off;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [waiting]);

  const startLogin = (which: Engine, account: string) => {
    setManaging(false);
    setCode("");
    setLogin({ engine: which, account, url: "" });
    const work = which === "codex" ? commands.codexLogin() : commands.claudeAccountLogin(account);
    work.then(
      () => {
        setLogin(null);
        loadAccounts();
        loadInfo();
        setSignedIn((was) => was + 1);
      },
      (cause) => {
        setLogin(null);
        onError(String(cause));
      },
    );
  };

  const currentOne = accounts?.accounts.find((one) => one.id === accounts.current);
  const currentName = currentOne ? (currentOne.id === "default" ? tr(currentOne.name) : currentOne.name) : "";
  const switchAccount = (id: string) => {
    void commands.claudeAccountUse(server.id, id).then(loadAccounts, (cause) => onError(String(cause)));
  };

  const copyInstall = () => {
    void navigator.clipboard.writeText(INSTALL[engine]).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const installed = info === null ? null : engine === "codex" ? Boolean(info.codex) : Boolean(info.path);
  const codexOut = engine === "codex" && installed === true && info !== null && !info.codexLoggedIn;
  const name = engine === "codex" ? "Codex" : "Claude Code";
  const who =
    engine === "codex"
      ? info?.codexLoggedIn
        ? [info.codexEmail, info.codexPlan].filter(Boolean).join(" · ")
        : ""
      : currentOne?.loggedIn
        ? [currentOne.email, currentOne.plan].filter(Boolean).join(" · ")
        : "";

  return (
    <div className="claude-page">
      <div className="claude-bar">
        {head}
        {head && <span className="claude-bar-gap" />}
        <DropdownMenu
          align="start"
          trigger={
            <button
              type="button"
              className="agent-picker"
              aria-label={tr("Agent")}
              onPointerDown={() => {
                // Fresh each time: an agent downloaded since shows as ready.
                void commands.acpAgents(false).then(setAcpAgents, () => setAcpAgents((was) => was ?? []));
              }}
            >
              <Icon name="sparkles" />
              <span>{more ? (acpAgents?.find((one) => one.id === acpWanted)?.name ?? (acpWanted || tr("Other agent"))) : engine === "codex" ? "Codex" : "Claude"}</span>
              <Icon name="chevron" />
            </button>
          }
          items={[
            ...(["claude", "codex"] as Engine[]).map((one) => ({
              label: one === "codex" ? "Codex" : "Claude",
              checked: !more && engine === one,
              onSelect: () => {
                setMore(false);
                pickEngine(one);
              },
            })),
            ...[...(acpAgents ?? [])]
              .sort((a, b) => Number(b.ready || b.download) - Number(a.ready || a.download) || a.name.localeCompare(b.name))
              .map((one, index) => ({
                heading: index === 0 ? tr("Other agents (ACP)") : undefined,
                label: one.name,
                hint: one.ready ? undefined : one.download ? tr("Download") : tr("needs {0}", [one.launch]),
                disabled: !one.ready && !one.download,
                checked: more && acpWanted === one.id,
                onSelect: () => {
                  setAcpWanted(one.id);
                  setMore(true);
                  try {
                    localStorage.setItem(ENGINE_KEY + server.id, "acp");
                    localStorage.setItem(AGENT_KEY, one.id);
                  } catch {}
                },
              })),
            ...(acpAgents === null
              ? [{ heading: tr("Other agents (ACP)"), label: tr("Loading…"), disabled: true, onSelect: () => undefined }]
              : []),
          ]}
        />
        <ViewSwitch server={server.id} available={!more && engine === "claude" && !!installed} confirm={confirm} />
        <span className="claude-bar-gap" />
        {/* Account, skills and the work folder in one menu (A7, A12), the same for every agent. */}
        <DropdownMenu
          trigger={
            <button type="button" className={`icon-button ${managing || skillsOpen ? "on" : ""}`} aria-label={tr("Agent options")} data-tip={tr("Agent options")}>
              <Icon name="dots" />
            </button>
          }
          items={[
            {
              label: tr("Claude account"),
              icon: "users",
              hint: engine === "claude" && !more ? who || currentName || undefined : undefined,
              disabled: more || engine !== "claude" || !installed,
              onSelect: () => setManaging((was) => !was),
            },
            { label: tr("Skills"), icon: "library", disabled: more || !installed, checked: skillsOpen, onSelect: () => { setRulesOpen(false); setSkillsOpen((was) => !was); } },
            { label: tr("Agent rules"), icon: "memo", hint: tr("What every agent on this server follows"), checked: rulesOpen, onSelect: () => { setSkillsOpen(false); setRulesOpen((was) => !was); } },
            {
              label: tr("Open the work folder"),
              icon: "folder",
              hint: info?.workspace || undefined,
              onSelect: () => void commands.claudeOpenFolder(server.id).catch((cause) => onError(String(cause))),
            },
          ]}
        />
        {!more && installed && engine === "codex" && (
          <button className="button secondary small" onClick={() => pick("")} data-tip={tr("Starts over instead of continuing. The notes in AGENTS.md stay.")}>
            <Icon name="plus" />
            {tr("New chat")}
          </button>
        )}
        {tools}
      </div>
      {login && (
        <div className="claude-login">
          <div className="claude-login-text">
            <strong>{tr("Sign in using your browser")}</strong>
            <span className="muted">{tr("This window closes automatically once you're signed in.")}</span>
            {login.url && (
              <a href={login.url} target="_blank" rel="noreferrer">
                {tr("Browser didn't open? Click here")}
              </a>
            )}
          </div>
          <form
            className="claude-login-code"
            onSubmit={(event) => {
              event.preventDefault();
              if (!code.trim()) return;
              void commands.claudeAccountLoginCode(code).then(() => setCode(""), (cause) => onError(String(cause)));
            }}
          >
            <input value={code} placeholder={tr("Got a code? Paste it here")} onChange={(event) => setCode(event.target.value)} />
            <button className="button secondary small" type="submit" disabled={!code.trim()} data-tip={(!code.trim()) ? tr("Fill this in first.") : undefined}>
              {tr("Send")}
            </button>
          </form>
          <button className="button ghost small" onClick={() => void commands.claudeAccountLoginCancel()}>
            {tr("Cancel")}
          </button>
        </div>
      )}
      {managing && accounts && engine === "claude" && (
        <AccountManager
          list={accounts}
          onChanged={loadAccounts}
          onPick={switchAccount}
          onLogin={(id) => startLogin("claude", id)}
          onError={onError}
          onClose={() => setManaging(false)}
        />
      )}
      {more ? (
        <AcpPanel server={server} onError={onError} chatId={acpChat} onChanged={onSessionsChanged} wanted={acpWanted} />
      ) : installed === false ? (
        <EmptyState
          icon="terminal"
          title={tr("{0} isn't installed on this computer", [name])}
          hint={
            engine === "codex"
              ? tr("Install the Codex app, or if you have Node.js, paste the line below into PowerShell. Then reopen this tab.")
              : tr("Open PowerShell and paste the line below to install. Then reopen this tab.")
          }
          action={
            <div className="claude-install">
              <code>{INSTALL[engine]}</code>
              <button className={`button secondary small copy-mark ${copied ? "done" : ""}`} onClick={copyInstall}>
                <Icon name={copied ? "check" : "copy"} />
                {copied ? tr("Copied") : tr("Copy")}
              </button>
            </div>
          }
        />
      ) : codexOut && !login ? (
        <EmptyState
          icon="users"
          title={tr("Sign in to Codex")}
          hint={tr("Sign in once with your ChatGPT account. Your browser will open.")}
          action={
            <button className="button primary" onClick={() => startLogin("codex", "default")}>
              {tr("Sign in")}
            </button>
          }
        />
      ) : installed ? (
        <>
        {engine === "claude" && currentOne && !currentOne.loggedIn && !login && (
          <div className="agent-signin">
            <Icon name="users" />
            <span>
              <strong>{tr("This Claude account isn't signed in")}</strong>
              <small className="muted">{tr("Sign in once and your browser will open. You can still try chatting if you signed in another way.")}</small>
            </span>
            <button className="button primary small" onClick={() => startLogin("claude", currentOne.id)}>
              {tr("Sign in")}
            </button>
          </div>
        )}
        {rulesOpen && (
          <div className="agent-rules-panel">
            <header>
              <strong>{tr("Agent rules")}</strong>
              <button type="button" className="icon-button" aria-label={tr("Close")} data-tip={tr("Close")} onClick={() => setRulesOpen(false)}>
                <Icon name="close" />
              </button>
            </header>
            <ServerRules serverId={server.id} webAdmin={webAdmin} onError={onError} onNotice={() => undefined} />
          </div>
        )}
        {skillsOpen && (
          <SkillsPanel
            server={server.id}
            onError={onError}
            confirm={confirm}
            onAskAgent={(text) => {
              setSkillsOpen(false);
              setSeed((was) => ({ serial: (was?.serial ?? 0) + 1, text }));
            }}
          />
        )}
        <div className={`claude-main ${engine === "claude" && !listHidden ? "with-list" : ""} ${listFolded ? "list-folded" : "with-split"}`} style={widthVar("--side-w", listPane.width)} hidden={skillsOpen || rulesOpen}>
          {engine === "claude" && sessions && !listHidden && (
            <ChatList
              list={sessions}
              current={currentSession}
              onPick={pick}
              onNew={(terminal) => {
                setNextChatTerminal(terminal);
                pick("");
              }}
              onChanged={(deleted) => {
                if (deleted && deleted === currentSession) {
                  setNextChatTerminal(false);
                  pick("");
                }
                loadSessions();
              }}
              onError={onError}
              server={server.id}
              folded={listFolded}
              onFold={foldList}
            />
          )}
          {engine === "claude" && sessions && !listHidden && !listFolded && <Splitter pane={listPane} side="left" label={tr("Resize the conversation list")} />}
          {picked !== null && (
            <ClaudeChat
              key={`${engine}-${accounts?.current}-${signedIn}-${pickSerial}`}
              server={server}
              engine={engine}
              session={picked}
              seed={seed}
              onError={onError}
              onLogin={() => startLogin(engine, accounts?.current ?? "default")}
            />
          )}
        </div>
        </>
      ) : null}
    </div>
  );
}
