// BOUNDARY (old block links, guard oldPartLinks): an old backup's `[[筆記#^id]]` links, turned into part links with their bindings
// as the backup is READ, so the preview, the "is this note unchanged" test and the restore all see one text, and merging
// the same backup again adds nothing. Only paragraphs the backup holds can be named; any other link stays as written.

import { attributeValues, hasLegacyIds, stripLegacyIds, writePartLinks } from "@onden/markdown";
import type { BackupReader } from "./backupFile.js";
import { partLinkDecider, type LinkTarget } from "./oldLinkDecide.js";

/** The anchor ids a backed-up note holds, each with its paragraph: its anchor list, and any `^id` still in its text. */
async function targetsOf(reader: BackupReader, targets = new Map<string, LinkTarget>()): Promise<Map<string, LinkTarget>> {
  for (const id of reader.noteIds) {
    const note = await reader.readNote(id);
    const names = { id, title: note.title, slug: note.slug ?? "", spaceId: note.space_id ?? null,
      aliases: (note.attributes ?? []).filter((a) => a.key === "aliases").flatMap((a) => attributeValues(a.value)) };
    for (const a of note.anchors ?? []) targets.set(a.id, { note: names, valid: true, text: note.markdown.slice(a.from, a.to) });
    const marked = hasLegacyIds(note.markdown) ? stripLegacyIds(note.markdown) : null;
    if (marked && !("refused" in marked)) {
      for (const a of marked.anchors) if (!a.repeat) targets.set(a.id, { note: names, valid: true, text: marked.markdown.slice(a.from, a.to) });
    }
  }
  return targets;
}

/** `reader` with the old part links of its notes written as part links. `unmatched(noteId)`: how many of a note read so
 *  far stayed as written.
 *  `backedUp`: the reader before paragraph ids were changed for this workspace (backupBlockIds.ts). A link that still
 *  spells an id the backup's own paragraph gave up means the paragraph here that keeps it, named by the backup's words.
 *
 *    const { reader, unmatched } = withPartLinks(renamed, opened); */
export function withPartLinks(opened: BackupReader, backedUp: BackupReader = opened): { reader: BackupReader; unmatched: (noteId: string) => number } {
  let targets: Promise<Map<string, LinkTarget>> | undefined;
  const left = new Map<string, number>();
  const reader: BackupReader = {
    ...opened,
    async readNote(id) {
      const note = await opened.readNote(id);
      if (!note.markdown.includes("#^")) return note;
      // The backup's ids first, then the ids as they are here over them.
      targets ??= targetsOf(backedUp).then((known) => targetsOf(opened, known));
      const known = await targets;
      const taken = new Map((note.link_bindings ?? []).map((b) => [b.text, b.anchor]));
      const decider = partLinkDecider({ id, spaceId: note.space_id ?? null }, (anchor) => known.get(anchor), taken);
      const out = writePartLinks(note.markdown, decider.decide);
      left.set(id, [...decider.left.values()].reduce((sum, n) => sum + n, 0));
      if (out.count === 0) return note;
      // Where a place of the old text is in the new one (a paragraph never starts or ends inside a link).
      const at = (offset: number) => writePartLinks(note.markdown.slice(0, offset), decider.decide).markdown.length;
      const anchors = note.anchors?.map((a) => ({ id: a.id, from: at(a.from), to: at(a.to) }));
      return {
        ...note,
        markdown: out.markdown,
        ...(anchors ? { anchors } : {}),
        link_bindings: [...(note.link_bindings ?? []), ...decider.bound.map((b) => ({ text: b.key, anchor: b.anchorId }))],
      };
    },
  };
  return { reader, unmatched: (noteId) => left.get(noteId) ?? 0 };
}
