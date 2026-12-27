import { useEffect, useRef } from "react";
import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, toggleComment } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { smallestChange, startLive, type LiveTarget } from "../../lib/files/liveFile";
import { glyphMarks, type GlyphLook } from "../../lib/files/glyphMarks";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { colourSwatches } from "../../lib/files/editorColors";
import { languageKind, languageName } from "../../lib/files/fileLang";

function languageOf(path: string): { name: string; extension: Extension | null } {
  const name = languageName(path);
  switch (languageKind(path)) {
    case "json":
      return { name, extension: json() };
    case "yaml":
      return { name, extension: yaml() };
    case "toml":
      return { name, extension: StreamLanguage.define(toml) };
    case "properties":
      return { name, extension: StreamLanguage.define(properties) };
    case "shell":
      return { name, extension: StreamLanguage.define(shell) };
    default:
      return { name, extension: null };
  }
}

const colours = HighlightStyle.define([
  { tag: [tags.propertyName, tags.attributeName, tags.definition(tags.propertyName), tags.heading], color: "var(--syn-key)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--syn-string)" },
  { tag: [tags.number, tags.integer, tags.float], color: "var(--syn-number)" },
  { tag: [tags.bool, tags.null, tags.atom, tags.keyword, tags.labelName], color: "var(--syn-flag)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.punctuation, tags.separator, tags.bracket, tags.operator], color: "var(--syn-punct)" },
  { tag: [tags.variableName, tags.meta], color: "var(--syn-var)" },
]);

function tabWidthOf(path: string): number {
  const kind = languageKind(path);
  return kind === "yaml" || kind === "json" ? 2 : 4;
}

function tabKeys(width: number) {
  return [
    {
      key: "Tab",
      preventDefault: true,
      run: (view: EditorView) => {
        const { state } = view;
        if (state.readOnly) return false;
        const multiLine = state.selection.ranges.some((range) => state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number);
        if (multiLine) return indentMore(view);
        view.dispatch(
          state.changeByRange((range) => {
            const line = state.doc.lineAt(range.from);
            const column = range.from - line.from;
            const spaces = " ".repeat(width - (column % width));
            return {
              changes: { from: range.from, to: range.to, insert: spaces },
              range: EditorSelection.cursor(range.from + spaces.length),
            };
          }),
        );
        return true;
      },
    },
    { key: "Shift-Tab", preventDefault: true, run: indentLess },
  ];
}

const look = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--inset)", fontSize: "13.5px" },
  ".cm-scroller": { fontFamily: "var(--code)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--text)", padding: "8px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
  ".cm-gutters": {
    backgroundColor: "var(--inset)",
    color: "var(--text-4)",
    border: "none",
    borderRight: "1px solid var(--line-soft)",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "44px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  ".cm-activeLine": { backgroundColor: "var(--editor-line)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--editor-select) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--editor-match)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--editor-match)", outline: "1px solid var(--line-strong)" },
  ".cm-foldGutter .cm-gutterElement": { padding: "0 4px", color: "var(--text-4)", cursor: "pointer" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--raise)", border: "1px solid var(--line)", color: "var(--text-3)" },
  ".cm-searchMatch": { backgroundColor: "var(--editor-find)", outline: "1px solid var(--warn)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--editor-find-on)" },
  ".cm-panels": { backgroundColor: "var(--panel-2)", color: "var(--text)", borderBottom: "1px solid var(--line)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panel.cm-search": { padding: "8px 10px", fontFamily: "var(--sans)", fontSize: "12.5px" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": { fontFamily: "var(--sans)", fontSize: "12.5px" },
  ".cm-tooltip": { backgroundColor: "var(--panel-2)", border: "1px solid var(--line)", color: "var(--text)" },
});

export type Cursor = { line: number; column: number; selected: number; lines: number };

function lineBreakOf(text: string) {
  return text.includes("\r\n") ? EditorState.lineSeparator.of("\r\n") : [];
}

export function CodeEditor({
  path,
  value,
  readOnly,
  onChange,
  onSave,
  onSaveAll,
  onCursor,
  live,
  onLiveSaved,
  glyphs,
}: {
  path: string;
  value: string;
  readOnly: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onSaveAll?: () => void;
  onCursor: (cursor: Cursor) => void;
  live?: LiveTarget | null;
  onLiveSaved?: (text: string) => void;
  glyphs?: Record<string, GlyphLook>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const handlers = useRef({ onChange, onSave, onSaveAll, onCursor, onLiveSaved });
  handlers.current = { onChange, onSave, onSaveAll, onCursor, onLiveSaved };
  const liveSlot = useRef(new Compartment());
  const glyphSlot = useRef(new Compartment());
  const locking = useRef(new Compartment());
  const breaks = useRef(new Compartment());
  const echoes = useRef<string[]>([]);
  const seen = useRef(value);

  useEffect(() => {
    if (!host.current) return;
    const language = languageOf(path).extension;
    const tell = (state: EditorState) => {
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      handlers.current.onCursor({
        line: line.number,
        column: head - line.from + 1,
        selected: state.selection.ranges.reduce((sum, one) => sum + (one.to - one.from), 0),
        lines: state.doc.lines,
      });
    };
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter({ openText: "⌄", closedText: "›" }),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(colours, { fallback: true }),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: false }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave(); return true; } },
          { key: "Mod-Shift-s", preventDefault: true, run: () => { (handlers.current.onSaveAll ?? handlers.current.onSave)(); return true; } },
          { key: "Mod-/", run: toggleComment },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...tabKeys(tabWidthOf(path)),
        ]),
        indentUnit.of(" ".repeat(tabWidthOf(path))),
        look,
        colourSwatches,
        locking.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
        breaks.current.of(lineBreakOf(value)),
        liveSlot.current.of([]),
        glyphSlot.current.of(glyphMarks(glyphs ?? {})),
        ...(language ? [language] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.sliceDoc();
            echoes.current.push(text);
            if (echoes.current.length > 50) echoes.current.shift();
            handlers.current.onChange(text);
          }
          if (update.docChanged || update.selectionSet) tell(update.state);
        }),
      ],
    });
    const made = new EditorView({ state, parent: host.current });
    view.current = made;
    tell(state);
    made.focus();
    return () => {
      made.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const now = view.current;
    if (!now) return;
    const echoed = echoes.current.lastIndexOf(value);
    if (echoed >= 0) {
      echoes.current.splice(0, echoed + 1);
      seen.current = value;
      return;
    }
    if (seen.current === value) return;
    seen.current = value;
    echoes.current = [];
    if (now.state.lineBreak !== (value.includes("\r\n") ? "\r\n" : "\n")) {
      now.dispatch({ effects: breaks.current.reconfigure(lineBreakOf(value)) });
    }
    if (now.state.sliceDoc() === value) return;
    const next = now.state.toText(value);
    const change = smallestChange(now.state.doc.toString(), next.toString());
    now.dispatch({ changes: { from: change.from, to: change.to, insert: next.slice(change.from, change.from + change.insert.length) } });
    echoes.current = [];
  });

  const liveServer = live?.serverId ?? "";
  const livePath = live?.path ?? "";
  const liveRole = live?.role ?? "";
  useEffect(() => {
    view.current?.dispatch({ effects: glyphSlot.current.reconfigure(glyphMarks(glyphs ?? {})) });
  }, [glyphs]);

  useEffect(() => {
    const now = view.current;
    if (!now || !liveServer || !livePath) return;
    return startLive(
      now,
      liveSlot.current,
      { serverId: liveServer, path: livePath },
      (text) => handlers.current.onLiveSaved?.(text),
      () => {},
    );
  }, [liveServer, livePath, liveRole]);

  useEffect(() => {
    view.current?.dispatch({
      effects: locking.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly]);

  return <div className="code-editor" ref={host} />;
}
