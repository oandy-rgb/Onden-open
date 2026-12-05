// A state's first parse is cut short (CodeMirror parses ~20 ms when the state is made; a long note or a busy machine
// does not finish). The editor's readers must still see the end of the text: lib/editorSyntax parses further and
// hands them that tree, and the state's own syntaxTree() would not (the negative control below).
import { afterEach, describe, expect, it } from "vitest";
import { Annotation, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { foldedRanges, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { parsedState, parsedTree } from "../lib/editorSyntax";
import { anchorPosition, linkAt } from "../lib/editorLinkFollow";
import { applyFoldMarks, foldAllHeadings, headingFolding } from "../lib/editorFold";

const extensions = [markdown({ base: markdownLanguage })];

/** Made while the clock races: the first parse stops after `calls` reads of Date.now (one block or so). */
function cutShort<T>(make: () => T, calls = 1): T {
  const real = Date.now;
  let now = real();
  let n = 0;
  Date.now = () => (++n > calls ? (now += 1000) : now);
  try { return make(); } finally { Date.now = real; }
}

const blockquotes = (tree: ReturnType<typeof syntaxTree>) => {
  let n = 0;
  tree.iterate({ enter: (node) => { if (node.name === "Blockquote") n++; } });
  return n;
};

const views: EditorView[] = [];
afterEach(() => { while (views.length) views.pop()!.destroy(); });

describe("reading the tree past a cut-short first parse", () => {
  const quotes = "> [!hint] a\n\n> [!whatever] b\n\n> [!warning]+ c\n\n> just a quote";

  it("parsedTree and parsedState see the whole text; the state's own tree does not (negative control)", () => {
    const state = cutShort(() => EditorState.create({ doc: quotes, extensions }));
    expect(blockquotes(syntaxTree(state))).toBeLessThan(4);
    expect(blockquotes(parsedTree(state, quotes.length, 5000))).toBe(4);
    expect(blockquotes(syntaxTree(state))).toBeLessThan(4); // parsing further does not change the state itself
    const parsed = parsedState(state, quotes.length, 5000);
    expect(blockquotes(syntaxTree(parsed))).toBe(4);
    expect(parsed.doc).toBe(state.doc);
  });

  it("returns the same state when its tree already reaches the end", () => {
    const state = EditorState.create({ doc: "short", extensions });
    expect(parsedState(state, 5, 5000)).toBe(state);
  });

  const late = "# Top\n\ntext\n\n".repeat(3) + "## Late heading\n\nsee [site](https://example.com) here\n";

  it("follows a link and finds a heading in the part the first parse did not reach", () => {
    const state = cutShort(() => EditorState.create({ doc: late, extensions }));
    const at = late.indexOf("[site]") + 1;
    expect(syntaxTree(state).length).toBeLessThan(at); // the setup really cut the parse short
    expect(linkAt(state, at)).toMatchObject({ kind: "url", url: "https://example.com" });
    expect(anchorPosition(state, { heading: "Late heading" })).toBe(late.indexOf("## Late heading"));
  });

  it("「全部收起」 and restoring folds reach the headings the first parse did not", () => {
    const make = () => {
      const view = new EditorView({
        state: EditorState.create({ doc: late, extensions: [...extensions, headingFolding(() => {}, Annotation.define<boolean>())] }),
        parent: document.body,
      });
      views.push(view);
      return view;
    };
    const all = cutShort(make);
    expect(syntaxTree(all.state).length).toBeLessThan(late.indexOf("## Late heading"));
    foldAllHeadings(all);
    const folded = (view: EditorView) => { const out: number[] = []; foldedRanges(view.state).between(0, view.state.doc.length, (from) => { out.push(view.state.doc.lineAt(from).number); }); return out; };
    expect(folded(all)).toContain(all.state.doc.lineAt(late.indexOf("## Late heading")).number);

    const restored = cutShort(make);
    applyFoldMarks(restored, [{ text: "## Late heading", nth: 0 }]);
    expect(folded(restored)).toEqual([restored.state.doc.lineAt(late.indexOf("## Late heading")).number]);
  });
});
