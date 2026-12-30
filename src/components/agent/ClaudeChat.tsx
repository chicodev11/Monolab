import { tellProblem } from "../../lib/problem";
import { useChatDraft } from "../../lib/agent/chatDraft";
import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "../../lib/ipc";
import { useChatTail } from "../../lib/agent/chatTail";
import { chatRows, type ChatRow, type RowKind } from "../../lib/agent/chatRows";
import { tk, tr } from "../../lib/i18n";
import { codexUsage, applyLine, emptyChat, markAnswered, NEW_CHAT, settle, toolName, toolSummary, topicToMove, type ChatContext, type ChatItem, type ChatModel, type ChatTodo } from "../../lib/agent/claudeChat";
import { chatEntry, lastUsage, savedCodeMode, savedCompactAt, savedOwnSkills, useCompactAt, useOwnSkills, setChatEntry, startChatListener, useChatEntry } from "../../lib/agent/claudeChatStore";
import { NO_SERVER } from "../../lib/team/teamServers";
import { jumpToMap, spotOfLink } from "../../lib/map/mapJump";
import { useAgentScreen, withScreen } from "../../lib/agent/agentScreen";
import { turnChanges } from "../../lib/agent/turnChanges";
import { Icon } from "../ui/Icon";
import { DropdownMenu } from "../primitives";
import { ChangePreview, changeOf } from "./ChangePreview";
import { ChatPictures } from "./ChatPictures";
import { ScreenChip } from "./ScreenChip";
import { FAR_FROM_END, JumpDown, LongText, ToolGroup, WorkMark, workLabel, type WorkState } from "./ToolGroup";
import { changeOfItem, TurnChanges } from "./TurnChanges";
import { claudeUpdates, useClaudeUpdate } from "../../lib/agent/claudeUpdate";
import { AgentPicker } from "./AgentPicker";
import { fastBlocked, rememberClaudeVersion, rememberModel, savedModel, takesFast, takesUltracode } from "../../lib/agent/agentModels";
import { ServicesContext } from "../../lib/services";
import { saveEffort, savedEffort, savedMode, saveMode, type AgentMode } from "../../lib/agent/agentStart";

const ALLOW_ALL_SEEN_KEY = "monolab-agent-allow-all-warned";
const NEAR_LIMIT = 0.8;
const FAST_SEEN_KEY = "monolab-claude-fast-warned";
type Mode = AgentMode;
function remembered(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
type Starter = { icon: "puzzle" | "alert" | "gauge" | "sliders" | "wrench" | "shield"; title: string; prompt: string };
const MINECRAFT_STARTERS: Starter[] = [
  {
    icon: "wrench",
    title: tk("Set up the server"),
    prompt: "Help me set up this Minecraft server. Ask what kind of server I want (survival, minigames, creative, modded, with friends or public), then suggest plugins or mods and server.properties settings, explain each one, and install and change them only after I agree.",
  },
  {
    icon: "puzzle",
    title: tk("Make a plugin"),
    prompt: "I want a custom plugin (or mod) for this server. Ask me what it should do, then build it, add it to the server and tell me how to test it.",
  },
  {
    icon: "alert",
    title: tk("Find why it crashed"),
    prompt: "Read the latest crash reports and logs for this server, find the cause and tell me how to fix it. Don't change anything until I agree.",
  },
  {
    icon: "gauge",
    title: tk("Find the lag"),
    prompt: "Check the lag diagnosis, recent logs and settings for this server and tell me what is making it slow and what to change.",
  },
  {
    icon: "sliders",
    title: tk("Tune the settings"),
    prompt: "Review server.properties, the start options and the installed mods for this server and suggest settings that make it run better. Explain each change before making it.",
  },
  {
    icon: "shield",
    title: tk("Check security"),
    prompt: "Check this server's security: online-mode, whitelist, operators, exposed ports, RCON and query, and plugin permissions. List what is risky and how to fix it, and change nothing until I agree.",
  },
];
export type Engine = "claude" | "codex";
const TODO_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);
function untilText(at: number) {
  const left = Math.max(0, at * 1000 - Date.now());
  const minutes = Math.round(left / 60000);
  if (minutes < 60) return tr("in {0} min", [minutes]);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr("in {0} h {1} min", [hours, minutes % 60]);
  return tr("in {0} d {1} h", [Math.floor(hours / 24), hours % 24]);
}

function freshUsage(server: string) {
  const last = lastUsage(server)?.usage;
  if (!last) return undefined;
  const now = Date.now() / 1000;
  const reset = (limit?: { used: number; resetsAt: number }) =>
    limit && limit.resetsAt && limit.resetsAt < now ? { used: 0, resetsAt: 0 } : limit;
  return { ...last, fiveHour: reset(last.fiveHour), sevenDay: reset(last.sevenDay) };
}

export function ChatUsage({ server, engine, quiet = false, signedIn = false }: { server: string; engine: Engine; quiet?: boolean; signedIn?: boolean }) {
  const { model } = useChatEntry(server);
  const [limits, setLimits] = useState<ReturnType<typeof codexUsage>>([]);
  const initial = useRef(model.codexLimits);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (engine !== "codex" || !signedIn) return;
    let gone = false;
    const refresh = () => {
      void commands.codexLimits(server).then((result) => {
        const fresh = codexUsage(result);
        if (!gone && fresh.length) setLimits(fresh);
      }, () => undefined);
    };
    const first = window.setTimeout(refresh, 150);
    const timer = window.setInterval(refresh, 300000);
    const clock = window.setInterval(() => setNow(Date.now() / 1000), 30000);
    return () => { gone = true; window.clearTimeout(first); window.clearInterval(timer); window.clearInterval(clock); };
  }, [engine, server, signedIn]);
  useEffect(() => {
    if (model.codexLimits && model.codexLimits !== initial.current) setLimits(model.codexLimits);
  }, [model.codexLimits]);
  if (engine === "codex") {
    const visible = limits.filter((one) => signedIn && (!one.resetsAt || one.resetsAt > now) && (!quiet || one.used >= NEAR_LIMIT));
    return visible.length ? <span className="chat-usages">{visible.map((one, index) => (
      <UsageMeter key={index} label={one.minutes === 300 ? tr("5 h") : one.minutes === 10080 ? tr("7 d") : tr("{0} min", [one.minutes])} limit={one} />
    ))}</span> : null;
  }
  const usage = model.usage ?? freshUsage(server);
  const shown = (limit?: { used: number }) => limit && (!quiet || limit.used >= NEAR_LIMIT);
  if (!shown(usage?.fiveHour) && !shown(usage?.sevenDay)) return null;
  return (
    <span className="chat-usages">
      {usage?.fiveHour && shown(usage.fiveHour) && <UsageMeter label={tr("5 h")} limit={usage.fiveHour} />}
      {usage?.sevenDay && shown(usage.sevenDay) && <UsageMeter label={tr("7 d")} limit={usage.sevenDay} />}
    </span>
  );
}

function tokens(count: number) {
  return count >= 1000 ? `${Number((count / 1000).toFixed(1))}k` : String(count);
}

function ContextMeter({ server, chat, context, busy, engine }: { engine: Engine; server: string; chat: string | null; context?: ChatContext; busy: boolean }) {
  useEffect(() => {
    if (chat && !busy) void commands.claudeChatContext(chat).catch(() => undefined);
  }, [chat, busy]);
  if (!context || !context.max) return null;
  const percent = Math.min(100, Math.round((context.total * 100) / context.max));
  const used = context.categories.filter((one) => !one.deferred);
  const later = context.categories.filter((one) => one.deferred);
  const share = (count: number) => `${((count * 100) / context.max).toFixed(1)}%`;
  const ring = 2 * Math.PI * 7;
  return (
    <span className={"chat-context" + (percent >= 80 ? " warn" : "")}>
      <button type="button" className="icon-button chat-context-ring" aria-label={tr("Context {0}%", [percent])}>
        <svg viewBox="0 0 18 18" aria-hidden>
          <circle cx="9" cy="9" r="7" className="track" />
          <circle cx="9" cy="9" r="7" className="fill" strokeDasharray={`${(ring * percent) / 100} ${ring}`} />
        </svg>
      </button>
      <span className="chat-context-pop" role="tooltip">
        <span className="chat-context-head">
          <strong>{tr("Context")}</strong>
          <span>
            {tokens(context.total)}/{tokens(context.max)} ({percent}%)
          </span>
        </span>
        <span className="chat-context-bar">
          <span style={{ width: `${percent}%` }} />
        </span>
        <span className="chat-context-rows">
          {[...used].sort((a, b) => b.tokens - a.tokens).map((one) => (
            <span key={one.name} className="chat-context-row">
              <span>{engine === "codex" ? tr(one.name) : one.name}</span>
              <span>{share(one.tokens)}</span>
            </span>
          ))}
        </span>
        {later.length > 0 && (
          <>
            <span className="chat-context-note">{tr("Loaded when needed. Not counted in usage.")}</span>
            <span className="chat-context-rows">
              {later.map((one) => (
                <span key={one.name} className="chat-context-row">
                  <span>{engine === "codex" ? tr(one.name) : one.name}</span>
                  <span>{tokens(one.tokens)}</span>
                </span>
              ))}
            </span>
          </>
        )}
        {engine === "claude" && <ChatUsage server={server} engine="claude" />}
      </span>
    </span>
  );
}

function UsageMeter({ label, limit }: { label: string; limit: { used: number; resetsAt: number } }) {
  const percent = Math.round(limit.used * 100);
  return (
    <span className={"chat-usage" + (percent >= 90 ? " danger" : percent >= 70 ? " warn" : "")} data-tip={limit.resetsAt ? tr("Resets {0}", [untilText(limit.resetsAt)]) : undefined}>
      <span className="chat-usage-label">{label}</span>
      <span className="chat-usage-bar">
        <span style={{ width: `${Math.min(100, percent)}%` }} />
      </span>
      <span className="chat-usage-value">{percent}%</span>
    </span>
  );
}

type Picture = { mediaType: string; data: string; url: string };

function inline(source: string, base: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(((?:https?:\/\/|map:)[^)\s]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(source))) {
    if (match.index > last) out.push(source.slice(last, match.index));
    const key = `${base}-${n++}`;
    if (match[1]) out.push(<code key={key}>{match[1].slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={key}>{match[2].slice(2, -2)}</strong>);
    else if (match[3]) {
      const label = match[3].slice(1, match[3].indexOf("]"));
      const url = match[4];
      const spot = spotOfLink(url);
      if (spot) {
        out.push(
          <button key={key} type="button" className="chat-place" data-tip={tr("Open on the map")} onClick={() => jumpToMap(spot)}>
            <Icon name="map" />
            {label}
          </button>,
        );
      } else if (url.startsWith("map:")) out.push(label);
      else out.push(
        <a key={key} href={url} onClick={(event) => { event.preventDefault(); void openUrl(url).catch(tellProblem); }}>
          {label}
        </a>,
      );
    }
    last = pattern.lastIndex;
  }
  if (last < source.length) out.push(source.slice(last));
  return out;
}

function MarkdownBody({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let at = 0;
  let n = 0;
  while (at < lines.length) {
    const line = lines[at];
    const key = `b${n++}`;
    if (/^```/.test(line)) {
      const body: string[] = [];
      at += 1;
      while (at < lines.length && !/^```/.test(lines[at])) body.push(lines[at++]);
      at += 1;
      blocks.push(<LongText key={key} text={body.join("\n")} code />);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<p key={key} className="md-h">{inline(heading[2], key)}</p>);
      at += 1;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      while (at < lines.length && /^\s*\|/.test(lines[at])) {
        const cells = lines[at].trim().replace(/^\||\|$/g, "").split("|").map((one) => one.trim());
        if (!cells.every((one) => /^:?-{2,}:?$/.test(one))) rows.push(cells);
        at += 1;
      }
      const [first, ...rest] = rows;
      blocks.push(
        <div key={key} className="md-table">
          <table>
            {first && (
              <thead>
                <tr>{first.map((cell, index) => <th key={index}>{inline(cell, `${key}h${index}`)}</th>)}</tr>
              </thead>
            )}
            <tbody>
              {rest.map((row, y) => (
                <tr key={y}>{row.map((cell, x) => <td key={x}>{inline(cell, `${key}-${y}-${x}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const rows: ReactNode[] = [];
      while (at < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[at])) {
        rows.push(<li key={`${key}-${at}`}>{inline(lines[at].replace(/^\s*([-*]|\d+\.)\s+/, ""), `${key}-${at}`)}</li>);
        at += 1;
      }
      blocks.push(ordered ? <ol key={key}>{rows}</ol> : <ul key={key}>{rows}</ul>);
      continue;
    }
    if (!line.trim()) {
      at += 1;
      continue;
    }
    const para: string[] = [];
    while (at < lines.length && lines[at].trim() && !/^```|^#{1,4}\s|^\s*([-*]|\d+\.)\s+|^\s*\|/.test(lines[at])) para.push(lines[at++]);
    blocks.push(<p key={key}>{inline(para.join("\n"), key)}</p>);
  }
  return <div className="md">{blocks}</div>;
}

export const Markdown = memo(MarkdownBody);

function toolState(item: ToolItem, live: boolean): WorkState {
  if (item.result === undefined) return live ? "run" : "cut";
  return item.failed ? "bad" : "ok";
}

function ToolRowBody({ item, live }: { item: ToolItem; live: boolean }) {
  const [open, setOpen] = useState(false);
  const summary = toolSummary(item.name, item.input);
  const state = toolState(item, live);
  return (
    <details className={`chat-tool ${state}`} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <WorkMark state={state} />
        <strong>{toolName(item.name)}</strong>
        {summary && <span className="chat-tool-what">{summary}</span>}
        <Icon name="chevron" />
      </summary>
      {open && (
        <div className="chat-tool-body">
          <LongText text={typeof item.input.code === "string" ? item.input.code : JSON.stringify(item.input, null, 2)} />
          {item.result !== undefined && <LongText className="chat-tool-result" text={item.result.length > 6000 ? `${item.result.slice(0, 6000)}\n…` : item.result || tr("(no results)")} />}
        </div>
      )}
    </details>
  );
}

function kindOf(item: ChatItem): RowKind {
  switch (item.kind) {
    case "tool":
      return TODO_TOOLS.has(item.name) ? "hidden" : item.name === "AskUserQuestion" ? "own" : "work";
    case "permission":
      return item.answer && item.tool !== "AskUserQuestion" ? "work" : "own";
    case "assistant":
      return item.text.trim() ? "own" : "hidden";
    default:
      return "own";
  }
}

function doneWork(item: ChatItem) {
  if (item.kind !== "tool" || item.name === "Poll") return [];
  return [{ said: typeof item.input.description === "string" ? item.input.description : "", name: toolName(item.name) }];
}

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };

const ToolRow = memo(ToolRowBody);

function codexRequestText(input: Record<string, unknown>) {
  if (typeof input.command === "string" && !input.network) return [input.cwd, input.command].filter(Boolean).join("\n");
  if (Array.isArray(input.changes) && input.changes.length && !input.grantRoot)
    return input.changes.map((one) => [one.kind?.type, one.path, one.diff].filter(Boolean).join("\n")).join("\n\n");
  return JSON.stringify(input, null, 2);
}

function PermissionCard({
  item,
  onAnswer,
}: {
  item: Extract<ChatItem, { kind: "permission" }>;
  onAnswer: (answer: "allow" | "always" | "deny", input?: Record<string, unknown>) => void;
}) {
  const questions = item.tool === "AskUserQuestion" && Array.isArray(item.input.questions) ? (item.input.questions as Question[]) : null;
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string | undefined>>({});
  const done = Boolean(item.answer);

  if (questions) {
    const chosen = (question: string) => [...(picked[question] ?? []), ...(typed[question]?.trim() ? [typed[question]!.trim()] : [])];
    if (done) {
      return (
        <div className={`chat-answered ${item.answer === "deny" ? "denied" : ""}`}>
          <Icon name={item.answer === "deny" ? "ban" : "check"} />
          <span>{questions.map((one) => [one.question, chosen(one.question).join(", ")].filter(Boolean).join(" ")).join(" · ")}</span>
        </div>
      );
    }
    const ready = questions.every((one) => chosen(one.question).length > 0);
    return (
      <div className="chat-ask">
        {questions.map((one) => (
          <div key={one.question} className="chat-question">
            <strong>{one.question}</strong>
            <div className="chat-options">
              {one.options.map((option) => {
                const on = (picked[one.question] ?? []).includes(option.label);
                return (
                  <button
                    key={option.label}
                    className={`chat-option ${on ? "on" : ""}`}
                    onClick={() => {
                      setPicked((was) => {
                        const now = was[one.question] ?? [];
                        const next = one.multiSelect ? (on ? now.filter((label) => label !== option.label) : [...now, option.label]) : [option.label];
                        return { ...was, [one.question]: next };
                      });
                      if (!one.multiSelect) setTyped((was) => ({ ...was, [one.question]: undefined }));
                    }}
                  >
                    <span>{option.label}</span>
                    {option.description && <small>{option.description}</small>}
                  </button>
                );
              })}
              {typed[one.question] === undefined ? (
                <button
                  className="chat-option chat-option-other"
                  onClick={() => {
                    setTyped((was) => ({ ...was, [one.question]: "" }));
                    if (!one.multiSelect) setPicked((was) => ({ ...was, [one.question]: [] }));
                  }}
                >
                  <span>{tr("Other")}</span>
                  <small>{tr("Type your own answer")}</small>
                </button>
              ) : (
                <input
                  className="chat-option-input"
                  autoFocus
                  value={typed[one.question]}
                  placeholder={tr("Type your own answer")}
                  onChange={(event) => setTyped((was) => ({ ...was, [one.question]: event.target.value }))}
                />
              )}
            </div>
          </div>
        ))}
          <div className="chat-ask-actions">
            <button className="button ghost small" onClick={() => onAnswer("deny")}>{tr("Skip")}</button>
            <button
              className="button primary small"
              disabled={!ready} data-tip={(!ready) ? tr("Answer every question first.") : undefined}
              onClick={() => {
                const answers = Object.fromEntries(questions.map((one) => [one.question, chosen(one.question).join(", ")]));
                onAnswer("allow", { ...item.input, answers });
              }}
            >
              {tr("Answer")}
            </button>
          </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className={`chat-answered ${item.answer === "deny" ? "denied" : ""}`}>
        <Icon name={item.answer === "deny" ? "ban" : "shield-check"} />
        <span>
          {toolName(item.title || item.tool)} · {item.answer === "deny" ? tr("Denied") : item.answer === "always" ? tr("Allowed for this conversation") : tr("Allowed")}
        </span>
      </div>
    );
  }
  const summary = item.requestId.startsWith("codex-") ? codexRequestText(item.input) : toolSummary(item.tool, item.input);
  const change = item.requestId.startsWith("codex-") ? null : changeOf(item.tool, item.input);
  return (
    <div className="chat-ask">
      <div className="chat-ask-head">
        <Icon name="shield" />
        <div>
          <strong>{tr("Allow {0}?", [toolName(item.title || item.tool)])}</strong>
          {item.description && <p>{item.description}</p>}
        </div>
      </div>
      {change ? <ChangePreview change={change} /> : summary && <pre className="chat-ask-what">{summary}</pre>}
      <div className="chat-ask-actions">
        <button className="button ghost small" onClick={() => onAnswer("deny")}>{tr("Deny")}</button>
        {item.suggestions.length > 0 && (
          <button className="button secondary small" onClick={() => onAnswer("always")}>{tr("Allow for this conversation")}</button>
        )}
        <button className="button primary small" onClick={() => onAnswer("allow")}>{tr("Allow")}</button>
      </div>
    </div>
  );
}

export function ChatStarters({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="chat-starters">
      {MINECRAFT_STARTERS.map((one) => (
        <button key={one.title} className="chat-starter" onClick={() => onPick(one.prompt)}>
          <Icon name={one.icon} />
          <span>{tr(one.title)}</span>
        </button>
      ))}
    </div>
  );
}

export function TodoPanel({ todos, live }: { todos: ChatTodo[]; live: boolean }) {
  const [open, setOpen] = useState(true);
  const done = todos.filter((one) => one.status === "completed").length;
  const now = todos.find((one) => one.status === "in_progress");
  return (
    <div className="chat-todos">
      <button className="chat-todos-head" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <Icon name="list" />
        <strong>{now ? now.activeForm || now.content : tr("Todo list")}</strong>
        <span className="chat-todos-count">{done}/{todos.length}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <ul>
          {todos.map((one, index) => (
            <li key={index} className={one.status}>
              <span className="chat-todo-mark">{one.status === "in_progress" ? (live ? <span className="chat-spin" /> : <Icon name="pause" />) : one.status === "completed" ? <Icon name="check" /> : <i />}</span>
              <span>{one.content}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ClaudeChat({
  server,
  engine,
  session,
  seed,
  onError,
  onLogin,
  onAgent,
}: {
  server: { id: string; name: string };
  engine: Engine;
  session: string;
  seed?: { serial: number; text: string } | null;
  onError: (message: string) => void;
  onLogin: () => void;
  onAgent: (agent: string, model?: string) => void;
}) {
  const { model, chatId: chat, ended } = useChatEntry(server.id);
  const setModel = useCallback(
    (change: ChatModel | ((was: ChatModel) => ChatModel)) =>
      setChatEntry(server.id, (now) => ({ model: typeof change === "function" ? change(now.model) : change })),
    [server.id],
  );
  const who = engine === "codex" ? "Codex" : "Claude";
  const screen = useAgentScreen(server.id);
  const changes = useMemo(
    () => turnChanges(model.items.map((item) => ({ starts: item.kind === "user", owner: item, change: () => (item.kind === "tool" && item.result !== undefined && !item.failed ? changeOfItem(item) : null) })), model.busy),
    [model.items, model.busy],
  );
  const [opening, setOpening] = useState(true);
  const { draft, setDraft, attached, setAttached, pictures, setPictures } = useChatDraft<Picture>(server.id, session, opening ? "" : (model.session ?? ""));
  const [dropping, setDropping] = useState(false);

  const attachPaths = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      try {
        const done = await commands.claudeAttachPaths(server.id, paths);
        setAttached((was) => [...was, ...done]);
      } catch (cause) {
        onError(String(cause));
      }
    },
    [onError, server.id, setAttached],
  );

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "over") setDropping(true);
        else if (event.payload.type === "drop") {
          setDropping(false);
          void attachPaths(event.payload.paths);
        } else setDropping(false);
      });
      if (gone) unlisten();
      else stop = unlisten;
    })();
    return () => {
      gone = true;
      stop?.();
    };
  }, [attachPaths]);

  const pickFiles = async () => {
    try {
      const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
      const chosen = await openDialog({ multiple: true, directory: false, title: tr("Files to send to {0}", [who]) });
      if (!chosen) return;
      await attachPaths(Array.isArray(chosen) ? chosen : [chosen]);
    } catch (cause) {
      onError(String(cause));
    }
  };
  const [mode, setMode] = useState<Mode>(() => savedMode(engine));
  const [pickedModel, setPickedModel] = useState(() => savedModel(engine));
  const [effort, setEffort] = useState(() => savedEffort(engine));
  const modeRef = useRef(mode);
  const modelRef = useRef(pickedModel);
  const effortRef = useRef(effort);
  const [fast, setFast] = useState(false);
  const [ultra, setUltra] = useState(false);
  const boostRef = useRef({ fast: false, ultra: false });
  const running = useRef(`${savedCompactAt()}/false/false/${claudeUpdates()}/${savedOwnSkills()}`);
  const boost = useCallback((next: { fast?: boolean; ultra?: boolean }) => {
    boostRef.current = { ...boostRef.current, ...next };
    setFast(boostRef.current.fast);
    setUltra(boostRef.current.ultra);
  }, []);
  const adopt = useCallback(
    (state: { fast: boolean; ultra: boolean }) => {
      boost({ fast: state.fast, ultra: state.ultra });
      running.current = `${savedCompactAt()}/${state.fast}/${state.ultra}/${claudeUpdates()}/${savedOwnSkills()}`;
    },
    [boost],
  );
  const chatRef = useRef<string | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [far, setFar] = useState(false);
  const toEnd = () => {
    stick.current = true;
    list.current?.scrollTo({ top: list.current.scrollHeight });
  };
  const input = useRef<HTMLTextAreaElement | null>(null);

  const open = useCallback(
    async (target: string) => {
      setOpening(true);
      try {
        chatRef.current = null;
        setChatEntry(server.id, { chatId: null });
        let start = emptyChat;
        if (target) for (const line of await commands.claudeChatHistory(server.id, engine, target === "last" ? "" : target)) start = applyLine(start, line);
        setModel(settle(start));
        const id = await commands.claudeChatOpen(server.id, target, modeRef.current, modelRef.current, effortRef.current, engine, savedCodeMode(), savedCompactAt(), { ...boostRef.current, skills: savedOwnSkills() });
        chatRef.current = id;
        setChatEntry(server.id, { chatId: id, ended: false, engine });
        stick.current = true;
        input.current?.focus();
      } catch (cause) {
        onError(String(cause));
      } finally {
        setOpening(false);
      }
    },
    [engine, onError, server.id, setModel],
  );

  useEffect(() => {
    let gone = false;
    startChatListener();
    void (async () => {
      try {
        if (!session) {
          await Promise.resolve();
          if (gone) return;
          adopt({ fast: false, ultra: false });
          await open("");
          return;
        }
        const state = await commands.claudeChatState(server.id, engine, session === "last" ? "" : session);
        if (gone) return;
        adopt(state);
        if (engine === "codex" && state.id) {
          await Promise.all([
            commands.claudeChatModel(state.id, modelRef.current),
            commands.claudeChatEffort(state.id, effortRef.current),
            commands.claudeChatMode(state.id, modeRef.current),
          ]);
          if (gone) return;
        }
        if (state.id && chatEntry(server.id).chatId === state.id) {
          chatRef.current = state.id;
          setOpening(false);
          return;
        }
        if (state.id) {
          let start = emptyChat;
          for (const line of await commands.claudeChatHistory(server.id, engine, session === "last" ? "" : session)) start = applyLine(start, line);
          start = settle(start);
          for (const line of state.pending) start = applyLine(start, line);
          chatRef.current = state.id;
          setChatEntry(server.id, { chatId: state.id, model: start, ended: false, engine });
          setOpening(false);
        } else {
          await open(session);
        }
      } catch (cause) {
        onError(String(cause));
        setOpening(false);
      }
    })();
    return () => {
      gone = true;
    };
  }, [adopt, engine, onError, open, server.id, session]);

  useEffect(() => {
    if (model.version) rememberClaudeVersion(model.version);
  }, [model.version]);

  const compactAt = useCompactAt();
  const updates = useClaudeUpdate().done;
  const ownSkills = useOwnSkills();
  const wanted = `${compactAt}/${fast}/${ultra}/${updates}/${ownSkills}`;
  const working = model.tasks?.length ?? 0;
  useEffect(() => {
    if (running.current === wanted || model.busy || working || opening) return;
    running.current = wanted;
    const id = chatRef.current;
    if (engine !== "claude" || !id || ended) return;
    void (async () => {
      const state = await commands.claudeChatState(server.id, engine, model.session ?? "");
      const target = model.session || (state.id === id ? state.session : "");
      if (target) await open(target);
    })().catch((cause) => onError(String(cause)));
  }, [ended, engine, model.busy, model.session, onError, open, opening, server.id, wanted, working]);

  const blocked = fast ? fastBlocked(model.fastOff ?? "") : "";
  useEffect(() => {
    if (!blocked) return;
    boost({ fast: false });
    onError(blocked);
  }, [blocked, boost, onError]);

  const services = useContext(ServicesContext);
  const changeMode = async (next: string) => {
    const value = next as Mode;
    if (value === "bypassPermissions" && services && remembered(ALLOW_ALL_SEEN_KEY) !== "1") {
      const sure = await services.confirm(
        tr("Allow everything?"),
        engine === "codex"
          ? tr("Codex can then run any command anywhere on this computer without asking, including deleting files.")
          : tr("Claude can then start and stop servers, run commands and delete files without asking."),
        tr("Allow all"),
        true,
      );
      if (!sure) return;
      remember(ALLOW_ALL_SEEN_KEY, "1");
    }
    setMode(value);
    modeRef.current = value;
    saveMode(engine, value);
    if (chatRef.current) void commands.claudeChatMode(chatRef.current, value).catch((cause) => onError(String(cause)));
  };
  const changeModel = (next: string) => {
    boost({ fast: fast && takesFast(next), ultra: ultra && takesUltracode(next) });
    if (engine === "codex") changeEffort("default");
    setPickedModel(next);
    modelRef.current = next;
    rememberModel(engine, next);
    if (chatRef.current) void commands.claudeChatModel(chatRef.current, next).catch((cause) => onError(String(cause)));
  };

  const changeFast = async (on: boolean) => {
    if (on && services && remembered(FAST_SEEN_KEY) !== "1") {
      const sure = await services.confirm(
        tr("Turn on Fast?"),
        tr("Replies come up to 2.5x faster but cost twice as much. Fast is paid from your Claude usage credits, not from your plan."),
        tr("Turn on"),
      );
      if (!sure) return;
      remember(FAST_SEEN_KEY, "1");
    }
    boost({ fast: on });
  };

  const changeEffort = (next: string) => {
    setEffort(next);
    effortRef.current = next;
    saveEffort(next, engine);
    if (chatRef.current) void commands.claudeChatEffort(chatRef.current, next).catch((cause) => onError(String(cause)));
  };

  useEffect(() => {
    const box = list.current;
    if (box && stick.current) box.scrollTop = box.scrollHeight;
  }, [model]);

  const [sending, setSending] = useState(false);
  const hasDraft = Boolean(draft.trim() || pictures.length || attached.length);
  const removeQueued = async (key: string, edit: boolean) => {
    if (!chat || sending || (edit && hasDraft)) return;
    setSending(true);
    try {
      const raw = await commands.codexQueue(chat, key, "");
      if (!edit) return;
      const saved = JSON.parse(raw) as { text: string; attached: string[]; content: string | { source?: { media_type: string; data: string } }[] };
      setDraft(saved.text);
      setAttached(saved.attached);
      if (Array.isArray(saved.content)) setPictures(saved.content.flatMap(({ source }) => source ? [{
        mediaType: source.media_type, data: source.data, url: "data:" + source.media_type + ";base64," + source.data,
      }] : []));
      input.current?.focus();
    } catch (cause) {
      onError(String(cause));
    } finally {
      setSending(false);
    }
  };
  const send = async (text?: string, queue = false) => {
    if (sending) return;
    const typed = (text ?? draft).trim();
    if ((!typed && !pictures.length && !attached.length) || !chatRef.current) return;
    const said = attached.length
      ? `${typed}${typed ? "\n\n" : ""}Attached files (relative to the workspace):\n${attached.map((one) => `- ${one}`).join("\n")}`
      : typed;
    const words = text === undefined ? withScreen(said, screen) : said;
    const content =
      pictures.length === 0
        ? words
        : [
            ...pictures.map((one) => ({ type: "image", source: { type: "base64", media_type: one.mediaType, data: one.data } })),
            ...(words ? [{ type: "text", text: words }] : []),
          ];
    try {
      setSending(true);
      if (queue) await commands.codexQueue(chatRef.current, "", JSON.stringify({ text: typed, attached, content }));
      else await commands.claudeChatSend(chatRef.current, JSON.stringify(content));
      setDraft("");
      setPictures([]);
      setAttached([]);
      stick.current = true;
    } catch (cause) {
      onError(String(cause));
    } finally {
      setSending(false);
    }
  };

  const wasBusy = useRef(model.busy);
  useEffect(() => {
    const finished = wasBusy.current && !model.busy;
    wasBusy.current = model.busy;
    const move = finished && engine === "claude" ? topicToMove(model) : null;
    if (!move) return;
    void (async () => {
      await open("");
      if (!chatRef.current) return;
      setModel((was) => ({ ...was, items: [...was.items, { kind: "note", key: `moved-${move.key}`, text: tr("This looked like a new topic, so it continues in a new chat."), tone: "muted" }] }));
      await commands.claudeChatSend(chatRef.current, JSON.stringify(move.text)).catch((cause) => onError(String(cause)));
    })();
  }, [engine, model, onError, open, setModel]);

  const seeded = useRef(seed?.serial ?? 0);
  useEffect(() => {
    if (!seed || seed.serial === seeded.current) return;
    seeded.current = seed.serial;
    setDraft(seed.text);
    input.current?.focus();
  }, [seed, setDraft]);

  const answer = async (item: Extract<ChatItem, { kind: "permission" }>, choice: "allow" | "always" | "deny", changed?: Record<string, unknown>) => {
    if (!chatRef.current) return;
    try {
      await commands.claudeChatAnswer(
        chatRef.current,
        item.requestId,
        choice !== "deny",
        choice === "deny" ? null : JSON.stringify(changed ?? item.input),
        choice === "always" ? JSON.stringify(item.suggestions) : null,
        choice === "deny" ? "The user declined this from the Monolab app." : null,
      );
      setModel((was) => markAnswered(was, item.requestId, choice));
    } catch (cause) {
      onError(String(cause));
    }
  };

  const autoAnswered = useRef(new Set<string>());
  useEffect(() => {
    if (mode !== "bypassPermissions") return;
    for (const one of model.items) {
      if (one.kind !== "permission" || one.answer || one.tool === "AskUserQuestion" || autoAnswered.current.has(one.requestId)) continue;
      autoAnswered.current.add(one.requestId);
      void answer(one, "allow");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, model.items]);

  const stopReply = () => {
    if (!chatRef.current) return;
    void commands.claudeChatInterrupt(chatRef.current).then(
      () => setModel((was) => settle(was)),
      (cause) => onError(String(cause)),
    );
  };

  const onPaste = (event: ClipboardEvent) => {
    const all = [...event.clipboardData.items].filter((one) => one.kind === "file");
    const files = all.filter((one) => one.type.startsWith("image/")).map((one) => one.getAsFile());
    const others = all.filter((one) => !one.type.startsWith("image/")).map((one) => one.getAsFile());
    if (!files.length && !others.length) return;
    event.preventDefault();
    for (const file of others) {
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        void commands
          .claudeAttachBytes(server.id, file.name || "file", url.slice(url.indexOf(",") + 1))
          .then((done) => setAttached((was) => [...was, done]), (cause) => onError(String(cause)));
      };
      reader.readAsDataURL(file);
    }
    for (const file of files) {
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        const data = url.slice(url.indexOf(",") + 1);
        setPictures((was) => [...was, { mediaType: file.type, data, url }]);
      };
      reader.readAsDataURL(file);
    }
  };

  const waiting = model.items.some((one) => one.kind === "permission" && !one.answer);
  const modes: { value: Mode; label: string; icon: string }[] =
    engine === "codex"
      ? [
          { value: "default", label: tr("Ask for approval"), icon: "eye" },
          { value: "acceptEdits", label: tr("Edit the workspace"), icon: "file-pen" },
          { value: "bypassPermissions", label: tr("Full access"), icon: "shield-alert" },
        ]
      : [
          { value: "default", label: tr("Ask for approval"), icon: "hand" },
          { value: "acceptEdits", label: tr("Allow edits"), icon: "file-pen" },
          { value: "auto", label: tr("Approve for me"), icon: "shield-check" },
          { value: "bypassPermissions", label: tr("Full access"), icon: "shield-alert" },
        ];
  const empty = model.items.length === 0;
  const rows = useMemo(() => chatRows(model.items, kindOf), [model.items]);
  const tail = useChatTail(list, rows.length, chat ?? "");
  const drawRow = (row: ChatRow, last: boolean) => {
    if (!row.work.length) return drawItem(model.items[row.from]);
    const work = row.work.map((at) => model.items[at]);
    const live = model.busy && last;
    const newest = [...work].reverse().find((one) => one.kind === "tool");
    const shots = work.flatMap((one) => (one.kind === "tool" ? (one.pictures ?? []) : []));
    const parts = work.flatMap(doneWork);
    const now = live ? parts[parts.length - 1] : undefined;
    return (
      <>
        {work.length === 1 ? (
          drawItem(work[0])
        ) : (
          <ToolGroup label={now ? now.said || now.name : workLabel(parts.length ? parts : [{ said: "", name: tr("Permissions") }])} state={newest?.kind === "tool" ? toolState(newest, model.busy) : "ok"}>
            {() => work.map((one) => <Fragment key={one.key}>{drawItem(one)}</Fragment>)}
          </ToolGroup>
        )}
        {shots.length > 0 && <ChatPictures urls={shots} />}
      </>
    );
  };
  const drawItem = (item: ChatItem) => {
    switch (item.kind) {
      case "user":
        return (
          <div className="chat-user">
            <div className="chat-bubble">
            {item.pictures && <ChatPictures urls={item.pictures} />}
            {item.images > (item.pictures?.length ?? 0) && <span className="chat-pictures"><Icon name="image" />{tr("{0, plural, one {# image} other {# images}}", [item.images])}</span>}
            {item.text && <span>{item.text}</span>}
            {item.screen && <span className="chat-seen" data-tip={tr("What you were looking at")}><Icon name="eye" />{item.screen}</span>}
            </div>
          </div>
        );
      case "assistant":
        return (
          <div className={`chat-assistant ${item.streaming ? "streaming" : ""}`}>
            {item.text.trim() === NEW_CHAT ? <p className="muted">{tr("Moved to a new chat.")}</p> : <Markdown text={item.text} />}
          </div>
        );
      case "tool":
        return TODO_TOOLS.has(item.name) ? null : <ToolRow item={item} live={model.busy} />;
      case "summary":
        return (
          <details className="chat-summary">
            <summary>
              <Icon name="history" />
              <span>{tr("Earlier conversation summarized")}</span>
              <small>{tr("The chat got long, so Claude summarized the earlier part to keep going.")}</small>
              <Icon name="chevron" />
            </summary>
            <div className="chat-summary-body">
              <Markdown text={item.text} />
            </div>
          </details>
        );
      case "permission":
        return <PermissionCard item={item} onAnswer={(choice, changed) => void answer(item, choice, changed)} />;
      case "note":
        return (
          <div className={`chat-note ${item.tone}`}>
            <span>{item.text}</span>
            {item.login && (
              <button className="button secondary small" onClick={onLogin}>
                <Icon name="users" />
                {tr("Sign in")}
              </button>
            )}
          </div>
        );
    }
  };

  return (
    <div className="chat">
      <div
        className="chat-list"
        ref={list}
        onScroll={(event) => {
          const box = event.currentTarget;
          stick.current = tail.onScroll(box);
          setFar(box.scrollHeight - box.scrollTop - box.clientHeight > FAR_FROM_END);
        }}
        onLoadCapture={(event) => {
          const box = event.currentTarget;
          if (stick.current) box.scrollTop = box.scrollHeight;
        }}
      >
        {empty && !opening && (
          <div className="chat-hello">
            <Icon name="agent" />
            <strong>{server.id === NO_SERVER ? tr("What can I help with?") : tr("Chat with the {0} agent", [server.name])}</strong>
            {server.id !== NO_SERVER && <ChatStarters onPick={(prompt) => void send(prompt)} />}
          </div>
        )}
        {rows.slice(tail.from).map((row, index) => {
          const files = changes.get(row.to);
          return (
            <Fragment key={model.items[row.from].key}>
              {drawRow(row, tail.from + index === rows.length - 1)}
              {files && <TurnChanges files={files} server={server.id} />}
            </Fragment>
          );
        })}
        {model.busy && !waiting && (
          <div className="chat-thinking">
            <span className="chat-spin" />
            <span className="chat-thought">{model.thought || tr("Thinking…")}</span>
          </div>
        )}
        {!ended &&
          model.tasks?.map((one) => (
            <div key={one.id} className="chat-thinking">
              <span className="chat-spin" />
              <span className="chat-thought">{one.label || tr("Working in the background…")}</span>
              <button className="button secondary small" onClick={() => chatRef.current && void commands.claudeChatStopTask(chatRef.current, one.id).catch((cause) => onError(String(cause)))}>
                {tr("Stop")}
              </button>
            </div>
          ))}
      </div>
      <JumpDown shown={far} onClick={toEnd} />
      {ended ? (
        <div className="chat-ended">
          <span>{tr("This conversation has ended. Reopen it to pick up where you left off.")}</span>
          <button className="button primary small" onClick={() => void open(model.session || session || "last")}>{tr("Reopen")}</button>
        </div>
      ) : (
        <div className="chat-compose">
          {model.todos && model.todos.some((one) => one.status !== "completed") && <TodoPanel todos={model.todos} live={model.busy} />}
          {engine === "codex" && Boolean(model.queued?.length) && (
            <div className="codex-queue">
              {model.queued?.map((one) => (
                <div key={one.key}>
                  <Icon name="clock" />
                  <span data-tip={one.text}>{one.text || tr("Attachments")}</span>
                  <button className="icon-button" disabled={sending || hasDraft} aria-label={tr("Edit queued message")} data-tip={hasDraft ? tr("Clear the draft before editing a queued message.") : tr("Edit queued message")} onClick={() => void removeQueued(one.key, true)}><Icon name="pencil" /></button>
                  <button className="icon-button" disabled={sending} aria-label={tr("Remove from queue")} data-tip={tr("Remove from queue")} onClick={() => void removeQueued(one.key, false)}><Icon name="close" /></button>
                </div>
              ))}
            </div>
          )}
          {dropping && <div className="chat-drop">{tr("Drop here to send files to {0}", [who])}</div>}
          {(screen || pictures.length > 0 || attached.length > 0) && (
            <div className="chat-attached">
              {screen && <ScreenChip screen={screen} />}
              {attached.map((one, index) => (
                <span key={one} className="chat-file" data-tip={one} data-agent-path={one} data-agent-server={server.id} data-agent-work>
                  <Icon name="file" />
                  <span>{one.replace(/^attachments\//, "")}</span>
                  <button aria-label={tr("Remove")} onClick={() => setAttached((was) => was.filter((_, at) => at !== index))}>
                    <Icon name="close" />
                  </button>
                </span>
              ))}
              {pictures.map((one, index) => (
                <span key={one.url.slice(-24) + index} className="chat-thumb">
                  <img src={one.url} alt="" />
                  <button aria-label={tr("Remove")} onClick={() => setPictures((was) => was.filter((_, at) => at !== index))}>
                    <Icon name="close" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="chat-input">
            <textarea
              ref={input}
              rows={1}
              value={draft}
              disabled={!chat || opening} readOnly={sending}
              placeholder={opening ? tr("Opening…") : tr("How can I help?")}
              onChange={(event) => setDraft(event.target.value)}
              onPaste={onPaste}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(undefined, engine === "codex" && model.busy && (event.ctrlKey || event.metaKey));
                }
              }}
            />
            <div className="chat-bar">
              <button
                className="icon-button chat-clip"
                type="button"
                aria-label={tr("Attach files")}
                data-tip={tr("Attach files")}
                disabled={!chat}
                onClick={() => void pickFiles()}
              >
                <Icon name="plus" />
              </button>
              <AgentPicker server={server.id} agent={engine} model={pickedModel} onModel={changeModel} effort={effort} onEffort={changeEffort} fast={fast} onFast={(on) => void changeFast(on)} ultra={ultra} onUltra={(on) => boost({ ultra: on })} onAgent={onAgent} />
              <DropdownMenu
                align="start"
                side="top"
                mark="dot"
                trigger={
                  <button
                    type="button"
                    className={"icon-button chat-mode" + (mode === "bypassPermissions" ? " warn" : "")}
                    aria-label={tr("Permissions")}
                    data-tip={modes.find((one) => one.value === mode)?.label}
                  >
                    <Icon name={modes.find((one) => one.value === mode)?.icon ?? "shield"} />
                  </button>
                }
                items={modes.map((one) => ({
                  label: one.label,
                  icon: one.icon,
                  checked: one.value === mode,
                  warn: one.value === "bypassPermissions",
                  onSelect: () => void changeMode(one.value),
                }))}
              />
              <span className="chat-bar-gap" />
              <ContextMeter engine={engine} server={server.id} chat={chat} context={model.context} busy={model.busy} />
              {engine === "codex" && model.busy && hasDraft && (
                <>
                  <button className="button secondary small chat-send" disabled={sending} aria-label={tr("Send after this reply")} data-tip={tr("Send after this reply (Ctrl+Enter)")} onClick={() => void send(undefined, true)}><Icon name="clock" /></button>
                  <button className="button primary small chat-send" disabled={sending} aria-label={tr("Send now")} data-tip={tr("Send now")} onClick={() => void send()}><Icon name="arrow-up" /></button>
                </>
              )}
              {model.busy ? (
                <button className="button secondary small chat-send" onClick={stopReply} aria-label={tr("Stop")} data-tip={tr("Stop the current reply")}>
                  <Icon name="stop" />
                </button>
              ) : (
                <button className="button primary small chat-send" aria-label={tr("Send")} disabled={sending || !chat || (!draft.trim() && !pictures.length && !attached.length)} data-tip={(!chat || (!draft.trim() && !pictures.length && !attached.length)) ? (!chat ? tr("Choose a chat first.") : tr("Type a message first.")) : undefined} onClick={() => void send()}>
                  <Icon name="arrow-up" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
