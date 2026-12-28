// A folder's `^id`s (Obsidian lets two files use one, `^summary`), as they will be here (blockIdClaims.ts): the file
// that cannot keep an id gets another, in its mark and in the `[[Note#^id]]` links of the files sent with it.

import { basename } from "node:path";
import { linkTargetIndex, markedBlockIds, renameBlockIds } from "@onden/markdown/block-rename";
import { claimBlockIds, type WantedBlockIds } from "../../../services/blockIdClaims.js";
import type { ImportSource } from "@onden/contract";
import { findImportedNotes } from "../shared/identity.js";

type VaultFile = { path: string; content: string };

/** How each of `files` reads with its ids free here: `rewrite(path, content)`, applied before the file is imported.
 *  `upsert`: a note an earlier import of the file made keeps its ids. */
export async function freeVaultBlockIds(
  workspaceId: string, source: ImportSource, files: readonly VaultFile[], upsert: boolean,
): Promise<(path: string, content: string) => string> {
  const notes = files.map((f) => ({ id: f.path, path: f.path, title: basename(f.path).replace(/\.md$/i, ""), ids: markedBlockIds(f.content) }));
  const wanted: WantedBlockIds[] = [];
  for (const { path, ids } of notes) {
    if (ids.length === 0) continue;
    const found = upsert ? await findImportedNotes(workspaceId, source, path) : [];
    wanted.push({ key: path, own: found.length === 1 ? found[0]!.id : null, ids });
  }
  // Made from the folder, the file and the id, so importing the same file again writes the same text.
  const renames = await claimBlockIds(workspaceId, wanted, source.id);
  if (renames.size === 0) return (_path, content) => content;
  const namedBy = linkTargetIndex(notes);
  const linked = (target: string) => {
    const named = namedBy(target);
    const out = new Map(named.flatMap((n) => [...(renames.get(n.path) ?? [])]));
    // another file of that name keeps the id: the link means that one
    for (const n of named) for (const id of n.ids) if (!renames.get(n.path)?.has(id)) out.delete(id);
    return out;
  };
  return (path, content) => renameBlockIds(content, renames.get(path) ?? new Map(), linked).markdown;
}
