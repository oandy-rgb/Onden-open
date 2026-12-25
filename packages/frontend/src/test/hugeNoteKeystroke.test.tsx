// A key in a very long note costs what it changed, not the note's length (issue #2391: a 600k-character bookmark
// list, seconds per key on a phone). Two guards, both on a note shaped like the reported one (one Markdown link per
// line, generated, not anyone's real note):
//
//   - the editor's drawn blocks (embeds and pictures, formulas, tables: lib/editorRegions) redo only the lines a key
//     touched. Counted, not timed: how much of the note the fields read on top of CodeMirror's own work on the same
//     keys, and the lines 40 keys ask them to redo (whether what they redo is right: editorRegionsIncremental.test.ts);
//   - typing re-renders the editor, and that render never parses the whole note (the 「變成任務」 check used to run the
//     renderer's full GFM parse on every render).
import { describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { EditorState, Text, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorMarkdownLanguage } from "../lib/editorMarkdownLanguage";
import { editorEmbeds } from "../lib/editorEmbeds";
import { editorMath } from "../lib/editorMath";
import { editorTables } from "../lib/editorTables";
import { editorCheckboxes } from "../lib/editorCheckboxes";
import { regionsToRedo } from "../lib/editorRegions";
import { parsedState, parsedTree, type SyntaxTree } from "../lib/editorSyntax";
import { Decoration } from "@codemirror/view";
import { hugeNoteMarkdown } from "../../e2e/browser-app/lib/hugeNoteMarkdown.mjs";

const parsedGfm = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@onden/markdown", async (importOriginal) => {
  const real = await importOriginal<typeof import("@onden/markdown")>();
  return { ...real, parseGfmTree: (...args: Parameters<typeof real.parseGfmTree>) => { parsedGfm.calls++; return real.parseGfmTree(...args); } };
});

const MarkdownEditor = (await import("../components/MarkdownEditor")).default;

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const NOTE: string = hugeNoteMarkdown({ links: 3000 });
const context = () => ({ nodes: [], from: null });
const DRAWN: Extension = [editorEmbeds(context), editorMath, editorTables(context), editorCheckboxes];

/** `state` with its whole syntax tree stored, as the editor's background parse leaves it. */
function parsed(state: EditorState): EditorState {
  return parsedState(state, state.doc.length, 60_000);
}

/** How much of the note 20 backspaces and 20 typed letters at its end read, in a state with `extensions`: the
 *  characters sliced out of it, the lines looked up, and the spans of the syntax tree walked. A count, not a time, so
 *  a busy machine cannot change it. */
function readTyping(extensions: Extension): number {
  let state = parsed(EditorState.create({ doc: NOTE, selection: { anchor: NOTE.length }, extensions: [editorMarkdownLanguage(), extensions] }));
  let read = 0;
  const text = Object.getPrototypeOf(state.doc) as Text; // a long note's own class; `line` and `lineAt` are Text's
  const tree = Object.getPrototypeOf(parsedTree(state, state.doc.length, 60_000)) as SyntaxTree;
  const { line, lineAt } = Text.prototype, { sliceString } = text, { iterate } = tree;
  const spies = [
    vi.spyOn(Text.prototype, "line").mockImplementation(function (this: Text, n) { const at = line.call(this, n); read += at.length + 1; return at; }),
    vi.spyOn(Text.prototype, "lineAt").mockImplementation(function (this: Text, pos) { const at = lineAt.call(this, pos); read += at.length + 1; return at; }),
    vi.spyOn(text, "sliceString").mockImplementation(function (this: Text, from, to, sep) { read += (to ?? this.length) - from; return sliceString.call(this, from, to, sep); }),
    vi.spyOn(tree, "iterate").mockImplementation(function (this: SyntaxTree, spec) { read += (spec.to ?? this.length) - (spec.from ?? 0); iterate.call(this, spec); }),
  ];
  for (let i = 0; i < 20; i++) {
    const at = state.doc.length;
    state = state.update({ changes: { from: at - 1, to: at }, userEvent: "delete.backward" }).state;
  }
  for (let i = 0; i < 20; i++) {
    const at = state.doc.length;
    state = state.update({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
  }
  for (const spy of spies) spy.mockRestore();
  return read;
}

describe("a key in a very long note", { timeout: 120_000 }, () => {
  it("the drawn blocks redo the line typed in, not the note", () => {
    const parserOnly = readTyping([]);
    const extra = readTyping(DRAWN) - parserOnly;
    // 40 keys, and the drawn blocks together read less than the note once. A field that rescans the note on every
    // key reads it 40 times over (lib/editorRegions is what keeps them from it).
    expect(extra).toBeGreaterThan(0); // the count sees the fields at all
    expect(extra).toBeLessThan(NOTE.length);
  });

  it("what a key asks to redo is its own block; an unclosed fence reaches to the note's end", () => {
    // Not timed: the lines the drawn blocks are asked to redo over 20 backspaces and 20 letters at the note's end.
    let state = parsed(EditorState.create({ doc: NOTE, selection: { anchor: NOTE.length }, extensions: [editorMarkdownLanguage()] }));
    const lines = (regions: ReturnType<typeof regionsToRedo>, doc: EditorState["doc"]) => {
      expect(regions).not.toBe("all");
      return (regions as Array<{ from: number; to: number }> | null ?? []).reduce((n, r) => n + doc.lineAt(r.to).number - doc.lineAt(r.from).number + 1, 0);
    };
    let redone = 0;
    for (let i = 0; i < 40; i++) {
      const at = state.doc.length;
      const tr = i < 20
        ? state.update({ changes: { from: at - 1, to: at }, userEvent: "delete.backward" })
        : state.update({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" });
      redone += lines(regionsToRedo(tr, Decoration.none, { caret: true }), tr.state.doc);
      state = tr.state;
    }
    // The note has thousands of lines; a key redoes the line it is on (the caret is on the same one).
    expect(redone).toBeLessThanOrEqual(40 * 2);
    // A fence opened at the top turns every later line into code: everything after it is redone, in one region.
    const fence = state.update({ changes: { from: 0, insert: "```\n" } });
    parsedTree(fence.state, fence.state.doc.length, 60_000);
    const reach = regionsToRedo(fence, Decoration.none, {}) as Array<{ from: number; to: number }>;
    expect(reach.at(-1)!.to).toBe(fence.state.doc.length);
  });

  it("typing re-renders the editor without parsing the whole note", () => {
    const { container } = render(
      <MarkdownEditor nodeKey="big" value={NOTE} onChange={vi.fn()} nodes={[]} onMediaInsert={vi.fn(async () => null)} onCreateTask={vi.fn(async () => true)} />,
    );
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    act(() => { view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); });
    parsedGfm.calls = 0;
    for (let i = 0; i < 5; i++) {
      act(() => { const at = view.state.doc.length; view.dispatch({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }); });
    }
    expect(parsedGfm.calls).toBe(0);
  });
});
