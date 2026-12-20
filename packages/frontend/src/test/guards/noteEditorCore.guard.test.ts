// @vitest-environment node
// Guard: one Markdown-editing core (lib/noteEditorCore). A CodeMirror view or state that carries the Markdown language
// is made only by the files listed below; any other place that edits Markdown text builds its view from the core, so
// a fix to typing in a note reaches every place the same text is typed (two editors that each assemble their own
// extensions parse and behave differently). Tests are free to build views. The list only shrinks.
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SRC, readSource, sourceFiles } from "./sources";

// ratchet:list editor-markdown-view-owners
const MARKDOWN_VIEW_OWNERS: Record<string, string> = {
  "lib/noteEditorCore.ts": "the core itself",
  "components/MarkdownEditor.tsx": "the note editor, built on the core",
  "components/CardNode.tsx": "a canvas card's editor still assembles its own extensions; it moves onto the core next",
  "components/compare/TextCompareView.tsx": "a read-only two-version compare: it shows text with the same language and highlight, nothing is typed",
};

/** Whether `source` (comments stripped) makes a view or state and gives it the Markdown language — directly, through
 *  editorMarkdownLanguage, or through the core. */
export function makesMarkdownView(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const makesView = /\bnew\s+EditorView\s*\(|\bEditorState\.create\s*\(/.test(code);
  const markdown = /@codemirror\/lang-markdown|\beditorMarkdownLanguage\b|\bnoteEditorCore\b/.test(code);
  return makesView && markdown;
}

describe("a Markdown editor view is made only on the core", () => {
  it("recognises a Markdown view and ignores a plain one or a comment (negative control)", () => {
    expect(makesMarkdownView('import { markdown } from "@codemirror/lang-markdown";\nnew EditorView({ state: EditorState.create({ extensions: [markdown()] }) });')).toBe(true);
    expect(makesMarkdownView("const s = EditorState.create({ doc, extensions: [editorMarkdownLanguage()] });")).toBe(true);
    expect(makesMarkdownView("new EditorView({ state: EditorState.create({ extensions: [noteEditorCore(o)] }) });")).toBe(true);
    expect(makesMarkdownView("new EditorView({ state: EditorState.create({ doc: code, extensions: [javascript()] }) });")).toBe(false);
    expect(makesMarkdownView("// new EditorView with editorMarkdownLanguage would be a second editor\nconst x = 1;")).toBe(false);
  });

  it("no source outside the list makes one", () => {
    const offenders = sourceFiles(".")
      .filter((f) => !(relative(SRC, f).split("\\").join("/") in MARKDOWN_VIEW_OWNERS) && makesMarkdownView(readSource(f)))
      .map((f) => relative(SRC, f));
    expect(offenders, "build the view from lib/noteEditorCore (noteEditorCore), not from your own extensions").toEqual([]);
  });

  it("every listed file still exists and still needs its place (the list only shrinks)", () => {
    const stale = Object.keys(MARKDOWN_VIEW_OWNERS).filter((f) => {
      if (f === "lib/noteEditorCore.ts") return false;
      return !existsSync(join(SRC, f)) || !makesMarkdownView(readSource(join(SRC, f)));
    });
    expect(stale, "remove these from MARKDOWN_VIEW_OWNERS").toEqual([]);
  });

  it("the core's text edits carry scrollIntoView (dispatchUserEdit), as MarkdownEditor's do", () => {
    const core = readSource(join(SRC, "lib/noteEditorCore.ts"));
    const bare = [...core.matchAll(/\.dispatch\(\{[^}]*\bchanges\s*:/g)];
    expect(bare.map((m) => m[0]), "use dispatchUserEdit from lib/editorFormat").toEqual([]);
  });
});
