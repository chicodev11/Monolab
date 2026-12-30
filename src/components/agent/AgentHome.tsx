import { keepAsked, onAgentWanted } from "../../lib/agent/agentAsk";
import { addToDraft, draftPlace } from "../../lib/agent/chatDraft";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onWantedPlace, placeDone, reportPlace } from "../../lib/ui/navPlace";
import type { AcpChatMeta, ChatSession } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { commands } from "../../lib/ipc";
import {
  chatEntry,
  CODEX_CHAT,
  NEW_CODEX_CHAT,
  lastChatOf,
  readLastChat,
  rememberLastChat,
  saveCodeMode,
  savedCodeMode,
} from "../../lib/agent/claudeChatStore";
import {
  isSharedRef,
  NO_SERVER,
  sharedServers,
  type SharedServer,
} from "../../lib/team/teamServers";
import { EmptyState, List, ListRow } from "../primitives";
import { Icon } from "../ui/Icon";
import { AGENT_KEY } from "./AcpPanel";
import { AgentMark } from "./AgentMark";
import { AgentPage } from "./AgentPage";
import { wantAcpModel } from "../../lib/agent/acpAgents";
import { rememberModel } from "../../lib/agent/agentModels";
import { NewChatDialog, type NewChatAgent } from "./NewChatDialog";
import { AgentSidePanel } from "./AgentSidePanel";
import { Splitter, usePaneWidth, widthVar } from "../ui/Splitter";

type Server = { id: string; name: string; detail: string };
type Open = { server: string; session: string; serial: number };

const SERVER_ORDER_KEY = "monolab-agent-server-order";
const CHAT_ORDER_KEY = "monolab-agent-chat-order";
function readOrder(key: string): unknown {
  try {
    return JSON.parse(
      localStorage.getItem(key) ?? (key === SERVER_ORDER_KEY ? "[]" : "{}"),
    );
  } catch {
    return key === SERVER_ORDER_KEY ? [] : {};
  }
}
function saveOrder(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}
function ordered(ids: string[], order: string[]): string[] {
  const known = order.filter((id) => ids.includes(id));
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

function iconOf(server: string) {
  if (server === NO_SERVER) return "agent" as const;
  return isSharedRef(server) ? ("users" as const) : ("server" as const);
}

function startFor(server: string): Open {
  return {
    server,
    session: chatEntry(server).model.session ?? lastChatOf(server) ?? "",
    serial: 0,
  };
}

function readLast(): Open | null {
  const last = readLastChat();
  return last ? { ...last, serial: 0 } : null;
}

export function AgentHome({
  servers: own,
  onError,
  confirm,
  focus,
  onClose,
  webAdmin,
}: {
  servers: Server[];
  webAdmin?: boolean;
  onError: (message: string) => void;
  confirm: (
    title: string,
    body: string,
    label: string,
    danger?: boolean,
  ) => Promise<boolean>;
  focus?: string;
  onClose?: () => void;
}) {
  const compact = focus !== undefined;
  const [listOpen, setListOpen] = useState(false);
  const sidePane = usePaneWidth("agent-side", 280, 220, 520);
  const [shared, setShared] = useState<SharedServer[]>([]);
  useEffect(() => {
    void sharedServers().then(setShared, () => setShared([]));
  }, []);
  const servers = useMemo<Server[]>(() => {
    const all = [
      ...own,
      ...shared.map((one) => ({
        id: one.ref,
        name: one.name,
        detail: tr("@{0}'s PC · {1}", [one.host, one.team]),
      })),
      ...(focus === undefined ? [{ id: NO_SERVER, name: tr("No server"), detail: "" }] : []),
    ];
    return focus === undefined ? all : all.filter((one) => one.id === focus);
  }, [own, shared, focus]);
  const [chats, setChats] = useState<Record<string, ChatSession[]>>({});
  const [acpChats, setAcpChats] = useState<Record<string, AcpChatMeta[]>>({});
  const [codexChats, setCodexChats] = useState<Record<string, ChatSession[]>>({});
  const [agentNames, setAgentNames] = useState<Record<string, string>>({});
  useEffect(() => {
    void commands.acpAgents(false).then(
      (list) =>
        setAgentNames(
          Object.fromEntries(list.map((one) => [one.id, one.name])),
        ),
      () => undefined,
    );
  }, []);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Open | null>(() =>
    focus === undefined ? readLast() : startFor(focus),
  );
  useEffect(() => {
    if (focus === undefined) return;
    setOpen((was) => (was?.server === focus ? was : startFor(focus)));
  }, [focus]);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState(
    () => localStorage.getItem("monolab-agent-panel") === "1",
  );
  const togglePanel = () => {
    setPanel(!panel);
    try {
      localStorage.setItem("monolab-agent-panel", panel ? "0" : "1");
    } catch {
    }
  };
  const [serverOrder, setServerOrder] = useState<string[]>(
    () => readOrder(SERVER_ORDER_KEY) as string[],
  );
  const [chatOrder, setChatOrder] = useState<Record<string, string[]>>(
    () => readOrder(CHAT_ORDER_KEY) as Record<string, string[]>,
  );
  const [, setDragging] = useState<{
    server: string;
    chat?: string;
  } | null>(null);
  const [dropAt, setDropAt] = useState<string | null>(null);
  const moveServer = (from: string, to: string) => {
    if (from === to) return;
    const ids = ordered(
      servers.map((one) => one.id),
      serverOrder,
    ).filter((id) => id !== from);
    ids.splice(ids.indexOf(to), 0, from);
    setServerOrder(ids);
    saveOrder(SERVER_ORDER_KEY, ids);
  };
  const moveChat = (
    server: string,
    ids: string[],
    from: string,
    to: string,
  ) => {
    if (from === to) return;
    const rest = ids.filter((id) => id !== from);
    rest.splice(rest.indexOf(to), 0, from);
    const next = { ...chatOrder, [server]: rest };
    setChatOrder(next);
    saveOrder(CHAT_ORDER_KEY, next);
  };
  const endDrag = () => {
    setDragging(null);
    setDropAt(null);
  };
  const startDrag = (
    event: React.PointerEvent,
    server: string,
    chat?: string,
    ids: string[] = [],
  ) => {
    if (event.button !== 0 || needle) return;
    if ((event.target as HTMLElement).closest("input, textarea")) return;
    event.stopPropagation();
    const from = { x: event.clientX, y: event.clientY };
    let moved = false;
    const targetAt = (x: number, y: number) => {
      const under = document.elementFromPoint(x, y) as HTMLElement | null;
      if (!chat)
        return (
          under?.closest<HTMLElement>("[data-drop-server]")?.dataset
            .dropServer ?? null
        );
      const row = under?.closest<HTMLElement>("[data-drop-chat]");
      return row && row.dataset.chatServer === server
        ? (row.dataset.dropChat ?? null)
        : null;
    };
    const move = (next: PointerEvent) => {
      if (
        !moved &&
        Math.hypot(next.clientX - from.x, next.clientY - from.y) < 6
      )
        return;
      if (!moved) {
        moved = true;
        setDragging({ server, chat });
        document.body.classList.add("agent-dragging");
      }
      const target = targetAt(next.clientX, next.clientY);
      setDropAt(target ? `${chat ? "c" : "s"}:${target}` : null);
    };
    const up = (last: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("agent-dragging");
      if (moved) {
        const swallow = (click: MouseEvent) => {
          click.stopPropagation();
          click.preventDefault();
        };
        window.addEventListener("click", swallow, {
          capture: true,
          once: true,
        });
        setTimeout(
          () => window.removeEventListener("click", swallow, { capture: true }),
          0,
        );
        const target = targetAt(last.clientX, last.clientY);
        if (target) {
          if (chat) moveChat(server, ids, chat, target);
          else moveServer(server, target);
        }
      }
      endDrag();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const serverIds = useMemo(
    () => servers.map((one) => one.id).join(","),
    [servers],
  );
  const load = useCallback(() => {
    for (const id of serverIds.split(",").filter(Boolean)) {
      void commands.claudeChatSessions(id).then(
        (list) => setChats((was) => ({ ...was, [id]: list })),
        () => setChats((was) => ({ ...was, [id]: [] })),
      );
      void commands.codexChatSessions(id).then(
        (one) => setCodexChats((was) => ({ ...was, [id]: one })),
        () => setCodexChats((was) => ({ ...was, [id]: [] })),
      );
      void commands.acpChats(id).then(
        (list) => setAcpChats((was) => ({ ...was, [id]: list })),
        () => setAcpChats((was) => ({ ...was, [id]: [] })),
      );
    }
  }, [serverIds]);
  useEffect(load, [load]);
  const busy =
    Object.values(chats).some((list) => list.some((one) => one.busy)) ||
    Object.values(codexChats).some((list) => list.some((one) => one.busy));
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [busy, load]);

  const shown =
    open && servers.some((one) => one.id === open.server)
      ? open
      : servers[0]
        ? { server: servers[0].id, session: "", serial: 0 }
        : null;
  const go = (server: string, session: string) => {
    if (session === NEW_CODEX_CHAT) session = "codex:" + crypto.randomUUID();
    setOpen((was) => ({ server, session, serial: (was?.serial ?? 0) + 1 }));
    rememberLastChat(server, session);
    setListOpen(false);
  };
  const goRef = useRef(go);
  goRef.current = go;
  const shownChat = shown?.session ?? "";
  const placeKey = shown ? `agent:${shown.server}:${shownChat}` : "";
  useEffect(() => {
    if (!compact) reportPlace(placeKey);
  }, [compact, placeKey]);
  useEffect(() => {
    if (compact) return;
    const stop = onWantedPlace((value) => {
      if (!value.startsWith("agent:")) return;
      placeDone(value);
      const rest = value.slice("agent:".length);
      const at = rest.indexOf(":");
      if (at > 0) goRef.current(rest.slice(0, at), rest.slice(at + 1));
    });
    return () => {
      stop();
      reportPlace("");
    };
  }, [compact]);
  useEffect(
    () =>
      onAgentWanted(
        (server) => focus === undefined || server === focus,
        ({ server, session, text }) => {
          const key = `monolab-agent-engine:${server}`;
          if (session) localStorage.setItem(key, session.startsWith(CODEX_CHAT) ? "codex" : "claude");
          const engine = localStorage.getItem(key);
          const target = session ?? (engine === "codex" ? "codex:" + crypto.randomUUID() : "");
          if (text && engine === "acp") keepAsked(server, text);
          else if (text) addToDraft(draftPlace(server, target), text);
          goRef.current(server, target);
        },
      ),
    [focus],
  );
  const [asking, setAsking] = useState<string | null>(null);
  const create = (server: string, agent: NewChatAgent, codeMode: boolean) => {
    const engine = agent.startsWith("acp:")
      ? "acp"
      : agent === "codex"
        ? "codex"
        : "claude";
    try {
      localStorage.setItem(`monolab-agent-engine:${server}`, engine);
      if (engine === "acp") localStorage.setItem(AGENT_KEY, agent.slice(4));
    } catch {
    }
    if (engine === "claude") saveCodeMode(codeMode);
    setAsking(null);
    go(server, engine === "codex" ? NEW_CODEX_CHAT : "");
  };
  const switchAgent = (server: string, agent: string, model?: string) => {
    if (model) {
      if (agent.startsWith("acp:")) wantAcpModel(agent.slice(4), model);
      else rememberModel(agent, model);
    }
    if (agent === "codex" && codexChats[server]?.length) go(server, codexChats[server][0].id);
    else create(server, agent, savedCodeMode());
  };
  const needle = query.trim().toLowerCase();
  const current = servers.find((one) => one.id === shown?.server);

  const [renaming, setRenaming] = useState<{
    server: string;
    id: string;
    title: string;
  } | null>(null);
  const saveName = async () => {
    if (!renaming) return;
    const { server, id, title } = renaming;
    setRenaming(null);
    const name = title.trim();
    if (!name) return;
    try {
      if (id.startsWith("acp:")) {
        const saved = await commands.acpChatRead(server, id.slice(4));
        await commands.acpChatSave(server, { ...saved, title: name });
      } else {
        if (id.startsWith(CODEX_CHAT)) await commands.codexChatEdit(server, id, name);
        else await commands.claudeChatRename(id, name);
      }
      load();
    } catch (cause) {
      onError(String(cause));
    }
  };
  const remove = async (server: string, id: string, title: string) => {
    const ok = await confirm(
      tr("Delete this conversation?"),
      tr(
        'This deletes the conversation history of "{0}". The notes in AGENTS.md stay.',
        [title || tr("New chat")],
      ),
      tr("Delete"),
      true,
    );
    if (!ok) return;
    try {
      if (id.startsWith("acp:"))
        await commands.acpChatDelete(server, id.slice(4));
      else if (id.startsWith(CODEX_CHAT)) await commands.codexChatEdit(server, id, null);
      else await commands.claudeChatDelete(server, id);
      if (shown?.server === server && shownChat === id) go(server, id.startsWith(CODEX_CHAT) ? codexChats[server]?.find((one) => one.id !== id)?.id ?? NEW_CODEX_CHAT : "");
      load();
    } catch (cause) {
      onError(String(cause));
    }
  };

  if (!servers.length) {
    return (
      <div className="agent-home empty">
        {!compact && <h1 className="page-title">{tr("Agent")}</h1>}
        <EmptyState
          icon="agent"
          title={tr("No servers yet")}
          hint={tr(
            "The agent works inside a server's folder. Make or import a server first.",
          )}
        />
      </div>
    );
  }
  const session = shown ? shown.session || chatEntry(shown.server).model.session || "" : "";
  const chatTitle = !shown
    ? ""
    : session.startsWith(CODEX_CHAT)
      ? codexChats[shown.server]?.find((one) => one.id === session)?.title
      : session.startsWith("acp:")
        ? acpChats[shown.server]?.find((one) => `acp:${one.id}` === session)?.title
        : chats[shown.server]?.find((one) => one.id === session)?.title;
  const side = (
    <aside className="agent-side" aria-label={tr("Conversations")}>
      <div className="agent-side-top">
        {!compact && <h1 className="page-title">{tr("Agent")}</h1>}
        {compact && (
          <button
            type="button"
            className="button ghost small agent-side-back"
            onClick={() => setListOpen(false)}
          >
            <Icon name="arrow-left" />
            {tr("Back to the conversation")}
          </button>
        )}
        <button
          type="button"
          className="agent-new"
          onClick={() => setAsking(shown?.server ?? servers[0]?.id ?? "")}
        >
          <Icon name="plus" />
          {tr("New chat")}
        </button>
        <label className="agent-search">
          <Icon name="search" />
          <input
            value={query}
            placeholder={tr("Search conversations")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className="agent-side-scroll">
        {ordered(
          servers.map((one) => one.id),
          serverOrder,
        )
          .map((sid) => servers.find((one) => one.id === sid)!)
          .map((server) => {
            const list = [
              ...(chats[server.id] ?? []).map((one) => ({
                id: one.id,
                title: one.title,
                updated: one.updated ?? 0,
                busy: one.busy,
                agent: "",
              })),
              ...(codexChats[server.id] ?? []).map(
                (one) => ({
                  id: one.id,
                  title: one.title,
                  updated: one.updated ?? 0,
                  busy: one.busy,
                  agent: "Codex",
                }),
              ),
              ...(acpChats[server.id] ?? []).map((one) => ({
                id: `acp:${one.id}`,
                title: one.title,
                updated: (one.updated ?? 0) * 1000,
                busy: false,
                agent: one.agent,
              })),
            ]
              .sort((a, b) => b.updated - a.updated)
              .filter(
                (one) =>
                  !needle || (one.title || "").toLowerCase().includes(needle),
              );
            const saved = chatOrder[server.id] ?? [];
            if (saved.length)
              list.sort(
                (a, b) =>
                  (saved.indexOf(a.id) + 1 || -1) -
                  (saved.indexOf(b.id) + 1 || -1),
              );
            const ids = list.map((one) => one.id);
            if (needle && !list.length) return null;
            if (server.id === NO_SERVER && !list.length && shown?.server !== NO_SERVER) return null;
            const closed = folded.has(server.id);
            return (
              <section
                key={server.id}
                className={`agent-group ${dropAt === `s:${server.id}` ? "drop-here" : ""}`}
              >
                <div
                  className="agent-group-head"
                  data-drop-server={server.id}
                  onPointerDown={(event) => startDrag(event, server.id)}
                >
                  <button
                    type="button"
                    className="agent-group-name"
                    aria-expanded={!closed}
                    onClick={() =>
                      setFolded((was) => {
                        const next = new Set(was);
                        if (next.has(server.id)) next.delete(server.id);
                        else next.add(server.id);
                        return next;
                      })
                    }
                  >
                    <span className="agent-group-tile">
                      <Icon
                        name={iconOf(server.id)}
                      />
                    </span>
                    <strong>{server.name}</strong>
                    {list.length > 0 && <Icon name={closed ? "arrow" : "chevron"} />}
                  </button>
                  <button
                    type="button"
                    className="wb-icon ghost"
                    aria-label={tr("New chat in {0}", [server.name])}
                    data-tip={tr("New chat")}
                    onClick={() => setAsking(server.id)}
                  >
                    <Icon name="plus" />
                  </button>
                </div>
                {!closed && list.length > 0 && (
                  <div className="agent-group-list">
                    {list.length > 0 && (
                      <List
                        variant="plain"
                        density="compact"
                        className="side-rows agent-chat-rows"
                      >
                        {list.slice(0, 30).map((one) => {
                          const on =
                            shown?.server === server.id &&
                            shownChat === one.id;
                          if (
                            renaming &&
                            renaming.server === server.id &&
                            renaming.id === one.id
                          ) {
                            return (
                              <li
                                key={one.id}
                                className="list-row agent-chat-renaming"
                              >
                                <input
                                  className="agent-chat-rename"
                                  autoFocus
                                  value={renaming.title}
                                  aria-label={tr("Chat name")}
                                  onChange={(event) =>
                                    setRenaming({
                                      ...renaming,
                                      title: event.target.value,
                                    })
                                  }
                                  onBlur={() => void saveName()}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") void saveName();
                                    if (event.key === "Escape")
                                      setRenaming(null);
                                  }}
                                />
                              </li>
                            );
                          }
                          return (
                            <ListRow
                              key={one.id}
                              className={`agent-chat-row ${dropAt === `c:${one.id}` ? "drop-here" : ""}`}
                              data-drop-chat={one.id}
                              data-chat-server={server.id}
                              onPointerDown={(event) =>
                                startDrag(event, server.id, one.id, ids)
                              }
                              selected={on}
                              onClick={() => go(server.id, one.id)}
                              mainProps={{
                                "aria-current": on || undefined,
                                "data-tip": one.title || undefined,
                              }}
                              leading={
                                one.busy ? (
                                  <span
                                    className="chat-spin"
                                    aria-label={tr("Working")}
                                  />
                                ) : (
                                  <AgentMark
                                    agent={
                                      one.id.startsWith(CODEX_CHAT)
                                        ? "codex"
                                        : one.agent
                                          ? `acp:${one.agent}`
                                          : "claude"
                                    }
                                  />
                                )
                              }
                              title={one.title || tr("New chat")}
                              meta={
                                one.agent ? (
                                  <small className="agent-chat-tag">
                                    {agentNames[one.agent] ?? one.agent}
                                  </small>
                                ) : undefined
                              }
                              actions={
                                <>
                                  <button
                                    type="button"
                                    className="wb-icon ghost"
                                    aria-label={tr("Rename {0}", [
                                      one.title || tr("New chat"),
                                    ])}
                                    data-tip={tr("Rename")}
                                    onClick={() =>
                                      setRenaming({
                                        server: server.id,
                                        id: one.id,
                                        title: one.title,
                                      })
                                    }
                                  >
                                    <Icon name="pencil" />
                                  </button>
                                  <button
                                    type="button"
                                    className="wb-icon ghost danger"
                                    aria-label={tr("Delete {0}", [
                                      one.title || tr("New chat"),
                                    ])}
                                    data-tip={tr("Delete")}
                                    disabled={one.busy}
                                    onClick={() =>
                                      void remove(server.id, one.id, one.title)
                                    }
                                  >
                                    <Icon name="trash" />
                                  </button>
                                </>
                              }
                            />
                          );
                        })}
                      </List>
                    )}
                  </div>
                )}
              </section>
            );
          })}
      </div>
    </aside>
  );
  return (
    <div
      className={compact ? "agent-home compact" : "agent-home with-split"}
      style={compact ? undefined : widthVar("--side-w", sidePane.width)}
    >
      <NewChatDialog
        open={asking !== null}
        servers={servers}
        server={asking ?? ""}
        onCreate={create}
        onClose={() => setAsking(null)}
      />
      {(!compact || listOpen) && side}
      {!compact && (
        <Splitter
          pane={sidePane}
          side="left"
          label={tr("Resize the conversation list")}
        />
      )}
      {!(compact && listOpen) && (
        <section className="agent-main">
          {shown && current && (
            <>
              {isSharedRef(current.id) && (
                <p className="agent-shared-note muted">
                  {tr(
                    "Your own agent account works on this teammate's server. It can do only what your team role allows, and the host approves every change.",
                  )}
                </p>
              )}
              <div className="agent-main-row">
                <AgentPage
                  key={`${shown.server}:${shown.session}:${shown.serial}`}
                  server={{ id: current.id, name: current.name }}
                  startSession={shown.session}
                  onNewChat={() => setAsking(current.id)}
                  onRecovered={(id) => go(current.id, id)}
                  onAgent={(agent, model) => switchAgent(current.id, agent, model)}
                  listHidden
                  onSessionsChanged={load}
                  onError={onError}
                  confirm={confirm}
                  webAdmin={webAdmin}
                  quiet={compact}
                  head={compact ? (
                    <button
                      type="button"
                      className="agent-chat-title"
                      aria-label={tr("Conversations")}
                      data-tip={tr("Conversations")}
                      onClick={() => setListOpen(true)}
                    >
                      <strong>{chatTitle || tr("New chat")}</strong>
                      <Icon name="chevron" />
                    </button>
                  ) : (
                    <span
                      className="agent-main-name"
                      data-tip={current.detail || undefined}
                    >
                      <Icon
                        name={iconOf(current.id)}
                      />
                      <strong>{current.name}</strong>
                    </span>
                  )}
                  tools={
                    compact ? (
                      <span className="agent-main-tools">
                        <button
                          type="button"
                          className="wb-icon ghost"
                          aria-label={tr("New chat")}
                          data-tip={tr("New chat")}
                          onClick={() => setAsking(current.id)}
                        >
                          <Icon name="plus" />
                        </button>
                        {onClose && (
                          <button
                            type="button"
                            className="wb-icon ghost"
                            aria-label={tr("Close the agent")}
                            data-tip={tr("Close the agent")}
                            onClick={onClose}
                          >
                            <Icon name="close" />
                          </button>
                        )}
                      </span>
                    ) : (
                      <span className="agent-main-tools">
                        <button
                          type="button"
                          className={`wb-icon ghost ${panel ? "active" : ""}`}
                          aria-label={tr("Changes and files")}
                          data-tip={tr("Changes and files")}
                          aria-pressed={panel}
                          onClick={togglePanel}
                        >
                          <Icon name="panel-right" />
                        </button>
                      </span>
                    )
                  }
                />
                {panel && !compact && (
                  <AgentSidePanel key={current.id} server={current.id} />
                )}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
