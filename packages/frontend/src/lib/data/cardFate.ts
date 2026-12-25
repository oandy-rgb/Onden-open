// Whether a save of this device carried the words of a recovery card. The ONE place that says so: a card goes, or says
// it is partly in the note (writeRecovery.ts), and a refused draft stops offering a retry (draftActions.ts), only by
// this answer, asked about a save the server has accepted.
//
// It compares what was SENT with what was refused, never the note as the server holds it: lines another device wrote can
// look exactly like these words ("好", "取消"), and the card is the only copy of them. Only a save made on the same text
// counts, holding the refused change unbroken. Anything else counts as not carried: a card too many is a nuisance, a
// card too few loses words.

import { noteSizeProblem } from "@onden/markdown";

/** What a save carries: a field it does not send is absent. `base` is the text the markdown was typed on. */
export type Words = { base?: string; markdown?: string; title?: string };
export type Fate = "there" | "partly" | "not";

export function carriedBy(card: Words, sent: Words): Fate {
  const parts: boolean[] = [];
  if (card.title !== undefined) {
    // A title the app itself refuses (too long) is settled once the same text was saved without it: shortened.
    const shortened = !!noteSizeProblem({ title: card.title }) && card.markdown === sent.markdown;
    parts.push(card.title === sent.title || shortened);
  }
  const sameBase = card.base === sent.base && sent.markdown !== undefined;
  if (card.markdown !== undefined) parts.push(sameBase && (card.markdown === sent.markdown || holdsChange(card.base, card.markdown, sent.markdown!)));
  if (parts.length && parts.every(Boolean)) return "there";
  return parts.some(Boolean) || (sameBase && card.markdown !== undefined && sharesLine(card.base, card.markdown, sent.markdown!)) ? "partly" : "not";
}

/** `sent` still has the text from one end up to and including everything `typed` changed in `base`: the refused words
 *  as they were, with more typed only before or only after them. When the words repeat text next to them (`a` typed
 *  again after `a`), where they went is not known; they count only if `sent` holds them read either way, since
 *  read one way the "change" can be the note's own ending, which any save typed only at the top still has. */
function holdsChange(base: string | undefined, typed: string, sent: string): boolean {
  if (base === undefined) return false;
  return holdsChangeAligned(base, typed, sent, "start") && holdsChangeAligned(base, typed, sent, "end") && holdsAddedLines(base, typed, sent);
}

/** Every line the refused change added (a line `typed` holds more times than `base`) is in `sent` at least as many
 *  times as in `typed`. The alignments alone can each succeed from a different end, so a save holding the repeated
 *  words fewer times (only a rename, sending the base again) would pass them. A change that added no line (it only
 *  took lines out or reordered them) holds nothing countable and never counts. Words typed later on the same line
 *  (`words` saved as `words and more`) keep the card too: one card too many, closed by hand, never a word lost. */
function holdsAddedLines(base: string, typed: string, sent: string): boolean {
  const count = (text: string) => {
    const seen = new Map<string, number>();
    for (const line of text.split("\n")) seen.set(line, (seen.get(line) ?? 0) + 1);
    return seen;
  };
  const before = count(base), after = count(typed), saved = count(sent);
  let added = false;
  for (const [line, n] of after) {
    if (n <= (before.get(line) ?? 0)) continue;
    added = true;
    if ((saved.get(line) ?? 0) < n) return false;
  }
  return added;
}

/** `holdsChange` with the unchanged text matched from `first` end before the other. */
function holdsChangeAligned(base: string, typed: string, sent: string, first: "start" | "end"): boolean {
  const fromStart = (limit: number) => { let n = 0; while (n < limit && base[n] === typed[n]) n++; return n; };
  const fromEnd = (limit: number) => { let n = 0; while (n < limit && base[base.length - 1 - n] === typed[typed.length - 1 - n]) n++; return n; };
  const limit = Math.min(base.length, typed.length);
  let head: number, tail: number;
  if (first === "start") { head = fromStart(limit); tail = fromEnd(limit - head); }
  else { tail = fromEnd(limit); head = fromStart(limit - tail); }
  // A change that only removed text has nothing to find: it counts only when sent exactly.
  if (typed.length - tail <= head) return false;
  return sent.startsWith(typed.slice(0, typed.length - tail)) || sent.endsWith(typed.slice(head));
}

/** Some line the refused change added is among the lines this save added. Only ever words the sentence on the card. */
function sharesLine(base: string | undefined, typed: string, sent: string): boolean {
  if (base === undefined) return false;
  const old = new Set(base.split("\n"));
  const added = new Set(sent.split("\n").filter((line) => !old.has(line)));
  return typed.split("\n").some((line) => line.trim() !== "" && added.has(line));
}
