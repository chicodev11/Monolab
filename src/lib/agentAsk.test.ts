import { expect, it, vi } from "vitest";
import { onAgentWanted, wantAgent } from "./agentAsk";

it("hands a question to the first panel that can take it, once", () => {
  const other = vi.fn();
  const mine = vi.fn();
  const late = vi.fn();
  const stopOther = onAgentWanted((server) => server === "b", other);
  wantAgent({ server: "a", text: "hi" });
  expect(other).not.toHaveBeenCalled();
  const stopMine = onAgentWanted((server) => server === "a", mine);
  expect(mine).toHaveBeenCalledOnce();
  expect(mine).toHaveBeenCalledWith({ server: "a", text: "hi" });
  const stopLate = onAgentWanted(() => true, late);
  expect(late).not.toHaveBeenCalled();
  for (const stop of [stopOther, stopMine, stopLate]) stop();
});
