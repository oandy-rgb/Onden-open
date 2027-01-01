// BOUNDARY. The old part link `[[筆記#^id]]` is read here and nowhere else in the app (block-anchors-2026-11-01.md §0.5
// item 4): to turn it into the part link `[[筆記/段落開頭]]` when an old install is upgraded, a vault is imported or an old
// backup is restored (backend services/blockLinkRewrite.ts, services/backupOldLinks.ts). The app itself reads `#^id` as a heading that does not exist.
// Pure text: which link says what is the caller's (it knows the anchors, the notes and the bindings). The alias
// `|…` is kept, links in code stay, an embed stays an embed (blockChild.ts rewriteLinks).

import { rewriteLinks } from "./blockChild.js";
import { BLOCK_ID } from "./blockId.js";

/** The anchor id of an old part link, given what follows its first `#` (`^id`, or `Sec#^id`); null for a heading. */
export function oldLinkId(heading: string | null): string | null {
  const at = heading?.lastIndexOf("#") ?? -1;
  const last = heading?.slice(at + 1) ?? "";
  return last.startsWith("^") && BLOCK_ID.test(last.slice(1)) ? last.slice(1) : null;
}

/** An old part link as written: the note it names ("" for `[[#^id]]`, the note it is written in), the anchor id, embed or not. */
export type OldPartLink = { embed: boolean; note: string; id: string };

/** The words a rewritten link carries after the `/`: the caller's words, without `#` or `^` (they would read as an
 *  anchor mark in the link's own text). */
export function oldPartLinkWords(words: string): string {
  return words.replace(/[#^]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The text with each old part link `decide` names written as `[[note/words]]` (`[[/words]]` for a link to the
 *  note it is written in). `decide` returns null to leave a link as it is (it is then the caller's to report). */
export function writePartLinks(
  markdown: string, decide: (link: OldPartLink) => { note: string; words: string } | null,
): { markdown: string; count: number } {
  return rewriteLinks(markdown, ({ embed, target, heading }) => {
    const id = oldLinkId(heading);
    if (id === null) return null;
    const next = decide({ embed, note: target, id });
    return next ? { target: next.note ? `${next.note}/${next.words}` : `/${next.words}`, heading: null } : null;
  });
}

/** The old ids of the old part links in the text, in order (what `decide` of writePartLinks will be asked about). */
export function oldPartLinkIds(markdown: string): string[] {
  const ids: string[] = [];
  rewriteLinks(markdown, ({ heading }) => { const id = oldLinkId(heading); if (id !== null) ids.push(id); return null; });
  return ids.reverse(); // rewriteLinks reads from the end
}
