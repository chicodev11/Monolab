import { describe, expect, it } from "vitest";
import { applyLine, emptyChat, markAnswered, settle, toolName, toolSummary, topicToMove, type ChatModel } from "./claudeChat";

const run = (lines: unknown[], start: ChatModel = emptyChat) =>
  lines.reduce<ChatModel>((model, line) => applyLine(model, typeof line === "string" ? line : JSON.stringify(line)), start);

describe("claudeChat parses stream-json lines", () => {
  it("streams text into one item and settles it when complete", () => {
    const model = run([
      { type: "system", subtype: "init", model: "claude-opus-5-5", session_id: "s" },
      { type: "user", message: { role: "user", content: "hi" } },
      { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } } },
    ]);
    expect(model.model).toBe("claude-opus-5-5");
    expect(model.busy).toBe(true);
    expect(model.items.map((one) => one.kind)).toEqual(["user", "assistant"]);
    expect(model.items[1]).toMatchObject({ text: "Hello", streaming: true });

    const done = run(
      [
        { type: "assistant", message: { content: [{ type: "text", text: "Hello!" }] } },
        { type: "result", subtype: "success", is_error: false, result: "Hello!" },
      ],
      model,
    );
    expect(done.busy).toBe(false);
    expect(done.items).toHaveLength(2);
    expect(done.items[1]).toMatchObject({ text: "Hello!", streaming: false });
  });

  it("attaches a tool result to its call", () => {
    const model = run([
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "a.txt" } }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "a.txt" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }] }] } },
    ]);
    expect(model.items).toHaveLength(1);
    expect(model.items[0]).toMatchObject({ kind: "tool", name: "Write", result: "ok", failed: false });
  });

  it("shows permission requests as cards and marks the answer", () => {
    const line = {
      type: "control_request",
      request_id: "r1",
      request: { subtype: "can_use_tool", tool_name: "Bash", display_name: "Bash", input: { command: "ls" }, permission_suggestions: [{ type: "setMode" }] },
    };
    const model = run([line, line]);
    expect(model.items).toHaveLength(1);
    expect(model.items[0]).toMatchObject({ kind: "permission", requestId: "r1", tool: "Bash", suggestions: [{ type: "setMode" }] });
    expect(markAnswered(model, "r1", "allow").items[0]).toMatchObject({ answer: "allow" });
    expect(settle(model).items[0]).toMatchObject({ answer: "deny" });
  });

  it("turns failed results into notes and flags login problems", () => {
    const model = run([{ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login" }]);
    expect(model.items[0]).toMatchObject({ kind: "note", tone: "danger", login: true });
  });

  it("skips broken, unknown and internal lines", () => {
    const model = run([
      "not json",
      { type: "rate_limit_event" },
      { type: "user", message: { content: [{ type: "text", text: "<command-name>/clear</command-name>" }] } },
    ]);
    expect(model.items).toHaveLength(0);
  });

  it("tool name and summary", () => {
    expect(toolName("mcp__monolab__read_file")).toBe("read_file");
    expect(toolSummary("Bash", { command: "gradle build" })).toBe("gradle build");
    expect(toolSummary("x", {})).toBe("");
  });
});

describe("usage", () => {
  it("reads 5-hour and 7-day usage from rate_limit_event", () => {
    const line = JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.39, resetsAt: 1791552600 }, seven_day: { utilization: 0.4, resetsAt: 1791828000 } } },
    });
    const next = applyLine(emptyChat, line);
    expect(next.usage).toEqual({ fiveHour: { used: 0.39, resetsAt: 1791552600 }, sevenDay: { used: 0.4, resetsAt: 1791828000 }, status: "allowed" });
  });
  it("follows background work and why fast is off", () => {
    const during = run([
      { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "w1", description: "Check every plugin" }] },
      { type: "monolab_fast", state: "off", reason: "extra_usage_disabled" },
    ]);
    expect(during.tasks).toEqual([{ id: "w1", label: "Check every plugin" }]);
    expect(during.fastOff).toBe("extra_usage_disabled");
    const after = run([{ type: "system", subtype: "background_tasks_changed", tasks: [] }, { type: "system", subtype: "init", model: "m" }], during);
    expect(after.tasks).toEqual([]);
    expect(after.busy).toBe(true);
    const told = run([{ type: "user", message: { role: "user", content: "<task-notification>done</task-notification>" } }]);
    expect(told.items).toEqual([]);
  });
  it("follows the model name in replies", () => {
    const line = JSON.stringify({ type: "assistant", message: { model: "claude-haiku-5-5", content: [] } });
    expect(applyLine(emptyChat, line).model).toBe("claude-haiku-5-5");
  });

  it("shows what Claude is thinking about until the turn ends", () => {
    const thinking = JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "Reading the logs.\n\nChecking which plugin **crashed**. Then the config." }] } });
    const during = applyLine({ ...emptyChat, busy: true }, thinking);
    expect(during.thought).toBe("Checking which plugin crashed.");
    expect(during.items).toHaveLength(0);
    expect(applyLine(during, JSON.stringify({ type: "result", subtype: "success" })).thought).toBeUndefined();
    expect(applyLine(during, JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } })).thought).toBe("Checking which plugin crashed.");
  });
});

describe("summaries and todos", () => {
  it("folds the compact summary instead of showing it as a user message", () => {
    const line = JSON.stringify({ type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context." } });
    const model = applyLine(emptyChat, line);
    expect(model.items).toHaveLength(1);
    expect(model.items[0].kind).toBe("summary");
    expect(model.busy).toBe(false);
  });

  it("keeps the latest todo list and the session id", () => {
    let model = applyLine(emptyChat, JSON.stringify({ type: "system", subtype: "init", model: "m", session_id: "abc-1" }));
    model = applyLine(
      model,
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Read", activeForm: "Reading", status: "in_progress" }, { content: "Fix", activeForm: "Fixing", status: "pending" }] } }] },
      }),
    );
    expect(model.session).toBe("abc-1");
    expect(model.todos?.map((one) => one.status)).toEqual(["in_progress", "pending"]);
  });
});

describe("task tools", () => {
  const use = (id: string, name: string, input: object) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const done = (id: string, content: string, is_error = false) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
  it("builds the todo list from TaskCreate and TaskUpdate", () => {
    const lines = [
      use("a", "TaskCreate", { subject: "Read logs", activeForm: "Reading logs" }),
      use("b", "TaskCreate", { subject: "Fix config" }),
      done("a", "Task #1 created successfully: Read logs"),
      done("b", "Task #2 created successfully: Fix config"),
      use("c", "TaskUpdate", { taskId: "1", status: "completed" }),
      use("d", "TaskUpdate", { taskId: "2", status: "in_progress" }),
    ];
    const model = lines.reduce((was, line) => applyLine(was, line), emptyChat);
    expect(model.todos?.map((one) => [one.content, one.status])).toEqual([["Read logs", "completed"], ["Fix config", "in_progress"]]);
    const next = [use("e", "TaskUpdate", { taskId: "2", status: "completed" }), use("f", "TaskCreate", { subject: "Back up" })].reduce((was, line) => applyLine(was, line), model);
    expect(next.todos?.map((one) => one.content)).toEqual(["Back up"]);
    expect(applyLine(next, done("f", "failed", true)).todos).toEqual([]);
  });
});

describe("topicToMove", () => {
  const turn = (ask: string, reply: string) => [
    { type: "user", message: { role: "user", content: ask } },
    { type: "assistant", message: { content: [{ type: "text", text: reply }] } },
    { type: "result", subtype: "success" },
  ];
  it("moves the last message when the reply is only the marker", () => {
    expect(topicToMove(run([...turn("build a plugin", "done"), ...turn("change the motd", "[new-chat]")]))?.text).toBe("change the motd");
  });
  it("leaves the first message and normal replies alone", () => {
    expect(topicToMove(run(turn("hi", "[new-chat]")))).toBeNull();
    expect(topicToMove(run([...turn("a", "b"), ...turn("c", "d")]))).toBeNull();
  });

  it("says why code mode is off", () => {
    const old = applyLine(emptyChat, JSON.stringify({ type: "monolab_code_mode", needs: "2.1.345" }));
    expect(old.items[0]).toMatchObject({ kind: "note", tone: "muted" });
    expect(old.items[0]).toHaveProperty("text", expect.stringContaining("2.1.345"));
    const refused = applyLine(emptyChat, JSON.stringify({ type: "monolab_code_mode", reason: "Not available here." }));
    expect(refused.items[0]).toHaveProperty("text", expect.stringContaining("Not available here."));
  });
});

describe("Codex app server", () => {
  it("keeps queued drafts separate from sent messages", () => {
    const queued = [{ key: "a", text: "later" }];
    const model = run([{ type: "codex_queue", items: queued }, { type: "user", message: { content: "now" } }]);
    expect(model.queued).toEqual(queued);
    expect(model.items).toHaveLength(1);
    expect(run([{ type: "codex_queue", items: [] }], model).queued).toEqual([]);
  });

  it("uses the reported windows and keeps Claude limits separate", () => {
    const model = run([{ type: "codex_limits", limits: {
      primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 120 },
      secondary: { usedPercent: 0, windowDurationMins: 10080 },
    } }]);
    expect(model.codexLimits).toEqual([{ minutes: 300, used: 0.18, resetsAt: 120 }, { minutes: 10080, used: 0, resetsAt: 0 }]);
    expect(model.usage).toBeUndefined();
  });

  it("settles outstanding requests on interruption", () => {
    const model = run([{ type: "control_request", request_id: "codex-42", request: { subtype: "can_use_tool", tool_name: "Edit" } }, { type: "result", subtype: "success" }]);
    expect(model.items[0]).toMatchObject({ kind: "permission", answer: "deny" });
  });
});
