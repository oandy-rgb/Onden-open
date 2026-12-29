// The texts a person's choice between versions writes, and what each leaves out (services/noteConflicts.ts). Pure.
// A paragraph is a run of lines between blank lines; a fenced code or formula block stays whole, and each top-level list item counts as its own paragraph
// (a list with one changed item gains that item, not a second list). The frontmatter block is not a paragraph: it is merged key by key and stays on top.
//
// Contract:
//   paragraphUnion(shown, other)          → `shown` with each paragraph only `other` has placed where it stands in `other`, after what `shown` has there.
//                                           `shown` comes back unchanged when `other` has none of its own. No three-way merge: nothing is taken out.
//   noteWith(base, version, shown)        → `shown` with what `version` changed since `base`: `version`'s text where both changed something, or `version`
//                                           as it is where that would tear a paragraph. A code or formula block is taken whole, and a stretch `shown`
//                                           made fewer paragraphs of is `version`'s when it changed one of them.
//   wordsOfBoth(shown, versions)          → what "keep both" writes: where one side changed something that change, where both did both; one frontmatter
//                                           block, `shown`'s value where both gave a key another. No words are moved from one paragraph into another.
//                                           A paragraph one side left as it was, in place or dragged, is not repeated beside the one the other side joined
//                                           it into; the same words written somewhere else as well stay, and so does whatever cannot be told apart.
//   withoutRepeats(text, versions)        → `text` with no paragraph more often than the one of `versions` holding it most (once where none holds it).
//                                           The first of `versions` says which occurrences stay. EVERY text a choice writes goes through this.
//   leftOut(result, screens)              → the paragraphs and frontmatter entries `result` has fewer of than one of `screens` does, each once per copy
//                                           it is short: what a choice says.
// Example: paragraphUnion("a\n\nb1\n", "a\n\nb2\n") === "a\n\nb1\n\nb2\n"
import { readFrontmatter, writeFrontmatter, type FrontmatterEntry } from "@onden/markdown";
import { lineHunks, splitUnits, unitDice, type Unit } from "./eventLog/index.js";
import { inWordsOf, mergeSavedText, sameParagraph, withStretchesBack } from "./noteMerge/index.js";

const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/** A paragraph, whether a blank line stood before it (list items of one list have none), and the lines it stands on: [from, to). */
type Piece = { text: string; spaced: boolean; from: number; to: number };

const breaksIn = (text: string) => text.split("\n").length - 1;

/** The merge's units, those no blank line parts put together, except at a top-level list item. */
function piecesOf(markdown: string): Piece[] {
  const { lead, units } = splitUnits(markdown);
  const runs: Array<{ raw: string; spaced: boolean; from: number }> = [];
  let at = breaksIn(lead), before = lead ? 2 : 0; // the line the next unit begins on, the line breaks before it
  for (const u of units) {
    if (runs.length === 0 || before > 1 || LIST_ITEM.test(u.text)) runs.push({ raw: "", spaced: before > 1, from: at });
    runs.at(-1)!.raw += u.text + u.gap;
    before = breaksIn(u.gap);
    at += breaksIn(u.text) + before;
  }
  return runs.map(({ raw, spaced, from }) => {
    const text = raw.replace(/(?:\r?\n[ \t]*)+$/, "");
    return { text, spaced, from, to: from + breaksIn(text) + 1 };
  });
}

export const noteWith = (base: string, version: string, shown: string): string =>
  mergeSavedText(base, version, withStretchesBack(base, version, shown), { by: "person" }).merged;

export function paragraphUnion(shown: string, other: string): string {
  const a = piecesOf(shown), b = piecesOf(other);
  const texts = (pieces: Piece[]) => pieces.map((p) => p.text);
  const held = new Set(texts(a));
  const out: Piece[] = [];
  let added = false;
  const take = (p: Piece) => { if (!held.has(p.text)) { held.add(p.text); out.push(p); added = true; } };
  // the same paragraphs at the start and at the end need no comparing
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head]!.text === b[head]!.text) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail]!.text === b[b.length - 1 - tail]!.text) tail++;
  // between them, the line diff the body merge uses, with a paragraph as its line (memory grows with the number of paragraphs, not its square)
  const theirs = b.slice(head, b.length - tail);
  let done = 0, i = 0, j = 0; // done: paragraphs of `a` written out; `i`, `j`: where the diff stands in the two middles
  for (const hunk of lineHunks(texts(a.slice(head, a.length - tail)), texts(theirs))) {
    j += hunk.start - i;
    i = hunk.end;
    while (done < head + hunk.end) out.push(a[done++]!);
    for (let n = 0; n < hunk.lines.length; n++) take(theirs[j++]!);
  }
  while (done < a.length) out.push(a[done++]!);
  if (!added) return shown;
  const joined = out.map((p, n) => (n === 0 ? "" : p.spaced || !LIST_ITEM.test(p.text) || !LIST_ITEM.test(out[n - 1]!.text) ? "\n\n" : "\n") + p.text).join("");
  return shown.endsWith("\n") || other.endsWith("\n") ? `${joined}\n` : joined;
}

/** A text's frontmatter entries, the block as written (`top`), and the rest. */
function apart(text: string): { entries: FrontmatterEntry[]; top: string; body: string } {
  const front = readFrontmatter(text);
  return front ? { entries: front.entries, top: text.slice(0, text.length - front.body.length), body: front.body } : { entries: [], top: "", body: text };
}

/** `apart` for texts of one note: where one has paragraphs between two dividers at its top, naming nothing, no such block is frontmatter in any of them. */
function apartTogether(texts: readonly string[]): typeof apart {
  const dividers = (text: string) => { const { entries } = apart(text); return entries.some((e) => written(e)?.trim()) && entries.every((e) => e.key === null); };
  return texts.some(dividers) ? (text) => ({ entries: [], top: "", body: text }) : apart;
}

/** An entry by what names it, and as written. */
const byKey = (entries: readonly FrontmatterEntry[]) => new Map(entries.map((e) => [e.key ?? e.lines.join("\n"), e] as const));
const written = (entry: FrontmatterEntry | undefined) => entry?.lines.join("\n");

/** `kept`'s entries with `other`'s: a key only `other` changed since `base` as `other` has it (gone when it took it out), one both changed as `kept` has
 *  it. With no base, every key of either, `kept`'s value where both have one. */
function mergeEntries(kept: FrontmatterEntry[], other: readonly FrontmatterEntry[], base: readonly FrontmatterEntry[] | null): FrontmatterEntry[] {
  const out = byKey(kept), theirs = byKey(other), from = base && byKey(base);
  for (const key of new Set([...out.keys(), ...theirs.keys()])) {
    const mine = out.get(key), their = theirs.get(key), was = from ? written(from.get(key)) : undefined;
    if (written(mine) === written(their) || (from && written(their) === was)) continue;
    if (from ? written(mine) !== was : mine !== undefined) continue;
    if (their) out.set(key, their);
    else out.delete(key);
  }
  return [...out.values()];
}

/** A version beside the shown text: how the note would read with it, the version's own text (undefined: the stored one) and what both come from. */
type Side = { text: string; body?: string; base: string | null };

export function wordsOfBoth(shown: string, versions: readonly Side[]): string {
  const parted = apartTogether([shown, ...versions.flatMap((v) => [v.body ?? v.text, ...(v.base === null ? [] : [v.base])])]), start = parted(shown);
  let { entries, body: kept } = start;
  for (const v of versions) {
    const theirs = parted(v.body ?? v.text), base = v.base === null ? null : parted(v.base);
    if (v.body === undefined || base === null) {
      entries = mergeEntries(entries, theirs.entries, null);
      kept = paragraphUnion(kept, theirs.body);
    } else {
      entries = mergeEntries(entries, theirs.entries, base.entries);
      const beside = (version: string, other: string) => inWordsOf(other, base.body, noteWith(base.body, version, other));
      kept = withoutJoined(paragraphUnion(beside(kept, theirs.body), beside(theirs.body, kept)), base.body, [kept, theirs.body]);
    }
  }
  const same = entries.length === start.entries.length && entries.every((e, i) => e === start.entries[i]);
  return `${same ? start.top : writeFrontmatter(entries)}${kept}`;
}

/** The places in `pieces` of the paragraphs that do not stand where the paragraphs `from` have them. */
function movedFrom(from: string[], pieces: readonly Piece[]): Set<number> {
  const moved = new Set<number>();
  let at = 0, done = 0;
  for (const hunk of lineHunks(from, pieces.map((p) => p.text))) {
    at += hunk.start - done;
    done = hunk.end;
    for (let n = 0; n < hunk.lines.length; n++) moved.add(at++);
  }
  return moved;
}

export function withoutRepeats(text: string, versions: readonly string[]): string {
  const { top, body } = apart(text);
  const most = new Map<string, number>();
  const bodies = versions.map((v) => piecesOf(apart(v).body).map((p) => p.text));
  for (const paragraphs of bodies) {
    const count = new Map<string, number>();
    for (const p of paragraphs) count.set(p, (count.get(p) ?? 0) + 1);
    for (const [p, n] of count) most.set(p, Math.max(n, most.get(p) ?? 0));
  }
  const pieces = piecesOf(body);
  // the paragraphs standing where the first version has them keep their place; the rest are counted after those
  const elsewhere = movedFrom(bodies[0] ?? [], pieces);
  const order = pieces.map((_, i) => i).sort((x, y) => Number(elsewhere.has(x)) - Number(elsewhere.has(y)) || x - y);
  const seen = new Map<string, number>();
  const extra = order.filter((i) => {
    const p = pieces[i]!.text, n = (seen.get(p) ?? 0) + 1;
    seen.set(p, n);
    return n > Math.max(1, most.get(p) ?? 0);
  });
  return extra.length === 0 ? text : `${top}${without(body, pieces, extra)}`;
}

/** The frontmatter entries and paragraphs of a text, each as it reads. */
const partsOf = (text: string) => { const { entries, body } = apart(text); return [...entries.map((e) => e.lines.join("\n")), ...piecesOf(body).map((p) => p.text)]; };

/** How often each part stands in a text. */
const counted = (parts: readonly string[]) => parts.reduce((all, part) => all.set(part, (all.get(part) ?? 0) + 1), new Map<string, number>());

const LIST_MARK = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** What may stand between two paragraphs joined into one: no letter and no digit. */
const BETWEEN = /^[^\p{L}\p{N}]*$/u;

/**
 * The paragraphs of `base` that `side` joined into one: none stands in `side` any more, and one paragraph it wrote holds two or more that stood next to
 * each other in `base`, each whole and in that order. Anything less certain (a paragraph rewritten on the way in) is no join.
 */
function joinedAway(base: readonly Piece[], side: readonly Piece[]): Array<{ into: string; paragraphs: string[] }> {
  const was = new Set(base.map((p) => p.text)), held = new Set(side.map((p) => p.text));
  return side.filter((p) => !was.has(p.text)).flatMap(({ text }) => {
    const found: Array<{ into: string; paragraphs: string[] }> = [];
    let run: string[] = [], end = 0;
    const close = () => { if (run.length > 1) found.push({ into: text, paragraphs: run }); run = []; };
    for (const p of base) {
      const words = p.text.replace(LIST_MARK, "");
      let at = held.has(p.text) || !words ? -1 : text.indexOf(words, end);
      if (run.length && (at < 0 || !BETWEEN.test(text.slice(end, at)))) {
        close();
        end = 0;
        at = held.has(p.text) || !words ? -1 : text.indexOf(words);
      }
      if (at < 0) continue;
      run.push(p.text);
      end = at + words.length;
    }
    close();
    return found;
  });
}

/** `read`, worked out once per place. */
function memo<T>(read: (at: number) => T): (at: number) => T {
  const known = new Map<number, T>();
  return (at) => {
    if (!known.has(at)) known.set(at, read(at));
    return known.get(at)!;
  };
}

/**
 * The one answer to "which paragraph of `across` is `base`'s paragraph `i`, as it was": the one in its place, or the only copy when it was dragged.
 * Undefined: used up (edited, joined, deleted), or it cannot be told, and then nothing is taken for it. A paragraph written elsewhere reads like the
 * original, so a copy out of place is the original only where `across` wrote nothing new that no other paragraph accounts for. Deleted and written
 * elsewhere reads as dragged.
 */
function originalIn(base: readonly Piece[], across: readonly Piece[]): (i: number) => number | undefined {
  const was = new Set(base.map((p) => p.text)), moved = movedFrom(base.map((p) => p.text), across);
  const units = new Map<string, Unit>();
  const unit = ({ text }: Piece) => units.get(text) ?? units.set(text, splitUnits(text).units[0]!).get(text)!;
  /** Whether `now`, a paragraph `base` has not, was made of `p`: holds its words, or is like it. */
  const madeOf = (now: Piece, p: Piece) => {
    const words = p.text.replace(LIST_MARK, "");
    return !!words && (now.text.includes(words) || sameParagraph(unit(now), unit(p)));
  };
  const typed = across.flatMap((p, at) => (was.has(p.text) ? [] : [at]));
  const stands = new Set(across.map((p) => p.text));
  /** Where `across` holds `base`'s paragraph `j`: as it was, or else made into another. */
  const images = memo((j) => across.flatMap((p, at) => ((stands.has(base[j]!.text) ? p.text === base[j]!.text : !was.has(p.text) && madeOf(p, base[j]!)) ? [at] : [])));
  /** Whether what `across` has at `at` is new writing where `p` stood: not made of another paragraph gone from its own place, more than of `p`. */
  const newWords = (at: number, p: Piece) => {
    const now = across[at];
    if (!now || was.has(now.text)) return false;
    return !base.some((q) => !stands.has(q.text) && madeOf(now, q) && unitDice(unit(now), unit(q)) > unitDice(unit(now), unit(p)));
  };
  /** Where the nearest paragraph of `base` that way still in `across` stands; else the note's own start or end. */
  const beside = (i: number, step: 1 | -1) => {
    for (let j = i + step; j >= 0 && j < base.length; j += step) if (images(j).length) return images(j);
    return [step < 0 ? -1 : across.length];
  };
  return (i) => {
    const p = base[i]!;
    if (typed.some((at) => madeOf(across[at]!, p))) return undefined;
    const copies = across.flatMap((q, at) => (q.text === p.text ? [at] : []));
    const above = beside(i, -1), below = beside(i, 1);
    const inPlace = copies.find((at) => !moved.has(at) && (above.includes(at - 1) || (below.includes(at + 1) && at + 1 < across.length && !newWords(at - 1, p))));
    if (inPlace !== undefined) return inPlace;
    // dragged, or rewritten and moved too far from its words to be known: any new writing may be that rewrite
    if (typed.some((at) => newWords(at, p))) return undefined;
    return copies.length === 1 && base.filter((q) => q.text === p.text).length === 1 ? copies[0] : undefined;
  };
}

/**
 * `union` without the originals of the paragraphs one side joined into another, where the joined one is in `union`: one for each the other side still
 * has as it was (originalIn). What that side wrote of one beyond the copies `base` has stays.
 */
function withoutJoined(union: string, base: string, [one, other]: readonly [string, string]): string {
  const from = piecesOf(base), pieces = piecesOf(union);
  const texts = (all: readonly Piece[]) => all.map((p) => p.text);
  const inBase = counted(texts(from)), there = counted(texts(pieces));
  const gone = new Map<string, number>(); // how many copies of each go
  for (const [side, across] of [[one, other], [other, one]] as const) {
    const joined = counted(joinedAway(from, piecesOf(side)).flatMap((j) => (there.has(j.into) ? j.paragraphs : [])));
    if (joined.size === 0) continue;
    const theirs = piecesOf(across), theirCount = counted(texts(theirs)), original = originalIn(from, theirs);
    for (const [p, n] of joined) {
      const asWas = new Set(from.flatMap((q, i) => (q.text === p ? [original(i)] : [])).filter((at) => at !== undefined));
      const written = Math.max(0, (theirCount.get(p) ?? 0) - inBase.get(p)!);
      gone.set(p, Math.max(gone.get(p) ?? 0, Math.min(n, asWas.size, there.get(p)! - written)));
    }
  }
  const moved = movedFrom(texts(from), pieces);
  const order = pieces.map((_, i) => i).sort((x, y) => Number(moved.has(x)) - Number(moved.has(y)) || x - y);
  return without(union, pieces, order.filter((i) => {
    const left = gone.get(pieces[i]!.text) ?? 0;
    if (left > 0) gone.set(pieces[i]!.text, left - 1);
    return left > 0;
  }));
}

/** `body` without the paragraphs of it at `out`. */
function without(body: string, pieces: readonly Piece[], out: readonly number[]): string {
  if (out.length === 0) return body;
  const lines = body.split("\n");
  const gone = new Set<number>();
  for (const i of out) {
    const { from, to, spaced } = pieces[i]!;
    for (let n = from; n < to; n++) gone.add(n);
    // with the blank lines after it, when it had its own before it (or starts the text): an item set tight under the one above leaves those lines, or
    // what followed it would join the list
    if (spaced || i === 0) for (let n = to; n < lines.length && lines[n]!.trim() === ""; n++) gone.add(n);
  }
  const rest = lines.filter((_, n) => !gone.has(n)).join("\n").replace(/\n+$/, "");
  return `${rest}${body.endsWith("\n") ? "\n" : ""}`;
}

export function leftOut(result: string, screens: readonly string[]): string[] {
  const most = new Map<string, number>();
  for (const screen of screens) for (const [part, n] of counted(partsOf(screen))) most.set(part, Math.max(n, most.get(part) ?? 0));
  const there = counted(partsOf(result));
  return [...most].flatMap(([part, n]) => Array<string>(Math.max(0, n - (there.get(part) ?? 0))).fill(part));
}
