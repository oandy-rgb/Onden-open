// A key in a very long note costs what it changed, not the note's length (issue #2391: a 600k-character bookmark
// list, seconds per key on a phone). Two guards, both on a note shaped like the reported one (one Markdown link per
// line, generated, not anyone's real note):
//
//   - the editor's drawn blocks (embeds and pictures, formulas, tables: lib/editorRegions) redo only the lines a key
//     touched. Measured against CodeMirror's own work on the same keys (its parser, which these fields cannot change),
//     so the bound holds on a slow machine and a fast one alike: a field that rescans the note on every key costs
//     several times the parser's work, one that redoes a block costs a sliver of it. Also counted without a clock: the
//     lines 40 keys ask the fields to redo (whether what they redo is right: editorRegionsIncremental.test.ts);
//   - typing re-renders the editor, and that render never parses the whole note (the 「變成任務」 check used to run the
//     renderer's full GFM parse on every render).
import { describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorMarkdownLanguage } from "../lib/editorMarkdownLanguage";
import { editorEmbeds } from "../lib/editorEmbeds";
import { editorMath } from "../lib/editorMath";
import { editorTables } from "../lib/editorTables";
import { editorCheckboxes } from "../lib/editorCheckboxes";
import { regionsToRedo } from "../lib/editorRegions";
import { parsedState, parsedTree } from "../lib/editorSyntax";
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

/** Milliseconds for `keys` backspaces and `keys` typed letters at the end of the note, in a state with `extensions`. */
function typeAtEnd(extensions: Extension, keys: number): number {
  let state = parsed(EditorState.create({ doc: NOTE, selection: { anchor: NOTE.length }, extensions: [editorMarkdownLanguage(), extensions] }));
  const t0 = performance.now();
  for (let i = 0; i < keys; i++) {
    const at = state.doc.length;
    state = state.update({ changes: { from: at - 1, to: at }, userEvent: "delete.backward" }).state;
  }
  for (let i = 0; i < keys; i++) {
    const at = state.doc.length;
    state = state.update({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
  }
  return performance.now() - t0;
}

describe("a key in a very long note", { timeout: 120_000 }, () => {
  it("the drawn blocks redo the line typed in, not the note", () => {
    typeAtEnd(DRAWN, 3); // warm up both paths
    typeAtEnd([], 3);
    const best = (ext: Extension) => Math.min(...[0, 1, 2].map(() => typeAtEnd(ext, 20)));
    const parserOnly = best([]);
    const withDrawn = best(DRAWN);
    // Redoing a block: within a few percent of CodeMirror alone. Before lib/editorRegions each field rescanned the
    // note on every key: about 2.5× (measured 2026-12-05: 239 ms against 95 ms).
    expect(withDrawn, `with the drawn blocks ${withDrawn.toFixed(1)} ms, CodeMirror alone ${parserOnly.toFixed(1)} ms`).toBeLessThan(parserOnly * 1.5 + 10);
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
