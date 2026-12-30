import { splitScreen } from "./agentScreen";
import { tr } from "../i18n";

export type ChatItem =
  | { kind: "user"; key: string; text: string; images: number; pictures?: string[]; screen?: string }
  | { kind: "assistant"; key: string; text: string; streaming: boolean }
  | { kind: "tool"; key: string; id: string; name: string; input: Record<string, unknown>; result?: string; failed?: boolean; pictures?: string[]; original?: string }
  | {
      kind: "permission";
      key: string;
      requestId: string;
      tool: string;
      title: string;
      description: string;
      input: Record<string, unknown>;
      suggestions: unknown[];
      answer?: "allow" | "always" | "deny";
    }
  | { kind: "note"; key: string; text: string; tone: "muted" | "danger"; login?: boolean }
  | { kind: "summary"; key: string; text: string };

export type ChatTodo = { content: string; activeForm: string; status: "pending" | "in_progress" | "completed"; id?: string; call?: string };

type ChatLimit = { used: number; resetsAt: number };
export function codexUsage(raw: unknown) {
  if (!isObject(raw)) return [];
  return [raw.primary, raw.secondary].flatMap((limit) => {
    if (!isObject(limit) || typeof limit.usedPercent !== "number" || typeof limit.windowDurationMins !== "number") return [];
    return [{ minutes: limit.windowDurationMins, used: limit.usedPercent / 100, resetsAt: typeof limit.resetsAt === "number" ? limit.resetsAt : 0 }];
  });
}

export type ChatUsage = { fiveHour?: ChatLimit; sevenDay?: ChatLimit; status?: string };

type ChatContextPart = { name: string; tokens: number; deferred: boolean; kind: string };
export type ChatContext = { categories: ChatContextPart[]; total: number; max: number };

export type ChatModel = {
  items: ChatItem[];
  usage?: ChatUsage;
  queued?: { key: string; text: string }[];
  codexLimits?: ReturnType<typeof codexUsage>;
  context?: ChatContext;
  busy: boolean;
  model: string;
  serial: number;
  session?: string;
  version?: string;
  todos?: ChatTodo[];
  thought?: string;
  tasks?: ChatTask[];
  fastOff?: string;
};
export type ChatTask = { id: string; label: string };

export const NEW_CHAT = "[new-chat]";

export function topicToMove(model: ChatModel): { key: string; text: string } | null {
  if (model.busy) return null;
  let at = model.items.length - 1;
  while (at >= 0 && model.items[at].kind !== "assistant") at -= 1;
  const reply = model.items[at];
  if (reply?.kind !== "assistant" || reply.text.trim() !== NEW_CHAT) return null;
  const asked = model.items.slice(0, at).filter((one) => one.kind === "user");
  const last = asked.at(-1);
  if (asked.length < 2 || last?.kind !== "user" || last.images || !last.text.trim()) return null;
  return { key: reply.key, text: last.text };
}

export const emptyChat: ChatModel = { items: [], busy: false, model: "", serial: 0 };

const SUMMARY_START = "This session is being continued from a previous conversation";
const INTERRUPTED = "[Request interrupted by user";

function todosOf(input: unknown): ChatTodo[] | undefined {
  if (!isObject(input) || !Array.isArray(input.todos)) return undefined;
  return input.todos.filter(isObject).map((one) => ({
    content: text(one.content),
    activeForm: text(one.activeForm),
    status: one.status === "completed" || one.status === "in_progress" ? one.status : "pending",
  }));
}

function withTask(todos: ChatTodo[] | undefined, name: string, input: unknown, call: string): ChatTodo[] | undefined {
  if (!isObject(input)) return todos;
  if (name === "TaskCreate") {
    const kept = todos?.some((one) => one.status !== "completed") ? todos : [];
    return [...kept, { content: text(input.subject), activeForm: text(input.activeForm) || text(input.subject), status: "pending", call }];
  }
  const id = String(input.taskId ?? "");
  if (input.status === "deleted") return todos?.filter((one) => one.id !== id);
  const status = input.status === "completed" || input.status === "in_progress" || input.status === "pending" ? input.status : undefined;
  return todos?.map((one) =>
    one.id !== id ? one : { ...one, status: status ?? one.status, content: text(input.subject) || one.content, activeForm: text(input.activeForm) || one.activeForm },
  );
}

const THOUGHT_MOST = 160;

export function thoughtLine(summary: string): string {
  const last = summary.split(/\n+/).map((one) => one.replace(/[*_`#]/g, "").trim()).filter(Boolean).at(-1) ?? "";
  const first = /^.+?[.!?。](?=\s|$)/.exec(last)?.[0] ?? last;
  return first.length > THOUGHT_MOST ? `${first.slice(0, THOUGHT_MOST)}…` : first;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((one) => (isObject(one) ? (one.type === "text" ? text(one.text) : one.type === "image" ? "[image]" : "") : ""))
    .filter(Boolean)
    .join("\n");
}

const PICTURE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function pictureOf(block: Json): string {
  const source = isObject(block.source) ? block.source : {};
  const kind = text(source.media_type);
  const data = text(source.data);
  return data && PICTURE_TYPES.has(kind) ? `data:${kind};base64,${data}` : "";
}

function picturesOf(content: unknown): string[] {
  return Array.isArray(content) ? content.filter(isObject).filter((one) => one.type === "image").map(pictureOf).filter(Boolean) : [];
}

function userItem(key: string, said: string, images: number, pictures: string[]): ChatItem {
  const { text: words, screen } = splitScreen(said);
  return { kind: "user", key, text: words, images, ...(pictures.length ? { pictures } : {}), ...(screen ? { screen } : {}) };
}

function looksLikeLogin(message: string) {
  return /\/login|log ?in|not logged|api key|authenticat|OAuth/i.test(message);
}

export function applyLine(model: ChatModel, line: string): ChatModel {
  let message: Json;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed)) return model;
    message = parsed;
  } catch {
    return model;
  }
  const items = [...model.items];
  let serial = model.serial;
  const key = () => `c${++serial}`;
  let { busy, model: name, session, version, todos, thought } = model;
  let usage = model.usage;
  let codexLimits = model.codexLimits;
  let context = model.context;
  let { tasks, fastOff } = model;

  switch (message.type) {
    case "system": {
      if (message.subtype === "init") {
        name = text(message.model) || name;
        session = text(message.session_id) || session;
        version = text(message.claude_code_version) || version;
        busy = true;
      }
      if (message.subtype === "background_tasks_changed" && Array.isArray(message.tasks))
        tasks = message.tasks.filter(isObject).map((one) => ({ id: text(one.task_id), label: text(one.description) }));
      break;
    }
    case "user": {
      const body = isObject(message.message) ? message.message : {};
      const content = body.content;
      if (typeof content === "string" || (Array.isArray(content) && content.some((one) => isObject(one) && one.type === "text"))) thought = undefined;
      const whole = typeof content === "string" ? content : Array.isArray(content) ? content.map((one) => (isObject(one) && one.type === "text" ? text(one.text) : "")).join("\n") : "";
      if (message.isCompactSummary === true || whole.trimStart().startsWith(SUMMARY_START)) {
        items.push({ kind: "summary", key: key(), text: whole.trim() });
        break;
      }
      if (whole.trimStart().startsWith(INTERRUPTED)) {
        busy = false;
        for (let at = 0; at < items.length; at += 1) {
          const one = items[at];
          if (one.kind === "assistant" && one.streaming) items[at] = { ...one, streaming: false };
        }
        items.push({ kind: "note", key: key(), text: tr("Stopped."), tone: "muted" });
        break;
      }
      if (typeof content === "string") {
        if (content.trimStart().startsWith("<task-notification>")) break;
        if (content.trim()) items.push(userItem(key(), content, 0, []));
        busy = true;
        break;
      }
      if (!Array.isArray(content)) break;
      const words: string[] = [];
      let images = 0;
      let said = false;
      const outcome = message.tool_use_result ?? message.toolUseResult;
      const original = isObject(outcome) && typeof outcome.originalFile === "string" ? outcome.originalFile : undefined;
      for (const block of content) {
        if (!isObject(block)) continue;
        if (block.type === "tool_result") {
          const id = text(block.tool_use_id);
          const at = items.findIndex((one) => one.kind === "tool" && one.id === id);
          if (todos?.some((one) => one.call === id)) {
            const number = /#(\d+)/.exec(resultText(block.content))?.[1];
            todos = number && block.is_error !== true ? todos.map((one) => (one.call === id ? { ...one, id: number } : one)) : todos.filter((one) => one.call !== id);
          }
          if (at >= 0) {
            const tool = items[at] as Extract<ChatItem, { kind: "tool" }>;
            const pictures = picturesOf(block.content);
            items[at] = {
              ...tool,
              result: resultText(block.content),
              failed: block.is_error === true,
              ...(pictures.length ? { pictures } : {}),
              ...(original !== undefined && tool.name === "Write" ? { original } : {}),
            };
          }
        } else if (block.type === "text") {
          words.push(text(block.text));
          said = true;
        } else if (block.type === "image") {
          images += 1;
          said = true;
        }
      }
      if (said) {
        const joined = words.join("\n").trim();
        if (!/^<[a-z-]+>/.test(joined) || images) {
          items.push(userItem(key(), joined, images, picturesOf(content)));
          busy = true;
        }
      }
      break;
    }
    case "stream_event": {
      const event = isObject(message.event) ? message.event : {};
      if (event.type === "content_block_delta" && isObject(event.delta) && event.delta.type === "text_delta") {
        const piece = text(event.delta.text);
        const last = items[items.length - 1];
        if (last?.kind === "assistant" && last.streaming) items[items.length - 1] = { ...last, text: last.text + piece };
        else items.push({ kind: "assistant", key: key(), text: piece, streaming: true });
      }
      break;
    }
    case "assistant": {
      const body = isObject(message.message) ? message.message : {};
      name = text(body.model) || name;
      const content = Array.isArray(body.content) ? body.content : [];
      for (const block of content) {
        if (!isObject(block)) continue;
        if (block.type === "thinking") {
          thought = thoughtLine(text(block.thinking)) || thought;
        } else if (block.type === "text") {
          const full = text(block.text);
          const at = items.findIndex((one) => one.kind === "assistant" && one.streaming);
          if (at >= 0) items[at] = { ...(items[at] as Extract<ChatItem, { kind: "assistant" }>), text: full, streaming: false };
          else if (full.trim()) items.push({ kind: "assistant", key: key(), text: full, streaming: false });
        } else if (block.type === "tool_use") {
          const id = text(block.id);
          if (block.name === "TodoWrite") todos = todosOf(block.input) ?? todos;
          if (!items.some((one) => one.kind === "tool" && one.id === id)) {
            if (block.name === "TaskCreate" || block.name === "TaskUpdate") todos = withTask(todos, block.name, block.input, id);
            items.push({ kind: "tool", key: key(), id, name: text(block.name), input: isObject(block.input) ? block.input : {} });
          }
        }
      }
      break;
    }
    case "control_request": {
      const request = isObject(message.request) ? message.request : {};
      if (request.subtype !== "can_use_tool") break;
      const requestId = text(message.request_id);
      if (items.some((one) => one.kind === "permission" && one.requestId === requestId)) break;
      items.push({
        kind: "permission",
        key: key(),
        requestId,
        tool: text(request.tool_name),
        title: text(request.display_name) || text(request.tool_name),
        description: text(request.description),
        input: isObject(request.input) ? request.input : {},
        suggestions: Array.isArray(request.permission_suggestions) ? request.permission_suggestions : [],
      });
      break;
    }
    case "monolab_fast": {
      fastOff = text(message.reason) || undefined;
      break;
    }
    case "result": {
      fastOff = text(message.fast_mode_disabled_reason) || undefined;
      busy = false;
      thought = undefined;
      for (let at = 0; at < items.length; at += 1) {
        const one = items[at];
        if (one.kind === "permission" && !one.answer && one.requestId.startsWith("codex-")) items[at] = { ...one, answer: "deny" };
        if (one.kind === "assistant" && one.streaming) items[at] = { ...one, streaming: false };
      }
      if (message.is_error === true || (message.subtype && message.subtype !== "success")) {
        const said = text(message.result) || (Array.isArray(message.errors) ? message.errors.map(text).join("\n") : "") || text(message.subtype);
        if (said) items.push({ kind: "note", key: key(), text: said, tone: "danger", login: looksLikeLogin(said) });
      }
      break;
    }
    case "rate_limit_event": {
      const info = isObject(message.rate_limit_info) ? message.rate_limit_info : {};
      const windows = isObject(info.unifiedWindows) ? info.unifiedWindows : {};
      const limit = (value: unknown): ChatLimit | undefined =>
        isObject(value) && typeof value.utilization === "number"
          ? { used: value.utilization, resetsAt: typeof value.resetsAt === "number" ? value.resetsAt : 0 }
          : undefined;
      usage = {
        fiveHour: limit(windows.five_hour) ?? usage?.fiveHour,
        sevenDay: limit(windows.seven_day) ?? usage?.sevenDay,
        status: text(info.status) || usage?.status,
      };
      break;
    }
    case "codex_queue":
      return { ...model, queued: Array.isArray(message.items) ? message.items.filter(isObject).map((one) => ({ key: text(one.key), text: text(one.text) })) : [] };
    case "codex_limits": {
      codexLimits = codexUsage(message.limits);
      break;
    }
    case "monolab_context": {
      const parts = Array.isArray(message.categories) ? message.categories.filter(isObject) : [];
      context = {
        categories: parts.map((one) => ({
          name: text(one.name),
          tokens: typeof one.tokens === "number" ? one.tokens : 0,
          deferred: one.deferred === true,
          kind: text(one.kind),
        })),
        total: typeof message.total === "number" ? message.total : 0,
        max: typeof message.max === "number" ? message.max : 0,
      };
      break;
    }
    case "monolab_stderr": {
      const said = text(message.text);
      if (said) items.push({ kind: "note", key: key(), text: said, tone: looksLikeLogin(said) ? "danger" : "muted", login: looksLikeLogin(said) });
      break;
    }
    case "monolab_code_mode": {
      const needs = text(message.needs);
      const said = needs
        ? tr("Code mode is off in this chat. Update Claude Code to {0} or later, then start a new chat.", [needs])
        : [tr("Code mode couldn't start, so this chat uses the ordinary tools."), text(message.reason)].filter(Boolean).join(" ");
      items.push({ kind: "note", key: key(), text: said, tone: "muted" });
      break;
    }
    default:
      return model;
  }
  return { items, busy, model: name, serial, usage, queued: model.queued, codexLimits, context, session, version, todos, thought, tasks, fastOff };
}

export function markAnswered(model: ChatModel, requestId: string, answer: "allow" | "always" | "deny"): ChatModel {
  return {
    ...model,
    items: model.items.map((one) => (one.kind === "permission" && one.requestId === requestId ? { ...one, answer } : one)),
  };
}

export function settle(model: ChatModel): ChatModel {
  return {
    ...model,
    busy: false,
    thought: undefined,
    items: model.items.map((one) =>
      one.kind === "assistant" && one.streaming
        ? { ...one, streaming: false }
        : one.kind === "permission" && !one.answer
          ? { ...one, answer: "deny" as const }
          : one,
    ),
  };
}

export function toolSummary(_name: string, input: Record<string, unknown>): string {
  const pick = (...keys: string[]) => {
    for (const one of keys) if (typeof input[one] === "string" && input[one]) return input[one] as string;
    return "";
  };
  const said = pick("command", "file_path", "path", "pattern", "url", "query", "description", "notebook_path", "server", "name");
  return said.length > 140 ? `${said.slice(0, 140)}…` : said;
}

export function toolName(name: string) {
  return name === "REPL" ? "Code" : name.replace(/^mcp__monolab__/, "");
}
