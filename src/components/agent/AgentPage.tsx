import { copyText } from "../../lib/ui/copy";
import { CopyIcon } from "../../components/ui/CopyIcon";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { createPortal } from "react-dom";
import { commands } from "../../lib/ipc";
import type { ChatSession, ClaudeAccounts, ClaudeInfo } from "../../lib/bindings";
import { CODEX_CHAT, COMPACT_CHOICES, NEW_CODEX_CHAT, saveCompactAt, saveOwnSkills, setServerAccount, useChatEntry, useCompactAt, useOwnSkills } from "../../lib/agent/claudeChatStore";
import { AskDialog, type AskRequest } from "../dialogs/AskDialog";
import { tr } from "../../lib/i18n";
import { NO_SERVER } from "../../lib/team/teamServers";
import { DropdownMenu, EmptyState, List, ListRow, LongText } from "../primitives";
import { ChatUsage, ClaudeChat, type Engine } from "./ClaudeChat";
import { rememberModel, savedModel } from "../../lib/agent/agentModels";
import { AgentPicker } from "./AgentPicker";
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

function startOf(server: string, session: string): { engine: Engine | "acp"; session: string } {
  if (session.startsWith("acp:")) return { engine: "acp", session: "" };
  if (session === NEW_CODEX_CHAT) return { engine: "codex", session: "codex:" + crypto.randomUUID() };
  if (session.startsWith(CODEX_CHAT)) return { engine: "codex", session };
  if (session) return { engine: "claude", session };
  try {
    const saved = localStorage.getItem(ENGINE_KEY + server);
    if (saved === "acp") return { engine: "acp", session: "" };
    if (saved === "codex") return { engine: "codex", session: CODEX_CHAT };
  } catch {
  }
  return { engine: "claude", session: "" };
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
  onNew: () => void;
  onChanged: (deleted?: string) => void;
  onError: (message: string) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const groups: { label: string; rows: ChatSession[] }[] = [];
  for (const one of list) {
    const label = dayGroup(one.created ?? 0);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.rows.push(one);
    else groups.push({ label, rows: [one] });
  }
  const saveName = (id: string) => {
    setRenaming(null);
    void (id.startsWith(CODEX_CHAT) ? commands.codexChatEdit(server, id, name) : commands.claudeChatRename(id, name)).then(() => onChanged(), (cause) => onError(String(cause)));
  };
  const remove = (one: ChatSession) => {
    setAsk({
      title: tr("Delete this conversation?"),
      body: tr("This deletes the conversation history of \"{0}\". The notes in AGENTS.md stay.", [one.title || tr("New chat")]),
      confirmLabel: tr("Delete"),
      danger: true,
      resolve: (value) => {
        if (value === null) return;
        void (one.id.startsWith(CODEX_CHAT) ? commands.codexChatEdit(server, one.id, null) : commands.claudeChatDelete(server, one.id)).then(() => onChanged(one.id), (cause) => onError(String(cause)));
      },
    });
  };
  if (folded) {
    return (
      <nav className="chat-sessions folded" aria-label={tr("Conversations")}>
        <button className="wb-icon ghost" aria-label={tr("Show conversations")} data-tip={tr("Show conversations")} onClick={() => onFold(false)}>
          <Icon name="panel-open" />
        </button>
        <button className="wb-icon ghost" aria-label={tr("New chat")} data-tip={tr("New chat")} onClick={onNew}>
          <Icon name="plus" />
        </button>
      </nav>
    );
  }
  return (
    <nav className="chat-sessions" aria-label={tr("Conversations")}>
      <div className="chat-session-top">
        <button className="chat-session-new" onClick={onNew}>
          <Icon name="plus" />
          {tr("New chat")}
        </button>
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
  engine,
  server,
  list,
  onChanged,
  onPick,
  onLogin,
  onError,
  onClose,
}: {
  engine: Engine;
  server: string;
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
        <h2>{engine === "codex" ? tr("Codex accounts") : tr("Claude accounts")}</h2>
        <button className="close in-flow" aria-label={tr("Close")} data-tip={tr("Close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <p className="modal-copy"><LongText>{tr("Choose an account for this server. Each account only needs to sign in once. Switching accounts on the same server keeps the conversation going.")}</LongText></p>
      <div className="claude-account-list">
      <List variant="plain" className="claude-account-rows" role="radiogroup" aria-label={engine === "codex" ? tr("Codex accounts") : tr("Claude accounts")}>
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
                  if (next && next !== one.name) void run(() => (engine === "codex" ? commands.codexAccounts(server, "rename", one.id, next) : commands.claudeAccountRename(one.id, next)));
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
              onClick={() => void run(() => (engine === "codex" ? commands.codexAccounts(server, "logout", one.id, "") : commands.claudeAccountLogout(one.id)))}
            >
              <Icon name="exit" />
            </button>
          )}
          {one.id !== "default" && (
            <button
              className="wb-icon ghost danger"
              aria-label={tr("Remove account")}
              data-tip={tr("Remove account — removes sign-in details, keeps chat history")}
              onClick={() => void run(() => (engine === "codex" ? commands.codexAccounts(server, "remove", one.id, "") : commands.claudeAccountRemove(one.id)))}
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
            await (engine === "codex" ? commands.codexAccounts(server, "add", "", name) : commands.claudeAccountAdd(name));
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

export function AgentPage({
  server,
  onError,
  confirm,
  startSession = "",
  onNewChat,
  onRecovered,
  onAgent,
  listHidden = false,
  onSessionsChanged,
  head,
  tools,
  quiet = false,
  webAdmin = false,
}: {
  server: { id: string; name: string };
  webAdmin?: boolean;
  onError: (message: string) => void;
  confirm: (title: string, body: string, label: string, danger?: boolean) => Promise<boolean>;
  startSession?: string;
  onNewChat: () => void;
  onRecovered: (session: string) => void;
  onAgent: (agent: string, model?: string) => void;
  listHidden?: boolean;
  onSessionsChanged?: () => void;
  head?: ReactNode;
  tools?: ReactNode;
  quiet?: boolean;
}) {
  const listPane = usePaneWidth("chat-list", 240, 180, 480);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const acpChat = startSession.startsWith("acp:") ? startSession.slice(4) : "";
  const [start] = useState(() => startOf(server.id, startSession));
  const more = start.engine === "acp";
  const [acpWanted] = useState(() => {
    try {
      return localStorage.getItem(AGENT_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [seed, setSeed] = useState<{ serial: number; text: string } | null>(null);
  const [info, setInfo] = useState<ClaudeInfo | null>(null);
  const engine: Engine = start.engine === "codex" ? "codex" : "claude";
  const [sessions, setSessions] = useState<ChatSession[] | null>(null);
  const [picked, setPicked] = useState(start.session);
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
    }
  };
  const entry = useChatEntry(server.id);
  const compactAt = useCompactAt();
  const ownSkills = useOwnSkills();
  const [copied, setCopied] = useState(false);
  const [accounts, setAccounts] = useState<ClaudeAccounts | null>(null);
  const [managing, setManaging] = useState(false);
  const [login, setLogin] = useState<Login | null>(null);
  const [code, setCode] = useState("");
  const [signedIn, setSignedIn] = useState(0);

  const loadInfo = useCallback(() => {
    void commands.claudeInfo(server.id).then(setInfo, (cause) => onError(String(cause)));
  }, [onError, server.id]);
  useEffect(loadInfo, [loadInfo]);

  const loadAccounts = useCallback(() => {
    void (engine === "codex" ? commands.codexAccounts(server.id, "list", "", "") : commands.claudeAccounts(server.id)).then((list) => {
      if (engine === "claude") setServerAccount(server.id, list.current);
      setAccounts(list);
    }, (cause) => onError(String(cause)));
  }, [engine, onError, server.id]);
  useEffect(loadAccounts, [loadAccounts]);

  const loadSessions = useCallback(() => {
    if (!listHidden) void (engine === "codex" ? commands.codexChatSessions(server.id) : commands.claudeChatSessions(server.id)).then(setSessions, () => setSessions([]));
    onSessionsChanged?.();
  }, [server.id, onSessionsChanged, listHidden, engine]);
  useEffect(loadSessions, [loadSessions, entry.model.busy, entry.model.session]);
  const anyBusy = sessions?.some((one) => one.busy) ?? false;
  useEffect(() => {
    if (!anyBusy) return;
    const timer = window.setInterval(loadSessions, 5000);
    return () => window.clearInterval(timer);
  }, [anyBusy, loadSessions]);
  const pick = (id: string) => {
    setPicked(id);
    setPickSerial((was) => was + 1);
  };
  const currentSession = entry.chatId ? entry.model.session || picked : picked;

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
    const work = which === "codex" ? commands.codexLogin(account) : commands.claudeAccountLogin(account);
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
    void (engine === "codex" ? commands.codexAccounts(server.id, "use", id, "") : commands.claudeAccountUse(server.id, id)).then(loadAccounts, (cause) => onError(String(cause)));
  };

  const copyInstall = () => {
    void copyText(INSTALL[engine]).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const installed = info === null ? null : engine === "codex" ? Boolean(info.codex) : Boolean(info.path);
  const codexOut = engine === "codex" && installed === true && !(currentOne?.loggedIn ?? info?.codexLoggedIn);
  const name = engine === "codex" ? "Codex" : "Claude Code";
  const who = currentOne?.loggedIn ? [currentOne.email, currentOne.plan].filter(Boolean).join(" · ") : "";
  return (
    <div className="claude-page">
      <div className="claude-bar">
        {head}
        {!more && (installed === false || codexOut) && <AgentPicker server={server.id} agent={engine} model={savedModel(engine)} onModel={(model) => rememberModel(engine, model)} onAgent={onAgent} />}
        <span className="claude-bar-gap" />
        {!more && <ChatUsage key={engine + accounts?.current + signedIn + currentOne?.loggedIn} server={server.id} engine={engine} quiet={quiet} signedIn={Boolean(currentOne?.loggedIn)} />}
        <DropdownMenu
          trigger={
            <button type="button" className={`icon-button ${managing || skillsOpen ? "on" : ""}`} aria-label={tr("Agent options")} data-tip={tr("Agent options")}>
              <Icon name="dots" />
            </button>
          }
          items={[
            {
              label: engine === "codex" ? tr("Codex accounts") : tr("Claude account"),
              icon: "users",
              hint: !more ? who || currentName || undefined : undefined,
              disabled: more || !installed,
              onSelect: () => setManaging((was) => !was),
            },
            ...(engine === "codex" && !more ? [{
              label: tr("Restore the latest missing chat"),
              icon: "history",
              onSelect: () => void commands.codexRecover(server.id).then((id) => {
                if (!id) return onError(tr("No missing Codex chats were found for this server."));
                onRecovered(id);
                loadSessions();
              }, (cause) => onError(String(cause))),
            }] : []),
            { label: tr("Skills"), icon: "library", disabled: more || !installed, checked: skillsOpen, onSelect: () => { setRulesOpen(false); setSkillsOpen((was) => !was); } },
            ...(server.id === NO_SERVER ? [] : [{ label: tr("Agent rules"), icon: "memo" as const, hint: tr("What every agent on this server follows"), checked: rulesOpen, onSelect: () => { setSkillsOpen(false); setRulesOpen((was) => !was); } }]),
            {
              label: tr("Open the work folder"),
              icon: "folder",
              hint: info?.workspace || undefined,
              onSelect: () => void commands.claudeOpenFolder(server.id).catch((cause) => onError(String(cause))),
            },
            ...(more || engine !== "claude"
              ? []
              : [
                  {
                    label: tr("Claude's own skills"),
                    icon: "library",
                    hint: tr("Word, PDF, code review and more. Every chat uses more tokens"),
                    checked: ownSkills,
                    onSelect: () => saveOwnSkills(!ownSkills),
                  },
                  ...COMPACT_CHOICES.map((tokens, at) => ({
                    heading: at === 0 ? tr("Summarize the chat at") : undefined,
                    label: tokens ? tr("{0}k tokens", [tokens / 1000]) : tr("Claude's own default"),
                    hint: at === 0 ? tr("Uses the fewest tokens in most chats") : undefined,
                    checked: compactAt === tokens,
                    onSelect: () => saveCompactAt(tokens),
                  })),
                ]),
          ]}
        />
        {!more && installed && engine === "codex" && (
          <button className="button secondary small" onClick={onNewChat} data-tip={tr("Starts over instead of continuing. The notes in AGENTS.md stay.")}>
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
          {login.engine === "claude" && <form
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
          </form>}
          <button className="button ghost small" onClick={() => void commands.claudeAccountLoginCancel()}>
            {tr("Cancel")}
          </button>
        </div>
      )}
      {managing && accounts && (
        <AccountManager
          engine={engine}
          server={server.id}
          list={accounts}
          onChanged={loadAccounts}
          onPick={switchAccount}
          onLogin={(id) => startLogin(engine, id)}
          onError={onError}
          onClose={() => setManaging(false)}
        />
      )}
      {more ? (
        <AcpPanel server={server} onError={onError} chatId={acpChat} onChanged={onSessionsChanged} onNewChat={onNewChat} onAgent={onAgent} wanted={acpWanted} />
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
                <CopyIcon done={copied} />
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
            <button className="button primary" onClick={() => startLogin("codex", accounts?.current ?? "default")}>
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
              <button type="button" className="close in-flow" aria-label={tr("Close")} data-tip={tr("Close")} onClick={() => setRulesOpen(false)}>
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
        <div className={`claude-main ${!listHidden ? "with-list" : ""} ${listFolded ? "list-folded" : "with-split"}`} style={widthVar("--side-w", listPane.width)} hidden={skillsOpen || rulesOpen}>
          {sessions && !listHidden && (
            <ChatList
              list={sessions}
              current={currentSession}
              onPick={pick}
              onNew={onNewChat}
              onChanged={(deleted) => {
                if (deleted && deleted === currentSession) pick(engine === "codex" ? "codex:" + crypto.randomUUID() : "");
                loadSessions();
              }}
              onError={onError}
              server={server.id}
              folded={listFolded}
              onFold={foldList}
            />
          )}
          {sessions && !listHidden && !listFolded && <Splitter pane={listPane} side="left" label={tr("Resize the conversation list")} />}
            <ClaudeChat
              key={`${engine}-${accounts?.current}-${signedIn}-${pickSerial}`}
              server={server}
              engine={engine}
              session={picked}
              seed={seed}
              onError={onError}
              onLogin={() => startLogin(engine, accounts?.current ?? "default")}
              onAgent={onAgent}
            />
        </div>
        </>
      ) : null}
    </div>
  );
}
