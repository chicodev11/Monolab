import { describe, expect, it } from "vitest";
import { chatNotice } from "./agentNotice";
import { applyLine, emptyChat, settle, type ChatModel } from "./claudeChat";

const step = (model: ChatModel, line: unknown) => applyLine(model, JSON.stringify(line));
const asked = (tool: string, id: string) => ({
  type: "control_request",
  request_id: id,
  request: { subtype: "can_use_tool", tool_name: tool, display_name: tool, input: { command: "ls" }, permission_suggestions: [] },
});
const busy = step(emptyChat, { type: "user", message: { role: "user", content: "hi" } });

describe("agent notices", () => {
  it("tells about a new request once, and only while approving for the user", () => {
    const after = step({ ...busy, busy: true }, asked("Bash", "r1"));
    expect(chatNotice(busy, after, true)).toEqual({ kind: "ask", body: "Bash · ls" });
    expect(chatNotice(busy, after, false)).toBeNull();
    expect(chatNotice(after, after, true)).toBeNull();
    expect(chatNotice(busy, step(busy, asked("AskUserQuestion", "r2")), true)?.kind).toBe("question");
  });

  it("tells when a turn ends, not while background work goes on", () => {
    const now = { ...step(busy, { type: "assistant", message: { content: [{ type: "text", text: "All set." }] } }), busy: true };
    const after = step(now, { type: "result", subtype: "success", is_error: false, result: "All set." });
    expect(chatNotice(now, after, false)).toEqual({ kind: "done", body: "All set." });
    expect(chatNotice(now, { ...after, tasks: [{ id: "a", label: "" }] }, false)).toBeNull();
    const stopped = settle(now);
    expect(chatNotice(stopped, step(stopped, { type: "result", subtype: "success", is_error: false, result: "" }), false)).toBeNull();
  });
});
