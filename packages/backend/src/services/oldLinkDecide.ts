// BOUNDARY (old block links, guard oldPartLinks): which part link `[[筆記/段落開頭]]` an old `[[筆記#^id]]` becomes. Pure: the caller
// says what the anchor id names (the database's notes, or a backup's). One owner for the upgrade job, the import and the
// restore of an old backup.

import { blockExcerptOf, blockLinkText, noteNamer, oldPartLinkWords, type OldPartLink } from "@onden/markdown";
import { pickPartLink } from "./blockLinks.js";

export type LinkLeftReason = "target_not_found" | "target_in_trash" | "target_not_valid" | "other_space" | "no_words" | "unsafe_title" | "note_changed" | "write_failed";

/** The paragraph an anchor id names and the note that holds it; `text` is the paragraph. */
export type LinkTarget = {
  note: { id: string; title: string; slug: string; aliases?: readonly string[]; spaceId: string | null; deleted?: boolean };
  valid: boolean;
  text: string;
};

type NewBinding = { key: string; anchorId: string; holderId: string };

/** Characters a note title cannot carry into `[[…]]`. */
const UNSAFE_TITLE = /[[\]|#^\r\n]/;

/** The `decide` of writePartLinks for one note. `taken` is the note's bindings and gains the new ones (`bound`); `left`
 *  counts the links that stay as written, by why. The same link written twice gets the same words and one binding. */
export function partLinkDecider(
  note: { id: string; spaceId: string | null }, targetOf: (anchorId: string) => LinkTarget | undefined, taken: Map<string, string>,
) {
  const bound: NewBinding[] = [];
  const left = new Map<LinkLeftReason, number>();
  const refuse = (reason: LinkLeftReason) => { left.set(reason, (left.get(reason) ?? 0) + 1); return null; };
  const decided = new Map<string, { note: string; words: string } | null>();
  const one = (link: OldPartLink) => {
    const target = targetOf(link.id);
    if (!target) return refuse("target_not_found");
    const holder = target.note;
    if (holder.deleted) return refuse("target_in_trash");
    if (!target.valid) return refuse("target_not_valid");
    if (holder.spaceId !== note.spaceId) return refuse("other_space");
    const words = oldPartLinkWords(blockLinkText(blockExcerptOf(target.text)));
    if (words === "") return refuse("no_words");
    // The note part: as the person wrote it when it names the note that holds the paragraph, else that note's title.
    const namesHolder = link.note === "" ? holder.id === note.id : noteNamer(holder)(link.note);
    const notePart = namesHolder ? link.note : holder.title;
    if (!namesHolder && UNSAFE_TITLE.test(holder.title)) return refuse("unsafe_title");
    const picked = pickPartLink(taken, notePart, words, link.id);
    if (!picked) return refuse("no_words");
    if (!taken.has(picked.key)) { taken.set(picked.key, link.id); bound.push({ key: picked.key, anchorId: link.id, holderId: holder.id }); }
    return { note: notePart, words: picked.text };
  };
  const decide = (link: OldPartLink) => {
    const memo = `${link.note}\0${link.id}`;
    if (!decided.has(memo)) decided.set(memo, one(link));
    return decided.get(memo)!;
  };
  return { decide, bound, left };
}
