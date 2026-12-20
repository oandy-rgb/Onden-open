// The note-editing core on its own: a view built from noteEditorCore() alone parses the note's Markdown, ends a list
// with Enter leaving a blank line, opens a paragraph on a tap under the last line, and finds the `[[` being typed.
// Each rule has a negative control: the same check, on a core whose piece for that rule is taken out (a test double for
// the one module), must fail — so these tests prove the core is what carries each behaviour.
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { getCompletions } from "./editorCompletion";

import * as core from "./noteEditorCore";
import * as afterBlock from "./editorAfterBlock";
import * as keyboard from "./editorKeyboard";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";

// Keep one module graph so lazy drawing work cannot race a reset between tests.
const language = vi.hoisted(() => ({ disabled: false }));
vi.mock("./editorMarkdownLanguage", async (importOriginal) => {
  const real = await importOriginal<typeof import("./editorMarkdownLanguage")>();
  return { ...real, editorMarkdownLanguage: () => language.disabled ? [] : real.editorMarkdownLanguage() };
});
type Core = typeof core;
let views: EditorView[] = [];
afterEach(() => {
  for (const v of views) v.destroy();
  views = [];
  document.body.innerHTML = "";
  language.disabled = false;
  vi.restoreAllMocks();
});

function open(core: Core, doc: string, caret = doc.length, options: Partial<Parameters<Core["noteEditorCore"]>[0]> = {}): EditorView {
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement("div")),
    state: EditorState.create({
      doc,
      selection: { anchor: caret },
      extensions: [core.noteEditorCore({ embeds: () => ({ nodes: [], from: null }), ...options })],
    }),
  });
  views.push(view);
  return view;
}

/** A touch keyboard's Enter: it arrives as an input intent, not a key (the core's beforeinput path). */
const touchEnter = (view: EditorView) =>
  view.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true }));
const key = (view: EditorView, k: string, mods: KeyboardEventInit = {}) =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key: k, ...mods }), "editor");

/** jsdom has no layout: the lines are laid out 29px apart from y 0, the way editorTouch.test does. */
function layOut(view: EditorView): number {
  const top = (pos: number) => (view.state.doc.lineAt(pos).number - 1) * 29;
  Object.defineProperty(view, "documentTop", { value: 0 });
  view.lineBlockAt = ((pos: number) => ({ top: top(pos), bottom: top(pos) + 29 })) as never;
  view.posAtCoords = (() => view.state.doc.length) as never;
  return view.state.doc.lines * 29;
}
function tapAt(view: EditorView, y: number) {
  const up = new MouseEvent("pointerup", { bubbles: true });
  Object.defineProperty(up, "pointerType", { value: "touch" });
  view.contentDOM.dispatchEvent(up);
  view.contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 40, clientY: y, button: 0 }));
}

// ── The checks, each written once and run on the whole core and on a core missing its piece ───────────────────────

function expectParsesNoteSyntax(core: Core) {
  const view = open(core, "a $x^2$ formula and **bold**");
  const names = new Set<string>();
  syntaxTree(view.state).iterate({ enter: (n) => { names.add(n.name); } });
  // A formula is the note's own syntax (mathMarkdown), on top of CommonMark.
  expect(names.has("StrongEmphasis")).toBe(true);
  expect([...names].some((n) => /math/i.test(n))).toBe(true);
}

function expectNoMenuInCode(core: Core) {
  const view = open(core, "```\n[[Alp");
  expect(core.completionTriggerAt(view.state)).toBeNull();
}

function expectEnterLeavesListWithBlankLine(core: Core) {
  const view = open(core, "intro\n\n- one\n- two\n- ");
  touchEnter(view);
  // The empty item is gone, and a blank line stands between the list and what is typed next.
  expect(view.state.doc.toString()).toBe("intro\n\n- one\n- two\n\n");
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
}

function expectTapBelowLastLineOpensParagraph(core: Core) {
  const view = open(core, "intro\n\n- [ ] a task");
  const bottom = layOut(view);
  tapAt(view, bottom + 60);
  // A task is not plain text: a new paragraph (blank line above) is opened under it, the caret on it.
  expect(view.state.doc.toString()).toBe("intro\n\n- [ ] a task\n\n");
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
}

// ── The core as it is ───────────────────────────────────────────────────────────────────────────────────────────

describe("noteEditorCore on its own", () => {
  it("parses the note's Markdown (formulas included)", () => {
    expectParsesNoteSyntax(core);
  });

  it("offers no menu inside code", () => {
    expectNoMenuInCode(core);
  });

  it("Enter on an empty list item leaves the list with a blank line above the caret", () => {
    expectEnterLeavesListWithBlankLine(core);
  });

  it("a tap under the last line opens a new paragraph after a task (openParagraphAtEnd)", () => {
    expectTapBelowLastLineOpensParagraph(core);
  });

  it("a tap below a final table focuses the paragraph it adds, ready for typing", () => {
    const doc = "intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
    const view = open(core, doc, 0);
    expect(view.hasFocus).toBe(false);
    tapAt(view, layOut(view) + 24);
    expect(view.state.doc.toString()).toBe(doc + "\n\n");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(view.hasFocus).toBe(true);
  });

  it("finds the `[[` being typed, and the note list offers the matching note", () => {
    const view = open(core, "see [[Alp");
    const trigger = core.completionTriggerAt(view.state);
    expect(trigger).toEqual({ type: "wikilink", query: "Alp", triggerStart: 4 });
    const items = getCompletions(trigger!, {
      nodes: [{ id: "n1", title: "Alpha" }, { id: "n2", title: "Beta" }],
      tags: [], attrClassTags: [], canSetAttr: false, canInsertPage: false, canCreateNote: false,
    });
    expect(items.map((i) => ("title" in i ? i.title : null))).toContain("Alpha");
    expect(items.map((i) => ("title" in i ? i.title : null))).not.toContain("Beta");
  });

  it("an open list on the host takes Enter first; otherwise the core's rules run", () => {
    let listOpen = true;
    const view = open(core, "> quoted", undefined, { enterFirst: () => listOpen });
    expect(key(view, "Enter")).toBe(true);
    expect(view.state.doc.toString()).toBe("> quoted");
    listOpen = false;
    key(view, "Enter");
    expect(view.state.doc.toString()).toBe("> quoted\n> ");
  });

  it("format shortcuts and undo are the core's, and a read-only text takes no edit", () => {
    let formatted = 0;
    const view = open(core, "word", undefined, { afterFormat: () => { formatted++; } });
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    key(view, "b", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe("**word**");
    expect(formatted).toBe(1);
    key(view, "z", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe("word");
    core.setNoteEditorReadOnly(view, true);
    expect(view.state.readOnly).toBe(true);
    expect(view.state.facet(EditorView.editable)).toBe(false);
  });

  it("restarting the history leaves nothing to undo", () => {
    const view = open(core, "a");
    view.dispatch({ changes: { from: 1, insert: "b" }, userEvent: "input" });
    core.restartNoteEditorHistory(view);
    key(view, "z", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe("ab");
  });

  it("the host's keys run before CodeMirror's defaults (its menu's arrows)", () => {
    let arrows = 0;
    const view = open(core, "one\ntwo", 0, { host: keymap.of([{ key: "ArrowDown", run: () => { arrows++; return true; } }]) });
    key(view, "ArrowDown");
    expect(arrows).toBe(1);
    expect(view.state.selection.main.head).toBe(0);
  });
});

// ── Negative controls: the same checks fail once the core's piece for them is taken out ────────────────────────────

describe("negative controls: a core missing a piece fails its check", () => {
  it("without the note's Markdown language: no parse, and a menu opens inside code", () => {
    language.disabled = true;
    expect(() => expectParsesNoteSyntax(core)).toThrow();
    expect(() => expectNoMenuInCode(core)).toThrow();
  });

  it("without editorAfterBlock's step: Enter on an empty item leaves no blank line", () => {
    vi.spyOn(afterBlock, "leaveMarkupStep").mockImplementation(insertNewlineContinueMarkup);
    expect(() => expectEnterLeavesListWithBlankLine(core)).toThrow();
  });

  it("without editorKeyboard (and its editorTouch): a tap under the last line opens nothing", () => {
    vi.spyOn(keyboard, "editorKeyboard").mockReturnValue([]);
    expect(() => expectTapBelowLastLineOpensParagraph(core)).toThrow();
  });
});
