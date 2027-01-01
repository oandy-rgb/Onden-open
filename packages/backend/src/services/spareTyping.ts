// The split of an AI's edit around the paragraphs someone is typing in (services/aiBesidePeople.ts): text in, text out.

import { findParagraph, pairParagraphs, splitParagraphs } from "@onden/markdown";
import { applyItems, decodeUnit, judgeOnNote, MAX_ITEMS, MAX_PARAGRAPHS, proposeItems, SuggestionTooLargeError, type ItemDraft } from "./aiSuggestionBlocks.js";
import type { BusyParagraphs } from "./typingNow.js";

export type Edit = { base: string; proposed: string };

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const words = (text: string): string[] => [...segmenter.segment(text.toLowerCase())].map((s) => s.segment).filter((w) => /[\p{L}\p{N}\p{Co}\p{Extended_Pictographic}]/u.test(w));
/** Words as one string a run of words can be counted in. */
const run = (w: readonly string[]) => ` ${w.join(" ")} `;
const times = (text: string, part: string) => { let n = 0; for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) n++; return n; };
/** Without the list, heading or quote mark: a number there is no word of the text. */
const unmarked = (text: string) => text.replace(/^\s*(?:\d+[.)]|[-*+#>]+)\s+/gm, "");
/** The words the note has in one place only. */
function onlyOnce(note: string): ReadonlySet<string> {
  const count = new Map<string, number>();
  for (const w of words(unmarked(note))) count.set(w, (count.get(w) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n === 1).map(([w]) => w));
}

/** What a change reads before and after: as it is written, and as runs of words. `once`: the words the note has in one place only. */
function sides(d: ItemDraft, once: ReadonlySet<string>) {
  const before = splitParagraphs(d.kind === "insert" ? "" : d.baseText)[0]?.body ?? "";
  const after = splitParagraphs(d.kind === "delete" ? "" : decodeUnit(d.newText).text)[0]?.body ?? "";
  // (sentence by sentence)
  const sentences = unmarked(before).split(/(?<=[.!?])\s+|[。！？\n]+/).map(words).filter((w) => w.length > 0);
  const lone = words(unmarked(before)).filter((w) => once.has(w));
  return { before, after, sentences, lone, had: run(words(before)), has: run(words(after)) };
}

/** Whether words go from one change to the other (a paragraph split, joined or moved): two words running, a whole sentence or
 *  paragraph of one, or one word the note has nowhere else (a word it has twice, "the" or 「的」, says nothing alone), that `from`
 *  takes out and `to` puts in. Wrongly yes only means a person looks first. */
function carries(from: ReturnType<typeof sides>, to: ReturnType<typeof sides>): boolean {
  // (what has no words, a rule or a row of marks, is the same only as it is written)
  if (from.before !== "" && from.before === to.after) return true;
  const goes = (part: string) => times(from.had, part) > times(from.has, part) && times(to.has, part) > times(to.had, part);
  const whole = words(to.after);
  if (whole.length === 1 && goes(run(whole))) return true;
  if (from.lone.some((w) => goes(run([w])))) return true;
  return from.sentences.some((s) => s.length === 1 ? goes(run(s)) : s.slice(1).some((w, i) => goes(run([s[i]!, w]))));
}

const ONE_AT_A_TIME = "nothing was saved. Send the other changes one at a time with replace_paragraph, or try again once they have stopped";

/** A note too long to cut into places is saved as sent, if that leaves every paragraph being typed in, and what stands before one
 *  that begins higher up, as the AI read them. */
function leavesAlone(edit: Edit, current: string, busy: BusyParagraphs): boolean {
  const read = splitParagraphs(edit.base), proposed = splitParagraphs(edit.proposed);
  const inRead = pairParagraphs(splitParagraphs(current), read), inProposed = pairParagraphs(read, proposed);
  const same = (i: number) => i < 0 || proposed[inProposed[i]!]?.text === read[i]!.text;
  return [...busy.typed].every((i) => same(inRead[i]!)) && [...busy.joinedAbove].every((i) => {
    const at = inRead[i]!;
    return at < 0 || (same(at) && same(at - 1) && (at === 0 || inProposed[at]! === inProposed[at - 1]! + 1));
  });
}

/** `edit` split into what may be saved now (made on the note as it is) and what waits for a person (made on what the AI read). */
export function spareTyping(edit: Edit, current: string, busy: BusyParagraphs): { save: Edit; held: string | null } {
  if (busy.typed.size === 0) return { save: edit, held: null };
  if ([edit.base, edit.proposed].some((text) => splitParagraphs(text).length > MAX_PARAGRAPHS)) {
    if (leavesAlone(edit, current, busy)) return { save: edit, held: null };
    throw new SuggestionTooLargeError("someone is typing in a paragraph this changes, and the note is too long to save the other changes without it: "
      + ONE_AT_A_TIME);
  }
  const drafts = proposeItems(edit.base, edit.proposed);
  const older = splitParagraphs(edit.base);
  const chosen = drafts.map((d, seq) => ({ ...d, seq }));
  const judged = judgeOnNote(edit.base, current, [], chosen);
  /** The paragraph of the note each change lands on (an addition: the one it follows); null: it is not there as the AI read it. */
  const at = (d: ItemDraft, i: number) => (!judged.asLeft ? judged.at[i]! : d.kind === "insert" && d.baseText === "" ? -1 : findParagraph(older, d.baseText, d.baseOccurrence));
  const held = new Set<number>(drafts.flatMap((d, i) => {
    const place = at(d, i);
    // (what is added comes after `place`, -1 for the start of the note)
    if (d.kind === "insert") return place !== null && busy.joinedAbove.has(place + 1) ? [i] : [];
    return place === null || busy.typed.has(place) ? [i] : [];
  }));
  // A change goes with a held one it is part of: saved alone, it would put the person's words in the note twice, or take words out
  // that are only in what waits. That is one words go to or come from, and what is added after a rewritten paragraph (the AI split it).
  const once = onlyOnce(edit.base), read = drafts.map((d) => sides(d, once));
  const samePlace = (a: ItemDraft, b: ItemDraft) => a.baseText === b.baseText && a.baseOccurrence === b.baseOccurrence;
  // (a Set being walked takes what is added to it, so what these carry along is looked at too)
  for (const h of held) {
    drafts.forEach((d, i) => {
      if (held.has(i)) return;
      const addedAfter = d.kind === "insert" && drafts[h]!.kind === "replace" && samePlace(drafts[h]!, d);
      if (addedAfter || carries(read[h]!, read[i]!) || carries(read[i]!, read[h]!)) held.add(i);
    });
  }
  // (filed after the save, which this takes back with it: said here, where the AI can be told what to do)
  if (held.size > MAX_ITEMS) {
    throw new SuggestionTooLargeError(`someone is typing in a paragraph this changes, and more than ${MAX_ITEMS} places would have to wait for them: `
      + ONE_AT_A_TIME);
  }
  // Someone is here: even with nothing held, only the places the AI changed are written, on the note as it is. Its own blank lines
  // elsewhere would move the words being typed around them.
  const free = chosen.filter((_, i) => !held.has(i));
  const onNote = judgeOnNote(edit.base, current, [], free);
  return {
    save: { base: current, proposed: applyItems(current, onNote.asLeft ? free : onNote.items).markdown },
    held: held.size === 0 ? null : applyItems(edit.base, drafts.filter((_, i) => held.has(i))).markdown,
  };
}
