import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { addToDraft, draftPlace, savedDraft, useChatDraft } from "./chatDraft";

const chat = (server: string, picked: string, live = "") =>
  renderHook(({ server, picked, live }) => useChatDraft<string>(server, picked, live), { initialProps: { server, picked, live } });

describe("chat drafts", () => {
  beforeEach(() => localStorage.clear());
  it("keeps what was typed in each chat of a server apart", () => {
    const { result, rerender } = chat("s", "a");
    act(() => result.current.setDraft("for a"));
    rerender({ server: "s", picked: "b", live: "" });
    expect(result.current.draft).toBe("");
    act(() => result.current.setDraft("for b"));
    rerender({ server: "s", picked: "a", live: "" });
    expect(result.current.draft).toBe("for a");
    rerender({ server: "s", picked: "", live: "" });
    expect(result.current.draft).toBe("");
    expect(savedDraft(draftPlace("s", "b")).text).toBe("for b");
  });
  it("carries the text along when a new chat gets its name", () => {
    const { result, rerender } = chat("s", "");
    act(() => result.current.setDraft("next question"));
    rerender({ server: "s", picked: "", live: "fresh" });
    expect(result.current.draft).toBe("next question");
    expect(savedDraft(draftPlace("s", "fresh")).text).toBe("next question");
    expect(savedDraft(draftPlace("s", "")).text).toBe("");
  });
  it("gives an old draft of the whole server to the first chat opened", () => {
    localStorage.setItem("monolab-claude-draft:s", JSON.stringify({ text: "old", attached: [] }));
    expect(chat("s", "a").result.current.draft).toBe("old");
    expect(chat("s", "b").result.current.draft).toBe("");
  });
  it("adds asked text to one chat only", () => {
    addToDraft(draftPlace("s", "a"), "why");
    addToDraft(draftPlace("s", "a"), "why");
    expect(savedDraft(draftPlace("s", "a")).text).toBe("why");
    expect(savedDraft(draftPlace("s", "")).text).toBe("");
  });
});
