import { tellDesktop } from "../settings/desktopNotice";
import { tr } from "../i18n";
import { toolName, toolSummary, topicToMove, type ChatModel } from "./claudeChat";

export type AgentNotice = { kind: "ask" | "question" | "done"; body: string };

const short = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > 140 ? `${one.slice(0, 140)}…` : one;
};

export function chatNotice(before: ChatModel, after: ChatModel, approving: boolean): AgentNotice | null {
  if (approving) {
    const known = new Set(before.items.flatMap((one) => (one.kind === "permission" ? [one.requestId] : [])));
    for (const one of after.items) {
      if (one.kind !== "permission" || one.answer || known.has(one.requestId)) continue;
      if (one.tool === "AskUserQuestion") return { kind: "question", body: "" };
      const what = toolSummary(one.tool, one.input) || one.description;
      return { kind: "ask", body: short([toolName(one.title || one.tool), what].filter(Boolean).join(" · ")) };
    }
  }
  if (!before.busy || after.busy || after.tasks?.length || topicToMove(after)) return null;
  const said = after.items.filter((one) => one.kind === "assistant").at(-1);
  return { kind: "done", body: said?.kind === "assistant" ? short(said.text) : "" };
}

export function tellAgent(notice: AgentNotice) {
  if (document.hasFocus()) return;
  try {
    if (localStorage.getItem("monolab-desktop-alerts") !== "enabled") return;
  } catch {
    return;
  }
  const title =
    notice.kind === "ask" ? tr("The agent needs your approval") : notice.kind === "question" ? tr("The agent has a question") : tr("The agent is done");
  tellDesktop({ title: `Monolab · ${title}`, body: notice.body || tr("Open Monolab to see it.") });
}
