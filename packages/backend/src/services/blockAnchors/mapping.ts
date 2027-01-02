// Moving anchors across one body change. Pure: rows and texts in, rows out — no database, so the
// rules can be tested exhaustively (store.ts does the reading and writing).
//
// Per anchor:
//   0. the editor said where it moved the anchor (ctx.carried) and the new text bears that out (borneOut): it stands there.
//      This is what tells apart paragraphs that read alike, which 1 and 2 cannot.
//   A paragraph that stood twice or more, word for word, is told from its copies by place only (copies.ts): the copies that stayed are paired
//   with the copies left in order, another copy's place is never taken; a write too large to diff pairs them in order when it leaves as many.
//   With no ChangeSet from the editor, a write can swap paragraphs, and its derived changes follow whatever text two of them share: a block
//      that stands elsewhere word for word (ownWords.ts) is taken there before positions are followed.
//   1. positions are trusted (they were measured on `before`): move them with the ChangeSet
//      (start assoc 1, end assoc -1, TrackDel: typing at a boundary does not widen the block),
//      then check the text there still resembles the quote. Position kept but text replaced → find again.
//      A paragraph this edit cut in two keeps its anchor on one half: the one with the `{…}`, else the first
//      (@onden/markdown splitAnchorSpan, the same rule the editor applies).
//   2. otherwise (positions not measured on `before`, deleted ends, doubtful, lost) look the quote up
//      in the whole note: findQuote() decides valid / maybe / lost. It never answers "valid" for a
//      doubtful or non-unique match.
// Only a `valid` anchor has a position: a `maybe` or `lost` anchor's `span` is NO_POSITION and its best guess lives in `candidate`.
// The span such an anchor used to keep was where it last stood, a value that depended on which saves happened after it stopped being valid.
// An anchor is looked up once per body: one that is `maybe`/`lost`, not pending, and was concluded on exactly `after` (ctx.settled)
// is left as it is and takes no lookup, so the pass over pending anchors ends however many `maybe`/`lost` ones the note holds.
// A quote that is intact in the note (cut by a blank line, or standing as whole lines exactly once) is found first and costs no
// lookup: sorting or cut-and-paste moves any number of blocks, and a block without a valid anchor after this save gets a new
// identity (services/blockNodes.ts), which would replace its task with a new one.
// At most FIND_BUDGET whole-note scans per save (one costs ~50 ms at 175k characters); the rest
// are marked `recoveryPending` and are looked up by the next body write.

import { MapMode, type ChangeSet } from "@codemirror/state";
import { cutParagraphAt, dice, findCutParagraph, findQuote, onlyExactLines, KEEP_MOVED, lineAlign, lineTable, quoteAt, spansOverlap, type Found, type LineTable, type Quote, type Span } from "./similarity.js";
import { deriveChangeSet } from "./changes.js";
import { bodyPair, retitled, sameWords, sameWordsButTime } from "./ownWords.js";
import { copyTeller, type Copies } from "./copies.js";
import type { AnchorStatus } from "@onden/contract";
import { blockSpans, splitAnchorSpan } from "@onden/markdown";
import type { AnchorFact, MoveAnchorsFn } from "../../spine/stampedMerge/index.js";

export const FIND_BUDGET = 5;

/** The `span` of an anchor that is not `valid`: "stands nowhere". block_anchors.from_utf16/to_utf16 are NOT NULL (and the wire row's
 *  `from`/`to` are numbers), so an empty span at 0 says it; every reader that places a block looks at `valid` anchors only
 *  (the others are read by `candidate` and `quote`). */
export const NO_POSITION: Span = { from: 0, to: 0 };

export type MovedHow = "editor" | "diff" | "found" | "unchanged";

export type AnchorState = {
  anchorId: string;
  span: Span;
  quote: Quote;
  status: AnchorStatus;
  /** maybe: where it may be; lost: the best guess. */
  candidate: Span | null;
  recoveryPending: boolean;
};

export type MovedAnchor = AnchorState & { how: MovedHow; changed: boolean };

/** Where the writer's editor says an anchor it moved (cut and paste, a moved block) now stands, in the new text. Unverified. */
export type CarriedAnchor = { id: string; from: number; to: number };

export type MoveContext = {
  /** The note's text the anchors were measured on, or null when unknown (then nothing is moved by position). */
  before: string | null;
  after: string;
  /** The editor's own ChangeSet, already verified (changes.ts verifiedEditorChanges). */
  editorChanges: ChangeSet | null;
  /** The editor's hints for this save. Their positions were measured on the editor's text, so they are read only when
   *  `editorChanges` shows that `after` is that text. Only the node that takes the write has them: others get the rows it stores. */
  carried: readonly CarriedAnchor[] | undefined;
  /** Anchor ids whose stored positions were measured on `before`; others are found by their quote. */
  trusted: (anchorId: string) => boolean;
  /** Lookups allowed in this call. Product code leaves it out (FIND_BUDGET); the tests vary it to show that where the
   *  budget is cut changes only how many passes it takes, never where the passes end (anchorPath.property.test.ts). */
  findBudget?: number;
  /** The anchor's `maybe`/`lost` conclusion was reached on exactly `after` (its stored body hash is the hash of `after`). Such an anchor
   *  is not looked up again unless it is pending. Leave out where nothing is known (every anchor is then looked up when it needs it). */
  settled?: (anchorId: string) => boolean;
};

/** What puts a paragraph into a list item: text inserted before it that opens with a list marker (`- `, `1. `). */
const LIST_PREFIX = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** Text inserted before a block that is only a prefix of its line (no line break: a whole new line is another block). */
const startsListItem = (inserted: string): boolean => !inserted.includes("\n") && LIST_PREFIX.test(inserted);

const sameSpan = (a: Span | null, b: Span | null) => (a === null || b === null ? a === b : a.from === b.from && a.to === b.to);

export function moveAnchors(anchors: AnchorState[], ctx: MoveContext): MovedAnchor[] {
  return moveByHintPositionQuote(anchors, ctx, borneOut(anchors, ctx)).map(onlyValidHasPosition);
}

/** Whether a block starts at `at`, read from that line alone: `blockSpans` reads nothing from a body over BLOCK_PARSE_MAX. */
function startsBlockOfItsLine(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at);
  const line = text.slice(lineStart, end === -1 ? text.length : end);
  const indent = line.length - line.trimStart().length;
  const inLine = at - lineStart - indent;
  return inLine <= 0 || blockSpans(line.slice(indent)).some((s) => s.start === inLine);
}

/** The hints to believe, by anchor id: at that place the new text has whole lines that read what the anchor recorded, and no
 *  other hint wants the place (or sends the same anchor elsewhere). A hint that fails is as if it had not been sent. */
function borneOut(anchors: AnchorState[], ctx: MoveContext): Map<string, Span> {
  const believed = new Map<string, Span>();
  if (!ctx.editorChanges || !ctx.carried) return believed;
  const quoted = new Map(anchors.map((a) => [a.anchorId, a.quote.text]));
  const fit = ctx.carried.filter(({ id, from, to }) =>
    from >= 0 && from < to && to <= ctx.after.length && ctx.after.slice(from, to) === quoted.get(id) && sameSpan(lineAlign(ctx.after, { from, to }), { from, to }));
  for (const h of fit) {
    const contested = fit.some((o) => (o.id === h.id) !== sameSpan(o, h));
    if (!contested) believed.set(h.id, { from: h.from, to: h.to });
  }
  return believed;
}

/** One rule for every way an anchor ends up `maybe` or `lost` (a lookup, a budget overflow, a row written before this rule): its span is
 *  NO_POSITION. A row that still holds an old span counts as changed once. */
function onlyValidHasPosition(m: MovedAnchor): MovedAnchor {
  if (m.status === "valid" || sameSpan(m.span, NO_POSITION)) return m;
  return { ...m, span: NO_POSITION, changed: true };
}

function moveByHintPositionQuote(anchors: AnchorState[], ctx: MoveContext, hints: Map<string, Span>): MovedAnchor[] {
  let changeSet: ChangeSet | null = null;
  let how: MovedHow = "diff";
  const changes = (): ChangeSet => {
    if (changeSet) return changeSet;
    if (ctx.editorChanges) { changeSet = ctx.editorChanges; how = "editor"; } else changeSet = deriveChangeSet(ctx.before!, ctx.after);
    return changeSet;
  };
  let table: LineTable | null = null;
  const quoteInAfter = (span: Span): Quote => quoteAt(ctx.after, span, (table ??= lineTable(ctx.after)));
  /** Where the positions of this write lead an anchor measured on `before`. */
  const byPosition = (span: Span): { from: number | null; to: number | null } => {
    const cs = changes();
    const mapped = cs.mapPos(span.from, 1, MapMode.TrackDel);
    // A list marker (and task box) put in front of the block — the task tag does it, so does the person typing `- ` —
    // is not text typed into the block: it still starts where it did, the new list item.
    const before = cs.mapPos(span.from, -1, MapMode.TrackDel);
    const from = mapped !== null && before !== null && mapped > before && startsListItem(ctx.after.slice(before, mapped)) ? before : mapped;
    return { from, to: cs.mapPos(span.to, -1, MapMode.TrackDel) };
  };
  const measured = (a: AnchorState) => a.status === "valid" && ctx.before !== null && ctx.trusted(a.anchorId);
  const pair = ctx.before === null ? null : bodyPair(ctx.before, ctx.after);
  const tellCopies = ctx.before === null ? null : copyTeller(ctx.before, ctx.after, ctx.editorChanges);
  /** What the copies of an anchor's words leave it (copies.ts), for an anchor whose place or conclusion was measured on `before`; else null.
   *  One that already stood nowhere there has no copy of its own: whatever was there and stayed is another paragraph. */
  const copiesOf = (a: AnchorState, placed: boolean): Copies | null => {
    if (placed) return tellCopies!(a.quote.text, a.span.from);
    return tellCopies && !a.recoveryPending && ctx.trusted(a.anchorId) ? tellCopies(a.quote.text, null) : null;
  };
  const onCopy = (span: Span, c: Copies | null) => c !== null && c.others.some((o) => spansOverlap(span, o));
  /** Places taken by a block's words. */
  const moved: Span[] = [];
  /** A place positions lead to that another block's words took, and that does not say this anchor's words. */
  const takenByAnother = (a: AnchorState, span: Span) =>
    moved.some((c) => spansOverlap(span, c)) && !sameWords(a.quote.text, ctx.after.slice(span.from, span.to));
  // 1. Where an anchor stands without a lookup: undefined means its quote has to be looked up. The answer is the anchor's own.
  const keptByPosition = (a: AnchorState): MovedAnchor | undefined => {
    // Already looked up on this very body and not waiting for a lookup: the answer cannot change.
    if (a.status !== "valid" && !a.recoveryPending && ctx.settled?.(a.anchorId)) {
      return { ...a, how: "unchanged", changed: false };
    }
    // 1. Follow the text by position.
    if (measured(a)) {
      const c = copiesOf(a, true);
      if (c?.stays) {
        const unchanged = sameSpan(c.stays, a.span);
        return {
          ...a, span: c.stays, quote: unchanged ? a.quote : quoteInAfter(c.stays), candidate: null, recoveryPending: false,
          how: unchanged ? "unchanged" : ctx.editorChanges ? "editor" : "diff", changed: !unchanged || a.recoveryPending || a.candidate !== null,
        };
      }
      const { from, to } = byPosition(a.span);
      // A paragraph cut in two by this edit: the identity goes to the half with the `{…}` (業主 2026-11-08; the editor
      // applies the same rule as the person types). A line diff maps the span onto the first half only, so the cut is
      // looked for where the paragraph starts, whichever way the change was derived.
      const cutSpan = from === null || ctx.after.startsWith(a.quote.text, from) ? null : cutParagraphAt(a.quote.text, ctx.after, from);
      if (cutSpan && !takenByAnother(a, cutSpan) && !onCopy(cutSpan, c)) {
        return { ...a, span: cutSpan, quote: quoteInAfter(cutSpan), candidate: null, recoveryPending: false, how, changed: true };
      }
      if (from !== null && to !== null && to > from) {
        const text = ctx.after.slice(from, to);
        if (dice(a.quote.text, text) >= KEEP_MOVED || sameWordsButTime(a.quote.text, text) || (ctx.editorChanges && retitled(a.quote.text, text))) {
          const cut = splitAnchorSpan(a.quote.text, text);
          const span = cut ? { from: from + cut.from, to: from + cut.to } : { from, to };
          if (takenByAnother(a, span) || onCopy(span, c)) return undefined;
          // A one-line block spreads over two lines only from where a block starts (after `> ` or a list marker too): elsewhere the character diff
          // led into another block's tag. Looked up instead.
          if (!a.quote.text.includes("\n") && ctx.after.slice(span.from, span.to).includes("\n")
            && !startsBlockOfItsLine(ctx.after, span.from)) return undefined;
          const unchanged = sameSpan(span, a.span) && ctx.after.slice(span.from, span.to) === a.quote.text;
          return {
            ...a, span, quote: unchanged ? a.quote : quoteInAfter(span),
            // a row that still holds a candidate (left by code before 215) is written once without it: a valid anchor has none (spine/stampedMerge/anchorUnit.ts)
            candidate: null, recoveryPending: false, how: unchanged ? "unchanged" : how, changed: !unchanged || a.recoveryPending || a.candidate !== null,
          };
        }
      }
    } else if (a.status === "valid" && a.span.to <= ctx.after.length && ctx.after.slice(a.span.from, a.span.to) === a.quote.text) {
      // Measured on another version of the note, but the text is exactly there: still right.
      return { ...a, candidate: null, recoveryPending: false, how: "unchanged", changed: a.recoveryPending || a.candidate !== null };
    }
    return undefined;
  };
  let budget = ctx.findBudget ?? FIND_BUDGET;
  const out: Array<MovedAnchor | undefined> = anchors.map(() => undefined);

  // Blocks found by their words claim their place first. With the editor's own ChangeSet nothing is: it says what moved.
  if (pair && !ctx.editorChanges) {
    anchors.forEach((a, index) => {
      if (!measured(a)) return;
      const { from, to } = byPosition(a.span);
      const span = pair.sameBlock(a.quote.text, a.span, from !== null && to !== null && to > from ? ctx.after.slice(from, to) : null);
      if (!span) return;
      moved.push(span);
      out[index] = { ...a, span, quote: quoteInAfter(span), candidate: null, recoveryPending: false, how: "found", changed: true };
    });
  }

  // A hint that puts an anchor where another one stays by its position claims a taken place: dropped, and that anchor is placed
  // by position like any without a hint — which may take the place of a further hint. All are dropped before any lookup.
  const hintedAt = new Map<string, number>();
  const unhinted: number[] = [];
  const at = (span: Span) => `${span.from}:${span.to}`;
  anchors.forEach((a, index) => {
    if (out[index]) return;
    const hinted = hints.get(a.anchorId);
    if (hinted) hintedAt.set(at(hinted), index); else unhinted.push(index);
  });
  for (let next = 0; next < unhinted.length; next++) {
    const index = unhinted[next]!;
    const kept = (out[index] = keptByPosition(anchors[index]!));
    if (kept?.status !== "valid") continue;
    const claimant = hintedAt.get(at(kept.span));
    if (claimant === undefined) continue;
    hintedAt.delete(at(kept.span));
    hints.delete(anchors[claimant]!.anchorId);
    unhinted.push(claimant);
  }
  anchors.forEach((a, index) => {
    const hinted = hints.get(a.anchorId);
    if (!hinted) return;
    const unchanged = a.status === "valid" && sameSpan(hinted, a.span);
    out[index] = {
      ...a, span: hinted, quote: unchanged ? a.quote : quoteInAfter(hinted), status: "valid", candidate: null,
      recoveryPending: false, how: unchanged ? "unchanged" : "editor", changed: !unchanged || a.recoveryPending || a.candidate !== null,
    };
  });
  const lookups = out.flatMap((m, index) => (m ? [] : [index]));
  const copies = new Map(lookups.map((index) => [index, copiesOf(anchors[index]!, measured(anchors[index]!))]));

  // 2. Look the quote up — after every anchor that kept its place has claimed its block, and in the order the
  // anchors had in the note: a block is found by one anchor only, and two paragraphs that read alike are told
  // apart by which anchor stood first, not by which one scores a hair higher.
  const claimed: Span[] = out.flatMap((m) => (m && m.status === "valid" ? [m.span] : []));
  // An anchor with no position (lost) comes after those that have one, and equal positions are told apart by the anchor's id —
  // not by where the row happens to sit in the table: ids are data, row order is not.
  const standsNowhere = (i: number) => (sameSpan(anchors[i]!.span, NO_POSITION) ? 1 : 0);
  lookups.sort((x, y) => standsNowhere(x) - standsNowhere(y) || anchors[x]!.span.from - anchors[y]!.span.from || (anchors[x]!.anchorId < anchors[y]!.anchorId ? -1 : anchors[x]!.anchorId > anchors[y]!.anchorId ? 1 : 0));
  const take = (index: number, span: Span) => {
    claimed.push(span);
    out[index] = { ...anchors[index]!, span, quote: quoteInAfter(span), status: "valid", candidate: null, recoveryPending: false, how: "found", changed: true };
  };
  // First every quote that is intact, then the scans: what a scan may take never depends on how many the budget let run.
  const scans = lookups.filter((index) => {
    const { text } = anchors[index]!.quote;
    const c = copies.get(index);
    const taken = c ? [...claimed, ...c.others] : claimed;
    const span = findCutParagraph(text, ctx.after, taken) ?? onlyExactLines(text, ctx.after, taken)
      ?? (measured(anchors[index]!) ? pair!.sameBlock(text, anchors[index]!.span, null, taken) ?? pair!.editedTaskLine(text, taken) : null);
    if (span) take(index, span);
    return !span;
  });
  for (const index of scans) {
    const a = anchors[index]!;
    const c = copies.get(index);
    // No lookup is left for a paragraph with copies: it is lost now, as the background pass has no `before` to tell the copies apart and
    // would put it on one of them.
    if (budget <= 0 && c?.others.length) {
      // A valid one changes by losing its place; one already concluded on (never a pending one, copiesOf) only by what it held.
      out[index] = { ...a, status: "lost", candidate: null, recoveryPending: false, how: "found", changed: a.status !== "lost" || a.candidate !== null };
      continue;
    }
    if (budget <= 0) {
      out[index] = {
        ...a, status: a.status === "valid" ? "maybe" : a.status, recoveryPending: true, how: "unchanged",
        changed: a.status === "valid" || !a.recoveryPending,
      };
      continue;
    }
    budget--;
    const found: Found = findQuote(a.quote, ctx.after, c ? [...claimed, ...c.others] : claimed);
    if (found.outcome === "valid") {
      take(index, found.span);
    } else {
      out[index] = {
        ...a, status: found.outcome, candidate: found.span, recoveryPending: false, how: "found",
        changed: a.status !== found.outcome || !sameSpan(a.candidate, found.span) || a.recoveryPending,
      };
    }
  }
  return out as MovedAnchor[];
}

// ── The anchors of a body version as facts (spine/stampedMerge/body.ts AnchorFact) ───────────────────────────────────────────────────────────────────────────
const factOfAnchor = (a: Pick<AnchorState, "anchorId" | "span" | "quote" | "status" | "candidate" | "recoveryPending">): AnchorFact => ({
  anchorId: a.anchorId, status: a.status, from: a.span.from, to: a.span.to, candidate: a.candidate ? { ...a.candidate } : null,
  quote: a.quote.text, prefix: a.quote.prefix, suffix: a.quote.suffix, recoveryPending: a.recoveryPending,
});
export const anchorStateOfFact = (f: AnchorFact): AnchorState => ({
  anchorId: f.anchorId, status: f.status, span: f.status === "valid" ? { from: f.from, to: f.to } : NO_POSITION, candidate: f.candidate,
  quote: { text: f.quote, prefix: f.prefix, suffix: f.suffix }, recoveryPending: f.recoveryPending,
});
/** The one mover the merge core is given (spine/stampedMerge/body.ts MoveAnchorsFn): `moveAnchors` over facts, every position trusted and no find budget (the budget
 *  is a cost limit of a save, never part of what a merge answers: every node must place the anchors of the same heads the same). Pure. */
export const moveAnchorFacts: MoveAnchorsFn = (anchors, from, to) =>
  moveAnchors(anchors.map(anchorStateOfFact), { before: from, after: to, editorChanges: null, carried: undefined, trusted: () => true, findBudget: Number.MAX_SAFE_INTEGER }).map(factOfAnchor);
