// The texts a person's choice between versions writes, and what each leaves out (services/noteConflicts.ts). Pure.
// A paragraph is a run of lines between blank lines; a fenced code or formula block stays whole, and each top-level list item counts as its own paragraph
// (a list with one changed item gains that item, not a second list). The frontmatter block is not a paragraph: it is merged key by key and stays on top.
//
// Contract:
//   paragraphUnion(shown, other)          → `shown` with each paragraph only `other` has placed where it stands in `other`, after what `shown` has there.
//                                           `shown` comes back unchanged when `other` has none of its own. No three-way merge: nothing is taken out.
//   mergeWholeBlocks(base, incoming, current) → `incoming` as the note would read with it: its text where both changed something, or whole where that would tear
//                                           a paragraph. A code or formula block is taken whole, blank lines between blocks one at a time.
//   wordsOfBoth(shown, versions)          → what "keep both" writes: where one side changed something that change, where both did both; one frontmatter
//                                           block, `shown`'s value where both gave a key another.
//   withoutRepeats(text, versions)        → `text` with no paragraph more often than the one of `versions` holding it most (once where none holds it).
//                                           The first of `versions` says which occurrences stay. EVERY text a choice writes goes through this.
//   leftOut(result, screens)              → the paragraphs and frontmatter entries `result` has fewer of than one of `screens` does, each once per copy
//                                           it is short: what a choice says.
// Example: paragraphUnion("a\n\nb1\n", "a\n\nb2\n") === "a\n\nb1\n\nb2\n"
import { fenceScanner, readFrontmatter, writeFrontmatter, type FrontmatterEntry } from "@onden/markdown";
import { lineHunks } from "./eventLog/index.js";
import { mergeSavedText } from "./noteMerge/index.js";

const PRIVATE_USE = /[\ue000-\uf8ff]/g;
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/** A paragraph, whether a blank line stood before it (list items of one list have none), and the lines it stands on: [from, to). */
type Piece = { text: string; spaced: boolean; from: number; to: number };

function piecesOf(markdown: string): Piece[] {
  const pieces: Piece[] = [];
  const inFence = fenceScanner({ math: true });
  let open: string[] = [], spaced = false, blank = false, from = 0;
  const close = () => { if (open.length) pieces.push({ text: open.join("\n"), spaced, from, to: from + open.length }); open = []; };
  for (const [at, line] of markdown.split("\n").entries()) {
    const fenced = inFence(line) !== "outside";
    if (!fenced && line.trim() === "") { close(); blank = true; continue; }
    if (!fenced && LIST_ITEM.test(line)) close();
    if (open.length === 0) { from = at; spaced = blank; blank = false; }
    open.push(line);
  }
  close();
  return pieces;
}

/** The body merge's three-way merge with each closed code or formula block as one line: a blank line inside a block then never lines up with one outside
 *  it, so a block is taken whole or left whole. A block stands in as ONE private-use character none of the three texts holds: the merge also joins two
 *  lines character by character, which can set two stand-ins side by side but cannot make a third out of them. Several blank lines in a row come out as
 *  one (inside a block they stay). */
export function mergeWholeBlocks(base: string, incoming: string, current: string): string {
  const blocks = new Map<string, string>(); // stand-in → block
  const standIns = new Map<string, string>(); // block → stand-in
  const held = new Set([base, incoming, current].flatMap((text) => text.match(PRIVATE_USE) ?? []));
  let next = 0xe000;
  const standIn = (block: string): string | null => {
    let mark = standIns.get(block);
    if (mark !== undefined) return mark;
    while (next <= 0xf8ff && held.has(String.fromCharCode(next))) next++;
    if (next > 0xf8ff) return null; // none left: the block is merged as its lines
    mark = String.fromCharCode(next++);
    standIns.set(block, mark);
    blocks.set(mark, block);
    return mark;
  };
  const hide = (text: string): string => {
    const inBlock = fenceScanner({ math: true });
    const out: string[] = [];
    let open: string[] = [], blank = false;
    for (const line of text.split("\n")) {
      const state = inBlock(line);
      // a run of blank lines outside a block counts as one: compared line by line, each side taking out another one of two would leave none
      const repeated = state === "outside" && blank && line.trim() === "";
      blank = state === "outside" && line.trim() === "";
      if (repeated) continue;
      if (state === "outside") out.push(line);
      else open.push(line);
      if (state !== "close") continue;
      const mark = standIn(open.join("\n"));
      if (mark === null) out.push(...open);
      else out.push(mark);
      open = [];
    }
    return [...out, ...open].join("\n"); // a block never closed stays as its lines
  };
  const merged = mergeSavedText(hide(base), hide(incoming), hide(current), { by: "person" }).merged;
  // a block stands on its own lines, also where the merge set its stand-in beside other characters
  return merged.replace(PRIVATE_USE, (mark, at: number) => {
    const block = blocks.get(mark);
    if (block === undefined) return mark; // the note's own character
    const before = at > 0 && merged[at - 1] !== "\n" ? "\n" : "";
    const after = at + 1 < merged.length && merged[at + 1] !== "\n" ? "\n" : "";
    return `${before}${block}${after}`;
  });
}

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
  const start = apart(shown);
  let { entries, body: kept } = start;
  for (const v of versions) {
    const theirs = apart(v.body ?? v.text), base = v.base === null ? null : apart(v.base);
    if (v.body === undefined || base === null) {
      entries = mergeEntries(entries, theirs.entries, null);
      kept = paragraphUnion(kept, theirs.body);
    } else {
      entries = mergeEntries(entries, theirs.entries, base.entries);
      kept = paragraphUnion(mergeWholeBlocks(base.body, kept, theirs.body), mergeWholeBlocks(base.body, theirs.body, kept));
    }
  }
  const same = entries.length === start.entries.length && entries.every((e, i) => e === start.entries[i]);
  return `${same ? start.top : writeFrontmatter(entries)}${kept}`;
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
  const elsewhere = new Set<number>();
  let at = 0, done = 0;
  for (const hunk of lineHunks(bodies[0] ?? [], pieces.map((p) => p.text))) {
    at += hunk.start - done;
    done = hunk.end;
    for (let n = 0; n < hunk.lines.length; n++) elsewhere.add(at++);
  }
  const order = pieces.map((_, i) => i).sort((x, y) => Number(elsewhere.has(x)) - Number(elsewhere.has(y)) || x - y);
  const seen = new Map<string, number>();
  const extra = order.filter((i) => {
    const p = pieces[i]!.text, n = (seen.get(p) ?? 0) + 1;
    seen.set(p, n);
    return n > Math.max(1, most.get(p) ?? 0);
  });
  if (extra.length === 0) return text;
  const lines = body.split("\n");
  const gone = new Set<number>();
  for (const i of extra) {
    const { from, to, spaced } = pieces[i]!;
    for (let n = from; n < to; n++) gone.add(n);
    // with the blank lines after it, when it had its own before it (or starts the text): an item set tight under the one above leaves those lines, or
    // what followed it would join the list
    if (spaced || i === 0) for (let n = to; n < lines.length && lines[n]!.trim() === ""; n++) gone.add(n);
  }
  const rest = lines.filter((_, n) => !gone.has(n)).join("\n").replace(/\n+$/, "");
  return `${top}${rest}${body.endsWith("\n") ? "\n" : ""}`;
}

/** The frontmatter entries and paragraphs of a text, each as it reads. */
const partsOf = (text: string) => { const { entries, body } = apart(text); return [...entries.map((e) => e.lines.join("\n")), ...piecesOf(body).map((p) => p.text)]; };

/** How often each part stands in a text. */
const counted = (parts: readonly string[]) => parts.reduce((all, part) => all.set(part, (all.get(part) ?? 0) + 1), new Map<string, number>());

export function leftOut(result: string, screens: readonly string[]): string[] {
  const most = new Map<string, number>();
  for (const screen of screens) for (const [part, n] of counted(partsOf(screen))) most.set(part, Math.max(n, most.get(part) ?? 0));
  const there = counted(partsOf(result));
  return [...most].flatMap(([part, n]) => Array<string>(Math.max(0, n - (there.get(part) ?? 0))).fill(part));
}
