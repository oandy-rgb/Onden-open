// A note body as paragraphs, the unit of an AI suggestion
// (docs/agents/decisions-ai-collaboration.md).
//
//   proposeItems(base, proposed)   the paragraph-level changes that turn base
//                                  into proposed (replace / insert / delete)
//   applyItems(base, items)        base with just those changes made
//
// Paragraphs and their pairing are @onden/markdown's (splitParagraphs,
// alignParagraphs: the same cut History uses, so "a place" means the same in
// the editor). A place is named by its source text and which identical
// paragraph it is (findParagraph), never a character offset, so it can be
// found again in the note after other edits. In a note the person has edited
// since, judgeOnNote finds each chosen place in the note itself, which is what
// keeps the person's later edits.
//
// Separators. A paragraph is cut from its text, but the blank space after it is
// part of the note too: a tight list (`- a\n- b`) and a loose one (`- a\n\n- b`)
// are different documents. An item's newText therefore carries the separator
// that followed the paragraph in the proposal (`text + after`; encodeUnit /
// decodeUnit), so accepting every item gives the proposal back verbatim and a
// partly accepted note takes each block's separator from the version the block
// came from, never one block's separator for another. The last paragraph of a
// text has no following separator: it is stored bare, and an item stored bare
// (rows made before separators were kept) falls back to the separator of the
// base paragraph it goes after. The note's own blank lines at its very start
// and end are not proposed or changed.
//
// What counts as a change: a differing paragraph (its words, indentation, a hard
// line break), or the same paragraph whose separator changes between "directly
// follows" and "a blank line between" (tight ↔ loose, after a heading: written
// even where it shows nothing, so accepting everything gives the proposal back).
// One blank line versus two, a single trailing space on a line and the note's own
// blank lines at its start and end are not a place.

import { CodedStatusError } from "../statusError.js";
import { alignParagraphs, findParagraph, paragraphOccurrence, splitParagraphs, type Alignment, type Paragraph } from "@onden/markdown";
import { alignLines, linesInOrder } from "@onden/markdown/line-align";

export type ItemDraft =
  | { kind: "replace"; baseText: string; baseOccurrence: number; newText: string }
  | { kind: "delete"; baseText: string; baseOccurrence: number }
  /** Goes after the paragraph baseText ("" = at the start of the note). */
  | { kind: "insert"; baseText: string; baseOccurrence: number; newText: string };

/** What applyItems needs of a stored item. */
export type ItemChange = ItemDraft;

/** A proposal with more places than this is a rewrite, not something to
 *  review one place at a time. */
export const MAX_ITEMS = 200;
/** Beyond this many paragraphs a note is not cut into places at all. */
export const MAX_PARAGRAPHS = 4_000;

/** A change too large to cut into places: refused as 400 `suggestion_too_large`. */
export class SuggestionTooLargeError extends CodedStatusError {
  constructor(message = "the proposed change is too large to review place by place") {
    super(400, "suggestion_too_large", message);
    this.name = "SuggestionTooLargeError";
  }
}

/** Marks a separator the proposal wrote as a lazy line: a text line right under a list item or quote
 *  with no blank line, which then belongs to it. Kept in the stored text only, never shown. */
const LAZY = "\u2063";
/** Marks the new place of a paragraph that moved with its `^id` (its old place is a delete): only then is the id given
 *  up when the old place is still in the note. Written once for the note's first paragraph with that id, twice for the
 *  second, and so on: a note may repeat an id, and only the paragraph that moved is the old place. */
const MOVED = "\u2064";

/** Text of a paragraph as the item stores it: the paragraph and the separator after it, and, for the first
 *  paragraph added after the note's last one, the separator before it (that last paragraph has no
 *  separator of its own to compare). */
export const encodeUnit = (text: string, after: string, lead: string, lazy: { lead: boolean; after?: boolean; moved: number }): string =>
  MOVED.repeat(lazy.moved) + (lazy.lead ? LAZY : "") + lead + text + (lazy.after ? LAZY : "") + after;

const SEPARATOR_AT_END = /\r?\n(?:[^\S\n]*\n)*$/;
const SEPARATOR_AT_START = /^\r?\n(?:[^\S\n]*\n)*/;

/** The paragraph and separators in an item's newText ("" separator: none stored). A paragraph starts on
 *  a non-blank line, so blank lines at the start can only be a stored separator. */
export function decodeUnit(stored: string): { lead: string; leadLazy: boolean; moved: number; text: string; after: string; afterLazy: boolean } {
  let moved = 0;
  while (stored[moved] === MOVED) moved++;
  const unmoved = stored.slice(moved);
  const leadLazy = unmoved.startsWith(LAZY);
  const body = leadLazy ? unmoved.slice(1) : unmoved;
  const lead = SEPARATOR_AT_START.exec(body)?.[0] ?? "";
  const rest = body.slice(lead.length);
  const at = SEPARATOR_AT_END.exec(rest)?.index;
  const text = at === undefined ? rest : rest.slice(0, at);
  const afterLazy = at !== undefined && text.endsWith(LAZY);
  return { lead, leadLazy, moved, text: afterLazy ? text.slice(0, -1) : text, after: at === undefined ? "" : rest.slice(at), afterLazy };
}

/** An added paragraph as it is written, its move settled: one that moved with its `^id` goes without it while the
 *  place it came from stays (`oldPlaceStays`: the `nth` of the proposal's base paragraphs with that id), since an id
 *  names one block. */
function settleMove(stored: string, oldPlaceStays: (id: string, nth: number) => boolean): string {
  const { moved, text } = decodeUnit(stored);
  const written = stored.slice(moved);
  const first = splitParagraphs(text)[0]; // unmarked (moved 0): there is no 0th old place
  return first?.blockId && oldPlaceStays(first.blockId, moved) ? written.replace(text, () => first.body) : written;
}

/** The separator after paragraph i, as the text has it; the last one has none, so it
 *  is what a note would most likely put there (a list item a newline, others a blank line). */
const defaultAfter = (p: Paragraph) => (p.kind === "listItem" ? "\n" : "\n\n");
function afterOf(markdown: string, paragraphs: readonly Paragraph[], i: number): string {
  return i < paragraphs.length - 1 ? markdown.slice(paragraphs[i]!.end, paragraphs[i + 1]!.start) : defaultAfter(paragraphs[i]!);
}
/** Whether a blank line stands between two paragraphs (a loose list, an airy text). */
const hasBlankLine = (after: string) => (after.match(/\n/g)?.length ?? 0) >= 2;

/** A text line right under a list item or quote with no blank line: it is a lazy line of it. */
const isLazy = (prev: Paragraph, next: Paragraph, gap: string) =>
  (prev.kind === "listItem" || prev.kind === "quote") && next.kind === "text" && !hasBlankLine(gap);

/** A paragraph's text as far as it shows: indentation counts (nesting, code), a line's trailing spaces
 *  only when there are two or more (a hard line break). alignParagraphs' `norm` ignores both. */
const renderKey = (text: string): string =>
  text.split("\n").map((line) => line.replace(/\r$/, "")).map((line) => (/ {2,}$/.test(line) ? line.replace(/ +$/, "  ") : line.trimEnd())).join("\n");

/** The paired rows that keep their order (the longest run that is in the same order in
 *  both texts). A paired paragraph outside it moved: it is proposed as a delete where it
 *  was and an insert where it went, because a place can only be named, not reordered. */
function paragraphsInOrder(rows: readonly Alignment[]): Set<Alignment> {
  const paired = rows.filter((r): r is Alignment & { old: Paragraph; new: Paragraph } => r.old !== null && r.new !== null);
  const position = new Map<Paragraph, number>();
  // Old paragraphs in document order are rows' `old` in base order: rank them by start offset.
  [...paired].sort((x, y) => x.old.start - y.old.start).forEach((r, i) => position.set(r.old, i));
  const tails: number[] = []; // tails[k]: smallest base rank ending a run of length k+1
  const tailRow: number[] = [];
  const before = new Array<number>(paired.length).fill(-1);
  paired.forEach((r, i) => {
    const rank = position.get(r.old)!;
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid]! < rank) lo = mid + 1; else hi = mid; }
    tails[lo] = rank;
    tailRow[lo] = i;
    before[i] = lo > 0 ? tailRow[lo - 1]! : -1;
  });
  const kept = new Set<Alignment>();
  for (let i = tails.length ? tailRow[tails.length - 1]! : -1; i >= 0; i = before[i]!) kept.add(paired[i]!);
  return kept;
}

/** The paragraph-level changes from `base` to `proposed`, in document order:
 *  a paragraph that changed (its words, its indentation, a hard line break) is a
 *  replace, one that went a delete, one that appeared an insert after the
 *  paragraph before it, one whose blank line after it appeared or went (tight ↔
 *  loose list, after a heading) a replace of itself. One blank line against two,
 *  and trailing spaces on a line, are no change. */
export function proposeItems(base: string, proposedText: string): ItemDraft[] {
  // The note's line endings are the note's: what the AI sends is written the way the note is.
  const proposed = proposedText.replace(/\r\n/g, "\n").replace(/\n/g, base.includes("\r\n") ? "\r\n" : "\n");
  const older = splitParagraphs(base);
  const newer = splitParagraphs(proposed);
  if (older.length > MAX_PARAGRAPHS || newer.length > MAX_PARAGRAPHS) throw new SuggestionTooLargeError();
  const indexOf = new Map(older.map((p, i) => [p, i]));
  const newIndexOf = new Map(newer.map((p, i) => [p, i]));
  /** What an item stores for a paragraph of `proposed`: bare for the last one. */
  const unitOf = (p: Paragraph, lead: string, leadLazy: boolean, moved = 0) => {
    const i = newIndexOf.get(p)!;
    if (i >= newer.length - 1) return encodeUnit(p.text, "", lead, { lead: leadLazy, moved });
    const after = afterOf(proposed, newer, i);
    return encodeUnit(p.text, after, lead, { lead: leadLazy, after: isLazy(p, newer[i + 1]!, after), moved });
  };
  /** The proposal runs this paragraph lazily under the list item or quote before it. */
  const lazyUnder = (p: Paragraph) => {
    const j = newIndexOf.get(p)!;
    return j > 0 && isLazy(newer[j - 1]!, p, afterOf(proposed, newer, j - 1));
  };
  const place = (p: Paragraph) => ({ baseText: p.text, baseOccurrence: paragraphOccurrence(older, indexOf.get(p)!) });
  /** Which of the note's paragraphs with the id of `p` it moved from: 1 the first, 0 none (no id, or not the id it had). */
  const movedFrom = (old: Paragraph, p: Paragraph) => (p.blockId ? older.filter((o) => o.blockId === p.blockId).indexOf(old) + 1 : 0);
  const drafts: ItemDraft[] = [];
  const rows = alignParagraphs(older, newer);
  const stays = paragraphsInOrder(rows);
  /** Inserts go after the last paragraph of the note that stays put: the one place whose
   *  position among the others cannot change, so the new text lands in the order sent. */
  let anchor: Paragraph | null = null;
  let anchorHasNext = true;
  let firstAfterAnchor = true;
  const insert = (p: Paragraph, moved = 0) => {
    // After the note's last paragraph there is no separator to compare: the first paragraph added carries it.
    const j = newIndexOf.get(p)!;
    const before = j > 0 ? afterOf(proposed, newer, j - 1) : "";
    const leadLazy = anchor !== null && firstAfterAnchor && j > 0 && isLazy(newer[j - 1]!, p, before);
    const lead = anchor && !anchorHasNext && j > 0 && (before !== defaultAfter(anchor) || leadLazy) ? before : "";
    if (anchor) { anchorHasNext = true; firstAfterAnchor = false; }
    drafts.push(anchor
      ? { kind: "insert", ...place(anchor), newText: unitOf(p, lead, leadLazy, moved) }
      : { kind: "insert", baseText: "", baseOccurrence: 0, newText: unitOf(p, "", false, moved) });
  };
  for (const row of rows) {
    if (row.kind === "removed") drafts.push({ kind: "delete", ...place(row.old) });
    else if (row.kind === "added") insert(row.new);
    else if (!stays.has(row)) { drafts.push({ kind: "delete", ...place(row.old) }); insert(row.new, movedFrom(row.old, row.new)); }
    else {
      anchor = row.old;
      firstAfterAnchor = true;
      const oi = indexOf.get(row.old)!, ni = newIndexOf.get(row.new)!;
      anchorHasNext = oi < older.length - 1;
      // A blank line where there was none, or none where there was one, is a change to write even where it shows
      // nothing (after a heading): accepting everything gives the proposal back as sent.
      const spacingMatters = oi < older.length - 1 && ni < newer.length - 1
        && (hasBlankLine(afterOf(base, older, oi)) !== hasBlankLine(afterOf(proposed, newer, ni))
          // what follows it now runs lazily under it, or no longer does
          || isLazy(row.old, older[oi + 1]!, afterOf(base, older, oi)) !== isLazy(row.new, newer[ni + 1]!, afterOf(proposed, newer, ni)));
      if (row.kind === "changed" || renderKey(row.old.text) !== renderKey(row.new.text) || spacingMatters) {
        drafts.push({ kind: "replace", ...place(row.old), newText: unitOf(row.new, "", lazyUnder(row.new)) });
      }
    }
  }
  return drafts;
}

/** The separator to write between two blocks: `gap`. `lazyOk`: the note already runs a text line right under
 *  this list item or quote, so another one there is its own style. When a paragraph between the two was left out (`trusted`
 *  is false) a bare line break is checked, because the neighbours are new to each other; when they are as
 *  the note or the proposal had them, the gap is theirs as it stands, a lazy line included. If
 *  the two would run into one paragraph, or a text line would turn into a lazy continuation of the list
 *  item or quote above it, a blank line is written instead, the least that keeps them apart. */
function keepApart(before: string, gap: string, after: string, trusted: boolean, lazyOk: boolean, eol: string): string {
  if (trusted || hasBlankLine(gap)) return gap;
  const [first, second, ...rest] = splitParagraphs(before + gap + after);
  const apart = rest.length === 0 && first?.text === before && second?.text === after;
  return apart && (lazyOk || !(second!.kind === "text" && (first!.kind === "listItem" || first!.kind === "quote"))) ? gap : eol + eol;
}

/** `base` with `items` made. An item whose place is not in `base` is returned
 *  in `missing` (by index into `items`) and not applied. A replace and an
 *  insert after the same paragraph both land. A rewritten paragraph keeps its
 *  anchor (it moves with the text, services/blockAnchors). Each paragraph
 *  keeps the separator that followed it where it came from: an untouched one
 *  the base's, a replaced or new one the proposal's (see the header). A paragraph
 *  that moved, its new place accepted and not its old one, is written without its `^id` (settleMove). */
export function applyItems(base: string, items: readonly ItemChange[]): { markdown: string; missing: number[] } {
  const paragraphs = splitParagraphs(base);
  const missing: number[] = [];
  type Unit = ReturnType<typeof decodeUnit>;
  const replaced = new Map<number, Unit>();
  const deleted = new Set<number>();
  const added = new Map<number, string[]>();
  items.forEach((item, index) => {
    const atStart = item.kind === "insert" && item.baseText === "";
    const i = atStart ? -1 : findParagraph(paragraphs, item.baseText, item.baseOccurrence);
    if (i === -1 && !atStart) { missing.push(index); return; }
    if (item.kind === "replace") replaced.set(i, decodeUnit(item.newText));
    else if (item.kind === "delete") deleted.add(i);
    else (added.get(i) ?? added.set(i, []).get(i)!).push(item.newText);
  });
  const stays = (id: string, nth: number) => {
    const old = paragraphs.flatMap((p, i) => (p.blockId === id ? [i] : []))[nth - 1];
    return old !== undefined && !deleted.has(old);
  };
  const insertsAfter = new Map([...added].map(([i, stored]) => [i, stored.map((u) => decodeUnit(settleMove(u, stays)))] as const));
  if (paragraphs.length === 0) {
    const all = insertsAfter.get(-1) ?? [];
    return { markdown: all.length ? all.map((u, k) => u.text + (k < all.length - 1 ? u.after || "\n\n" : "\n")).join("") : base, missing };
  }
  const lead = base.slice(0, paragraphs[0]!.start);
  const tail = base.slice(paragraphs[paragraphs.length - 1]!.end);
  const gapAfter = (i: number) => afterOf(base, paragraphs, i);
  /** baseIndex: the paragraph of the note this is (none: added). untouched: as the note has it, so its `gap` holds
   *  while the next paragraph of the note still follows; any other gap is checked against the neighbour it gets. */
  type Entry = { text: string; gap: string; baseIndex?: number; /** the proposal or the note runs a text line right under this one */ lazyOk?: true; untouched?: true };
  const entries: Entry[] = [];
  const first = paragraphs[0]!;
  // Added at the very start go after a note's front matter, which must stay first, unless they are front matter themselves.
  const atStart = insertsAfter.get(-1) ?? [];
  const aboveFrontMatter = first.kind === "frontmatter" ? atStart.filter((u) => splitParagraphs(u.text)[0]?.kind === "frontmatter") : atStart;
  const belowFrontMatter = first.kind === "frontmatter" ? atStart.filter((u) => !aboveFrontMatter.includes(u)) : [];
  for (const u of aboveFrontMatter) entries.push({ text: u.text, gap: u.after || defaultAfter(first), ...(u.afterLazy ? { lazyOk: true as const } : {}) });
  paragraphs.forEach((p, i) => {
    const own = replaced.get(i);
    if (!deleted.has(i)) {
      // A paragraph the proposal runs lazily under the one before it takes that gap as it is.
      const before = entries[entries.length - 1];
      if (own?.leadLazy && before && !hasBlankLine(before.gap)) before.lazyOk = true;
      entries.push({ text: own?.text ?? p.text, gap: own?.after || gapAfter(i), baseIndex: i, ...((own?.afterLazy || (i < paragraphs.length - 1 && isLazy(p, paragraphs[i + 1]!, gapAfter(i)))) ? { lazyOk: true as const } : {}), ...(own ? {} : { untouched: true as const }) });
    }
    const added = [...(i === 0 ? belowFrontMatter : []), ...(insertsAfter.get(i) ?? [])];
    added.forEach((u, k) => {
      // The first paragraph added after the note's last one brings the separator before it.
      const anchorEntry = entries.length > 0 && entries[entries.length - 1]!.baseIndex === i ? entries[entries.length - 1]! : null;
      if (k === 0 && anchorEntry) {
        if (i === paragraphs.length - 1 && u.lead) anchorEntry.gap = u.lead;
        if (u.leadLazy && !hasBlankLine(anchorEntry.gap)) anchorEntry.lazyOk = true;
      }
      entries.push({ text: u.text, gap: u.after || gapAfter(i), ...(u.afterLazy ? { lazyOk: true as const } : {}) });
    });
  });
  // A text line the note itself keeps right under a list item or quote may keep that place under another one.
  const lazyAttached = new Set(paragraphs.flatMap((p, j) => (j > 0 && isLazy(paragraphs[j - 1]!, p, gapAfter(j - 1)) ? [j] : [])));
  const body = entries.map((e, i) => {
    if (i === entries.length - 1) return e.text;
    const next = entries[i + 1]!;
    const trusted = e.untouched === true && next.untouched === true && next.baseIndex === e.baseIndex! + 1;
    return e.text + keepApart(e.text, e.gap, next.text, trusted, e.lazyOk === true || lazyAttached.has(next.baseIndex!), base.includes("\r\n") ? "\r\n" : "\n");
  }).join("");
  return { markdown: lead + body + tail, missing };
}

/** `body` with the person's `^id` (`suffix`, as their paragraph carried it). On the line of a closing code fence or
 *  `$$`, or of a table row, the mark would stop it closing (swallowing the rest of the note) or become a cell, and
 *  inside indented code it is code: there it goes alone after a blank line, at the block's indentation, the form
 *  writeLegacyIds gives a quote or a table. */
function withIdSuffix(body: string, suffix: string): string {
  const mark = suffix.trim();
  if (mark === "") return body + suffix;
  const lines = body.split("\n");
  const last = lines[lines.length - 1]!.replace(/^[ \t>]*/, "").trimEnd();
  const indented = /^(?: {4}|\t)/.test(body);
  const table = last.startsWith("|") || lines.some((line) => line.includes("|") && /^[ \t>|:-]*-[ \t>|:-]*\r?$/.test(line));
  if (!indented && !table && !/^(?:```|~~~)|\$\$$/.test(last)) return body + suffix;
  const eol = body.includes("\r\n") || suffix.includes("\r\n") ? "\r\n" : "\n";
  const indent = indented ? "" : /^[ \t]*/.exec(body)![0];
  return body + eol + eol + indent + mark;
}

/** Each chosen item's place in `note`: `base` with `done` (accepted earlier) made, plus what the person wrote since.
 *  Feed the result to applyItems(note, …). Places are found, never merged: a paragraph of `base` or of `done` is the
 *  note's paragraph that lines up with it (order kept first, then moved ones; the same words first, then ones that differ
 *  only in `^id` or in spaces at a line's end, and what is written there keeps the note's `^id`), so repeated
 *  paragraphs keep their turn and every order of accepting ends the same. `missing` (by index into `chosen`): the
 *  person changed or removed that paragraph, nothing to write there. `at` (same index): the paragraph of `note` the item
 *  is made at (-1: the start of the note; null: missing). An insert goes after the nearest place before it that the note still has,
 *  and past what the person wrote where they rewrote one. One pass over the note, however many places. */
function itemsOnNote(
  base: string, note: string, done: ReadonlyArray<ItemChange & { seq: number }>, chosen: ReadonlyArray<ItemChange & { seq: number }>,
): { items: ItemChange[]; missing: number[]; at: Array<number | null> } {
  const older = splitParagraphs(base);
  const now = splitParagraphs(note);
  const found = new Map<ItemChange, number>();
  const atOf = (item: ItemChange) => found.get(item)
    ?? found.set(item, item.kind === "insert" && item.baseText === "" ? -1 : findParagraph(older, item.baseText, item.baseOccurrence)).get(item)!;
  /** The document order every place has: what is inserted at the start, then each paragraph and what is inserted after it. */
  type Slot = { at: number; seq: number; text: string | null; chosen?: number; /** accepting wrote this text */ written?: true; /** a moved paragraph as it reads without its `^id` */ bare?: string | undefined };
  const changed = new Map(done.flatMap((d) => (d.kind === "insert" ? [] : [[atOf(d), d] as const])));
  const slots: Slot[] = older.map((p, i) => {
    const own = changed.get(i);
    return { at: i, seq: -1, text: !own ? p.text : own.kind === "replace" ? decodeUnit(own.newText).text : null, ...(own ? { written: true as const } : {}) };
  });
  // A moved paragraph was written without its `^id` while its old place was there (settleMove), with it once that place
  // was removed or rewritten: where the note reads either way, what is settled below is which of the two its copy is.
  const inNote = new Set(now.map((p) => p.text));
  const oldPlaceOf = (id: string, nth: number) => older.flatMap((p, i) => (p.blockId === id ? [i] : []))[nth - 1];
  for (const d of done) {
    if (d.kind !== "insert") continue;
    const { moved, text } = decodeUnit(d.newText);
    const id = moved > 0 ? splitParagraphs(text)[0]?.blockId : undefined;
    const old = id ? oldPlaceOf(id, moved) : undefined;
    const body = old !== undefined && changed.get(old)?.kind !== "delete" ? splitParagraphs(text)[0]!.body : undefined;
    slots.push({ at: atOf(d), seq: d.seq, text, bare: inNote.has(body!) ? body : undefined, written: true });
  }
  chosen.forEach((c, index) => { if (c.kind === "insert") slots.push({ at: atOf(c), seq: c.seq, text: null, chosen: index }); });
  /** Each paragraph of `base`, and each accepted insert, by where it stands. */
  const paragraphSlot = slots.slice(0, older.length);
  const insertSlot = new Map(slots.slice(older.length).flatMap((slot) => (slot.chosen === undefined ? [[slot.seq, slot] as const] : [])));
  slots.sort((a, b) => a.at - b.at || a.seq - b.seq);
  // A copy is read the way that keeps more of the note's paragraphs in order. Another paragraph may read like it without
  // the id (a note repeats paragraphs), so that it is there says nothing.
  const noteTexts = now.map((p) => p.text);
  const inOrder = () => linesInOrder(slots.map((slot) => slot.text!), noteTexts).length; // a place taken out (null) matches nothing
  for (const slot of slots) {
    if (slot.bare === undefined) continue;
    const full = slot.text!;
    const kept = inOrder();
    slot.text = slot.bare;
    if (inOrder() < kept) slot.text = full;
  }

  const present = slots.flatMap((slot) => (slot.text === null ? [] : [{ slot, text: slot.text }]));
  const { from } = alignLines(present.map((s) => s.text), now.map((p) => p.text));
  const noteAt = new Map<Slot, number>();
  from.forEach((k, m) => { if (k !== null && present[k]!.text === now[m]!.text) noteAt.set(present[k]!.slot, m); });
  const taken = new Set(noteAt.values());
  // Then what differs only in its `^id` or in spaces at a line's end (a copied block link, a stray space): the same paragraph.
  const loose = (text: string) => renderKey(splitParagraphs(text)[0]?.body ?? text);
  const left = present.filter((s) => !noteAt.has(s.slot));
  const free = now.flatMap((p, m) => (taken.has(m) ? [] : [{ m, key: renderKey(p.body) }]));
  const keys = left.map((s) => loose(s.text));
  alignLines(keys, free.map((f) => f.key)).from.forEach((k, j) => {
    if (k === null || keys[k] !== free[j]!.key) return;
    noteAt.set(left[k]!.slot, free[j]!.m);
    taken.add(free[j]!.m);
  });
  // What accepting wrote can read the same as a paragraph of `base` it left alone (a moved paragraph before its old
  // place is taken). With fewer copies in the note than claim one, the copy counts as the written one, so the other is
  // not deleted or replaced through it. Only that: inserts are still placed by `noteAt`, in the order of the slots.
  // Not so for a copy that still stands between the paragraph's own two neighbours: that is the paragraph itself (the
  // person rewrote the written one), and it can be taken out.
  const inPlace = (holder: (typeof present)[number]) => {
    const i = present.indexOf(holder), m = noteAt.get(holder.slot)!;
    const before = present[i - 1], after = present[i + 1];
    return (before ? noteAt.get(before.slot) === m - 1 : m === 0) && (after ? noteAt.get(after.slot) === m + 1 : m === now.length - 1);
  };
  const claimed = new Set<Slot>();
  for (const slot of slots) {
    if (!slot.written || slot.text === null || noteAt.has(slot)) continue;
    const near = present
      .filter((s) => !s.slot.written && !claimed.has(s.slot) && s.text === slot.text && noteAt.has(s.slot) && !inPlace(s))
      .sort((a, b) => Math.abs(a.slot.at - slot.at) - Math.abs(b.slot.at - slot.at))[0];
    if (near) claimed.add(near.slot);
  }
  /** `stored` as written over the note's paragraph `m`, where `was` stood: an `^id` the person gave or took stays so. */
  const keepingId = (stored: string, was: string, m: number): string => {
    const unit = decodeUnit(stored).text;
    const mine = now[m]!;
    if ((splitParagraphs(was)[0]?.blockId ?? null) === mine.blockId) return stored;
    return stored.replace(unit, () => withIdSuffix(splitParagraphs(unit)[0]!.body, mine.text.slice(mine.body.length)));
  };
  const placeOf = (m: number) => ({ baseText: now[m]!.text, baseOccurrence: paragraphOccurrence(now, m) });

  const items: ItemChange[] = [];
  const missing: number[] = [];
  /** The paragraphs of `base` that are taken out, earlier or now (filled below, before it is asked). */
  const deleted = new Set<number>();
  /** Whether the note still has, with its `^id`, the paragraph of `base` that a moved one came from (the `nth` with
   *  `id`): as it was, or rewritten by the person. Only this says whether the new place may carry the id: a note may repeat
   *  an id, so another paragraph having it says nothing. A place the person took the id off leaves the new one with it. */
  const oldPlaceStays = (id: string, nth: number) => {
    const old = oldPlaceOf(id, nth);
    if (old === undefined || deleted.has(old)) return false;
    const slot = paragraphSlot[old]!;
    const m = claimed.has(slot) ? undefined : noteAt.get(slot); // claimed: that paragraph is the written one
    return (m !== undefined && now[m]!.blockId === id) || now.some((p, k) => p.blockId === id && !taken.has(k));
  };
  const at = chosen.map((): number | null => null);
  chosen.forEach((item, index) => {
    if (item.kind === "insert") return;
    const slot = paragraphSlot[atOf(item)];
    const m = slot && noteAt.get(slot);
    if (!slot || m === undefined || claimed.has(slot)) { missing.push(index); return; }
    at[index] = m;
    items.push(item.kind === "replace" ? { ...item, ...placeOf(m), newText: keepingId(item.newText, slot.text!, m) } : { ...item, ...placeOf(m) });
  });
  for (const d of done) if (d.kind === "delete") deleted.add(atOf(d));
  chosen.forEach((c, i) => { if (c.kind === "delete" && !missing.includes(i)) deleted.add(atOf(c)); });
  /** The last place the note still has, and whether the person rewrote one since. */
  let last = -1;
  let rewritten = false;
  for (const slot of slots) {
    const m = noteAt.get(slot);
    if (m !== undefined) { last = m; rewritten = false; continue; }
    if (slot.chosen === undefined) { if (slot.text !== null) rewritten = true; continue; }
    let after = last;
    while (rewritten && after + 1 < now.length && !taken.has(after + 1)) after++;
    at[slot.chosen] = after;
    const insert = chosen[slot.chosen] as Extract<ItemChange, { kind: "insert" }>;
    items.push({ ...insert, newText: settleMove(insert.newText, oldPlaceStays), ...(after === -1 ? { baseText: "", baseOccurrence: 0 } : placeOf(after)) });
  }
  // What was accepted before is written again where the note still has it, so it takes the proposal's separator now
  // that its neighbours changed, and a moved paragraph its `^id` once the old place is gone.
  for (const d of done) {
    if (d.kind === "delete") continue;
    const slot = (d.kind === "insert" ? insertSlot.get(d.seq) : paragraphSlot[atOf(d)])!;
    const m = noteAt.get(slot);
    if (m === undefined) continue;
    const { moved, text } = decodeUnit(d.newText);
    const id = moved > 0 && !now[m]!.blockId ? splitParagraphs(text)[0]?.blockId : undefined;
    if (id && oldPlaceStays(id, moved)) continue; // the old place still has the id
    // No id on the note's copy here means settleMove left it out, not the person.
    items.push({ kind: "replace", ...placeOf(m), newText: keepingId(d.newText.slice(moved), id ? splitParagraphs(slot.text!)[0]!.body : slot.text!, m) });
  }
  return { items, missing, at };
}

/** How `chosen` lands on the note as it is now: the one judgement, read both by accepting (what is written, what is
 *  `stale`) and by the card's `place` (where it stands, or "you changed this"). `asLeft`: nothing was written since the
 *  suggestion's own accepted places (`done`), so every chosen item is made on `base` as proposed, byte for byte. */
export function judgeOnNote(
  base: string, note: string, done: ReadonlyArray<ItemChange & { seq: number }>, chosen: ReadonlyArray<ItemChange & { seq: number }>,
): { asLeft: true } | ({ asLeft: false } & ReturnType<typeof itemsOnNote>) {
  const left = done.length > 0 ? applyItems(base, done).markdown : base;
  return note === left ? { asLeft: true } : { asLeft: false, ...itemsOnNote(base, note, done, chosen) };
}
