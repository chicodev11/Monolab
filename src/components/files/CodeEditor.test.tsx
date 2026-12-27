import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { CodeEditor } from "./CodeEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CodeEditor", () => {
  it("ignores its own late text but takes text from outside, keeping the caret", async () => {
    const box = document.body.appendChild(document.createElement("div"));
    const root = createRoot(box);
    const told: string[] = [];
    const draw = (value: string) =>
      act(async () => root.render(createElement(CodeEditor, { path: "a.txt", value, readOnly: false, onChange: (text: string) => told.push(text), onSave: () => {}, onCursor: () => {} })));
    await draw("one\r\ntwo\r\n");
    const view = EditorView.findFromDOM(box.querySelector(".cm-editor") as HTMLElement)!;
    const type = (text: string) => {
      const at = view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
    };
    view.dispatch({ selection: { anchor: 4 } });
    type("a");
    type("b");
    await draw(told[0]);
    expect(view.state.sliceDoc()).toBe("one\r\nabtwo\r\n");
    expect(view.state.selection.main.head).toBe(6);
    await draw(told[1]);
    await draw("zero\r\none\r\nabtwo\r\n");
    expect(view.state.sliceDoc()).toBe("zero\r\none\r\nabtwo\r\n");
    expect(view.state.selection.main.head).toBe(11);
    await draw("one\r\ntwo\r\n");
    expect(view.state.sliceDoc()).toBe("one\r\ntwo\r\n");
    await act(async () => root.unmount());
  });
});
