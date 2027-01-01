// Changing paragraph ids in a note's text: what an import or a restore does when a workspace already has one.

import { codeRanges, wikilinkSpans } from "./blockChild.js";
import { BLOCK_ID_PATTERN } from "./blockId.js";
import { legacyBlockAnchors } from "./blocks.js";
import { oldLinkId } from "./blockLinkRewrite.js";
import { parseEmbed } from "./embeds.js";
import { NODE_REF_PREFIX, nodeRefId, nodeRefTarget } from "./nodeRef.js";
import { linkSlug } from "./slug.js";
import { linkNameKey, linkNamesNote, wikilinkNames, wikilinkTarget } from "./text.js";
import { UUID_SOURCE } from "./uuid.js";

/** `onden://node/<id>#^block` as written outside `[[…]]`: a markdown link's address. */
const NODE_BLOCK_LINK = new RegExp(`${NODE_REF_PREFIX}(${UUID_SOURCE})#\\^(${BLOCK_ID_PATTERN})`, "gi");

/** Which of `notes` a link target names (title, slug, alias: linkNamesNote; or `onden://node/<id>`), looked up in a
 *  table made once: for reading the links of many notes without comparing each with every note. */
export function linkTargetIndex<T extends { id: string; title: string; slug?: string | null; aliases?: readonly string[] }>(
  notes: readonly T[],
): (target: string) => T[] {
  const byKey = new Map<string, T[]>();
  const add = (key: string, note: T) => { const at = byKey.get(key); if (at) at.push(note); else byKey.set(key, [note]); };
  for (const note of notes) {
    add(nodeRefTarget(note.id), note);
    for (const name of [note.title, ...(note.aliases ?? [])]) add(linkNameKey(name), note);
    // no title holds a NUL, so a slug's key is never a title's
    if (note.slug) add(`\0${note.slug}`, note);
  }
  return (target) => {
    const name = wikilinkTarget(target).toLowerCase();
    const id = nodeRefId(name);
    if (id) return byKey.get(nodeRefTarget(id)) ?? [];
    const found = new Set(wikilinkNames(name).flatMap((n) => [...(byKey.get(n) ?? []), ...(byKey.get(`\0${linkSlug(n)}`) ?? [])]));
    return [...found].filter((note) => linkNamesNote(target, note));
  };
}

/** The ids of the `^id` marks typed in `markdown`, in document order. */
export function markedBlockIds(markdown: string): string[] {
  return markdown.includes("^") ? legacyBlockAnchors(markdown).map((a) => a.id) : [];
}

/** `markdown` with paragraph ids changed: each `^old` mark by `own`, each `[[#^old]]` link by `own` and each
 *  `[[Note#^old]]` link by `linked("Note")` (an `onden://node/<id>#^old` address too); code stays. `shift` says where an offset of `markdown` (a block's start or
 *  end) is in the result, for a caller that holds places in the text. */
export function renameBlockIds(
  markdown: string, own: ReadonlyMap<string, string>, linked: (target: string) => ReadonlyMap<string, string> | undefined,
): { markdown: string; shift: (offset: number) => number } {
  const edits: Array<{ from: number; to: number; text: string }> = [];
  /** The `id` written after `prefix` last in [from, to) becomes `next`. */
  const edit = (from: number, to: number, prefix: string, id: string, next: string | undefined) => {
    if (next === undefined) return;
    const at = markdown.slice(from, to).lastIndexOf(prefix + id);
    if (at !== -1) edits.push({ from: from + at + prefix.length, to: from + at + prefix.length + id.length, text: next });
  };
  if (own.size > 0) for (const { id, mark } of legacyBlockAnchors(markdown)) edit(mark.from, mark.to, "^", id, own.get(id));
  for (const link of markdown.includes("#^") ? wikilinkSpans(markdown) : []) {
    const { target, heading } = parseEmbed(link.body);
    const blockId = oldLinkId(heading);
    // the address stands before the first `|`; the shown text after it may spell the same `#^id`
    const bar = markdown.slice(link.start, link.end).indexOf("|");
    if (blockId) edit(link.start, bar === -1 ? link.end : link.start + bar, "#^", blockId, (target ? linked(target) : own)?.get(blockId));
  }
  const addresses = markdown.includes("#^") ? [...markdown.matchAll(NODE_BLOCK_LINK)] : [];
  const code = addresses.length > 0 ? codeRanges(markdown) : [];
  for (const m of addresses) {
    // one inside `[[…]]` was read as a link above
    if (markdown.slice(m.index - 2, m.index) === "[[" || code.some(([from, to]) => m.index >= from && m.index < to)) continue;
    edit(m.index, m.index + m[0].length, "#^", m[2]!, linked(nodeRefTarget(m[1]!))?.get(m[2]!));
  }
  edits.sort((a, b) => a.from - b.from);
  let out = "", at = 0;
  for (const e of edits) { out += markdown.slice(at, e.from) + e.text; at = e.to; }
  return {
    markdown: out + markdown.slice(at),
    shift: (offset) => edits.reduce((moved, e) => (e.to <= offset ? moved + e.text.length - (e.to - e.from) : moved), offset),
  };
}
