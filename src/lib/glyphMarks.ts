import { type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

/** A glyph the editor can draw: its picture as a data URL. */
export type GlyphLook = { url: string };

const NAME = /:([a-z0-9_]{1,32}):/g;

class GlyphWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly name: string,
  ) {
    super();
  }
  eq(other: GlyphWidget) {
    return other.url === this.url && other.name === this.name;
  }
  toDOM() {
    const picture = document.createElement("img");
    picture.className = "cm-glyph";
    picture.src = this.url;
    picture.alt = "";
    picture.dataset.tip = `:${this.name}:`;
    return picture;
  }
  ignoreEvent() {
    return true;
  }
}

/** Where known `:name:` glyphs are in the visible lines, each with its picture in front. */
export function findGlyphs(text: string, known: Record<string, GlyphLook>): { at: number; name: string }[] {
  const out: { at: number; name: string }[] = [];
  NAME.lastIndex = 0;
  for (let found = NAME.exec(text); found; found = NAME.exec(text)) {
    if (known[found[1]]) out.push({ at: found.index, name: found[1] });
    else NAME.lastIndex = found.index + found[0].length - 1;
  }
  return out;
}

/** Draws each `:name:` the server's studio fonts know as a small picture in front of the name (the text stays). */
export function glyphMarks(known: Record<string, GlyphLook>): Extension {
  if (!Object.keys(known).length) return [];
  const build = (view: EditorView): DecorationSet => {
    const marks = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
      for (const one of findGlyphs(view.state.doc.sliceString(from, to), known)) {
        marks.add(from + one.at, from + one.at, Decoration.widget({ widget: new GlyphWidget(known[one.name].url, one.name), side: -1 }));
      }
    }
    return marks.finish();
  };
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = build(view);
        }
        update(update: ViewUpdate) {
          if (update.docChanged || update.viewportChanged) this.decorations = build(update.view);
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
    EditorView.baseTheme({ ".cm-glyph": { height: "1.1em", width: "auto", verticalAlign: "-0.2em", marginRight: "2px", imageRendering: "pixelated" } }),
  ];
}
