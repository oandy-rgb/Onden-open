// A backup's paragraph ids, as they will be here (blockIdClaims.ts). The ids are changed as the backup is READ, so
// the restore writes anchors, task lines, review cards, part-link bindings and `[[Note#^id]]` links that agree,
// without mapping ids itself.

import { attributeValues } from "@onden/markdown";
import { linkTargetIndex, markedBlockIds, renameBlockIds } from "@onden/markdown/block-rename";
import { claimBlockIds, type WantedBlockIds } from "./blockIdClaims.js";
import type { BackupReader } from "./backupFile.js";

/** How the restore writes a backed-up note: made anew (`new`), made as a `copy` beside the note it is another version
 *  of, written `onto` a note here, or not written because the note `here` is left as it is; absent otherwise. */
type BackupNoteWrite = { as: "new" } | { as: "copy" } | { onto: string } | { here: string };

/** Whether another note's link or binding to this one's paragraph moves to the new id. Not for a copy: its original
 *  is still here under the old one, and links keep reaching the original. */
const othersFollow = (write: BackupNoteWrite | undefined) => !!write && !("as" in write && write.as === "copy");

/** `reader`, its paragraph ids changed where this workspace (or an earlier note of the backup) already has them.
 *  Call before the restore writes any note. */
export async function withFreeBlockIds(
  workspaceId: string, reader: BackupReader, writes: (noteId: string) => BackupNoteWrite | undefined,
): Promise<BackupReader> {
  const notes: Array<{ id: string; title: string; slug: string | null; aliases: string[]; ids: Set<string> }> = [];
  const listed: WantedBlockIds[] = [], marked: WantedBlockIds[] = [];
  for (const id of reader.noteIds) {
    const note = await reader.readNote(id);
    const anchors = (note.anchors ?? []).map((a) => a.id);
    const marks = markedBlockIds(note.markdown);
    if (anchors.length + marks.length === 0) continue;
    const aliases = (note.attributes ?? []).filter((a) => a.key === "aliases").flatMap((a) => attributeValues(a.value));
    notes.push({ id, title: note.title, slug: note.slug, aliases, ids: new Set([...anchors, ...marks]) });
    const write = writes(id);
    if (!write) continue;
    const at = "here" in write ? { own: write.here, left: true } : { own: "onto" in write ? write.onto : null };
    listed.push({ key: id, ...at, ids: anchors });
    marked.push({ key: id, ...at, ids: marks });
  }
  // The backup's own anchors first: a mark merely typed in another note gives way to them.
  const renames = await claimBlockIds(workspaceId, [...listed, ...marked], workspaceId);
  if (renames.size === 0) return reader;

  // For a note's binding to ANOTHER note's paragraph.
  const bound = new Map(listed.flatMap(({ key, ids }) => (othersFollow(writes(key))
    ? ids.flatMap((id): Array<[string, string]> => { const next = renames.get(key)?.get(id); return next ? [[id, next]] : []; })
    : [])));
  const namedBy = linkTargetIndex(notes);
  const byTarget = new Map<string, Map<string, string>>();
  const linked = (target: string) => {
    let out = byTarget.get(target);
    if (out) return out;
    byTarget.set(target, out = new Map());
    const named = namedBy(target);
    for (const n of named) if (othersFollow(writes(n.id))) for (const [id, next] of renames.get(n.id) ?? []) out.set(id, next);
    // another note of that name keeps the id (a copy's original does): the link means that one
    for (const n of named) for (const id of n.ids) if (!othersFollow(writes(n.id)) || !renames.get(n.id)?.has(id)) out.delete(id);
    return out;
  };
  const none = new Map<string, string>();
  return {
    ...reader,
    extras: reader.extras && {
      ...reader.extras,
      blockReview: reader.extras.blockReview.map((r) => ({ ...r, block_ref: renames.get(r.node_id)?.get(r.block_ref) ?? r.block_ref })),
    },
    async readNote(id) {
      const note = await reader.readNote(id);
      const own = renames.get(id) ?? none;
      const { markdown, shift } = renameBlockIds(note.markdown, own, linked);
      const line = note.task?.line_ref;
      // A binding names an anchor, never a mark: one to another note's anchor stays with that note, though the same id is typed here.
      const mine = new Set((note.anchors ?? []).map((a) => a.id));
      const boundTo = (anchor: string) => (mine.has(anchor) ? own : bound).get(anchor) ?? anchor;
      return {
        ...note,
        markdown,
        ...(note.anchors ? { anchors: note.anchors.map((a) => ({ id: own.get(a.id) ?? a.id, from: shift(a.from), to: shift(a.to) })) } : {}),
        ...(note.link_bindings ? { link_bindings: note.link_bindings.map((b) => ({ ...b, anchor: boundTo(b.anchor) })) } : {}),
        // the line is in the host note's text
        ...(line ? { task: { line_ref: renames.get(note.parent_id ?? "")?.get(line) ?? line } } : {}),
      };
    },
  };
}
