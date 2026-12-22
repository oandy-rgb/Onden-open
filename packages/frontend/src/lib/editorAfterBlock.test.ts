import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { editorMarkdownLanguage } from "./editorMarkdownLanguage";
import { leaveMarkupStep, openParagraphAtEnd } from "./editorAfterBlock";
import { seedFrom } from "../test/helpers/propsConfig";

// The preview reads the document as CommonMark: what is typed after the last block must be a paragraph of its own at the
// top level of the page, not a lazy continuation of a list item, quote or table row. The run's fresh seed (TEST_SEED=<n> or PROPS_SEED=<n> replays one), printed so a failure replays.
const SEED = seedFrom("TEST_SEED");
console.info(`[editorAfterBlock] seed ${SEED}`);
let state = SEED;
const rand = (n: number) => { state = (state * 1664525 + 1013904223) % 4294967296; return state % n; };
const word = () => ["alpha", "beta", "gamma", "delta"][rand(4)]!;

let view: EditorView | null = null;
afterEach(() => { view?.destroy(); view = null; });
function open(doc: string): EditorView {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: [editorMarkdownLanguage(), history(), keymap.of([])] }),
  });
  return view;
}
const type = (v: EditorView, text: string) => v.dispatch(v.state.replaceSelection(text));

/** Top-level nodes of the page the markdown reads as. */
function topLevel(md: string): Array<{ type: string; text: string }> {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(md) as { children: Array<{ type: string; position: { start: { offset: number }; end: { offset: number } } }> };
  return tree.children.map((n) => ({ type: n.type, text: md.slice(n.position.start.offset, n.position.end.offset) }));
}

const BLOCKS: Array<[string, () => string]> = [
  ["task", () => `- [ ] ${word()} one\n- [x] ${word()} two`],
  ["list", () => `- ${word()}\n- ${word()}`],
  ["numbered", () => `1. ${word()}\n2. ${word()}`],
  ["heading", () => `# ${word()}`],
  ["quote", () => `> ${word()}\n> ${word()}`],
  ["image", () => `![${word()}](/media/${word()}.png)`],
  ["table", () => `| a | b |\n| --- | --- |\n| ${word()} | ${word()} |`],
  ["embed", () => `![[${word()}]]`],
  ["code", () => "```ts\nlet a = 1;\n```"],
];

describe("a tap under the last line", () => {
  for (const [name, make] of BLOCKS) {
    for (const taps of [1, 2]) {
      it(`${name} last, tapped ${taps}×: one empty plain line at the end, the next text is its own paragraph`, () => {
        const intro = `${word()} intro`;
        const v = open(`${intro}\n\n${make()}`);
        for (let i = 0; i < taps; i++) openParagraphAtEnd(v);
        const doc = v.state.doc;
        expect(doc.line(doc.lines).text).toBe("");
        expect(v.state.selection.main.head).toBe(doc.length);
        expect(doc.line(doc.lines - 1).text).toBe("");
        type(v, "typed");
        const nodes = topLevel(v.state.doc.toString());
        expect(nodes[nodes.length - 1]).toEqual({ type: "paragraph", text: "typed" });
        expect(nodes.length).toBe(topLevel(`${intro}\n\n${v.state.doc.toString().split("\n\n").slice(1, -1).join("\n\n")}`).length + 1);
      });
    }
  }

  it("a blank line right under a list item becomes a real paragraph break", () => {
    const v = open("- a\n- b\n");
    openParagraphAtEnd(v);
    type(v, "typed");
    expect(v.state.doc.toString()).toBe("- a\n- b\n\ntyped");
  });

  it("a plain paragraph last gets ONE new line, as Enter at its end would make; more taps add nothing", () => {
    for (const taps of [1, 2, 3]) {
      const v = open("hello");
      for (let i = 0; i < taps; i++) openParagraphAtEnd(v);
      expect(v.state.doc.toString()).toBe("hello\n");
      expect(v.state.selection.main.head).toBe("hello\n".length);
      v.destroy();
    }
  });

  it("a last line that is already empty only gets the caret", () => {
    for (const doc of ["hello\n", "hello\n\n", ""]) {
      const v = open(doc);
      openParagraphAtEnd(v);
      expect(v.state.doc.toString()).toBe(doc);
      expect(v.state.selection.main.head).toBe(doc.length);
      v.destroy();
    }
  });

  it("a note the reader cannot edit is not changed: the tap only places the caret", () => {
    for (const ro of [[EditorState.readOnly.of(true)], [EditorView.editable.of(false)]]) {
      view = new EditorView({
        parent: document.body,
        state: EditorState.create({ doc: "- [ ] hw", extensions: [editorMarkdownLanguage(), ...ro] }),
      });
      openParagraphAtEnd(view);
      expect(view.state.doc.toString()).toBe("- [ ] hw");
      expect(view.state.selection.main.head).toBe("- [ ] hw".length);
      view.destroy(); view = null;
    }
  });

  it("one undo takes the added line back", () => {
    const v = open("- [ ] hw");
    openParagraphAtEnd(v);
    expect(v.state.doc.toString()).toBe("- [ ] hw\n\n");
    undo(v);
    expect(v.state.doc.toString()).toBe("- [ ] hw");
  });
});

describe("Enter on an empty list or quote item", () => {
  const leave = (doc: string, caret = doc.length) => {
    const v = open(doc);
    v.dispatch({ selection: { anchor: caret } });
    expect(leaveMarkupStep(v)).toBe(true);
    return v;
  };

  for (const [name, doc] of [
    ["bullet", "- t1\n- t2\n- "],
    ["numbered", "1. t1\n2. t2\n3. "],
  ] as const) {
    it(`${name}: what is typed next is a paragraph of its own`, () => {
      const v = leave(doc);
      type(v, "after");
      const nodes = topLevel(v.state.doc.toString());
      expect(nodes[nodes.length - 1]).toEqual({ type: "paragraph", text: "after" });
      expect(nodes).toHaveLength(2);
    });
  }

  it("a one-level exit from a nested list keeps the parent's marker and adds no blank line", () => {
    const v = leave("- a\n  - b\n  - c\n  - ");
    expect(v.state.doc.toString()).toBe("- a\n  - b\n  - c\n- ");
  });

  it("a list that is only the empty item is left the same way", () => {
    const v = leave("intro\n\n- ");
    type(v, "after");
    expect(topLevel(v.state.doc.toString()).map((n) => n.type)).toEqual(["paragraph", "paragraph"]);
  });

  it("a blank line already there is not doubled", () => {
    const v = leave("- a\n\n- ");
    expect(v.state.doc.toString()).not.toContain("\n\n\n");
  });

  it("randomized: any list of random words, then leaving, then typing, gives a separate paragraph", () => {
    for (let n = 0; n < 20; n++) {
      const items = Array.from({ length: 2 + rand(3) }, () => word());
      const numbered = rand(2) === 0;
      const doc = items.map((w, i) => (numbered ? `${i + 1}. ${w}` : `- ${w}`)).join("\n") + (numbered ? `\n${items.length + 1}. ` : "\n- ");
      const v = leave(doc);
      type(v, "after");
      const nodes = topLevel(v.state.doc.toString());
      expect(nodes[nodes.length - 1]).toEqual({ type: "paragraph", text: "after" });
      v.destroy();
    }
  });
});
