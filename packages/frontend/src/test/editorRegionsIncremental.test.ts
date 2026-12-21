// The drawn blocks of the note editor (embeds and pictures, formulas, tables) redo only what a transaction may have
// changed (lib/editorRegions). Whatever they redo, the result must be what drawing the same text from scratch gives:
// an edit on one line can change how every later line reads (a code fence, a `$$` block, an HTML comment opened or
// broken), and a field that stops too early leaves a drawing missing, or a stale one covering text that is now
// something else (a table widget is also an atomic range, so the caret would skip that text).
import { PROPS_SEED } from "./helpers/propsConfig";
import { describe, expect, it } from "vitest";
import { EditorState, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, type WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { editorMarkdownLanguage } from "../lib/editorMarkdownLanguage";
import { parsedState } from "../lib/editorSyntax";
import { editorEmbeds, embedEditorFocus } from "../lib/editorEmbeds";
import { editorMath } from "../lib/editorMath";
import { editorTables } from "../lib/editorTables";

const context = () => ({ nodes: [{ id: "n1", title: "Alpha", markdown: "alpha body" }] as never, from: null });

// Each field as the editor runs it, and its state a pure function of text and caret: embeds focused (the caret's lines
// show their text); tables beside the focus field and unfocused, since a focused caret opens a table and which one stays
// open depends on where the caret came from, which a state drawn from scratch cannot know.
type Field = { extension: Extension; widgets: readonly string[]; focused?: true };
const FIELDS: Record<string, Field> = {
  embeds: { extension: editorEmbeds(context), widgets: ["EmbedWidget", "ImageWidget"], focused: true },
  math: { extension: editorMath, widgets: ["MathWidget"] },
  tables: { extension: [editorEmbeds(context), editorTables(context)], widgets: ["TableWidget"] },
};

/** The state after a transaction, with its whole syntax tree (the next transaction stores it, as the editor's background parse does). */
function settle(state: EditorState): EditorState {
  return parsedState(state, state.doc.length, 10_000);
}

function fresh(doc: string, anchor: number, field: Field): EditorState {
  const state = EditorState.create({ doc, selection: { anchor }, extensions: [editorMarkdownLanguage(), field.extension] });
  return settle(field.focused ? state.update({ effects: embedEditorFocus.of(true) }).state : state);
}

type Drawn = { at: string; widget: WidgetType | undefined };

function drawn(state: EditorState, widgets?: readonly string[]): Drawn[] {
  const out: Drawn[] = [];
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === "function") continue;
    (source as DecorationSet).between(0, state.doc.length, (from, to, deco: Decoration) => {
      if (widgets && !widgets.includes(deco.spec.widget?.constructor.name)) return;
      out.push({ at: `${from}-${to} ${deco.spec.widget?.constructor.name ?? "mark"}`, widget: deco.spec.widget });
    });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Positions and kinds, plus whether each widget shows the same thing (a stale table keeps its old text). */
function same(incremental: EditorState, scratch: EditorState, widgets: readonly string[]): { ok: boolean; got: string[]; want: string[] } {
  const a = drawn(incremental, widgets), b = drawn(scratch, widgets);
  const got = a.map((d) => d.at), want = b.map((d) => d.at);
  const ok = got.length === want.length && a.every((d, i) => d.at === b[i]!.at && (!d.widget || d.widget.eq(b[i]!.widget as never)));
  return { ok, got, want };
}

/** Edit `doc` (caret at `anchor`) by `change` in a state that drew `doc` first, and from scratch; both drawings. */
function editBoth(doc: string, anchor: number, change: { from: number; to?: number; insert?: string }, field: Field) {
  const before = fresh(doc, anchor, field);
  const after = settle(before.update({ changes: change }).state);
  return { after, scratch: fresh(after.doc.toString(), after.selection.main.head, field) };
}

function kinds(state: EditorState): string[] {
  return drawn(state, ["MathWidget", "TableWidget"]).map((d) => d.at);
}

describe("incremental drawing equals drawing from scratch", () => {
  it("deleting a backtick of an unclosed fence draws the formula below it", () => {
    const doc = "intro\n\n```\n\ntext $x$ end\n";
    const { after, scratch } = editBoth(doc, 0, { from: 7, to: 8 }, FIELDS.math!);
    expect(kinds(scratch)).toEqual(["16-19 MathWidget"]);
    expect(kinds(after)).toEqual(kinds(scratch));
  });

  it("deleting a `$` of an unclosed `$$` draws the table below it", () => {
    const doc = "intro\n\n$$\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nend\n";
    const { after, scratch } = editBoth(doc, 0, { from: 7, to: 8 }, FIELDS.tables!);
    expect(kinds(scratch).some((k) => k.endsWith("TableWidget"))).toBe(true);
    expect(kinds(after)).toEqual(kinds(scratch));
  });

  it("a `$$` that becomes `$!$` leaves no table drawn inside the formula that now opens below it", () => {
    const doc = "intro\n\n$$\nx\n$$\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nend\n";
    const { after, scratch } = editBoth(doc, 0, { from: 8, insert: "!" }, FIELDS.tables!);
    expect(kinds(scratch).some((k) => k.endsWith("TableWidget"))).toBe(false);
    expect(kinds(after)).toEqual(kinds(scratch));
  });

  it("an HTML comment that stops being one draws the formula below it", () => {
    const doc = "intro\n\n<!--\n\ntext $x$ end\n";
    const { after, scratch } = editBoth(doc, 0, { from: 8, to: 9 }, FIELDS.math!);
    expect(kinds(scratch).some((k) => k.endsWith("MathWidget"))).toBe(true);
    expect(kinds(after)).toEqual(kinds(scratch));
  });

  // Random edits made of the characters that change how later lines read. Seeded: a failure names its seed, the text
  // before the step and the edit. `REGIONS_SEEDS=400 npx vitest run <this file>` searches further.
  const SEEDS = Number(process.env.REGIONS_SEEDS ?? 40), STEPS = 60;
  const PIECES = ["`", "```", "~~~", "$", "$$", "|", "| a | b |", "|---|---|", "-", "---", "<!--", "-->", "\n", "\n\n", " ", "x", "![[Alpha]]", "![p](a.png)", "> ", "- ", "    ",
    "\n```\n", "\n$$\n", "\n<!--\n", "\n---\n", "\n| a | b |\n| --- | --- |\n| 1 | 2 |\n"];
  const START = "intro $a$ text\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx^2\n$$\n\n![[Alpha]]\n\n![p](a.png)\n\n```\ncode $y$\n```\n\nlast $z$ line\n";

  function random(seed: number): () => number {
    let s = seed * 2654435761 >>> 0;
    return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /** Every node of the parse with its place: lezer's incremental parse, rarely, ends a block where a parse from scratch
   *  would not (a table whose delimiter row breaks stays apart from the paragraph above it). Those steps say nothing
   *  about the redrawing, which can only draw what the editor's tree says, so they are counted and not compared. */
  function parseOf(state: EditorState): string {
    const out: string[] = [];
    syntaxTree(state).iterate({ enter: (n) => { out.push(`${n.name}@${n.from}-${n.to}`); } });
    return out.join(" ");
  }

  for (const [name, field] of Object.entries(FIELDS)) {
    it(`${name}: ${SEEDS} seeds × ${STEPS} random edits`, { timeout: 120_000 }, () => {
      const failures: string[] = [];
      let compared = 0, parsedApart = 0;
      for (let seed = PROPS_SEED; seed < PROPS_SEED + SEEDS; seed++) {
        const rnd = random(seed);
        let state = fresh(START, 0, field);
        for (let step = 0; step < STEPS; step++) {
          const len = state.doc.length;
          const at = Math.floor(rnd() * (len + 1));
          const change = rnd() < 0.55 || len === 0
            ? { from: at, insert: PIECES[Math.floor(rnd() * PIECES.length)]! }
            : { from: Math.min(at, len - 1), to: Math.min(len, at + 1 + Math.floor(rnd() * 3)) };
          const newLen = len + (change.insert !== undefined ? change.insert.length : -(change.to! - change.from));
          const caret = Math.floor(rnd() * (newLen + 1));
          const prevDoc = state.doc.toString(), prevCaret = state.selection.main.head;
          state = settle(state.update({ changes: change, selection: { anchor: caret } }).state);
          const scratch = fresh(state.doc.toString(), caret, field);
          if (parseOf(state) !== parseOf(scratch)) { parsedApart++; continue; }
          compared++;
          const check = same(state, scratch, field.widgets);
          if (!check.ok) {
            failures.push(`seed ${seed} step ${step}: ${JSON.stringify(prevDoc)} caret ${prevCaret}, edit ${JSON.stringify(change)} caret ${caret}: got ${JSON.stringify(check.got)} want ${JSON.stringify(check.want)}`);
            break;
          }
        }
      }
      expect(failures.length, failures.slice(0, 3).join("\n")).toBe(0);
      // Nearly every step is compared (measured: a handful of 2,400 parse apart).
      expect(parsedApart, `${parsedApart} steps parsed apart, ${compared} compared`).toBeLessThan(compared / 50);
    });
  }
});
