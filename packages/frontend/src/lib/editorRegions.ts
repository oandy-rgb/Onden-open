import type { EditorState, Range, Transaction } from "@codemirror/state";
import type { Decoration, DecorationSet } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

// The note editor's drawn blocks (embeds and pictures, formulas, tables: lib/editorEmbeds, editorMath, editorTables) are
// StateFields, because block widgets may not come from a view plugin, and a field sees every transaction. Rebuilding one
// over the whole note on each key made a key cost the note's size (issue #2391: a 600k-character note, seconds per key on
// a phone). Here is the one rule they share for what a transaction can have changed, so each of them redoes only that:
//
//   - the lines an edit touched, widened to the top-level blocks around them (a table, a paragraph with a formula that
//     spans lines) and to whatever was drawn there before (a widget the edit cut into);
//   - past the edit, every top-level block up to the first one that starts where a top-level block started before the
//     edit (the old parse, mapped through the edit). An edit can change how all later lines read (a code fence, a `$$`
//     block or an HTML comment opened, closed or broken); where both parses start a block at the same text, the parser
//     starts afresh on text that did not change, so everything from there reads as before. Usually that is the next
//     block; an unclosed fence that loses a backtick reaches to the note's end. The rule reads the syntax tree, so it
//     knows every construct the grammar knows (no per-field list of characters to keep in step with the grammar). A field
//     that also reads lines from the text itself names what changes that reading (`textStructure`);
//   - with `caret`, the lines the selection left and the lines it reached (the drawings step aside for the caret);
//   - where the syntax tree grew (the parser runs ahead in pieces: a block is drawn once the parse covers it). Past the
//     parse's end nothing is decided: what was drawn there stays until the parse covers it, and is redone then.
//
//   const field = StateField.define<DecorationSet>({
//     create: (state) => Decoration.set(drawIn(state, 0, state.doc.length), true),
//     update(deco, tr) {
//       const redo = regionsToRedo(tr, deco, { caret: true });
//       return redo === "all" ? Decoration.set(drawIn(tr.state, 0, tr.state.doc.length), true)
//         : redrawRegions(deco.map(tr.changes), redo, (from, to) => drawIn(tr.state, from, to));
//     },
//   });
//
// `drawIn(state, from, to)` must return the decorations that START in from..to (a region is whole blocks, so a drawing
// that starts inside one also ends inside it).

export type Region = { from: number; to: number };

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree["topNode"];

type RegionRules = {
  /** For a field that reads some lines from the text itself rather than the syntax tree (embeds find code fences with
   *  `fenceScanner`, so a line is never a widget before the parse reaches it, and the scanner's fences are not the
   *  grammar's: a ``` inside an HTML comment opens one): the text that changes how that reading goes for every later
   *  line, tested on each changed line before and after the edit (no `g` flag). An edit whose lines match it redoes the
   *  whole note. Whatever the field reads from the tree needs no rule here. */
  textStructure?: RegExp;
  /** The drawings step aside for the caret or a selection: the lines it left and reached are redone. */
  caret?: boolean;
  /** Places to redo besides what the transaction changed (the editor gained or lost focus: the selection's lines). */
  also?: readonly Region[];
};

/** An edit this large is a replaced note (switching notes, a restored version): the whole note is redone. */
const WHOLE_NOTE_EDIT = 20_000;

/** What `tr` may have changed in the drawn blocks `drawn` (before mapping), in the new document: null when nothing,
 *  "all" when the whole note must be redone, otherwise the regions to redo (whole lines and blocks, sorted, not overlapping). */
export function regionsToRedo(tr: Transaction, drawn: DecorationSet, rules: RegionRules): Region[] | "all" | null {
  const { startState: before, state } = tr;
  const spots: Region[] = [...(rules.also ?? [])];
  const treeBefore = syntaxTree(before), treeNow = syntaxTree(state);
  if (tr.docChanged) {
    let whole = false;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      if (whole) return;
      if (toA - fromA > WHOLE_NOTE_EDIT || toB - fromB > WHOLE_NOTE_EDIT) { whole = true; return; }
      if (rules.textStructure) {
        const linesWere = before.doc.sliceString(before.doc.lineAt(fromA).from, before.doc.lineAt(toA).to);
        const linesNow = state.doc.sliceString(state.doc.lineAt(fromB).from, state.doc.lineAt(toB).to);
        if (rules.textStructure.test(linesWere) || rules.textStructure.test(linesNow)) { whole = true; return; }
      }
      // The block the edit began in before it, mapped: an edit that splits or shortens it changes how its start reads.
      const blockWas = topBlockIn(treeBefore, fromA);
      const from = blockWas ? Math.min(fromB, tr.changes.mapPos(blockWas.from, -1)) : fromB;
      // Past the edit, up to the line where both parses read alike again; not known yet, up to where the parse ends.
      const agrees = sameReadingFrom(tr, treeBefore, treeNow, toB);
      spots.push({ from, to: agrees === null ? Math.max(toB, Math.min(treeNow.length, state.doc.length)) : Math.max(toB, agrees - 1) });
    });
    if (whole) return "all";
  }
  if (rules.caret && (tr.docChanged || tr.selection || spots.length)) {
    for (const r of before.selection.ranges) spots.push({ from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1) });
    for (const r of state.selection.ranges) spots.push({ from: r.from, to: r.to });
  }
  if (treeBefore !== treeNow) {
    const grewFrom = tr.docChanged ? tr.changes.mapPos(treeBefore.length, -1) : treeBefore.length;
    if (treeNow.length > grewFrom) spots.push({ from: grewFrom, to: treeNow.length });
    // A shorter tree (a parse taken part-way): what was drawn past its end stays until the parse covers it again.
    // As long, with no edit: another parse of the same text (the language arrived, a code block's language loaded).
    else if (treeNow.length === grewFrom && !tr.docChanged) return "all";
  }
  if (!spots.length) return null;
  const mapped = tr.docChanged ? drawn.map(tr.changes) : drawn;
  return merge(spots.map((spot) => widen(state, mapped, spot)));
}

/** `drawn` (already mapped through the edit) with what starts in `regions` drawn again by `drawIn`. */
export function redrawRegions(drawn: DecorationSet, regions: readonly Region[] | null, drawIn: (from: number, to: number) => Range<Decoration>[]): DecorationSet {
  if (!regions || !regions.length) return drawn;
  const add: Range<Decoration>[] = [];
  for (const r of regions) for (const d of drawIn(r.from, r.to)) if (d.from >= r.from && d.from <= r.to) add.push(d);
  return drawn.update({
    filter: (from) => !regions.some((r) => from >= r.from && from <= r.to),
    filterFrom: regions[0]!.from,
    filterTo: regions[regions.length - 1]!.to,
    add,
    sort: true,
  });
}

/** `spot` grown to whole lines, then to the top-level blocks at its ends and to the drawings it overlaps. */
function widen(state: EditorState, drawn: DecorationSet, spot: Region): Region {
  const doc = state.doc;
  let from = doc.lineAt(Math.max(0, Math.min(spot.from, doc.length))).from;
  let to = doc.lineAt(Math.max(0, Math.min(Math.max(spot.from, spot.to), doc.length))).to;
  for (let round = 0; round < 3; round++) {
    const start = from, end = to;
    const head = topBlock(state, from), tail = topBlock(state, to);
    if (head) from = Math.min(from, head.from);
    if (tail) to = Math.max(to, tail.to);
    drawn.between(from, to, (f, t) => { from = Math.min(from, f); to = Math.max(to, t); });
    from = doc.lineAt(from).from;
    to = doc.lineAt(Math.min(to, doc.length)).to;
    if (from === start && to === end) break;
  }
  return { from, to };
}

/** The top-level block (a child of the document node) around or touching `pos`, if the parse has reached it. */
function topBlock(state: EditorState, pos: number): Region | null {
  return topBlockIn(syntaxTree(state), pos);
}

/** The top-level block around `pos` in `tree`, or the ones that end or start right at it (a caret at a formula's end
 *  touches it), as one span. */
function topBlockIn(tree: Tree, pos: number): Region | null {
  if (pos > tree.length) return null;
  let out: Region | null = null;
  for (const side of [-1, 1] as const) {
    let node = tree.resolveInner(pos, side);
    while (node.parent?.parent) node = node.parent;
    if (node.parent) out = out ? { from: Math.min(out.from, node.from), to: Math.max(out.to, node.to) } : { from: node.from, to: node.to };
  }
  return out;
}

/** The start of the line of the first top-level block past `toB` (the end of an edit, in the new text) that also started
 *  a top-level block at the same text before `tr`, on a line that started at the same text too: from that line on the
 *  text is the one parsed before, and both parses start it afresh, so everything from there reads the same. (A block
 *  start alone is not enough: four spaces typed before a fence leave the block starting at the same place, as code.)
 *  Null when the parse (before or after) ends before such a block is found, so it cannot be told yet. */
function sameReadingFrom(tr: Transaction, treeBefore: Tree, treeNow: Tree, toB: number): number | null {
  const back = tr.changes.invertedDesc;
  const docNow = tr.state.doc, docBefore = tr.startState.doc;
  for (let block: SyntaxNode | null = treeNow.topNode.childAfter(toB); block; block = block.nextSibling) {
    if (block.from >= treeNow.length) return null;
    const line = docNow.lineAt(block.from).from;
    if (line < toB) continue;
    const old = back.mapPos(block.from, 1), oldLine = back.mapPos(line, 1);
    if (old >= treeBefore.length) return null;
    if (docBefore.lineAt(oldLine).from !== oldLine) continue;
    const there = treeBefore.topNode.childAfter(old);
    if (there && there.from === old) return line;
  }
  return null;
}

function merge(regions: Region[]): Region[] {
  const sorted = [...regions].sort((a, b) => a.from - b.from);
  const out: Region[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}
